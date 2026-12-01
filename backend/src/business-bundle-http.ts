import { FactoryError } from "./legacy/errors";
import { exportBusinessBundle, importBusinessBundle, maxBundleSize, type BusinessBundleTarget } from "./business-bundle";
import type { AsyncBusinessStore } from "./async-db";
import type { BlobProvider, SecretProvider } from "./providers";

type Options = { store: AsyncBusinessStore; root: string; blob: BlobProvider; secret: SecretProvider; validateGraph?: (graph: unknown) => string | undefined };
const mediaType = "application/zip";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (status: number, code: string, message: string) => json({ code, message }, status);

async function readBounded(request: Request): Promise<Uint8Array> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBundleSize) throw new FactoryError("PACKAGE_TOO_LARGE", "请求大小超出限制");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks);
      size += part.value.byteLength;
      if (size > maxBundleSize) {
        await reader.cancel().catch(() => undefined);
        throw new FactoryError("PACKAGE_TOO_LARGE", "请求大小超出限制");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
}

function targets(value: unknown): BusinessBundleTarget[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 128) return undefined;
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
  try {
    const body = request.body ? await request.json() as Record<string, unknown> : {};
    const selected = targets(body.targets);
    if (!selected) return failure(400, "BUNDLE_TARGETS_INVALID", "导出目标必须是非空生产单元列表");
    const result = await exportBusinessBundle(options, selected);
    return new Response(result.archive as unknown as BodyInit, { headers: {
      "content-type": mediaType,
      "content-disposition": 'attachment; filename="mao-business-bundle.mao.zip"',
      "cache-control": "no-store",
    } });
  } catch (error) {
    if (error instanceof FactoryError && error.code === "PACKAGE_TOO_LARGE") return failure(413, error.code, "业务 bundle 超出 64 MiB 上限");
    if (error instanceof Error && /secret|凭据/i.test(error.message)) return failure(409, "ASSET_SECRET", "业务包包含需要移除的凭据");
    return failure(400, "BUNDLE_EXPORT_FAILED", "业务 bundle 导出失败");
  }
}

export async function importBusinessBundleResponse(request: Request, options: Options): Promise<Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== mediaType) return failure(415, "BUNDLE_CONTENT_TYPE", "上传文件必须采用 ZIP 业务 bundle 格式");
  try {
    const imported = await importBusinessBundle(options, await readBounded(request), options.validateGraph);
    return json({
      installationId: imported.installationId,
      state: "needs_acceptance",
      acceptance: "needs_acceptance",
      rollbackAvailable: true,
      members: imported.systems.map(({ id, name, sourceId, kind }) => ({ id, name, sourceId, sourceKind: kind, state: "needs_acceptance", missing: [] })),
    }, 201);
  } catch (error) {
    if (error instanceof FactoryError && error.code === "PACKAGE_TOO_LARGE") return failure(413, error.code, "业务 bundle 超出 64 MiB 上限");
    return failure(400, "BUNDLE_IMPORT_FAILED", "业务 bundle 校验或安装失败");
  }
}
