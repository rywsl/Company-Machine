import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import type { Artifact } from "./models";
import type { EventBus } from "./event-bus";
import type { SqliteStore, IngressRoute, IngressRequest, IngressTargetBinding } from "./db";
import type { BlobProvider, SecretProvider } from "./providers";
import { SystemClock, type Clock } from "./legacy/foundation";
import type { AsyncBusinessStore } from "./async-db";

export type IngressHandleResult = { response: Response; request?: IngressRequest; duplicate?: boolean };

const jsonHeaders = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { ...jsonHeaders, ...headers } });
const digest = (body: Uint8Array): string => `sha256:${createHash("sha256").update(body).digest("hex")}`;
const intakeProducer = (projectId: string, requestId: string) => ({ machine: `${projectId}:machine`, runId: requestId, unitRunId: requestId, attempt: 1, callId: requestId });

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface IngressServiceOptions {
  store: SqliteStore;
  events: EventBus;
  secret: SecretProvider;
  blob: BlobProvider;
  clock?: Clock;
  createRun?: (businessSystemId: string, input: string, metadata: Record<string, unknown>, refs: string[], identity?: { externalId?: string; idempotencyKey?: string }) => Promise<{ id: string } | undefined> | { id: string } | undefined;
}

/** Business-level external ingress. Route secrets are resolved at request time and
 * request bodies are only retained as registered Materials or CAS blobs. */
export class IngressService {
  private readonly accepted = new Map<string, number[]>();
  private readonly clock: Clock;
  constructor(private readonly options: IngressServiceOptions) { this.clock = options.clock ?? new SystemClock(); }

  listRoutes(systemId?: string) { return this.options.store.listIngressRoutes(systemId).map((route) => this.publicRoute(route)); }
  getRoute(id: string) { const route = this.options.store.getIngressRoute(id); return route ? this.publicRoute(route) : undefined; }
  updateRoute(id: string, patch: Partial<Pick<IngressRoute, "enabled" | "secretRef" | "authHeader" | "bodyLimit" | "rateLimit" | "replayWindowSeconds">>) { const route = this.options.store.updateIngressRoute(id, patch); return route ? this.publicRoute(route) : undefined; }
  createRoute(input: Omit<IngressRoute, "id" | "createdAt" | "updatedAt">) {
    if (!/^[a-z][a-z0-9-]{0,62}$/.test(input.route)) throw new Error("route must contain lowercase letters, digits, and hyphens");
    if (this.options.store.listIngressRoutes().some((route) => route.route === input.route)) throw new Error("route is already registered");
    if (input.bodyLimit < 1 || input.bodyLimit > 50 * 1024 * 1024) throw new Error("body_limit is out of range");
    if (input.rateLimit < 1 || input.rateLimit > 100_000) throw new Error("rate_limit is out of range");
    return this.publicRoute(this.options.store.createIngressRoute(input));
  }

  async handle(request: Request, routeName: string): Promise<IngressHandleResult> {
    const route = this.options.store.getIngressRouteByPath(routeName);
    if (!route) return { response: reply({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404) };
    if (!route.enabled) return { response: reply({ code: "INGRESS_ROUTE_DISABLED" }, 503) };
    const lengthHeader = request.headers.get("content-length");
    const contentLength = lengthHeader === null ? undefined : Number(lengthHeader);
    if (contentLength === undefined || !Number.isSafeInteger(contentLength) || contentLength < 0) return { response: reply({ code: "INGRESS_BAD_REQUEST" }, 400) };
    if (contentLength > route.bodyLimit) return { response: reply({ code: "INGRESS_TOO_LARGE" }, 413) };
    const now = this.clock.now().getTime();
    const recent = (this.accepted.get(route.id) ?? []).filter((at) => at > now - 60_000);
    if (recent.length >= route.rateLimit) return { response: reply({ code: "INGRESS_RATE_LIMITED" }, 429) };
    const secret = await this.options.secret.get(route.secretRef);
    if (!secret) return { response: reply({ code: "INGRESS_SECRET_MISSING" }, 503) };
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > route.bodyLimit) return { response: reply({ code: "INGRESS_TOO_LARGE" }, 413) };
    const timestamp = request.headers.get("x-mao-timestamp") ?? request.headers.get("x-timestamp");
    const nonce = request.headers.get("x-mao-nonce") ?? request.headers.get("x-nonce") ?? request.headers.get("x-event-id");
    if (timestamp) {
      const parsed = Number(timestamp);
      const millis = parsed > 1e12 ? parsed : parsed * 1000;
      if (!Number.isFinite(millis) || Math.abs(now - millis) > route.replayWindowSeconds * 1000) return { response: reply({ code: "INGRESS_REPLAY_WINDOW" }, 401) };
    }
    const authHeader = route.authHeader ?? (route.authKind === "bearer" ? "authorization" : "x-mao-signature");
    const presented = request.headers.get(authHeader) ?? "";
    let authenticated = false;
    if (route.authKind === "bearer") authenticated = safeEqual(presented, `Bearer ${secret}`);
    else {
      const supplied = presented.replace(/^sha256=/i, "").trim().toLowerCase();
      const raw = createHmac("sha256", secret).update(Buffer.from(body)).digest("hex");
      const signed = timestamp && nonce ? createHmac("sha256", secret).update(`${timestamp}.${nonce}.`).update(Buffer.from(body)).digest("hex") : raw;
      authenticated = safeEqual(supplied, raw) || safeEqual(supplied, signed);
    }
    if (!authenticated) return { response: reply({ code: "INGRESS_AUTH_FAILED" }, 401) };
    if (!this.options.store.getIngressRoute(route.id)) return { response: reply({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404) };
    this.accepted.set(route.id, [...recent, now]);
    const externalId = request.headers.get("x-event-id") ?? request.headers.get("x-external-id") ?? undefined;
    const idempotencyKey = request.headers.get("idempotency-key") ?? externalId;
    const existing = this.options.store.findIngressRequest(route.id, idempotencyKey, externalId);
    if (existing) {
      if (existing.status === "rejected") {
        return { response: reply({ code: "INGRESS_PAYLOAD_INVALID", request_id: existing.id }, 422), request: existing, duplicate: true };
      }
      const state = this.options.store.updateIngressRequest(existing.id, { status: "duplicate" }) ?? existing;
      return { response: this.acceptedResponse(state, true), request: state, duplicate: true };
    }
    if (nonce && !this.options.store.recordIngressReplay(route.id, nonce)) return { response: reply({ code: "INGRESS_REPLAY" }, 409) };
    const bodyDigest = digest(body);
    const record = this.options.store.createIngressRequest({ routeId: route.id, businessSystemId: route.businessSystemId, projectId: route.projectId, externalId, idempotencyKey, status: "authenticated", contentType: request.headers.get("content-type") ?? undefined, bodyDigest, bodySize: body.byteLength });
    this.options.events.publish("ingress.authenticated", { request_id: record.id, route: route.route, business_system_id: route.businessSystemId, project_id: route.projectId, bytes: body.byteLength });
    this.options.store.updateIngressRequest(record.id, { status: "materializing", bodyDigest });
    let material: Artifact;
    const contentType = (request.headers.get("content-type") ?? "application/octet-stream").split(";", 1)[0].toLowerCase();
    if (contentType === "application/json" || contentType.endsWith("+json")) {
      let payload: unknown;
      try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { this.options.store.updateIngressRequest(record.id, { status: "rejected", error: "invalid-json" }); return { response: reply({ code: "INGRESS_PAYLOAD_INVALID", request_id: record.id }, 422) }; }
      material = this.options.store.addArtifact({ projectId: route.projectId, recordType: "material", kind: route.sourceKind || "external.json", ref: `material://ingress/${record.id}`, summary: `External ${route.route} payload`, purpose: "External system ingress", status: "sealed", inputs: [], outputs: [], lineage: [], producer: intakeProducer(route.projectId, record.id), metadata: { schema: "mao.business-record/1", ingress_request_id: record.id, content_type: contentType, body_digest: bodyDigest, validation: { state: "passed", checks: ["authentication", "body_limit", "json", "content_digest"] }, payload } });
    } else {
      const bodyRef = await this.options.blob.put(body);
      if (!this.options.store.getIngressRoute(route.id)) return { response: reply({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404) };
      material = this.options.store.addArtifact({ projectId: route.projectId, recordType: "material", kind: route.sourceKind || "external.binary", ref: `material://ingress/${record.id}`, summary: `External ${route.route} binary`, purpose: "External system ingress", status: "sealed", files: [{ ref: `cas://${bodyRef}`, mediaType: contentType, digest: bodyRef }], producer: intakeProducer(route.projectId, record.id), metadata: { schema: "mao.business-record/1", ingress_request_id: record.id, content_type: contentType, body_digest: bodyRef, validation: { state: "passed", checks: ["authentication", "body_limit", "cas_digest"] } } });
      this.options.store.registerArtifactFiles(material.id, [{ position: 0, digest: bodyRef, size: body.byteLength }]);
    }
    this.options.events.publish("ingress.validated", { request_id: record.id, material_ref: material.ref, validation: material.metadata.validation });
    this.options.events.publish("material.created", { ...material, ingress_request_id: record.id });
    const materialRef = material.ref;
    let run: { id: string } | undefined;
    if (this.options.createRun) run = await this.options.createRun(route.businessSystemId, "ingress", { source_request_id: record.id, ingress_route: route.route }, [materialRef], { externalId, idempotencyKey });
    if (!this.options.store.getIngressRoute(route.id)) return { response: reply({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404) };
    const updated = this.options.store.updateIngressRequest(record.id, { status: run ? "queued" : "completed", materialRef, runId: run?.id }) ?? record;
    if (run) this.options.events.publish("business-run.created", { run_id: run.id, trigger: "ingress", source_request_id: record.id, material_refs: [materialRef] });
    this.options.events.publish("ingress.queued", { request_id: record.id, material_ref: materialRef, run_id: run?.id });
    return { response: this.acceptedResponse(updated, false), request: updated };
  }

  get(id: string) { return this.options.store.getIngressRequest(id); }
  list(systemId?: string, limit = 100) { return this.options.store.listIngressRequests(systemId, limit); }
  retry(id: string) { const current = this.options.store.getIngressRequest(id); if (!current || !["failed", "rejected", "cancelled"].includes(current.status)) return current; return this.options.store.updateIngressRequest(id, { status: "queued", error: undefined }); }
  cancel(id: string) { const current = this.options.store.getIngressRequest(id); if (!current || ["completed", "cancelled"].includes(current.status)) return current; return this.options.store.updateIngressRequest(id, { status: "cancelled" }); }
  private acceptedResponse(request: IngressRequest, duplicate: boolean) { return reply({ accepted: true, duplicate, request_id: request.id, material_ref: request.materialRef ?? null, run_id: request.runId ?? null, status: request.status, status_url: `/api/v1/ingress/${request.id}` }, duplicate ? 200 : 202); }
  private publicRoute(route: IngressRoute) { const { secretRef, ...safe } = route; return { ...safe, secret_ref: `secret://${route.id}`, auth_kind: route.authKind, business_system_id: route.businessSystemId, project_id: route.projectId, body_limit: route.bodyLimit, rate_limit: route.rateLimit, replay_window_seconds: route.replayWindowSeconds }; }
}

/** Promise-only ingress boundary used by the Bun.SQL control plane. */
export class AsyncIngressService {
  constructor(
    private readonly store: AsyncBusinessStore,
    private readonly secret: SecretProvider,
    private readonly blob: BlobProvider,
    private readonly dispatchRun?: (runId: string, store: AsyncBusinessStore) => Promise<void> | void,
    private readonly stopRun?: (runId: string) => Promise<void> | void,
    private readonly prepareTarget?: (route: IngressRoute, materialRef: string) => Promise<Record<string, unknown> | undefined>,
  ) {}

  private publicRoute(value: IngressRoute) { const { secretRef, ...safe } = value; return { ...safe, secret_ref: `secret://${value.id}`, auth_kind: value.authKind, business_system_id: value.businessSystemId, project_id: value.projectId, target_line: value.targetLine, input_port: value.inputPort, body_limit: value.bodyLimit, rate_limit: value.rateLimit, replay_window_seconds: value.replayWindowSeconds }; }
  async listRoutes(systemId?: string) { return (await this.store.listIngressRoutes(systemId)).map((route) => this.publicRoute(route)); }
  async createRoute(input: Omit<IngressRoute, "id" | "createdAt" | "updatedAt">) {
    if (!/^[a-z][a-z0-9-]{0,62}$/.test(input.route)) throw new Error("route must contain lowercase letters, digits, and hyphens");
    if (input.bodyLimit < 1 || input.bodyLimit > 50 * 1024 * 1024) throw new Error("body_limit is out of range");
    if (!Number.isSafeInteger(input.rateLimit) || input.rateLimit < 1 || input.rateLimit > 100_000) throw new Error("rate_limit is out of range");
    if (!Number.isSafeInteger(input.replayWindowSeconds) || input.replayWindowSeconds < 1 || input.replayWindowSeconds > 86_400) throw new Error("replay_window_seconds is out of range");
    if (input.inputPort !== undefined && (!input.inputPort.trim() || input.inputPort.length > 128 || /[\u0000-\u001f\u007f]/.test(input.inputPort))) throw new Error("input_port is invalid");
    const duplicate = (await this.store.listIngressRoutes()).some((route) => route.route === input.route); if (duplicate) throw new Error("route is already registered");
    const value = await this.store.createIngressRoute({ ...input, inputPort: input.inputPort?.trim() });
    return this.publicRoute(value);
  }
  private async findRoute(routeName: string): Promise<IngressRoute | undefined> { return this.store.getIngressRouteByPath(routeName); }
  private async linkedStatus(record: IngressRequest): Promise<IngressRequest> {
    if (!record.runId || !["queued", "running"].includes(record.status)) return record;
    const run = await this.store.getBusinessRun(record.runId);
    return run ? { ...record, status: run.status === "paused" ? "running" : run.status } : record;
  }
  private publicRequest(record?: IngressRequest): IngressRequest | undefined {
    if (!record) return undefined;
    const { targetBinding, ...projection } = record;
    return projection;
  }
  async get(id: string) {
    const record = await this.store.getIngressRequest(id);
    return record ? this.publicRequest(await this.linkedStatus(record)) : undefined;
  }
  async list(systemId?: string, limit = 100) {
    return Promise.all((await this.store.listIngressRequests(systemId, limit)).map(async (record) => this.publicRequest(await this.linkedStatus(record))!));
  }
  async cancel(id: string) {
    const current = await this.get(id);
    if (!current || ["completed", "cancelled"].includes(current.status)) return current;
    if (!current.runId && await this.store.cancelUnlinkedIngressRequest(id)) return this.get(id);
    const linked = current.runId ? current : await this.get(id);
    if (!linked?.runId || linked.status === "completed") return linked;
    const run = await this.store.cancelBusinessRun(linked.runId);
    if (run?.status !== "cancelled") return this.linkedStatus(linked);
    await this.stopRun?.(linked.runId);
    return this.publicRequest(await this.store.updateIngressRequest(id, { status: "cancelled" }));
  }
  async retry(id: string) {
    const stored = await this.store.getIngressRequest(id);
    const current = stored && await this.linkedStatus(stored);
    if (!current || !["failed", "rejected", "cancelled"].includes(current.status)) return this.publicRequest(current);
    let run: Awaited<ReturnType<AsyncBusinessStore["getBusinessRun"]>>;
    if (current.runId) run = await this.store.retryBusinessRun(current.runId);
    else if (current.materialRef && current.targetBinding) {
      const result = await this.store.enqueueStagedIngressRequest(id, true);
      if (result?.created) this.dispatchQueued(result.request);
      return result ? this.publicRequest(result.request) : this.get(id);
    }
    else if (current.materialRef) {
      // Requests created before the target snapshot migration may already have a durable Run.
      // If they have never been bound, replay cannot reconstruct the Registry epoch.
      run = await this.store.findBusinessRun({ businessSystemId: current.businessSystemId, ...this.runIdentity(current) });
    }
    if (!run) return this.publicRequest(current);
    const status = run.status === "paused" ? "running" : run.status;
    const updated = await this.store.updateIngressRequest(id, { status, runId: run?.id, error: status === "failed" ? "business-run-has-no-executable-units" : undefined });
    if (updated) this.dispatchQueued(updated);
    return this.publicRequest(updated);
  }

  private runIdentity(request: IngressRequest) {
    return {
      externalId: request.externalId ? `${request.routeId}:${request.externalId}` : undefined,
      idempotencyKey: request.idempotencyKey ? `${request.routeId}:${request.idempotencyKey}` : `ingress:${request.id}`,
    };
  }

  private dispatchQueued(request: IngressRequest) {
    if (request.status === "queued" && request.runId && this.dispatchRun) {
      const runId = request.runId;
      void Promise.resolve().then(() => this.dispatchRun?.(runId, this.store)).catch(() => undefined);
    }
  }

  async recoverStagedRequests(): Promise<void> {
    for (const id of await this.store.listStagedIngressRequestIds()) {
      const result = await this.store.enqueueStagedIngressRequest(id);
      if (result?.created) this.dispatchQueued(result.request);
    }
  }

  private duplicateResponse(request: IngressRequest) {
    if (request.error === "REGISTRY_ROUTE_CHANGED") return reply({ code: request.error, request_id: request.id }, 409);
    if (request.status === "rejected") return reply({ code: "INGRESS_PAYLOAD_INVALID", request_id: request.id }, 422);
    return reply({ accepted: true, duplicate: true, request_id: request.id, material_ref: request.materialRef ?? null,
      run_id: request.runId ?? null, status: "duplicate", status_url: "/api/async/ingress/" + request.id }, 200);
  }

  async handle(request: Request, routeName: string): Promise<Response> {
    const route = await this.findRoute(routeName); if (!route) return reply({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404); if (!route.enabled) return reply({ code: "INGRESS_ROUTE_DISABLED" }, 503);
    const length = request.headers.get("content-length"); const contentLength = length === null ? undefined : Number(length); if (contentLength === undefined || !Number.isSafeInteger(contentLength) || contentLength < 0) return reply({ code: "INGRESS_BAD_REQUEST" }, 400); if (contentLength > route.bodyLimit) return reply({ code: "INGRESS_TOO_LARGE" }, 413);
    const now = this.store.clock.now().getTime(); const cutoff = new Date(now - 60_000).toISOString(); const value = await this.secret.get(route.secretRef); if (!value) return reply({ code: "INGRESS_SECRET_MISSING" }, 503);
    const bytes = new Uint8Array(await request.arrayBuffer()); if (bytes.byteLength > route.bodyLimit) return reply({ code: "INGRESS_TOO_LARGE" }, 413); const timestamp = request.headers.get("x-mao-timestamp") ?? request.headers.get("x-timestamp"); const nonce = request.headers.get("x-mao-nonce") ?? request.headers.get("x-nonce") ?? request.headers.get("x-event-id");
    if (timestamp) { const parsed = Number(timestamp); const millis = parsed > 1e12 ? parsed : parsed * 1000; if (!Number.isFinite(millis) || Math.abs(now - millis) > route.replayWindowSeconds * 1000) return reply({ code: "INGRESS_REPLAY_WINDOW" }, 401); }
    const authHeader = route.authHeader ?? (route.authKind === "bearer" ? "authorization" : "x-mao-signature"); const presented = request.headers.get(authHeader) ?? ""; const raw = createHmac("sha256", value).update(Buffer.from(bytes)).digest("hex"); const signed = timestamp && nonce ? createHmac("sha256", value).update(`${timestamp}.${nonce}.`).update(Buffer.from(bytes)).digest("hex") : raw; const authenticated = route.authKind === "bearer" ? safeEqual(presented, `Bearer ${value}`) : safeEqual(presented.replace(/^sha256=/i, "").trim().toLowerCase(), raw) || safeEqual(presented.replace(/^sha256=/i, "").trim().toLowerCase(), signed); if (!authenticated) return reply({ code: "INGRESS_AUTH_FAILED" }, 401);
    const externalId = request.headers.get("x-event-id") || request.headers.get("x-external-id") || undefined;
    const idempotencyKey = request.headers.get("idempotency-key") || externalId;
    const existing = await this.store.lookupIngressIdentity(route.id, idempotencyKey, externalId);
    if (existing?.status === "identity-conflict") return reply({ code: "INGRESS_IDENTITY_CONFLICT" }, 409);
    if (existing?.status === "duplicate") return this.duplicateResponse(existing.request);
    if (await this.store.countRecentIngress(route.id, cutoff) >= route.rateLimit) return reply({ code: "INGRESS_RATE_LIMITED" }, 429);
    const contentType = (request.headers.get("content-type") ?? "application/octet-stream").split(";", 1)[0].toLowerCase();
    const bodyDigest = digest(bytes);
    const id = this.store.uuid();
    const materialRef = "material://ingress/" + id;
    const jsonBody = contentType === "application/json" || contentType.endsWith("+json");
    const at = this.store.timestamp();
    const incoming = { id, routeId: route.id, businessSystemId: route.businessSystemId, projectId: route.projectId, externalId, idempotencyKey,
      contentType, bodyDigest, bodySize: bytes.byteLength, receivedAt: at, updatedAt: at };
    let payload: unknown;
    let invalidJson = false;
    if (jsonBody) {
      try { payload = JSON.parse(new TextDecoder().decode(bytes)); }
      catch { invalidJson = true; }
    }
    let staged = false;
    try {
      let incomingRequest: IngressRequest = { ...incoming, status: "rejected", error: "invalid-json" };
      let material: Parameters<AsyncBusinessStore["acceptIngressRequest"]>[3];
      if (!invalidJson) {
        const kernel = await this.prepareTarget?.(route, materialRef);
        if ((route.targetLine || route.inputPort) && !kernel) throw new Error("ingress-target-unavailable");
        const target: IngressTargetBinding = { route: route.route, line: route.targetLine, inputPort: route.inputPort, kernel };
        let blobRef: string | undefined;
        if (!jsonBody || kernel?.execution === "legacy") {
          try { blobRef = await this.blob.put(bytes, bodyDigest); }
          catch (error) {
            // A simultaneous publisher may have already installed the same bytes.
            const saved = await this.blob.get(bodyDigest).catch(() => undefined);
            if (!saved || !Buffer.from(saved).equals(bytes)) throw error;
            blobRef = bodyDigest;
          }
        }
        if (blobRef && blobRef !== bodyDigest) throw new Error("ingress-payload-digest-mismatch");
        const validation = { state: "passed", checks: ["authentication", "body_limit", ...(jsonBody ? ["json"] : []), blobRef ? "cas_digest" : "content_digest"] };
        incomingRequest = { ...incoming, status: "materializing", materialRef, targetBinding: target };
        material = {
          draft: {
            projectId: route.projectId, recordType: "material", kind: route.sourceKind || (jsonBody ? "external.json" : "external.binary"),
            ref: materialRef, summary: "External " + route.route + (jsonBody ? " payload" : " binary"), purpose: "External system ingress", status: "sealed",
            producer: intakeProducer(route.projectId, id),
            files: blobRef ? [{ ref: "cas://" + blobRef, mediaType: contentType, digest: blobRef }] : undefined,
            metadata: { schema: "mao.business-record/1", ingress_request_id: id, content_type: contentType, body_digest: bodyDigest, validation, ...(jsonBody ? { payload } : {}) },
          },
          fileGrants: blobRef ? [{ position: 0, digest: blobRef, size: bytes.byteLength }] : [],
        };
      }
      const accepted = await this.store.acceptIngressRequest(incomingRequest, nonce || undefined, cutoff, material);
      if (accepted.status === "duplicate") return this.duplicateResponse(accepted.request);
      if (accepted.status === "identity-conflict") return reply({ code: "INGRESS_IDENTITY_CONFLICT" }, 409);
      if (accepted.status === "replay") return reply({ code: "INGRESS_REPLAY" }, 409);
      if (accepted.status === "rate-limited") return reply({ code: "INGRESS_RATE_LIMITED" }, 429);
      if (accepted.status === "route-changed") return reply({ code: "INGRESS_REQUEST_CHANGED" }, 409);
      if (invalidJson) return reply({ code: "INGRESS_PAYLOAD_INVALID", request_id: id }, 422);
      staged = true;
      const queued = await this.store.enqueueStagedIngressRequest(id);
      if (!queued) return reply({ code: "INGRESS_REQUEST_CHANGED", request_id: id }, 409);
      if (queued.request.error === "REGISTRY_ROUTE_CHANGED") return reply({ code: queued.request.error, request_id: id }, 409);
      if (queued.created) this.dispatchQueued(queued.request);
      return reply({ accepted: true, duplicate: false, request_id: id, material_ref: materialRef, run_id: queued.request.runId, status: queued.request.status, status_url: "/api/async/ingress/" + id }, 202);
    } catch {
      // A durable staged request stays eligible for automatic recovery.
      return reply({ code: "INGRESS_MATERIALIZE_FAILED", ...(staged ? { request_id: id } : {}) }, 500);
    }
  }
}
