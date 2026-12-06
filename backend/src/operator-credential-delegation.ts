import { randomBearerToken } from "./legacy/foundation";
import type { BusinessUnit } from "./models";
import { operatorProfileRuntime, resolveOperatorBinding } from "./operator-binding";

type Profile = { id: string; runtime: string; role: string; model?: string; baseUrl?: string; base_url?: string; interfaceType?: string; interface_type?: string };
type Protocol = "openai" | "anthropic" | "gemini";
type Route = { endpoint: string; protocol: Protocol; model: string };
type RelayIpc = { type: "port"; port: number } | { type: "authorize"; id: number };
type ParentIpc = { type: "authorization"; id: number; key?: string } | { type: "start"; route: Route; token: string };
type RelayChild = { connected: boolean; send(message: ParentIpc): void };

export type OperatorCredentialGrant = Route & {
  unitId: string; systemId: string; sourceProfileId: string; profileId: string; status: "active" | "revoked";
};

export function operatorCredentialKey(profileId: string): string {
  return `operator-model-credential:${profileId}`;
}

export function modelCredentialEndpoint(value?: string): string | undefined {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) return;
  return url.href.replace(/\/+$/, "");
}

function profileProtocol(profile: Profile): Protocol {
  const configured = profile.interfaceType ?? profile.interface_type;
  if (configured === "anthropic" || configured === "gemini") return configured;
  if (!configured && profile.runtime === "claude-code") return "anthropic";
  if (!configured && profile.runtime === "antigravity-cli") return "gemini";
  return "openai";
}

export function resolveOperatorCredentialGrant(unit: BusinessUnit, profiles: readonly Profile[], sourceProfileId: string): OperatorCredentialGrant | undefined {
  if (unit.kind !== "operator" || unit.status === "archived" || !unit.profileId || !operatorProfileRuntime(unit.profileId)) return;
  const target = resolveOperatorBinding(unit, profiles);
  const source = profiles.find((profile) => profile.id === sourceProfileId && profile.role === "foreman");
  if ("reason" in target || !source || target.model !== source.model) return;
  const endpoint = modelCredentialEndpoint(target.profile.baseUrl ?? target.profile.base_url);
  const protocol = profileProtocol(source);
  if (!endpoint || endpoint !== modelCredentialEndpoint(source.baseUrl ?? source.base_url) || protocol !== profileProtocol(target.profile)) return;
  return { unitId: unit.id, systemId: unit.businessSystemId, profileId: unit.profileId,
    sourceProfileId, endpoint, protocol, model: target.model, status: "active" };
}

export function sameCredentialGrant(grant: OperatorCredentialGrant, expected: OperatorCredentialGrant): boolean {
  return grant.status === "active" && grant.unitId === expected.unitId && grant.systemId === expected.systemId
    && grant.profileId === expected.profileId && grant.sourceProfileId === expected.sourceProfileId
    && grant.endpoint === expected.endpoint && grant.protocol === expected.protocol && grant.model === expected.model;
}

export async function operatorCredentialChange(input: {
  unit: BusinessUnit; profileId: string; action: string; sourceProfileId?: string;
  read: () => Promise<Record<string, unknown> | undefined>;
  write: (grant: OperatorCredentialGrant) => Promise<unknown>;
  profiles: () => Promise<readonly Profile[]>;
  sourceConfigured: (id: string) => Promise<boolean>;
}) {
  const previous = await input.read() as OperatorCredentialGrant | undefined;
  if (previous && (previous.unitId !== input.unit.id || previous.systemId !== input.unit.businessSystemId
    || previous.profileId !== input.profileId)) return { error: "operator-credential-delegation-target-mismatch" };
  if (input.action === "revoke") {
    if (!previous || (input.sourceProfileId && previous.sourceProfileId !== input.sourceProfileId)) return { error: "operator-credential-delegation-not-found" };
    const grant = { ...previous, status: "revoked" as const };
    await input.write(grant);
    return { grant };
  }
  if (input.unit.profileId !== input.profileId || !input.sourceProfileId) return { error: "operator-credential-delegation-target-mismatch" };
  const grant = resolveOperatorCredentialGrant(input.unit, await input.profiles(), input.sourceProfileId);
  if (!grant || !await input.sourceConfigured(input.sourceProfileId)) return { error: "operator-credential-delegation-scope-mismatch" };
  await input.write(grant);
  return { grant };
}

type DelegationServices = {
  record: (profileId: string) => Promise<Record<string, unknown> | undefined>;
  unit: () => Promise<BusinessUnit | undefined>;
  profiles: () => Promise<readonly Profile[]>;
  secret: (grant: OperatorCredentialGrant) => Promise<string | undefined>;
  ownsClaim: () => Promise<boolean>;
  observe?: (state: "authorized" | "revoked" | "unavailable") => void | Promise<void>;
};

export async function prepareOperatorCredentialDelegation(
  profileId: string, model: string, baseUrl: string, container: boolean, services: DelegationServices,
) {
  const record = await services.record(profileId);
  if (!record) return;
  const grant = record as OperatorCredentialGrant;
  const authorize = async () => {
    const unit = await services.unit();
    if (!unit || unit.profileId !== profileId || grant.model !== model || grant.endpoint !== modelCredentialEndpoint(baseUrl) || !await services.ownsClaim()) return;
    const expected = resolveOperatorCredentialGrant(unit, await services.profiles(), grant.sourceProfileId);
    const current = await services.record(profileId) as OperatorCredentialGrant | undefined;
    if (!expected || !current || !sameCredentialGrant(grant, expected) || !sameCredentialGrant(current, expected)) return;
    return services.secret(grant);
  };
  const valid = Boolean(await authorize());
  await services.observe?.(valid ? "authorized" : grant.status === "revoked" ? "revoked" : "unavailable");
  if (!valid) throw new Error("operator-credential-delegation-unavailable");
  return startOperatorModelRelay(grant, container, authorize);
}

export function operatorCredentialSourceMatches(grant: OperatorCredentialGrant, profile: Profile): boolean {
  return profile.id === grant.sourceProfileId && profile.role === "foreman" && profile.model === grant.model
    && modelCredentialEndpoint(profile.baseUrl ?? profile.base_url) === grant.endpoint && profileProtocol(profile) === grant.protocol;
}

// The child owns the provider HTTP request. The control plane authorizes each call over private IPC.
export async function startOperatorModelRelay(route: Route, container: boolean, authorize: () => Promise<string | undefined>) {
  const token = randomBearerToken();
  let receivePort!: (port: number) => void;
  let failStartup!: (error: Error) => void;
  const startup = new Promise<number>((resolve, reject) => { receivePort = resolve; failStartup = reject; });
  const options = {
    env: {}, stdin: "ignore" as const, stdout: "ignore" as const, stderr: "ignore" as const,
    ipc(message: RelayIpc, subprocess: RelayChild) {
      if (message?.type === "port") receivePort(message.port);
      if (message?.type === "authorize" && Number.isSafeInteger(message.id)) {
        void authorize().catch(() => undefined).then((key) => {
          if (subprocess.connected) subprocess.send({ type: "authorization", id: message.id, key });
        }).catch(() => {});
      }
    },
  };
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", `(${runRelay.toString()})()`], options) as ReturnType<typeof Bun.spawn> & RelayChild;
  void child.exited.then(() => failStartup(new Error("operator-model-relay-exited")));
  const timeout = setTimeout(() => failStartup(new Error("operator-model-relay-startup-timeout")), 5_000);
  try {
    child.send({ type: "start", route, token });
    const port = await startup;
    const baseUrl = `http://127.0.0.1:${port}/provider${route.protocol === "openai" ? "/v1" : ""}`;
    return { baseUrl, token, containerPort: container ? port : undefined, close: () => { child.kill(); } };
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function runRelay() {
  const pending = new Map<number, (key?: string) => void>();
  let id = 0;
  const ipc = process as typeof process & {
    on(event: "disconnect", handler: () => void): void;
    on(event: "message", handler: (message: ParentIpc) => void): void;
    send?(message: RelayIpc): void;
  };
  ipc.on("disconnect", () => process.exit(0));
  ipc.on("message", (message) => {
    if (message.type === "authorization") {
      pending.get(message.id)?.(message.key);
      return;
    }
    if (message.type !== "start") return;
    const { route, token } = message;
    const failure = (status: number) => Response.json({ error: "delegated model request denied" }, { status });
    const options = { hostname: "127.0.0.1", port: 0, maxRequestBodySize: 32 * 1024 * 1024, idleTimeout: 0,
      async fetch(request: Request) {
        const url = new URL(request.url);
        const authorized = request.headers.get("authorization") === `Bearer ${token}`
          || request.headers.get("x-api-key") === token || request.headers.get("x-goog-api-key") === token || url.searchParams.get("key") === token;
        if (!authorized) return failure(401);
        if (request.method !== "POST") return failure(405);
        const localPath = url.pathname.replace(/^\/provider(?=\/)/, "");
        let action: string | undefined;
        if (route.protocol === "openai") action = /^\/v1\/(responses|chat\/completions)$/.exec(localPath)?.[1];
        else if (route.protocol === "anthropic") action = /^\/v1\/(messages(?:\/count_tokens)?)$/.exec(localPath)?.[1];
        else {
          const modelPath = /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent|countTokens)$/.exec(localPath);
          if (modelPath && modelPath[1] === encodeURIComponent(route.model)) action = `models/${encodeURIComponent(route.model)}:${modelPath[2]}`;
        }
        if (!action) return failure(403);
        const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
        if (!body || typeof body !== "object" || Array.isArray(body) || (route.protocol !== "gemini" && body.model !== route.model)
          || (body.model !== undefined && body.model !== route.model) || body.previous_response_id || body.conversation || body.store === true || body.cachedContent) return failure(403);
        if (route.protocol === "openai" && action === "responses") body.store = false;
        const key = await new Promise<string | undefined>((resolve) => {
          const requestId = ++id;
          const timer = setTimeout(() => pending.get(requestId)?.(), 5_000);
          pending.set(requestId, (value) => { pending.delete(requestId); clearTimeout(timer); resolve(value); });
          ipc.send?.({ type: "authorize", id: requestId });
        });
        if (!key) return failure(403);
        const endpoint = new URL(route.endpoint);
        const version = route.protocol === "gemini" ? "v1beta" : "v1";
        const path = endpoint.pathname.replace(/\/+$/, "");
        const suffix = route.protocol === "openai" && path ? "" : path.endsWith(`/${version}`) ? "" : `/${version}`;
        endpoint.pathname = `${path}${suffix}/${action}`;
        if (route.protocol === "gemini" && action.endsWith(":streamGenerateContent")) endpoint.searchParams.set("alt", "sse");
        const headers = new Headers({ "content-type": "application/json" });
        if (route.protocol === "openai") headers.set("authorization", `Bearer ${key}`);
        else if (route.protocol === "anthropic") {
          headers.set("x-api-key", key);
          headers.set("anthropic-version", request.headers.get("anthropic-version") ?? "2023-06-01");
          const beta = request.headers.get("anthropic-beta");
          if (beta) headers.set("anthropic-beta", beta);
        } else headers.set("x-goog-api-key", key);
        const upstream = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body), redirect: "manual", signal: request.signal }).catch(() => undefined);
        if (!upstream || !upstream.ok) {
          await upstream?.body?.cancel().catch(() => {});
          return failure(upstream && upstream.status >= 400 ? upstream.status : 502);
        }
        const contentType = upstream.headers.get("content-type")?.split(";")[0];
        if (!upstream.body || (contentType !== "text/event-stream" && contentType !== "application/json")) return failure(502);
        const secrets = [key, token, JSON.stringify(key).slice(1, -1)];
        const keep = Math.max(...secrets.map((value) => value.length)) - 1;
        let text = "";
        const visible = upstream.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
          transform(chunk, controller) {
            text += chunk;
            for (const secret of secrets) text = text.split(secret).join("[REDACTED]");
            if (text.length <= keep) return;
            controller.enqueue(text.slice(0, text.length - keep));
            text = text.slice(-keep);
          },
          flush(controller) { if (text) controller.enqueue(text); },
        })).pipeThrough(new TextEncoderStream());
        return new Response(visible, { status: upstream.status, headers: { "content-type": contentType } });
      },
    };
    const server = Bun.serve(options);
    ipc.send?.({ type: "port", port: server.port });
  });
}
