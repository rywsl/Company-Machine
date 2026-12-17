import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "./async-db";
import {
  acceptAsyncBusinessSystem, createAsyncBusinessPackage, exportAsyncBusinessSystem, exportPortableRegistry,
  importAsyncBusinessSystem, installPortableRegistry, packageAcceptanceBindings, validatePortableBusinessDocument, type PackageAcceptanceValidation,
} from "./async-portability";
import { businessPackageBlob, installPortableBlob, readBusinessPackage } from "./business-package";
import { BusinessRunParameterError } from "./business-run-parameters";
import type { AcceptanceCommit } from "./business-bundle-installation";
import { FactoryError } from "./legacy/errors";
import type { BlobProvider, SecretProvider } from "./providers";
import type { BusinessSystem } from "./models";
import { extractBusinessTar, writeArchiveStream, writeBusinessTar } from "./business-archive-files";
import { publishArchiveDownload, stageArchiveCredentials } from "./archive-transfer";
import { findBusinessArchiveInstallation } from "./archive-import-receipt";
import { CompositionCredentials, linkedCredentials, restoreLinkedCredentials, type ArchiveCredentials } from "./archive-linked-credentials";
import { ArchiveCredentialKeyConflict } from "./archive-json-strings";
import { scopeArchiveLinks } from "./archive-continuity";
import { prepareArchiveDocument, installWithArchiveResources, withArchiveCuts } from "./archive-workflow";
import type { ArchiveReviewContext } from "./archive-review";

type PackageOptions = Pick<ArchiveReviewContext, "env" | "reviewArchive" | "spawn" | "acpSpawn" | "prepareReviewProfile" | "archiveHarnessProfiles" | "archiveHarnessSecretRef"> & {
  store: AsyncBusinessStore;
  root: string;
  blob: BlobProvider;
  secret: SecretProvider;
};
type ImportOptions = PackageOptions & { validateGraph: (graph: unknown) => string | undefined };
type AcceptanceOptions = Pick<PackageOptions, "store" | "secret"> & {
  allowRegistryOverride: boolean;
  validate: (system: BusinessSystem, admitInputs: boolean) => Promise<PackageAcceptanceValidation>;
  dispatch: (runId: string) => void;
  bundle?: { installationId: string; commits: Map<string, AcceptanceCommit> };
};
const mediaType = "application/x-tar";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (status: number, code: string, message: string) => json({ code, message }, status);
const missingSystem = () => failure(404, "SYSTEM_NOT_FOUND", "业务系统不存在");

async function readBounded(request: Request, limit: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > limit) throw new FactoryError("PACKAGE_TOO_LARGE", "请求大小超出限制");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks);
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw new FactoryError("PACKAGE_TOO_LARGE", "请求大小超出限制");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function exportBusinessPackageResponse(systemId: string, options: PackageOptions, request = new Request("http://localhost/package")): Promise<Response> {
  let temp: string | undefined;
  try {
    const composition = new CompositionCredentials();
    const document = await withArchiveCuts([systemId], options, { mode: "composition" }, async cuts => {
      const source = await options.store.transaction(tx => {
        const snapshot = new AsyncBusinessStore(tx, {clock: options.store.clock, uuid: options.store.uuid});
        return exportAsyncBusinessSystem(snapshot, systemId, ref => options.secret.get(ref), undefined, undefined, true, options, composition);
      });
      if (!source) return;
      const registry = await exportPortableRegistry(options.store, systemId, options.root, options.blob);
      if (registry) source.registry = registry;
      scopeArchiveLinks([source]);
      const documents = [await prepareArchiveDocument(source, { ...options, substitutions: composition.substitutions },
        { mode: "composition", ...cuts.get(systemId), signal: request.signal })];
      await composition.detach(documents, options.blob);
      return documents[0];
    });
    if (!document) return missingSystem();
    temp = mkdtempSync(join(tmpdir(), "mao-package-export-"));
    const path = join(temp, "package");
    const manifest = await createAsyncBusinessPackage(path, document, options.root, [], options.blob);
    const paths = new Map([
      ["manifest.json", join(path, "manifest.json")],
      ["business.json", join(path, "business.json")],
      ...manifest.blobs.map(({ digest }): [string, string] => [`blobs/${digest.slice(7)}`, businessPackageBlob(path, digest)]),
    ]);
    const archive = join(temp, "business.tar");
    await writeBusinessTar(archive, paths);
    return await publishArchiveDownload(request, options.root, "tar", archive, options.store.clock);
  } catch {
    return failure(500, "PACKAGE_EXPORT_FAILED", "业务包导出失败");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
}

export async function importBusinessPackageRequest(request: Request, options: ImportOptions): Promise<Response> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== mediaType) {
    return failure(415, "PACKAGE_CONTENT_TYPE", "上传文件必须采用未压缩的业务包 TAR 格式");
  }
  if (!request.body) return failure(400, "PACKAGE_IMPORT_FAILED", "业务包校验或安装失败");
  const temp = mkdtempSync(join(tmpdir(), "mao-package-http-import-"));
  try {
    const file = join(temp, "business.tar");
    await writeArchiveStream(file, request.body);
    return await installBusinessPackageResponse(file, options);
  } catch {
    return failure(400, "PACKAGE_IMPORT_FAILED", "业务包校验或安装失败");
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function installBusinessPackageResponse(file: string, options: ImportOptions, installationId = options.store.uuid(), credentials?: ArchiveCredentials): Promise<Response> {
  const temp = mkdtempSync(join(tmpdir(), "mao-package-unpack-"));
  try {
    const installed = await findBusinessArchiveInstallation(options.store.db, installationId, "packageInstallationId");
    if (installed) return json({ system: { id: installed.id, name: installed.name }, acceptance: "needs_acceptance" }, 201);
    await extractBusinessTar(file, temp);
    const verified = await readBusinessPackage(temp);
    const documents = [verified.document as Record<string, unknown>];
    validatePortableBusinessDocument(documents[0], options.validateGraph);
    const required = linkedCredentials(documents);
    if (required.length && !credentials) return await stageArchiveCredentials(options.root, file, "tar", installationId, required, options.secret, options.store.clock);
    for (const blob of verified.blobs) {
      await installPortableBlob(options.blob, businessPackageBlob(verified.root, blob.digest), blob);
    }
    const { replacements, substitutions } = await restoreLinkedCredentials(documents, options.blob, credentials);
    const [document] = documents;
    validatePortableBusinessDocument(document, options.validateGraph);
    const registryRoot = await installPortableRegistry(document, options.root, options.blob);
    const system = await installWithArchiveResources(documents, { ...options, substitutions }, installationId, async ([archiveInstallation]) => {
      const alreadyInstalled = await findBusinessArchiveInstallation(options.store.db, installationId, "packageInstallationId");
      if (alreadyInstalled) return { id: alreadyInstalled.id, name: alreadyInstalled.name };
      return importAsyncBusinessSystem(options.store, document, {
        installation: { packageInstallationId: installationId },
        blobSizes: new Map([...verified.blobs, ...replacements.values()].map(({ digest, size }) => [digest, size])), credentials,
        validateGraph: options.validateGraph, registryRoot, requireAcceptance: true, archiveInstallation,
      });
    });
    return json({ system, acceptance: "needs_acceptance" }, 201);
  } catch (error) {
    if (credentials && error instanceof ArchiveCredentialKeyConflict) throw error;
    return failure(400, "PACKAGE_IMPORT_FAILED", "业务包校验或安装失败");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
}

export async function acceptBusinessPackageRequest(systemId: string, request: Request, options: AcceptanceOptions): Promise<Response> {
  try {
    const bytes = await readBounded(request, 64 * 1024);
    const raw: unknown = bytes.length ? JSON.parse(new TextDecoder().decode(bytes)) : {};
    const bindings = packageAcceptanceBindings(raw);
    if (!bindings) return failure(400, "PACKAGE_BINDINGS_INVALID", "请检查买方 Registry、验收运行键、输入物料和运行参数的格式");
    if (bindings.registry_root !== undefined && !options.allowRegistryOverride) return failure(403, "FORBIDDEN_ROLE", "只有管理员可以指定买方 Registry 路径");
    if (!await options.store.getBusinessSystem(systemId)) return missingSystem();
    const result = await acceptAsyncBusinessSystem(options.store, systemId, options.secret, options.validate, bindings, options.bundle);
    if (bindings.run_key && result.runStatus === "queued" && typeof result.runId === "string") options.dispatch(result.runId);
    return json(result, result.state === "needs_acceptance" && ["queued", "running"].includes(String(result.runStatus)) ? 202 : 200);
  } catch (error) {
    if (error instanceof BusinessRunParameterError) return json(error.toJSON(), 400);
    if (error instanceof SyntaxError) return failure(400, "PACKAGE_BINDINGS_INVALID", "买方绑定须为有效的 JSON 对象");
    if (error instanceof FactoryError && error.code === "PACKAGE_TOO_LARGE") return failure(413, "PACKAGE_BINDINGS_INVALID", "买方绑定超出大小限制");
    const message = error instanceof Error ? error.message : "";
    if (message === "business bundle acceptance required") return failure(409, "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED", "请通过整包验收确认全部生产单元");
    if (message === "business bundle rolled back") return failure(409, "BUNDLE_ROLLED_BACK", "该业务包已回退");
    if (message.startsWith("buyer archive resources must be bound:") && message.includes("platform/")) {
      return failure(409, "PACKAGE_ARCHIVE_INCOMPLETE", "此归档省略了验收所需的数据。请从源工厂重新导出包含这些数据的归档，再导入。");
    }
    if (message.startsWith("buyer resources must be configured")) return failure(409, "PACKAGE_RESOURCES_REQUIRED", "请先配置该生产单元缺少的项目资源");
    if (message === "bind a buyer Registry before accepting this business system") return failure(409, "PACKAGE_REGISTRY_REQUIRED", "请先绑定买方 Registry");
    if (message.startsWith("business system does not have a pending package acceptance")) return failure(409, "PACKAGE_NOT_PENDING", "此生产单元没有待验收的业务包");
    if (message.endsWith("changed during acceptance")) return failure(409, "PACKAGE_ACCEPTANCE_CHANGED", "验收期间绑定或资源已变更，请重试");
    if (message === "another package acceptance run is active") return failure(409, "PACKAGE_ACCEPTANCE_RUNNING", "已有进行中的买方验收运行");
    if (message === "package acceptance input is outside the buyer business system") return failure(400, "PACKAGE_BINDINGS_INVALID", "验收输入必须属于买方生产单元");
    return failure(409, "PACKAGE_ACCEPTANCE_FAILED", "买方验收失败，请检查 Registry 和端口物料绑定");
  }
}
