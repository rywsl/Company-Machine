import { ArchiveCredentialInputRequired, type ArchiveCredentials } from "./archive-linked-credentials";
import { ArchiveCredentialKeyConflict } from "./archive-json-strings";
import { isRecycled } from "./business-recycle";
import { importBusinessBundleFile, writeBusinessBundleDirectory, writeBusinessBundleFile, type BusinessBundleManifest, type BusinessBundleTarget, type BundleContext } from "./business-bundle";
import { publishArchiveDownload, stageArchiveCredentials } from "./archive-transfer";
import { missingArchiveBindings } from "./archive-workflow";
import { writeArchiveStream } from "./business-archive-files";
import { ArchiveDefinitionError } from "./archive-review";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
type Options = BundleContext & { validateGraph?: (graph: unknown) => string | undefined };
const mediaType = "application/zip";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (status: number, code: string, message: string) => json({ code, message }, status);

async function exportSummary(directory: string, manifest: BusinessBundleManifest) {
  const counts = { systems: manifest.systems.length, units: 0, records: 0, files: manifest.blobs.length, omitted: 0 };
  for (const entry of manifest.systems) {
    const doc = await Bun.file(join(directory, entry.path)).json() as {
      units?: unknown[]; records?: unknown[];
      externalResources?: Array<{ status: string }>;
    };
    counts.units += doc.units?.length ?? 0;
    counts.records += doc.records?.length ?? 0;
    for (const resource of doc.externalResources ?? []) if (resource.status === "omitted") counts.omitted++;
  }
  return counts;
}

function targets(value: unknown): BusinessBundleTarget[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const result: BusinessBundleTarget[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id.trim()) return undefined;
    if (row.kind !== undefined && row.kind !== "business_system" && row.kind !== "registry_line") return undefined;
    result.push({ id: row.id, kind: row.kind as BusinessBundleTarget["kind"] });
  }
  return result;
}

export async function exportBusinessBundleResponse(request: Request, options: Options): Promise<Response> {
  let temp: string | undefined;
  try {
    const body = request.body ? await request.json() as Record<string, unknown> : {};
    const selected = targets(body.targets);
    if (!selected) return failure(400, "BUNDLE_TARGETS_INVALID", "导出目标必须是非空生产单元列表");
    temp = mkdtempSync(join(tmpdir(), "mao-bundle-http-export-"));
    const directory = join(temp, "bundle");
    const file = join(temp, "business.zip");
    const manifest = await writeBusinessBundleDirectory(options, selected, directory, { mode: "composition", signal: request.signal });
    await writeBusinessBundleFile(file, directory, manifest);
    const summary = request.headers.get("accept")?.includes("application/json") ? await exportSummary(directory, manifest) : undefined;
    const download = await publishArchiveDownload(request, options.root, "zip", file, options.store.clock);
    if (!summary || !download.ok) return download;
    return Response.json({ ...await download.json(), summary }, { status: download.status, headers: download.headers });
  } catch {
    return failure(400, "BUNDLE_EXPORT_FAILED", "业务 bundle 导出失败");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function importBusinessBundleResponse(request: Request, options: Options): Promise<Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== mediaType) return failure(415, "BUNDLE_CONTENT_TYPE", "上传文件必须采用 ZIP 业务 bundle 格式");
  if (!request.body) return failure(400, "BUNDLE_IMPORT_FAILED", "业务 bundle 校验或安装失败");
  const temp = mkdtempSync(join(tmpdir(), "mao-bundle-http-import-"));
  try {
    const file = join(temp, "business.zip");
    await writeArchiveStream(file, request.body);
    return await installBusinessBundleResponse(file, options);
  } catch {
    return failure(400, "BUNDLE_IMPORT_FAILED", "业务 bundle 校验或安装失败");
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function installBusinessBundleResponse(file: string, options: Options, installationId = options.store.uuid(), credentials?: ArchiveCredentials): Promise<Response> {
  try {
    const previous = installationId ? (await options.store.listBusinessSystems(true)).filter((system) => system.metadata.bundleInstallationId === installationId) : [];
    for (const system of previous) {
      if (system.status === "archived" && await isRecycled(options.store.db, system.id)) {
        return failure(409, "BUNDLE_MEMBER_RECYCLED", "请先从回收站恢复该业务包的生产单元");
      }
    }
    const imported = previous.length ? {
      installationId,
      systems: previous.map(({ id, name, metadata }) => ({ id, name, kind: metadata.bundleMemberKind, sourceId: metadata.bundleSourceId })),
    } : await importBusinessBundleFile(options, file, options.validateGraph, installationId, credentials);
    const members = await Promise.all(imported.systems.map(async ({ id, name, sourceId, kind }) => ({
      id, name, sourceId, sourceKind: kind, state: "needs_acceptance", missing: await missingArchiveBindings(options.store, id),
    })));
    return json({
      installationId: imported.installationId,
      state: "needs_acceptance",
      acceptance: "needs_acceptance",
      rollbackAvailable: true,
      members,
    }, 201);
  } catch (error) {
    if (credentials && error instanceof ArchiveCredentialKeyConflict) throw error;
    if (error instanceof ArchiveCredentialInputRequired) return stageArchiveCredentials(options.root, file, "zip", installationId, error.credentials, options.secret, options.store.clock);
    if (error instanceof ArchiveDefinitionError) return failure(409, "ARCHIVE_DEFINITION_INCOMPLETE",
      `此 ZIP 缺少运行定义（${error.resource}），请从原工厂重新导出生产单元`);
    return failure(400, "BUNDLE_IMPORT_FAILED", "业务 bundle 校验或安装失败");
  }
}
