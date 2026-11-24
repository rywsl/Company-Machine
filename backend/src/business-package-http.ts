import { lstatSync, mkdtempSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AsyncBusinessStore } from "./async-db";
import {
  acceptAsyncBusinessSystem, createAsyncBusinessPackage, exportAsyncBusinessSystem, exportPortableRegistry,
  importAsyncBusinessSystem, installPortableRegistry, validatePortableBusinessDocument,
} from "./async-portability";
import { businessPackageBlob, installPortableBlob, readBusinessPackage } from "./business-package";
import { FactoryError } from "./legacy/errors";
import type { BlobProvider, SecretProvider } from "./providers";
import type { BusinessSystem } from "./models";

type PackageOptions = {
  store: AsyncBusinessStore;
  root: string;
  blob: BlobProvider;
  secret: SecretProvider;
};
type ImportOptions = PackageOptions & { validateGraph: (graph: unknown) => string | undefined };
type AcceptanceOptions = Pick<PackageOptions, "store" | "secret"> & {
  allowRegistryOverride: boolean;
  validate: (system: BusinessSystem) => Promise<{ epoch?: string; admitted: number }>;
};
type Archive = new (files: Record<string, Uint8Array>) => { blob(): Promise<Blob> };

const mediaType = "application/x-tar";
const maxArchiveSize = 64 * 1024 * 1024;
const blockSize = 512;
const tarText = new TextDecoder("latin1");
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (status: number, code: string, message: string) => json({ code, message }, status);
const missingSystem = () => failure(404, "SYSTEM_NOT_FOUND", "业务系统不存在");
const oversized = () => failure(413, "PACKAGE_TOO_LARGE", "Web 业务包上限为 64 MiB");

function corrupt(): never {
  throw new FactoryError("PACKAGE_CORRUPT", "业务包归档或内容校验失败");
}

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

function tarOctal(field: Uint8Array): number {
  const octal = tarText.decode(field).replace(/[\0 ]+$/, "").trimStart();
  if (!/^[0-7]+$/.test(octal)) corrupt();
  return Number.parseInt(octal, 8);
}

// The transport accepts only the two JSON files and flat digest-named CAS entries.
// Validate raw headers because archive file maps can discard duplicate entries.
function packageTarEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 2 * blockSize || bytes.length % blockSize) corrupt();
  const entries = new Map<string, Uint8Array>();
  for (let offset = 0; offset < bytes.length;) {
    const header = bytes.subarray(offset, offset + blockSize);
    if (header.every((byte) => byte === 0)) {
      if (bytes.length - offset < 2 * blockSize || bytes.subarray(offset).some((byte) => byte !== 0)) corrupt();
      if (!entries.has("manifest.json") || !entries.has("business.json")) corrupt();
      return entries;
    }
    const name = tarText.decode(header.subarray(0, 100)).replace(/\0+$/, "");
    if (name !== "manifest.json" && name !== "business.json" && !/^blobs\/[a-f0-9]{64}$/.test(name)) corrupt();
    if (entries.has(name) || (header[156] !== 0 && header[156] !== 48)
      || header.subarray(157, 257).some((byte) => byte !== 0)
      || header.subarray(345, 500).some((byte) => byte !== 0)) corrupt();
    let checksum = 0;
    for (let index = 0; index < blockSize; index++) checksum += index >= 148 && index < 156 ? 32 : header[index];
    if (checksum !== tarOctal(header.subarray(148, 156))) corrupt();
    const size = tarOctal(header.subarray(124, 136));
    const start = offset + blockSize;
    offset = start + Math.ceil(size / blockSize) * blockSize;
    if (offset > bytes.length) corrupt();
    entries.set(name, bytes.subarray(start, start + size));
  }
  return corrupt();
}

export async function exportBusinessPackageResponse(systemId: string, options: PackageOptions): Promise<Response> {
  let temp: string | undefined;
  try {
    const secrets: string[] = [];
    const document = await exportAsyncBusinessSystem(options.store, systemId, (ref) => options.secret.get(ref), undefined, (value) => secrets.push(value));
    if (!document) return missingSystem();
    const registry = await exportPortableRegistry(options.store, systemId, options.root, options.blob);
    if (registry) document.registry = registry;
    temp = mkdtempSync(join(tmpdir(), "mao-package-export-"));
    const path = join(temp, "package");
    const manifest = await createAsyncBusinessPackage(path, document, options.root, secrets, options.blob);
    const sizes = [manifest.document.size, lstatSync(join(path, "manifest.json")).size, ...manifest.blobs.map(({ size }) => size)];
    const archiveSize = sizes.reduce((total, size) => total + blockSize * (1 + Math.ceil(size / blockSize)), 2 * blockSize);
    if (archiveSize > maxArchiveSize) return oversized();
    const paths = new Map([
      ["manifest.json", join(path, "manifest.json")],
      ["business.json", join(path, "business.json")],
      ...manifest.blobs.map(({ digest }): [string, string] => [`blobs/${digest.slice(7)}`, businessPackageBlob(path, digest)]),
    ]);
    const files: Record<string, Uint8Array> = Object.create(null);
    for (const [name, file] of paths) files[name] = new Uint8Array(await Bun.file(file).arrayBuffer());
    const { Archive } = Bun as unknown as { Archive: Archive };
    const archive = await new Archive(files).blob();
    if (archive.size > maxArchiveSize) return oversized();
    return new Response(archive, { headers: {
      "content-type": mediaType,
      "content-disposition": 'attachment; filename="business.mao.tar"',
      "cache-control": "no-store",
    } });
  } catch (error) {
    if (error instanceof FactoryError && error.code === "ASSET_SECRET") return failure(409, error.code, "业务包包含需要移除的凭据");
    return failure(500, "PACKAGE_EXPORT_FAILED", "业务包导出失败");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
}

export async function importBusinessPackageRequest(request: Request, options: ImportOptions): Promise<Response> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== mediaType) {
    return failure(415, "PACKAGE_CONTENT_TYPE", "上传文件必须采用未压缩的业务包 TAR 格式");
  }
  let temp: string | undefined;
  try {
    const entries = packageTarEntries(await readBounded(request, maxArchiveSize));
    temp = mkdtempSync(join(tmpdir(), "mao-package-import-"));
    if (entries.size > 2) await mkdir(join(temp, "blobs"));
    for (const [name, content] of entries) await Bun.write(join(temp, name), content);
    const verified = await readBusinessPackage(temp);
    const document = verified.document as Record<string, unknown>;
    validatePortableBusinessDocument(document, options.validateGraph);
    for (const blob of verified.blobs) {
      await installPortableBlob(options.blob, businessPackageBlob(verified.root, blob.digest), blob);
    }
    const registryRoot = await installPortableRegistry(document, options.root, options.blob);
    const system = await importAsyncBusinessSystem(options.store, document, {
      blobSizes: new Map(verified.blobs.map(({ digest, size }) => [digest, size])),
      validateGraph: options.validateGraph, registryRoot, requireAcceptance: true,
    });
    return json({ system, acceptance: "needs_acceptance" }, 201);
  } catch (error) {
    if (error instanceof FactoryError && error.code === "PACKAGE_TOO_LARGE") return oversized();
    return failure(400, "PACKAGE_IMPORT_FAILED", "业务包校验或安装失败");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
  }
}

export async function acceptBusinessPackageRequest(systemId: string, request: Request, options: AcceptanceOptions): Promise<Response> {
  try {
    const bytes = await readBounded(request, 64 * 1024);
    const raw: unknown = bytes.length ? JSON.parse(new TextDecoder().decode(bytes)) : {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => key !== "registry_root" && key !== "kernel_inputs")) {
      return failure(400, "PACKAGE_BINDINGS_INVALID", "买方绑定只接受 Registry 路径和端口物料");
    }
    const bindings = raw as Record<string, unknown>;
    const registry = bindings.registry_root;
    if (registry !== undefined && !options.allowRegistryOverride) return failure(403, "FORBIDDEN_ROLE", "只有管理员可以指定买方 Registry 路径");
    if (registry !== undefined && (typeof registry !== "string" || registry.includes("\0") || !isAbsolute(registry))) {
      return failure(400, "PACKAGE_BINDINGS_INVALID", "买方 Registry 路径须为绝对路径");
    }
    const inputs = bindings.kernel_inputs;
    if (inputs !== undefined) {
      const validRef = (ref: unknown) => typeof ref === "string" && Boolean(ref.trim());
      if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)
        || Object.entries(inputs).some(([port, refs]) => !port.trim() || !(validRef(refs) || Array.isArray(refs) && refs.every(validRef)))) {
        return failure(400, "PACKAGE_BINDINGS_INVALID", "端口物料须按端口名提供引用或引用数组");
      }
    }
    if (!await options.store.getBusinessSystem(systemId)) return missingSystem();
    return json(await acceptAsyncBusinessSystem(options.store, systemId, options.secret, options.validate, bindings));
  } catch (error) {
    if (error instanceof SyntaxError) return failure(400, "PACKAGE_BINDINGS_INVALID", "买方绑定须为有效的 JSON 对象");
    if (error instanceof FactoryError && error.code === "PACKAGE_TOO_LARGE") return failure(413, "PACKAGE_BINDINGS_INVALID", "买方绑定超出大小限制");
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("buyer resources must be configured")) return failure(409, "PACKAGE_RESOURCES_REQUIRED", "请先配置该厂区缺少的项目资源");
    if (message === "bind a buyer Registry before accepting this business system") return failure(409, "PACKAGE_REGISTRY_REQUIRED", "请先绑定买方 Registry");
    if (message.startsWith("business system does not have a pending package acceptance")) return failure(409, "PACKAGE_NOT_PENDING", "此厂区没有待验收的业务包");
    if (message.endsWith("changed during acceptance")) return failure(409, "PACKAGE_ACCEPTANCE_CHANGED", "验收期间绑定或资源已变更，请重试");
    return failure(409, "PACKAGE_ACCEPTANCE_FAILED", "买方验收失败，请检查 Registry 和端口物料绑定");
  }
}
