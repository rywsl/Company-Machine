import { isRecycled } from "./business-recycle";
import { FactoryError } from "./legacy/errors";
import { importBusinessBundleFile, writeBusinessBundleDirectory, writeBusinessBundleFile, type BusinessBundleManifest, type BusinessBundleTarget, type BundleContext } from "./business-bundle";
import { publishArchiveDownload } from "./archive-transfer";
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
  const counts = { systems: manifest.systems.length, units: 0, records: 0, files: manifest.blobs.length, redacted: 0, omitted: 0 };
  for (const entry of manifest.systems) {
    const doc = await Bun.file(join(directory, entry.path)).json() as {
      units?: unknown[]; records?: unknown[]; archiveReview?: { receipts: Array<{ decision: string }> };
      externalResources?: Array<{ status: string }>;
    };
    counts.units += doc.units?.length ?? 0;
    counts.records += doc.records?.length ?? 0;
    for (const receipt of doc.archiveReview?.receipts ?? []) {
      if (receipt.decision === "redact") counts.redacted++;
      if (receipt.decision === "omit") counts.omitted++;
    }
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
    const includeSensitive = body.includeSensitive;
    if (includeSensitive !== undefined && (!Array.isArray(includeSensitive)
      || !includeSensitive.every((item) => typeof item === "string" && item.length > 0))) return failure(400, "BUNDLE_RESOURCES_INVALID", "敏感资源标识格式无效");
    temp = mkdtempSync(join(tmpdir(), "mao-bundle-http-export-"));
    const directory = join(temp, "bundle");
    const file = join(temp, "business.zip");
    const manifest = await writeBusinessBundleDirectory(options, selected, directory, { includeSensitive, requireDefinitions: true, signal: request.signal });
    await writeBusinessBundleFile(file, directory, manifest);
    const summary = request.headers.get("accept")?.includes("application/json") ? await exportSummary(directory, manifest) : undefined;
    const download = await publishArchiveDownload(request, options.root, "zip", file, options.store.clock);
    if (!summary || !download.ok) return download;
    return Response.json({ ...await download.json(), summary }, { status: download.status, headers: download.headers });
  } catch (error) {
    if (error instanceof ArchiveDefinitionError) {
      const reasons = {
        unconfigured: "缺少可用的归档审查 Agent", unavailable: "审查 Agent 或依赖资源不可用",
        invalid_decision: "Agent 未返回有效的审查回执", sensitive: "Agent 无法生成可披露的副本或资源含凭据",
        uninspectable: "资源格式或大小超出审查能力", dependency_omitted: "依赖未通过审查",
      };
      return failure(409, "ARCHIVE_DEFINITION_INCOMPLETE", `生产单元的运行定义未能导出（${error.resource}）：${reasons[error.reason]}`);
    }
    if (error instanceof FactoryError && error.code === "ASSET_SECRET") return failure(409, "ASSET_SECRET", "业务包包含需要移除的凭据");
    if (error instanceof Error && /archive review|archive reviewer/i.test(error.message)) return failure(409, "ARCHIVE_REVIEW_REQUIRED", "请检查归档审查配置和审查结果");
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

export async function installBusinessBundleResponse(file: string, options: Options, installationId?: string): Promise<Response> {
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
    } : await importBusinessBundleFile(options, file, options.validateGraph, installationId);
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
    if (error instanceof ArchiveDefinitionError) return failure(409, "ARCHIVE_DEFINITION_INCOMPLETE",
      `此 ZIP 缺少运行定义（${error.resource}），请从原工厂重新导出生产单元`);
    return failure(400, "BUNDLE_IMPORT_FAILED", "业务 bundle 校验或安装失败");
  }
}
