import { AsyncBusinessStore, openAsyncBusinessStore } from "./async-db";
import { createAsyncStorageProviders, closeAsyncStorage, type AsyncStorageFactoryOptions } from "./storage-factory";
import type { AsyncStorageProviders } from "./storage-factory";

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const response = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers });
const textBody = async (request: Request): Promise<Record<string, unknown>> => {
  const value: unknown = await request.json().catch(() => ({}));
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

/** Minimal Promise-only business control-plane boundary. */
export interface AsyncBusinessApp {
  readonly storage: AsyncStorageProviders;
  readonly store: Promise<AsyncBusinessStore>;
  fetch(request: Request): Promise<Response>;
  shutdown(): Promise<void>;
}

export interface AsyncServer {
  readonly app: AsyncBusinessApp;
  readonly server: ReturnType<typeof Bun.serve>;
  shutdown(): Promise<void>;
}

export function createAsyncApp(options: AsyncStorageFactoryOptions = {}): AsyncBusinessApp {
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
      if (url.pathname === "/api/async/business-systems" && method === "GET") return response({ items: await business.listBusinessSystems() });
      if (url.pathname === "/api/async/business-systems" && method === "POST") return response(await business.createBusinessSystem(await textBody(request) as unknown as { name: string }), 201);
      const systemMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)$/);
      if (systemMatch && method === "GET") {
        const item = await business.getBusinessSystem(systemMatch[1]);
        return item ? response(item) : response({ error: "business system was not found" }, 404);
      }
      if (url.pathname === "/api/async/projects" && method === "GET") return response({ items: await business.listProjects(url.searchParams.get("business_system_id") ?? undefined) });
      if (url.pathname === "/api/async/projects" && method === "POST") {
        const body = await textBody(request);
        return response(await business.createProject({ businessSystemId: typeof body.businessSystemId === "string" ? body.businessSystemId : typeof body.business_system_id === "string" ? body.business_system_id : undefined, name: String(body.name ?? "Project"), metadata: body.metadata && typeof body.metadata === "object" ? body.metadata as Record<string, unknown> : {} }), 201);
      }
      if (url.pathname === "/api/async/talk" && method === "GET") return response({ items: await business.listTalkMessages(Number(url.searchParams.get("limit") ?? 50)) });
      if (url.pathname === "/api/async/talk" && method === "POST") return response(await business.enqueueForemanTalk(await textBody(request) as unknown as { body: string; role?: string; metadata?: Record<string, unknown> }), 202);
      if (url.pathname === "/api/async/foreman/inbox" && method === "GET") return response({ items: await business.listForemanInbox(Number(url.searchParams.get("limit") ?? 50)) });
      const foremanAction = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/(claim|complete)$/);
      if (foremanAction && method === "POST") {
        const item = foremanAction[2] === "claim"
          ? await business.claimForemanMessage(foremanAction[1])
          : await business.completeForemanMessage(foremanAction[1]);
        return item ? response(item) : response({ error: "Foreman message was not found or is no longer actionable" }, 404);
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
      return response({ error: "route not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return response({ error: message.slice(0, 240) }, 500);
    }
  };

  return { storage, store: storePromise, fetch, shutdown: async () => { await storePromise.then((value) => value.close()); await closeAsyncStorage(storage); } };
}

/** Starts the Promise-only control plane without constructing the sync server. */
export async function startAsyncServer(options: AsyncStorageFactoryOptions & { port?: number; hostname?: string } = {}): Promise<AsyncServer> {
  const app = createAsyncApp(options);
  await app.store;
  const server = Bun.serve({
    port: options.port ?? Number(process.env.PORT ?? 8787),
    hostname: options.hostname ?? process.env.HOST ?? "127.0.0.1",
    fetch: app.fetch,
  });
  return { app, server, shutdown: async () => { server.stop(); await app.shutdown(); } };
}
