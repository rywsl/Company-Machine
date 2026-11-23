import { join, resolve } from "node:path";
import { AsyncBusinessStore, openAsyncBusinessStore } from "./async-db";
import { createAsyncStorageProviders, closeAsyncStorage, type AsyncStorageFactoryOptions } from "./storage-factory";
import type { AsyncStorageProviders } from "./storage-factory";
import type { Artifact, BusinessConversion } from "./models";
import { officialHarnesses, resolveHarnessExecutable } from "./harness";
import { AsyncIngressService } from "./ingress";
import { AsyncDeliveryWebhookManager } from "./delivery-webhooks";
import { createPlatformBackup, restorePlatformBackup, verifyPlatformBackup } from "./platform-backup";
import { createAsyncDispatchers, createAsyncLegacyRuntime, type AsyncLegacyRuntime } from "./async-coordinators";
import type { AcpSpawn } from "./acp";
import type { OfficialSpawn } from "./harness";
import type { RunPlan } from "./legacy/runplan";

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const response = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers });
const platformBackupName = (value: unknown): string | undefined => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) ? value : undefined;
const textBody = async (request: Request): Promise<Record<string, unknown>> => {
  const value: unknown = await request.json().catch(() => ({}));
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

/** Promise-only production business control-plane boundary. */
export interface AsyncBusinessApp {
  readonly storage: AsyncStorageProviders;
  readonly store: Promise<AsyncBusinessStore>;
  readonly legacy: Promise<AsyncLegacyRuntime>;
  fetch(request: Request): Promise<Response>;
  shutdown(): Promise<void>;
}

export interface AsyncDispatchers {
  /** External workers own official Harness execution. The async control plane only persists and dispatches durable IDs. */
  foreman?: (inboxId: string, store: AsyncBusinessStore) => Promise<void> | void;
  operator?: (runId: string, store: AsyncBusinessStore) => Promise<void> | void;
  close?: () => Promise<void> | void;
}

export type AsyncBusinessAppOptions = AsyncStorageFactoryOptions & {
  dispatchers?: AsyncDispatchers;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  legacyPlanResolver?: (id: string) => Promise<RunPlan>;
};

export interface AsyncServer {
  readonly app: AsyncBusinessApp;
  readonly server: ReturnType<typeof Bun.serve>;
  shutdown(): Promise<void>;
}

export function createAsyncApp(options: AsyncBusinessAppOptions = {}): AsyncBusinessApp {
  const storage = createAsyncStorageProviders(options);
  const platformBackupRoot = resolve(options.env?.MAO_PLATFORM_BACKUP_ROOT ?? process.env.MAO_PLATFORM_BACKUP_ROOT ?? join(options.root ?? options.env?.FACTORY_ROOT ?? process.env.FACTORY_ROOT ?? ".factory", "platform-backups"));
  const storePromise = openAsyncBusinessStore(storage);
  // The legacy repositories share the same provider pool as the business
  // store.  Initialize them after the business schema has completed so that
  // startup never races two independent schema writers on one connection
  // pool.  This also makes a failed business migration fail the whole async
  // application before any legacy repository can be exposed.
  const legacyPromise = storePromise.then(() => createAsyncLegacyRuntime({
    state: storage.state,
    blob: storage.blob,
    root: resolve(options.root ?? options.env?.FACTORY_ROOT ?? process.env.FACTORY_ROOT ?? ".factory"),
    planResolver: options.legacyPlanResolver,
  }));
  const deliveryPromise = storePromise.then((store) => new AsyncDeliveryWebhookManager(store, storage.secret));
  const dispatchersPromise = storePromise.then((store) => options.dispatchers ?? createAsyncDispatchers({
    store, cwd: options.cwd, spawn: options.spawn, acpSpawn: options.acpSpawn,
    ensureRuntime: options.ensureRuntime, readSecret: options.readSecret,
  }));

  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // Keep the async control plane reachable from clients that already use the
    // main API prefix while the legacy synchronous station routes are retired.
    if (url.pathname.startsWith("/api/v1/")) url.pathname = `/api/async/${url.pathname.slice("/api/v1/".length)}`;
    const method = request.method.toUpperCase();
    try {
      const business = await storePromise;
      const legacy = await legacyPromise;
      const dispatchers = await dispatchersPromise;
      const deliveries = await deliveryPromise;
      const ingress = new AsyncIngressService(business, storage.secret, storage.blob, dispatchers.operator);
      const body = async () => textBody(request);
      const id = (value: string) => decodeURIComponent(value);
      const legacyRun = url.pathname.match(/^\/api\/async\/legacy\/runs\/([^/]+)\/dispatch$/);
      if (legacyRun && method === "POST") {
        const submitted = await legacy.dispatchRun(id(legacyRun[1]));
        return response({ run_id: id(legacyRun[1]), submitted_job_ids: submitted });
      }
      const platformContext = { store: business, blob: storage.blob, readSecret: (ref: string) => storage.secret.get(ref), stateProvider: storage.config.state, blobProvider: storage.config.blob };
      if (url.pathname === "/api/async/platform-backups" && method === "POST") {
        const input = await body();
        const name = platformBackupName(input.name);
        if (!name) return response({ error: "name must be a safe platform backup name" }, 400);
        const report = await createPlatformBackup(join(platformBackupRoot, name), platformContext);
        return response(report, 201);
      }
      const platformBackup = url.pathname.match(/^\/api\/async\/platform-backups\/([^/]+)(?:\/(restore))?$/);
      if (platformBackup && !platformBackupName(platformBackup[1])) return response({ error: "platform backup name is invalid" }, 400);
      if (platformBackup && method === "GET" && !platformBackup[2]) {
        return response(await verifyPlatformBackup(join(platformBackupRoot, platformBackup[1])));
      }
      if (platformBackup && method === "POST" && platformBackup[2] === "restore") {
        return response(await restorePlatformBackup(join(platformBackupRoot, platformBackup[1]), platformContext));
      }
      const listLimit = (value: string | null, fallback = 50) => {
        const parsed = Number(value ?? fallback);
        return Number.isFinite(parsed) ? Math.max(1, Math.min(200, Math.trunc(parsed))) : fallback;
      };
      const publicIngress = method === "POST" && url.pathname.startsWith("/api/async/in/");
      if (publicIngress) {
        const routeName = decodeURIComponent(url.pathname.slice("/api/async/in/".length));
        if (!routeName || routeName.includes("/")) return response({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404);
        return await ingress.handle(request, routeName);
      }
      const ingressSystem = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/ingress$/);
      if (ingressSystem && method === "GET") return response({ items: await ingress.listRoutes(id(ingressSystem[1])) });
      if (ingressSystem && method === "POST") {
        const input = await body();
        const projectId = typeof input.project_id === "string" ? input.project_id : typeof input.projectId === "string" ? input.projectId : undefined;
        const project = projectId ? await business.getProject(projectId) : undefined;
        if (!project || project.businessSystemId !== id(ingressSystem[1])) return response({ error: "project_id must belong to the business system" }, 400);
        if (typeof input.route !== "string" || typeof input.secret_ref !== "string") return response({ error: "route and secret_ref are required" }, 400);
        try { const safeInteger = (value: unknown, fallback: number) => typeof value === "number" && Number.isSafeInteger(value) ? value : fallback; return response(await ingress.createRoute({ businessSystemId: id(ingressSystem[1]), projectId: project.id, route: input.route, sourceKind: typeof input.source_kind === "string" ? input.source_kind : "external.material", targetLine: typeof input.target_line === "string" ? input.target_line : undefined, authKind: input.auth_kind === "hmac-sha256" ? "hmac-sha256" : "bearer", secretRef: input.secret_ref, authHeader: typeof input.auth_header === "string" ? input.auth_header.toLowerCase() : undefined, bodyLimit: safeInteger(input.body_limit, 5 * 1024 * 1024), rateLimit: safeInteger(input.rate_limit, 60), replayWindowSeconds: safeInteger(input.replay_window_seconds, 300), enabled: input.enabled !== false }), 201); }
        catch (error) { return response({ error: error instanceof Error ? error.message : "ingress route is invalid" }, 400); }
      }
      const ingressRequests = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/ingress\/requests$/);
      if (ingressRequests && method === "GET") return response({ items: await ingress.list(id(ingressRequests[1]), listLimit(url.searchParams.get("limit"))) });
      const ingressRequest = url.pathname.match(/^\/api\/async\/ingress\/([^/]+)(?:\/(retry|cancel))?$/);
      if (ingressRequest && method === "GET" && !ingressRequest[2]) { const item = await ingress.get(id(ingressRequest[1])); return item ? response(item) : response({ error: "ingress request was not found" }, 404); }
      if (ingressRequest && method === "POST" && ingressRequest[2]) { const item = ingressRequest[2] === "retry" ? await ingress.retry(id(ingressRequest[1])) : await ingress.cancel(id(ingressRequest[1])); return item ? response(item) : response({ error: "ingress request was not found" }, 404); }
      const deliveryCollection = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/delivery-webhooks$/);
      if (deliveryCollection && method === "GET") return response({ items: await deliveries.list(id(deliveryCollection[1])) });
      if (deliveryCollection && method === "POST") { const input = await body(); try { const numberOrUndefined = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined; return response(await deliveries.create({ businessSystemId: id(deliveryCollection[1]), projectId: typeof input.project_id === "string" ? input.project_id : undefined, targetUrl: String(input.target_url ?? ""), eventTypes: Array.isArray(input.event_types) ? input.event_types.filter((value): value is string => typeof value === "string") : [], secretRef: String(input.secret_ref ?? ""), authKind: input.auth_kind === "bearer" ? "bearer" : "hmac-sha256", maxAttempts: numberOrUndefined(input.max_attempts), backoffSeconds: numberOrUndefined(input.backoff_seconds), timeoutSeconds: numberOrUndefined(input.timeout_seconds) }), 201); } catch (error) { return response({ code: "DELIVERY_WEBHOOK_INVALID", message: error instanceof Error ? error.message : "invalid delivery webhook" }, 400); } }
      const deliveryWebhook = url.pathname.match(/^\/api\/async\/delivery-webhooks\/([^/]+)$/);
      if (deliveryWebhook && method === "PATCH") return response((await deliveries.update(id(deliveryWebhook[1]), await body())) ?? { error: "delivery webhook was not found" }, 200);
      if (deliveryWebhook && method === "DELETE") return response({ deleted: await deliveries.remove(id(deliveryWebhook[1])) });
      const deliveryPath = url.pathname.match(/^\/api\/async\/deliveries\/([^/]+)(?:\/(retry|cancel))?$/);
      if (deliveryPath && method === "GET" && !deliveryPath[2]) return response((await deliveries.getDelivery(id(deliveryPath[1]))) ?? { error: "delivery was not found" }, 200);
      if (deliveryPath && method === "POST" && deliveryPath[2]) { const item = deliveryPath[2] === "retry" ? await deliveries.retry(id(deliveryPath[1])) : await deliveries.cancel(id(deliveryPath[1])); return item ? response(item, deliveryPath[2] === "retry" ? 202 : 200) : response({ error: "delivery was not found" }, 404); }
      const assetView = (artifact: Artifact, businessSystemId?: string) => ({
        id: artifact.id, business_system_id: businessSystemId, type: artifact.kind, record_type: artifact.recordType,
        ref: artifact.ref, title: artifact.title, description: artifact.description, summary: artifact.summary,
        purpose: artifact.purpose, status: artifact.status, files: artifact.files ?? [], inputs: artifact.inputs ?? [],
        outputs: artifact.outputs ?? [], lineage: artifact.lineage ?? [], sealed: artifact.status === "sealed", expired: false,
        created_at: artifact.createdAt, source: artifact.producer ? { node: artifact.producer.machine ?? artifact.producer.operator } : null,
      });
      const graphFor = async (systemId?: string) => {
        if (!systemId) {
          const systems = await business.listBusinessSystems();
          return { scope: "factory", id: "factory", title: "Factory", nodes: systems.map((item) => ({ id: item.id, type: "workarea", group: "factory", label: item.name, status: item.status })), edges: [] };
        }
        const system = await business.getBusinessSystem(systemId);
        if (!system) return undefined;
        const units = await business.listBusinessUnits(systemId);
        const authored = system.metadata.graph && typeof system.metadata.graph === "object" ? system.metadata.graph as Record<string, unknown> : {};
        const nodes = Array.isArray(authored.nodes) && authored.nodes.length
          ? authored.nodes.filter((node) => node && typeof node === "object").map((node: any) => ({ id: String(node.id), type: node.type === "machine" ? "machine" : "operator", group: systemId, label: String(node.label ?? units.find((unit) => unit.id === node.id)?.name ?? node.id), status: units.find((unit) => unit.id === node.id)?.status }))
          : units.map((unit) => ({ id: unit.id, type: unit.kind, group: systemId, label: unit.name, status: unit.status }));
        const edges = Array.isArray(authored.edges) ? authored.edges.filter((edge) => edge && typeof edge === "object").map((edge: any, index) => ({ id: String(edge.id ?? `${edge.source}-${edge.target}-${index}`), source: String(edge.source), target: String(edge.target), kind: String(edge.kind ?? "material"), status: edge.status })) : [];
        return { scope: "workarea", id: system.id, title: system.name, nodes, edges, metadata: system.metadata };
      };
      const webBootstrap = async () => {
        const systems = await business.listBusinessSystems();
        const [assets, talk, events, signals, profiles] = await Promise.all([
          Promise.all(systems.map((system) => business.listBusinessSystemArtifacts(system.id))).then((groups) => groups.flatMap((items, index) => items.map((item) => assetView(item, systems[index].id)))),
          business.listTalkMessages(80), business.eventsAfter(0, 100), business.listOperatorSignals(), business.listHarnessProfiles(),
        ]);
        const factory = await graphFor();
        return {
          version: "async-bun/1", eventCursor: events.at(-1)?.seq ?? 0, pendingForemanReplies: {}, foremanTurns: [],
          connection: { state: "connected" }, status: { at: business.timestamp(), runs: {} }, graph: { factory }, assets,
          assetTotal: assets.length, assetOlderCursor: null, logs: events.map((event) => ({ id: event.id, kind: event.type, at: event.createdAt, data: event.data })), talk,
          harnesses: officialHarnesses().map((item) => ({ id: item.id, name: item.displayName, kind: "agent-cli", source: "official", roles: ["operator", "foreman"], available: Boolean(Bun.which(resolveHarnessExecutable(item))), host_available: Boolean(Bun.which(resolveHarnessExecutable(item))), capabilities: { acp: item.transportPreference === "acp", resume: item.supportsResume, stream: true } })),
          harness_profiles: profiles, dependencies: { harnesses: [], storage: { mode: storage.config.mode, state: await storage.state.status(), blob: storage.blob.status(), secret: storage.secret.status(), kms: storage.kms.status() } },
          foreman: { configured: profiles.some((profile) => profile.role === "foreman"), setup_required: !profiles.some((profile) => profile.role === "foreman"), runtime: profiles.find((profile) => profile.role === "foreman")?.runtime ?? null, model: profiles.find((profile) => profile.role === "foreman")?.model ?? null, profile: profiles.find((profile) => profile.role === "foreman") ?? null }, secrets: [], constitution: { available: false, status: "unavailable" }, operator_signals: signals,
        };
      };
      if (url.pathname === "/api/web/bootstrap" && method === "GET") return response(await webBootstrap());
      if (url.pathname === "/api/web/graph" && method === "GET") {
        const scope = url.searchParams.get("scope") ?? "factory";
        const graph = await graphFor(scope === "workarea" ? url.searchParams.get("workarea") ?? undefined : undefined);
        return graph ? response(graph) : response({ error: "workarea was not found" }, 404);
      }
      if (url.pathname === "/api/web/talk" && method === "GET") return response(await business.listTalkMessages(listLimit(url.searchParams.get("limit"), 80)));
      if (url.pathname === "/api/web/talk" && method === "POST") {
        const input = await body();
        if (typeof input.text !== "string" || !input.text.trim()) return response({ error: "text is required" }, 400);
        const metadata = input.feedback && typeof input.feedback === "string" ? { feedback: input.feedback, artifact_refs: Array.isArray(input.artifact_refs) ? input.artifact_refs : [], business_system_id: input.business_system_id } : {};
        if (metadata.feedback && typeof metadata.business_system_id === "string") await business.createImprovement({ businessSystemId: metadata.business_system_id, feedback: metadata.feedback, artifactRefs: metadata.artifact_refs });
        const queued = await business.enqueueForemanTalk({ body: input.text.trim(), role: "user", metadata });
        if (dispatchers.foreman) void Promise.resolve(dispatchers.foreman(queued.envelope.id, business)).catch(async (error) => {
          await business.appendEvent("foreman.dispatch.failed", { inboxId: queued.envelope.id, reason: error instanceof Error ? error.message : String(error) });
        });
        return response({ state: "accepted", message: queued.message, foremanTurn: { id: queued.envelope.id, messageId: queued.message.id, status: "queued", cancellable: true, queuedAt: queued.envelope.queuedAt, businessStatus: queued.envelope.businessStatus } }, 202);
      }
      if (url.pathname === "/api/web/logs" && method === "GET") {
        const events = await business.eventsAfter(Number(url.searchParams.get("since") ?? 0), listLimit(url.searchParams.get("limit"), 100));
        return response(events.map((event) => ({ id: event.id, kind: event.type, at: event.createdAt, data: event.data })));
      }
      if (url.pathname === "/api/web/assets/page" && method === "GET") {
        const systems = await business.listBusinessSystems();
        const assets = (await Promise.all(systems.map((system) => business.listBusinessSystemArtifacts(system.id)))).flatMap((items, index) => items.map((item) => assetView(item, systems[index].id)));
        return response({ items: assets.slice(-listLimit(url.searchParams.get("limit"), 100)).reverse(), total: assets.length, olderCursor: null });
      }
      if (url.pathname === "/api/web/secrets" && method === "GET") return response(await business.listSecretRequests(url.searchParams.get("project_id") ?? undefined));
      if (url.pathname === "/api/web/harnesses" && method === "GET") return response(officialHarnesses().map((item) => ({ id: item.id, name: item.displayName, kind: "agent-cli", source: "official", roles: ["operator", "foreman"], available: Boolean(Bun.which(resolveHarnessExecutable(item))), host_available: Boolean(Bun.which(resolveHarnessExecutable(item))), capabilities: { acp: item.transportPreference === "acp", resume: item.supportsResume, stream: true } })));
      if (url.pathname === "/api/web/harnesses/configure" && method === "POST") {
        const input = await body();
        if (typeof input.runtime !== "string" || typeof input.role !== "string" || typeof input.model !== "string" || !input.model.trim()) return response({ error: "runtime, role, and model are required" }, 400);
        if (typeof input.api_key === "string" && input.api_key) return response({ error: "密钥必须通过项目资源请求写入保险箱" }, 400);
        const profile = await business.saveHarnessProfile({ ...input, base_url: typeof input.base_url === "string" ? input.base_url : "", model: input.model.trim(), secret_ref: typeof input.api_key_profile_id === "string" ? input.api_key_profile_id : undefined, api_key_configured: Boolean(input.api_key_profile_id) });
        if (profile.role === "foreman" && dispatchers.foreman) {
          for (const queued of await business.listForemanInbox(200)) {
            if (queued.status === "queued") void Promise.resolve(dispatchers.foreman(queued.id, business)).catch(() => undefined);
          }
        }
        if (profile.role === "operator" && dispatchers.operator) {
          for (const system of await business.listBusinessSystems()) {
            for (const run of await business.listBusinessRuns(system.id)) {
              if (run.status === "queued" || run.status === "running") void Promise.resolve(dispatchers.operator(run.id, business)).catch(() => undefined);
            }
          }
        }
        return response({ profile, foreman: { configured: profile.role === "foreman", setup_required: profile.role !== "foreman" } });
      }
      if (url.pathname === "/api/web/harnesses/verify" && method === "POST") {
        const input = await body();
        const profileId = typeof input.profile_id === "string" ? input.profile_id : "";
        if (!profileId) return response({ error: "profile_id is required" }, 400);
        await business.appendEvent("harness.profile.verification.requested", { id: profileId });
        return response({ profile: (await business.listHarnessProfiles()).find((profile) => profile.id === profileId) ?? null, state: "requested" }, 202);
      }
      if (url.pathname === "/api/async/business-systems" && method === "GET") return response({ items: await business.listBusinessSystems() });
      if (url.pathname === "/api/async/business-systems" && method === "POST") {
        const input = await body();
        if (typeof input.name !== "string" || !input.name.trim()) return response({ error: "name is required" }, 400);
        return response(await business.createBusinessSystem({ name: input.name.trim(), description: typeof input.description === "string" ? input.description : undefined, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const systemMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)$/);
      if (systemMatch && method === "GET") {
        const systemId = id(systemMatch[1]);
        const item = await business.getBusinessSystem(systemId);
        if (!item) return response({ error: "business system was not found" }, 404);
        const [projects, units, artifacts, conversions, runs] = await Promise.all([
          business.listProjects(systemId), business.listBusinessUnits(systemId), business.listBusinessSystemArtifacts(systemId),
          business.listBusinessConversions(systemId), business.listBusinessRuns(systemId),
        ]);
        return response({ ...item, projects, units, artifacts, materials: artifacts.filter((artifact) => artifact.recordType === "material"), conversions, runs });
      }
      if (systemMatch && method === "PATCH") {
        const input = await body();
        const item = await business.updateBusinessSystemMetadata(id(systemMatch[1]), input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : input);
        return item ? response(item) : response({ error: "business system was not found" }, 404);
      }
      const unitsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/units$/);
      if (unitsMatch && method === "GET") return response({ items: await business.listBusinessUnits(id(unitsMatch[1])) });
      if (unitsMatch && method === "POST") {
        const systemId = id(unitsMatch[1]);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        const input = await body();
        if (typeof input.id !== "string" || typeof input.kind !== "string" || !["operator", "machine"].includes(input.kind) || typeof input.name !== "string") return response({ error: "id, kind and name are required" }, 400);
        return response(await business.createBusinessUnit({ id: input.id, businessSystemId: systemId, projectId: typeof input.projectId === "string" ? input.projectId : typeof input.project_id === "string" ? input.project_id : undefined, kind: input.kind as "operator" | "machine", name: input.name, harnessRuntime: typeof input.harnessRuntime === "string" ? input.harnessRuntime : typeof input.harness_runtime === "string" ? input.harness_runtime : undefined, model: typeof input.model === "string" ? input.model : undefined, machineRef: typeof input.machineRef === "string" ? input.machineRef : typeof input.machine_ref === "string" ? input.machine_ref : undefined, status: input.status === "ready" || input.status === "running" || input.status === "blocked" || input.status === "archived" ? input.status : "pending", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const graphMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/graph$/);
      if (graphMatch && method === "GET") {
        const systemId = id(graphMatch[1]);
        const system = await business.getBusinessSystem(systemId);
        if (!system) return response({ error: "business system was not found" }, 404);
        const units = await business.listBusinessUnits(systemId);
        return response(system.metadata.graph ?? { nodes: units.map((unit) => ({ id: unit.id, type: unit.kind, label: unit.name, status: unit.status })), edges: [] });
      }
      if (graphMatch && (method === "POST" || method === "PATCH")) {
        const systemId = id(graphMatch[1]);
        const input = await body();
        const graph = input.graph && typeof input.graph === "object" ? input.graph as Record<string, unknown> : input;
        const item = await business.updateBusinessSystemMetadata(systemId, { graph });
        return item ? response(item) : response({ error: "business system was not found" }, 404);
      }
      if (url.pathname === "/api/async/projects" && method === "GET") return response({ items: await business.listProjects(url.searchParams.get("business_system_id") ?? undefined) });
      if (url.pathname === "/api/async/projects" && method === "POST") {
        const input = await body();
        return response(await business.createProject({ businessSystemId: typeof input.businessSystemId === "string" ? input.businessSystemId : typeof input.business_system_id === "string" ? input.business_system_id : undefined, name: String(input.name ?? "Project"), metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const intake = url.pathname === "/api/async/projects/intake" && method === "POST";
      if (intake) {
        const input = await body();
        if (typeof input.name !== "string" || !input.name.trim()) return response({ error: "name is required" }, 400);
        return response(await business.createIntake({ name: input.name.trim(), businessSystemId: typeof input.businessSystemId === "string" ? input.businessSystemId : typeof input.business_system_id === "string" ? input.business_system_id : undefined, repoUrl: typeof input.repoUrl === "string" ? input.repoUrl : typeof input.repo_url === "string" ? input.repo_url : undefined, localFolder: typeof input.localFolder === "string" ? input.localFolder : typeof input.local_folder === "string" ? input.local_folder : undefined, fileRef: typeof input.fileRef === "string" ? input.fileRef : typeof input.file_ref === "string" ? input.file_ref : undefined }), 201);
      }
      const projectMatch = url.pathname.match(/^\/api\/async\/projects\/([^/]+)$/);
      if (projectMatch && method === "GET") {
        const project = await business.getProject(id(projectMatch[1]));
        return project ? response(project) : response({ error: "project was not found" }, 404);
      }
      const projectArtifacts = url.pathname.match(/^\/api\/async\/projects\/([^/]+)\/artifacts$/);
      if (projectArtifacts && method === "GET") return response({ items: await business.listArtifacts(id(projectArtifacts[1])) });
      if (projectArtifacts && method === "POST") {
        const projectId = id(projectArtifacts[1]);
        if (!await business.getProject(projectId)) return response({ error: "project was not found" }, 404);
        const input = await body();
        if (typeof input.kind !== "string" || typeof input.ref !== "string") return response({ error: "kind and ref are required" }, 400);
        return response(await business.createArtifact({ projectId, sourceId: typeof input.sourceId === "string" ? input.sourceId : undefined, recordType: input.recordType === "artifact" || input.record_type === "artifact" ? "artifact" : "material", kind: input.kind, ref: input.ref, title: typeof input.title === "string" ? input.title : undefined, description: typeof input.description === "string" ? input.description : undefined, summary: typeof input.summary === "string" ? input.summary : undefined, purpose: typeof input.purpose === "string" ? input.purpose : undefined, status: typeof input.status === "string" ? input.status : "produced", producer: input.producer && typeof input.producer === "object" ? input.producer as Artifact["producer"] : undefined, files: Array.isArray(input.files) ? input.files as Artifact["files"] : undefined, inputs: Array.isArray(input.inputs) ? input.inputs.filter((value): value is string => typeof value === "string") : undefined, outputs: Array.isArray(input.outputs) ? input.outputs.filter((value): value is string => typeof value === "string") : undefined, lineage: Array.isArray(input.lineage) ? input.lineage.filter((value): value is string => typeof value === "string") : undefined, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      if (url.pathname === "/api/async/talk" && method === "GET") return response({ items: await business.listTalkMessages(listLimit(url.searchParams.get("limit"))) });
      if (url.pathname === "/api/async/talk" && method === "POST") {
        const input = await body();
        if (typeof input.body !== "string" || !input.body.trim()) return response({ error: "body is required" }, 400);
        const queued = await business.enqueueForemanTalk({ body: input.body.trim(), role: typeof input.role === "string" ? input.role : "user", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} });
        if (dispatchers.foreman) void Promise.resolve(dispatchers.foreman(queued.envelope.id, business)).catch(async (error) => {
          await business.appendEvent("foreman.dispatch.failed", { inboxId: queued.envelope.id, reason: error instanceof Error ? error.message : String(error) });
        });
        return response(queued, 202);
      }
      if (url.pathname === "/api/async/foreman/inbox" && method === "GET") return response({ items: await business.listForemanInbox(listLimit(url.searchParams.get("limit"))) });
      const foremanAction = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/(claim|complete)$/);
      if (foremanAction && method === "POST") {
        const item = foremanAction[2] === "claim"
          ? await business.claimForemanMessage(foremanAction[1])
          : await business.completeForemanMessage(foremanAction[1]);
        return item ? response(item) : response({ error: "Foreman message was not found or is no longer actionable" }, 404);
      }
      const foremanReply = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/reply$/);
      if (foremanReply && method === "POST") {
        const input = await body();
        if (typeof input.body !== "string" || !input.body.trim()) return response({ error: "body is required" }, 400);
        const replied = await business.replyForemanMessage(id(foremanReply[1]), input.body.trim(), input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {});
        return replied ? response(replied) : response({ error: "Foreman message was not found or is no longer actionable" }, 404);
      }
      const foremanCancel = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/cancel$/);
      if (foremanCancel && method === "POST") return response((await business.cancelForemanMessage(id(foremanCancel[1]))) ?? { error: "Foreman message was not found" }, 200);
      const improvementMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/improvements(?:\/([^/]+))?$/);
      if (improvementMatch && method === "GET") return response({ items: await business.listImprovements(id(improvementMatch[1])) });
      if (improvementMatch && method === "POST") {
        const input = await body();
        if (typeof input.feedback !== "string" || !input.feedback.trim()) return response({ error: "feedback is required" }, 400);
        return response(await business.createImprovement({ businessSystemId: id(improvementMatch[1]), projectId: input.project_id, sourceRunId: input.source_run_id, artifactRefs: input.artifact_refs, materialRefs: input.material_refs, feedback: input.feedback }), 201);
      }
      if (improvementMatch && method === "PATCH" && improvementMatch[2]) {
        const updated = await business.updateImprovement(id(improvementMatch[2]), await body());
        return updated ? response(updated) : response({ error: "improvement was not found" }, 404);
      }
      const revisionsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runtime\/(revisions|controls)(?:\/([^/]+))?$/);
      if (revisionsMatch && method === "GET") {
        const systemId = id(revisionsMatch[1]);
        return response({ items: revisionsMatch[2] === "revisions" ? await business.listRevisions(systemId) : await business.listControls(systemId) });
      }
      if (revisionsMatch && method === "POST") {
        const systemId = id(revisionsMatch[1]);
        const input = await body();
        if (revisionsMatch[2] === "revisions") return response(await business.createRevision({ ...input, businessSystemId: systemId }), 201);
        return response(await business.createControl({ ...input, businessSystemId: systemId }), 201);
      }
      const controlApply = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runtime\/controls\/([^/]+)\/apply$/);
      if (controlApply && method === "POST") return response((await business.applyControl(id(controlApply[2]))) ?? { error: "control was not found" }, 200);
      const signalPath = url.pathname.match(/^\/api\/async\/operator\/signals$/);
      if (signalPath && method === "GET") return response({ items: await business.listOperatorSignals(url.searchParams.get("business_system_id") ?? undefined) });
      if (signalPath && method === "POST") {
        const signal = await business.recordOperatorSignalAndWake(await body());
        if (!signal.duplicate && signal.envelope && dispatchers.foreman) void Promise.resolve(dispatchers.foreman(signal.envelope.id, business)).catch(() => undefined);
        return response(signal.signal, signal.duplicate ? 200 : 201);
      }
      const systemArtifacts = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/(artifacts|materials|conversions|runs)$/);
      if (systemArtifacts && method === "GET") {
        const systemId = id(systemArtifacts[1]);
        if (systemArtifacts[2] === "artifacts" || systemArtifacts[2] === "materials") {
          const artifacts = await business.listBusinessSystemArtifacts(systemId);
          return response({ items: systemArtifacts[2] === "materials" ? artifacts.filter((item) => item.recordType === "material") : artifacts });
        }
        if (systemArtifacts[2] === "conversions") return response({ items: await business.listBusinessConversions(systemId) });
        return response({ items: await business.listBusinessRuns(systemId) });
      }
      const systemConversions = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/conversions$/);
      if (systemConversions && method === "POST") {
        const systemId = id(systemConversions[1]);
        const input = await body();
        if (typeof input.kind !== "string" || typeof input.summary !== "string") return response({ error: "kind and summary are required" }, 400);
        return response(await business.createBusinessConversion({ businessSystemId: systemId, kind: input.kind, summary: input.summary, status: input.status === "running" || input.status === "completed" || input.status === "failed" ? input.status : "planned", inputs: Array.isArray(input.inputs) ? input.inputs.filter((value): value is string => typeof value === "string") : [], outputs: Array.isArray(input.outputs) ? input.outputs.filter((value): value is string => typeof value === "string") : [], producer: input.producer && typeof input.producer === "object" ? input.producer as BusinessConversion["producer"] : undefined, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const systemRuns = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs$/);
      if (systemRuns && method === "POST") {
        const input = await body();
        const externalId = typeof (input.externalId ?? input.external_id) === "string" ? String(input.externalId ?? input.external_id).trim() : undefined;
        const idempotencyKey = typeof (input.idempotencyKey ?? input.idempotency_key) === "string" ? String(input.idempotencyKey ?? input.idempotency_key).trim() : undefined;
        if (externalId === "" || idempotencyKey === "") return response({ error: "external_id and idempotency_key must not be empty" }, 400);
        let result: Awaited<ReturnType<AsyncBusinessStore["createBusinessRunResult"]>>;
        try {
          result = await business.createBusinessRunResult({ businessSystemId: id(systemRuns[1]), trigger: typeof input.trigger === "string" ? input.trigger : "manual", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {}, externalId, idempotencyKey });
        } catch (error) {
          if (error instanceof Error && error.message.includes("address different business runs")) return response({ error: error.message }, 409);
          throw error;
        }
        if (!result.duplicate && dispatchers.operator) void Promise.resolve(dispatchers.operator(result.run.id, business)).catch(async (error) => {
          await business.appendEvent("operator.dispatch.failed", { runId: result.run.id, reason: error instanceof Error ? error.message : String(error) });
        });
        return response({ ...result.run, idempotent_replay: result.duplicate }, result.duplicate ? 200 : 202);
      }
      const runMatch = url.pathname.match(/^\/api\/async\/runs\/([^/]+)$/);
      if (runMatch && method === "GET") {
        const run = await business.getBusinessRun(id(runMatch[1]));
        return run ? response({ ...run, units: await business.listUnitRuns(run.id) }) : response({ error: "run was not found" }, 404);
      }
      const runAction = url.pathname.match(/^\/api\/async\/runs\/([^/]+)\/(dispatch|cancel|retry)$/);
      if (runAction && method === "POST") {
        const runId = id(runAction[1]);
        const run = runAction[2] === "dispatch" ? await business.authorizeBusinessRun(runId) : runAction[2] === "cancel" ? await business.cancelBusinessRun(runId) : await business.retryBusinessRun(runId);
        if (!run) return response({ error: "run was not found" }, 404);
        if (runAction[2] === "dispatch" && dispatchers.operator) void Promise.resolve(dispatchers.operator(runId, business));
        return response(run);
      }
      const unitAction = url.pathname.match(/^\/api\/async\/runs\/([^/]+)\/units\/([^/]+)\/complete$/);
      if (unitAction && method === "POST") {
        const input = await body();
        const unit = await business.completeUnitRun(id(unitAction[2]), typeof input.status === "string" ? input.status : "completed", Array.isArray(input.outputs) ? input.outputs.filter((value): value is string => typeof value === "string") : [], typeof input.error === "string" ? input.error : undefined);
        return unit ? response(unit) : response({ error: "unit run was not found" }, 404);
      }
      if (url.pathname === "/api/async/events" && method === "GET" && request.headers.get("accept")?.includes("text/event-stream")) {
        const encoder = new TextEncoder();
        let cursor = Number(request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0);
        const systemFilter = url.searchParams.get("business_system_id");
        const projectFilter = url.searchParams.get("project_id");
        const typeFilter = new Set((url.searchParams.get("event_type") ?? url.searchParams.get("event_types") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
        const visible = (event: { type: string; data: unknown }) => {
          const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
          const system = typeof data.business_system_id === "string" ? data.business_system_id : typeof data.businessSystemId === "string" ? data.businessSystemId : undefined;
          const project = typeof data.project_id === "string" ? data.project_id : typeof data.projectId === "string" ? data.projectId : undefined;
          return (!systemFilter || system === systemFilter) && (!projectFilter || project === projectFilter) && (!typeFilter.size || typeFilter.has(event.type));
        };
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              while (!request.signal.aborted) {
                const events = await business.eventsAfter(cursor, 100);
                for (const event of events.filter(visible)) {
                  cursor = event.seq;
                  controller.enqueue(encoder.encode(`id: ${event.seq}\nevent: mao.event\ndata: ${JSON.stringify({ ...(event.data && typeof event.data === "object" ? event.data : { value: event.data }), type: event.type })}\n\n`));
                }
                await new Promise((resolve) => setTimeout(resolve, 250));
              }
            } catch (error) { controller.error(error); }
            finally { try { controller.close(); } catch { /* client already disconnected */ } }
          },
          cancel() {},
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" } });
      }
      if (url.pathname === "/api/async/events" && method === "GET") {
        const events = await business.eventsAfter(Number(request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0), Number(url.searchParams.get("limit") ?? 100));
        const systemFilter = url.searchParams.get("business_system_id"); const projectFilter = url.searchParams.get("project_id"); const typeFilter = new Set((url.searchParams.get("event_type") ?? url.searchParams.get("event_types") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
        return response({ items: events.filter((event) => { const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {}; const system = typeof data.business_system_id === "string" ? data.business_system_id : typeof data.businessSystemId === "string" ? data.businessSystemId : undefined; const project = typeof data.project_id === "string" ? data.project_id : typeof data.projectId === "string" ? data.projectId : undefined; return (!systemFilter || system === systemFilter) && (!projectFilter || project === projectFilter) && (!typeFilter.size || typeFilter.has(event.type)); }) });
      }
      if (url.pathname === "/api/async/artifacts" && method === "GET") {
        const projectId = url.searchParams.get("project_id");
        return projectId ? response({ items: await business.listArtifacts(projectId) }) : response({ error: "project_id is required" }, 400);
      }
      if (url.pathname === "/api/async/runs" && method === "GET") {
        const systemId = url.searchParams.get("business_system_id");
        return systemId ? response({ items: await business.listBusinessRuns(systemId) }) : response({ error: "business_system_id is required" }, 400);
      }
      if (url.pathname === "/api/async/secrets" && method === "GET") return response({ items: await business.listSecretRequests(url.searchParams.get("project_id") ?? undefined) });
      if (url.pathname === "/api/async/secrets/requests" && method === "POST") {
        const input = await body();
        if (typeof input.projectId !== "string" && typeof input.project_id !== "string" || typeof input.name !== "string") return response({ error: "project_id and name are required" }, 400);
        return response(await business.createSecretRequest({ projectId: typeof input.projectId === "string" ? input.projectId : input.project_id as string, name: input.name, vaultRef: typeof input.vaultRef === "string" ? input.vaultRef : `vault://secret/${business.uuid()}`, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : { purpose: input.purpose, scope: input.scope } }), 201);
      }
      const secretReady = url.pathname.match(/^\/api\/async\/secrets\/requests\/([^/]+)\/ready$/);
      if (secretReady && method === "POST") {
        const ready = await business.markSecretAvailable(id(secretReady[1]));
        return ready ? response(ready) : response({ error: "secret request was not found or is no longer requested" }, 404);
      }
      return response({ error: "route not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return response({ error: message.slice(0, 240) }, 500);
    }
  };

  return { storage, store: storePromise, legacy: legacyPromise, fetch, shutdown: async () => { await dispatchersPromise.then((value) => value.close?.()); await deliveryPromise.then((value) => value.close()); await legacyPromise.then((value) => value.close()); await storePromise.then((value) => value.close()); await closeAsyncStorage(storage); } };
}

/** Starts the Promise-only control plane without constructing the sync server. */
export async function startAsyncServer(options: AsyncBusinessAppOptions & { port?: number; hostname?: string } = {}): Promise<AsyncServer> {
  const app = createAsyncApp(options);
  await app.store;
  await app.legacy;
  const server = Bun.serve({
    port: options.port ?? Number(process.env.PORT ?? 8787),
    hostname: options.hostname ?? process.env.HOST ?? "127.0.0.1",
    fetch: app.fetch,
  });
  return { app, server, shutdown: async () => { server.stop(); await app.shutdown(); } };
}
