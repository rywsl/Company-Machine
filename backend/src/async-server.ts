import { AsyncBusinessStore, openAsyncBusinessStore } from "./async-db";
import { createAsyncStorageProviders, closeAsyncStorage, type AsyncStorageFactoryOptions } from "./storage-factory";
import type { AsyncStorageProviders } from "./storage-factory";
import type { Artifact, BusinessConversion } from "./models";

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const response = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers });
const textBody = async (request: Request): Promise<Record<string, unknown>> => {
  const value: unknown = await request.json().catch(() => ({}));
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

/** Promise-only production business control-plane boundary. */
export interface AsyncBusinessApp {
  readonly storage: AsyncStorageProviders;
  readonly store: Promise<AsyncBusinessStore>;
  fetch(request: Request): Promise<Response>;
  shutdown(): Promise<void>;
}

export interface AsyncDispatchers {
  /** External workers own official Harness execution. The async control plane only persists and dispatches durable IDs. */
  foreman?: (inboxId: string, store: AsyncBusinessStore) => Promise<void> | void;
  operator?: (runId: string, store: AsyncBusinessStore) => Promise<void> | void;
}

export type AsyncBusinessAppOptions = AsyncStorageFactoryOptions & { dispatchers?: AsyncDispatchers };

export interface AsyncServer {
  readonly app: AsyncBusinessApp;
  readonly server: ReturnType<typeof Bun.serve>;
  shutdown(): Promise<void>;
}

export function createAsyncApp(options: AsyncBusinessAppOptions = {}): AsyncBusinessApp {
  const storage = createAsyncStorageProviders(options);
  const storePromise = openAsyncBusinessStore(storage);

  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // Keep the async control plane reachable from clients that already use the
    // main API prefix while the legacy synchronous station routes are retired.
    if (url.pathname.startsWith("/api/v1/")) url.pathname = `/api/async/${url.pathname.slice("/api/v1/".length)}`;
    const method = request.method.toUpperCase();
    try {
      const business = await storePromise;
      const body = async () => textBody(request);
      const id = (value: string) => decodeURIComponent(value);
      const listLimit = (value: string | null, fallback = 50) => {
        const parsed = Number(value ?? fallback);
        return Number.isFinite(parsed) ? Math.max(1, Math.min(200, Math.trunc(parsed))) : fallback;
      };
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
        if (options.dispatchers?.foreman) void Promise.resolve(options.dispatchers.foreman(queued.envelope.id, business)).catch(async (error) => {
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
        const run = await business.createBusinessRun({ businessSystemId: id(systemRuns[1]), trigger: typeof input.trigger === "string" ? input.trigger : "manual", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} });
        if (options.dispatchers?.operator) void Promise.resolve(options.dispatchers.operator(run.id, business)).catch(async (error) => {
          await business.appendEvent("operator.dispatch.failed", { runId: run.id, reason: error instanceof Error ? error.message : String(error) });
        });
        return response(run, 202);
      }
      const runMatch = url.pathname.match(/^\/api\/async\/runs\/([^/]+)$/);
      if (runMatch && method === "GET") {
        const run = await business.getBusinessRun(id(runMatch[1]));
        return run ? response({ ...run, units: await business.listUnitRuns(run.id) }) : response({ error: "run was not found" }, 404);
      }
      if (url.pathname === "/api/async/events" && method === "GET") return response({ items: await business.eventsAfter(Number(url.searchParams.get("after") ?? 0), Number(url.searchParams.get("limit") ?? 100)) });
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

  return { storage, store: storePromise, fetch, shutdown: async () => { await storePromise.then((value) => value.close()); await closeAsyncStorage(storage); } };
}

/** Starts the Promise-only control plane without constructing the sync server. */
export async function startAsyncServer(options: AsyncBusinessAppOptions & { port?: number; hostname?: string } = {}): Promise<AsyncServer> {
  const app = createAsyncApp(options);
  await app.store;
  const server = Bun.serve({
    port: options.port ?? Number(process.env.PORT ?? 8787),
    hostname: options.hostname ?? process.env.HOST ?? "127.0.0.1",
    fetch: app.fetch,
  });
  return { app, server, shutdown: async () => { server.stop(); await app.shutdown(); } };
}
