import { ArchiveCredentialInputRequired, type ArchiveCredentials } from "./archive-linked-credentials";
import { ArchiveCredentialKeyConflict } from "./archive-json-strings";
import { isRecycled } from "./business-recycle";
import { bundleInstallation, commitBundleAcceptance, rollbackBundleInstallation, type AcceptanceCommit } from "./business-bundle-installation";
import { acceptBusinessPackageRequest } from "./business-package-http";
import type { BusinessSystem } from "./models";
import { requiredPackageCredential } from "./package-credentials";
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
    const { state } = await bundleInstallation(options.store, installationId, previous.length ? previous : undefined);
    const members = await Promise.all(imported.systems.map(async ({ id, name, sourceId, kind }) => ({
      id, name, sourceId, sourceKind: kind, state, missing: await missingArchiveBindings(options.store, id),
    })));
    return json({
      installationId: imported.installationId,
      state,
      acceptance: state,
      rollbackAvailable: state === "needs_acceptance",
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

type BundleOptions = Parameters<typeof acceptBusinessPackageRequest>[2] & { stop: (id: string) => Promise<void> };

export async function handleBundleInstallation(request: Request, installationId: string, action: string | undefined,
  systems: BusinessSystem[], options: BundleOptions): Promise<Response> {
  const { store } = options;
  const installation = await bundleInstallation(store, installationId, systems).catch(() => undefined);
  if (!installation) return failure(409, "BUNDLE_MEMBERS_CHANGED", "业务包成员不完整，请核对导入记录");
  const describe = (state: string, details?: Record<string, unknown>[]) => ({
    installationId, state, rollbackAvailable: state === "needs_acceptance",
    members: systems.map((system, index) => ({
      id: system.id, name: system.name, sourceKind: system.metadata.bundleMemberKind, state, ...details?.[index],
    })),
  });
  if (!action) {
    if (installation.state !== "needs_acceptance") return json(describe(installation.state));
    const details = await Promise.all(systems.map(async system => {
      const projects = await store.listProjects(system.id);
      const requests = (await Promise.all(projects.map(project => store.listSecretRequests(project.id)))).flat();
      const missing = requests.filter(item => requiredPackageCredential(item) && item.status !== "available").map(item => item.name);
      missing.push(...await missingArchiveBindings(store, system.id));
      const units = await store.listBusinessUnits(system.id);
      if (units.some(unit => unit.kind === "operator" && !unit.harnessRuntime)) missing.push("Operator Harness");
      if (system.metadata.portable_registry_binding) missing.push("买方 Registry");
      const run = await store.findPackageAcceptanceRun(system.id);
      return { missing: [...new Set(missing)], ...(run && { runStatus: run.status, acceptanceRunId: run.id }) };
    }));
    return json(describe(installation.state, details));
  }
  if (action === "rollback") {
    try {
      await rollbackBundleInstallation(store, installation, options.stop);
      return json(describe("rolled_back"));
    } catch (error) {
      if (error instanceof Error && error.message === "business bundle accepted") return failure(409, "BUNDLE_ALREADY_ACCEPTED", "业务包已验收，无法回退导入");
      return failure(409, "BUNDLE_ROLLBACK_FAILED", "未能确认全部验收任务已停止，请重试回退");
    }
  }
  if (installation.state === "rolled_back") return failure(409, "BUNDLE_ROLLED_BACK", "该业务包已回退");
  if (installation.state === "accepted") return json(describe("accepted"));
  const payload = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || (payload.run_key !== undefined && (typeof payload.run_key !== "string" || !/^[a-z0-9][a-z0-9._-]{0,86}$/.test(payload.run_key)))
    || (payload.members !== undefined && (!payload.members || typeof payload.members !== "object" || Array.isArray(payload.members)))) {
    return failure(400, "BUNDLE_BINDINGS_INVALID", "请检查整包绑定及运行键");
  }
  const inputs = (payload.members ?? {}) as Record<string, unknown>;
  if (Object.entries(inputs).some(([key, value]) => !installation.ids.includes(key) || !value || typeof value !== "object" || Array.isArray(value))) {
    return failure(400, "BUNDLE_BINDINGS_INVALID", "请检查业务包成员的验收配置");
  }
  const commits = new Map<string, AcceptanceCommit>();
  const details = [];
  let ready = true;
  for (const system of systems) {
    const bindings = inputs[system.id] as Record<string, unknown> | undefined;
    const body = JSON.stringify({ ...bindings, ...(payload.run_key ? { run_key: `${payload.run_key}-${system.id.slice(0, 8)}` } : {}) });
    const result = await acceptBusinessPackageRequest(system.id, new Request(request.url, { method: "POST", body }), {
      ...options, bundle: { installationId, commits },
    });
    const entry = await result.json() as Record<string, unknown>;
    if (!result.ok) return json({ ...entry, memberId: system.id, message: `${system.name}：${entry.message}` }, result.status);
    if (!commits.has(system.id) && entry.state !== "accepted") ready = false;
    details.push({ runStatus: entry.runStatus, acceptanceRunId: entry.runId ?? entry.acceptanceRunId });
  }
  if (!ready) {
    const current = await bundleInstallation(store, installationId);
    if (current.state !== "needs_acceptance") return json(describe(current.state));
    return json({ ...describe("needs_acceptance", details), message: "仍有生产单元未完成验收" }, 202);
  }
  try {
    await commitBundleAcceptance(store, installation, commits);
    return json(describe("accepted", details));
  } catch (error) {
    if (error instanceof Error && error.message === "business bundle rolled back") return failure(409, "BUNDLE_ROLLED_BACK", "该业务包已回退");
    return failure(409, "PACKAGE_ACCEPTANCE_CHANGED", "验收期间绑定或资源已变更，请重试");
  }
}
