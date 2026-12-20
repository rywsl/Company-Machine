import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { viewerWebSocket, type UpgradeServer, type ViewerSocket } from "./browser-socket";
import { SystemClock, type Clock } from "./legacy/foundation";
import { vaultRandomBytes } from "./vault";
import { gatewayLocale, gatewayMessages } from "./machine-web-messages";

export type MachineGatewayRoute = {
  machineId: string;
  name: string;
  path?: string;
  onManagementPort: boolean;
  onSharedPort?: boolean;
  port?: number;
  access: "machine" | "token";
  upstreamPort?: number;
  authorizeUpstream?: (headers: Headers) => boolean;
  tokenDigest?: string;
};

export type MachineGatewayConfig = { sharedPort?: number; routes: readonly MachineGatewayRoute[] };
type MachineGatewayOptions = {
  hostname?: string;
  managementPort?: number;
  managementOrigin?: string;
  applicationOrigin?: string;
  isolatedOriginTemplate?: string;
  clock?: Clock;
};
type GatewayServer = UpgradeServer & { timeout(request: Request, seconds: number): void };
type ActiveRoute = MachineGatewayRoute & { onSharedPort: boolean; browserLabel: string; retired: AbortController };
type Listener = { stop(closeActiveConnections?: boolean): Promise<void> };
type Match = { matched: false } | { matched: true; response?: Response };
type Exposure = "management" | "shared" | "independent";

const accessPath = "/.mao-machine/access";
const sessionCookie = "__Host-mao-machine";
const secureTransport = (origin: URL) => origin.protocol === "https:" || origin.hostname.endsWith(".localhost");
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const managementPaths = /^\/(?:api|assets|static|_mao|health|healthz|readyz|favicon(?:\.ico)?|robots\.txt|manifest(?:\.json|\.webmanifest)?|\.well-known)(?:\/|$)/i;
const hopHeaders = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];
const safeApiTypes = /^(?:application\/(?:[a-z0-9._+-]+\+)?json|text\/(?:plain|csv|event-stream)|image\/(?:avif|gif|jpeg|png|webp)|audio\/[\w.+-]+|video\/[\w.+-]+)$/i;
const appHostLabel = /^m-[a-f0-9]{32}$/;
const wsProtocol = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/;
const renderable = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const bodyless = new Set([204, 205, 304]);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function machineBrowserLabel(machineId: string): string {
  return "m-" + sha256(machineId).slice(0, 32);
}

export function normalizeMachineGatewayPath(path: string): string {
  if (typeof path !== "string" || path.length > 160 || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*\/?$/.test(path)
    || path.split("/").some(part => part === "." || part === "..") || managementPaths.test(path)) {
    throw new Error("Machine 子路径无效或使用了管理站保留路径");
  }
  return path.endsWith("/") ? path : path + "/";
}

const matchesPath = (route: ActiveRoute, pathname: string) =>
  route.path !== undefined && (pathname === route.path.slice(0, -1) || pathname.startsWith(route.path));

function requirePort(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error("Machine 网关端口无效");
}

function configuredOrigin(value?: string): URL | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Machine 网关来源必须为 HTTP 来源地址");
  }
  return url;
}

function stripHopHeaders(headers: Headers): void {
  for (const name of (headers.get("connection") ?? "").split(",")) {
    const field = name.trim();
    if (/^[\w-]+$/.test(field)) headers.delete(field);
  }
  for (const name of hopHeaders) headers.delete(name);
}

function requestHeaders(request: Request, origin: URL, prefix: string, isolated: boolean, access: ActiveRoute["access"]): Headers {
  const headers = new Headers(request.headers);
  stripHopHeaders(headers);
  for (const key of Array.from(headers.keys())) {
    if (/^(?:x-forwarded-|sec-websocket-|sec-fetch-|x-mao-|x-machine-(?:token|authorization)$)/i.test(key)) headers.delete(key);
  }
  headers.delete("forwarded");
  headers.delete("host");
  if (!isolated || access === "token") headers.delete("authorization");
  const machineAuthorization = request.headers.get("x-machine-authorization");
  if (!isolated && access === "machine" && machineAuthorization) headers.set("authorization", machineAuthorization);
  if (!isolated) headers.delete("referer");
  const cookies = isolated ? (headers.get("cookie") ?? "").split(";").map(cookie => cookie.trim())
    .filter(cookie => cookie && !cookie.startsWith(sessionCookie + "=")) : [];
  if (cookies.length) headers.set("cookie", cookies.join("; "));
  else headers.delete("cookie");
  headers.set("x-forwarded-host", origin.host);
  headers.set("x-forwarded-proto", origin.protocol.slice(0, -1));
  if (prefix) headers.set("x-forwarded-prefix", prefix);
  return headers;
}

function redirect(location: string, target: URL, prefix: string, origin: URL): string | undefined {
  try {
    const url = new URL(location, target);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    if (url.origin === target.origin) return origin.origin + prefix + url.pathname + url.search + url.hash;
    if (url.origin === origin.origin && prefix && url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) {
      return origin.origin + prefix + url.pathname + url.search + url.hash;
    }
    return url.href;
  } catch { return; }
}

function responseHeaders(response: Response, target: URL, origin: URL, prefix: string, isolated: boolean): Headers {
  const upstream = new Headers(response.headers);
  stripHopHeaders(upstream);
  const location = upstream.get("location");
  let headers = upstream;
  if (isolated) {
    const cookies = upstream.getSetCookie();
    headers.delete("set-cookie");
    for (const cookie of cookies) {
      const [pair, ...attributes] = cookie.split(";");
      if (!pair.trim().startsWith(sessionCookie + "=")) {
        headers.append("set-cookie", [pair, ...attributes.filter(attribute => !/^\s*domain\s*=/i.test(attribute))].join(";"));
      }
    }
  } else {
    headers = new Headers();
    for (const key of ["content-type", "content-disposition", "content-encoding", "content-range", "accept-ranges", "retry-after", "content-language"]) {
      const value = upstream.get(key);
      if (value !== null) headers.set(key, value);
    }
    const type = headers.get("content-type")?.split(";", 1)[0].trim() ?? "";
    if (!safeApiTypes.test(type) || /\battachment\b/i.test(headers.get("content-disposition") ?? "")) {
      if (!safeApiTypes.test(type)) headers.set("content-type", "application/octet-stream");
      const disposition = headers.get("content-disposition");
      headers.set("content-disposition", disposition?.replace(/^[^;]*/, "attachment") ?? "attachment");
    }
    headers.set("content-security-policy", renderable);
    headers.set("cache-control", "no-store");
    headers.set("referrer-policy", "no-referrer");
  }
  headers.delete("clear-site-data");
  headers.delete("alt-svc");
  headers.delete("refresh");
  headers.delete("content-length");
  headers.set("x-content-type-options", "nosniff");
  if (location !== null) {
    headers.delete("location");
    const safe = redirect(location, target, prefix, origin);
    if (safe) headers.set("location", safe);
  }
  return headers;
}

function isDocument(request: Request): boolean {
  return (request.method === "GET" || request.method === "HEAD") &&
    (request.headers.get("sec-fetch-mode") === "navigate" ||
      (!request.headers.has("sec-fetch-dest") && /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(request.headers.get("accept") ?? "")));
}

const escapeHtml = (value: string) => value.replace(/[<>&"']/g, character => ({
  "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;",
})[character]!);

function gatewayProblem(request: Request, status: 401 | 502 | 503, key: "required" | "unavailable" | "missingOrigin" | "socket" | "upstream"): Response {
  const locale = gatewayLocale(request);
  const headers = new Headers({ "content-language": locale, vary: "Accept-Language", "cache-control": "no-store" });
  if (status === 401) headers.set("www-authenticate", "Bearer");
  return new Response(request.method === "HEAD" ? null : gatewayMessages[locale][key], { status, headers });
}

function html(request: Request, title: string, body: string, policy: string, status = 200, locale = gatewayLocale(request)): Response {
  return new Response(request.method === "HEAD" ? null : '<!doctype html><html lang="' + locale + '"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escapeHtml(title) + "</title>" + body + "</html>", {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "content-security-policy": policy, "cache-control": "no-store",
      "content-language": locale, vary: "Accept-Language",
      "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    },
  });
}

function wrappedApplication(request: Request, name: string, source: URL): Response {
  return html(request, name, '<style>html,body,iframe{box-sizing:border-box;width:100%;height:100%;margin:0;border:0;display:block}</style>' +
    '<iframe title="' + escapeHtml(name) + '" src="' + escapeHtml(source.href) + '" referrerpolicy="no-referrer" ' +
    'sandbox="allow-same-origin allow-scripts allow-forms allow-downloads allow-modals allow-popups" allow="fullscreen"></iframe>',
  "default-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; frame-src " + source.origin);
}

function localPath(value: unknown, origin: URL): string {
  if (typeof value === "string" && value.startsWith("/") && !/^\/[\\/]/.test(value)) {
    const path = new URL(value, origin);
    if (path.origin === origin.origin && path.pathname !== accessPath) return path.pathname + path.search;
  }
  return "/";
}

// The isolated origin cannot load the management UI's theme or stylesheets.
const tokenPageStyle = `<style>
  :root {
    color-scheme: light dark;
    --page: #f3f6f9; --card: #fff; --field: #fff; --line: #b9cddd;
    --ink: #111c24; --muted: #485b6a; --error: #b42c3c;
    --accent: #266bb5; --hover: #215794; --on-accent: #fff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --page: #0a0f14; --card: #151e28; --field: #0e141b; --line: #384c60;
      --ink: #ecf2f8; --muted: #9fb1c1; --error: #ff7a84;
      --accent: #76b8ff; --hover: #9acbff; --on-accent: #091625;
    }
  }
  body { margin: 18vh auto; padding: 0 1rem; max-width: 28rem; font: 1rem/1.5 system-ui, sans-serif;
    color: var(--ink); background: var(--page); overflow-wrap: anywhere }
  main { padding: clamp(1rem, 5vw, 1.5rem); background: var(--card); border: 1px solid var(--line);
    border-radius: 14px; box-shadow: 0 4px 16px #09162514 }
  h1 { margin: 0 0 1rem; font-size: 1.25rem }
  form { display: grid; grid-template-columns: minmax(0, 1fr); gap: .5rem; font-size: .875rem }
  label { color: var(--muted) }
  input, button { min-width: 0; min-height: 2.5rem; box-sizing: border-box; padding: .45rem .75rem;
    border: 1px solid var(--line); border-radius: 9px; font: inherit }
  input { font-size: 1rem; color: var(--ink); background: var(--field) }
  input:hover, input:focus { border-color: var(--accent) }
  input[aria-invalid] { border-color: var(--error) }
  [role="alert"] { color: var(--error) }
  button { margin-top: .5rem; font-weight: 600; cursor: pointer; border-color: transparent;
    background: var(--accent); color: var(--on-accent) }
  button:hover { background: var(--hover) }
  button:active { filter: brightness(.92) }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
</style>`;

function tokenPage(request: Request, route: ActiveRoute, origin: URL, returnPath: string, failed = false): Response {
  const locale = gatewayLocale(request);
  const messages = gatewayMessages[locale];
  const invalid = failed ? ' aria-invalid="true" aria-describedby="token-error"' : "";
  const error = failed ? '<span id="token-error" role="alert">' + escapeHtml(messages.invalid) + "</span>" : "";
  return html(request, route.name, tokenPageStyle + '<main><h1>' + escapeHtml(route.name) + "</h1>" +
    '<form method="post" action="' + accessPath + '"><label for="token">' + escapeHtml(messages.prompt) + "</label>" +
    '<input id="token" name="token" type="password" autocomplete="current-password" required maxlength="128"' + invalid + ">" + error +
    '<input name="return" type="hidden" value="' + escapeHtml(returnPath) + '"><button>' + escapeHtml(messages.submit) + '</button></form></main>',
  "default-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; form-action " + origin.origin, 401, locale);
}

function tokenMatches(expected: string | undefined, value: string | null): boolean {
  return Boolean(expected && value && value.length <= 128 && timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sha256(value), "hex")));
}

class MachineSocketProxy {
  private downstream?: ViewerSocket;
  private queue: Array<string | Uint8Array> = [];
  private queued = 0;
  private closed = false;

  private constructor(private upstream: WebSocket, private retired: AbortSignal) {
    upstream.binaryType = "arraybuffer";
    upstream.addEventListener("message", event => {
      const data: string | Uint8Array = typeof event.data === "string" ? event.data : new Uint8Array(event.data);
      if (this.downstream) this.forward(data);
      else {
        this.queued += typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
        if (this.queued <= 1024 * 1024 && this.queue.length < 256) this.queue.push(data);
        else this.close();
      }
    });
    upstream.addEventListener("close", event => this.closeDownstream(event.code === 1000 ? 1000 : 1011));
    upstream.addEventListener("error", () => this.closeDownstream(1011));
    retired.addEventListener("abort", this.revoke, { once: true });
  }

  static async connect(target: URL, headers: Headers, protocols: string[], retired: AbortSignal) {
    target.protocol = "ws:";
    const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string>; protocols: string[] }) => WebSocket;
    const upstream = new Socket(target.href, { headers: Object.fromEntries(headers), protocols });
    const proxy = new MachineSocketProxy(upstream, retired);
    try {
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error("Machine WebSocket 未建立"));
        const deadline = AbortSignal.any([retired, AbortSignal.timeout(5000)]);
        upstream.addEventListener("open", () => { deadline.removeEventListener("abort", abort); resolve(); }, { once: true });
        upstream.addEventListener("close", abort, { once: true });
        upstream.addEventListener("error", abort, { once: true });
        deadline.addEventListener("abort", abort, { once: true });
        if (deadline.aborted) abort();
      });
      if (proxy.closed || retired.aborted) throw new Error("Machine WebSocket 已关闭");
      return proxy;
    } catch (error) {
      proxy.close();
      throw error;
    }
  }

  get protocol() { return this.upstream.protocol; }
  private readonly revoke = () => { this.closeDownstream(1008); this.close(); };

  open(socket: ViewerSocket) {
    if (this.closed) return socket.close(1011);
    this.downstream = socket;
    for (const message of this.queue) this.forward(message);
    this.queue = [];
  }

  private forward(message: string | Uint8Array) {
    const socket = this.downstream;
    if (socket && (socket.getBufferedAmount() > 4 * 1024 * 1024 || socket.send(message) === 0)) this.revoke();
  }

  receive(message: string | Uint8Array<ArrayBuffer>) {
    if (this.upstream.readyState !== WebSocket.OPEN || this.upstream.bufferedAmount > 4 * 1024 * 1024) return this.revoke();
    this.upstream.send(message);
  }

  refresh() {}

  private closeDownstream(code: number) {
    this.closed = true;
    this.downstream?.close(code);
  }

  close() {
    this.closed = true;
    this.retired.removeEventListener("abort", this.revoke);
    this.downstream = undefined;
    this.queue = [];
    this.upstream.close();
  }
}

export class MachineWebGateway {
  private managementPort?: number;
  private sharedPort?: number;
  private sharedRetired = new AbortController();
  private routes = new Map<string, ActiveRoute>();
  private labels = new Map<string, ActiveRoute>();
  private listeners = new Map<number, Listener>();
  private ports = new Map<number, ActiveRoute>();
  private pending?: () => void;
  private readonly sessionKey = vaultRandomBytes(32);
  private readonly clock: Clock;
  private readonly managementOrigin?: URL;
  private readonly applicationOrigin?: URL;
  private readonly isolatedOrigin?: URL;
  private readonly isolatedDomain?: string;

  constructor(private readonly options: MachineGatewayOptions = {}) {
    this.clock = options.clock ?? new SystemClock();
    this.managementPort = options.managementPort || undefined;
    this.managementOrigin = configuredOrigin(options.managementOrigin ?? process.env.MAO_MACHINE_MANAGEMENT_ORIGIN);
    this.applicationOrigin = configuredOrigin(options.applicationOrigin ?? process.env.MAO_MACHINE_APPS_ORIGIN);
    const template = options.isolatedOriginTemplate ?? process.env.MAO_MACHINE_ORIGIN_TEMPLATE;
    if (template) {
      const marker = machineBrowserLabel("origin-template");
      const origin = configuredOrigin(template.replace("{machine}", marker));
      const domain = origin?.hostname.slice(marker.length) ?? "";
      if (!origin || !origin.hostname.startsWith(marker + ".") || origin.protocol !== "https:"
        || this.managementOrigin?.hostname.endsWith(domain)
        || this.applicationOrigin?.hostname.endsWith(domain)) {
        throw new Error("Machine 隔离来源须使用独立域名和 HTTPS，主机名第一段为 {machine}");
      }
      this.isolatedOrigin = origin;
      this.isolatedDomain = domain;
    }
  }

  setManagementPort(port: number): void {
    requirePort(port);
    if (this.listeners.has(port)) throw new Error("Machine 网关端口与管理端口冲突");
    this.managementPort = port;
  }

  prepare(config: MachineGatewayConfig): { activate(): void; discard(): void } {
    if (this.pending) throw new Error("Machine 网关配置正在更新");
    const nextPorts = new Map<number, ActiveRoute>();
    const nextRoutes = new Map<string, ActiveRoute>();
    const nextLabels = new Map<string, ActiveRoute>();
    const nextPaths = new Set<string>();
    const desired = new Set<number>();
    const reserve = (value: number) => {
      requirePort(value);
      if (value === this.managementPort || desired.has(value)) throw new Error("Machine 网关端口冲突");
      desired.add(value);
    };
    if (config.sharedPort !== undefined) reserve(config.sharedPort);
    for (const route of config.routes) {
      const path = route.path === undefined ? undefined : normalizeMachineGatewayPath(route.path);
      const onSharedPort = route.onSharedPort ?? (path !== undefined);
      if (!path && (route.onManagementPort || onSharedPort)) throw new Error("Machine 子路径不能为空");
      const mappedPath = route.onManagementPort || onSharedPort ? path : undefined;
      if (nextRoutes.has(route.machineId) || mappedPath && [...nextPaths].some(existing => mappedPath.startsWith(existing) || existing.startsWith(mappedPath))) {
        throw new Error("Machine 网关子路径冲突");
      }
      if (route.port !== undefined) reserve(route.port);
      if (route.upstreamPort !== undefined) {
        requirePort(route.upstreamPort);
        if (route.upstreamPort === this.managementPort || route.upstreamPort === route.port) throw new Error("Machine 上游端口冲突");
      }
      if (route.access !== "machine" && route.access !== "token") throw new Error("Machine 网关鉴权模式无效");
      if (route.tokenDigest !== undefined && !/^[0-9a-f]{64}$/.test(route.tokenDigest)) throw new Error("Machine 访问凭据无效");
      const old = this.routes.get(route.machineId);
      const same = old && old.path === path && old.onManagementPort === route.onManagementPort
        && old.onSharedPort === onSharedPort
        && old.port === route.port && old.upstreamPort === route.upstreamPort && old.authorizeUpstream === route.authorizeUpstream
        && old.access === route.access && old.tokenDigest === route.tokenDigest;
      const active = { ...route, path, onSharedPort, browserLabel: machineBrowserLabel(route.machineId), retired: same ? old.retired : new AbortController() };
      nextRoutes.set(route.machineId, active);
      nextLabels.set(active.browserLabel, active);
      if (mappedPath) nextPaths.add(mappedPath);
      if (route.port !== undefined) nextPorts.set(route.port, active);
    }
    for (const route of nextRoutes.values()) {
      if (route.upstreamPort !== undefined && desired.has(route.upstreamPort)) throw new Error("Machine 上游端口冲突");
    }
    const nextListeners = new Map<number, Listener>();
    const created: Listener[] = [];
    let finished = false;
    const discard = () => {
      if (finished) return;
      finished = true;
      this.pending = undefined;
      for (const listener of created) void listener.stop(true);
    };
    this.pending = discard;
    try {
      for (const port of desired) {
        const existing = this.listeners.get(port);
        const listener = existing ?? Bun.serve({
          port, hostname: this.options.hostname ?? "127.0.0.1", websocket: viewerWebSocket,
          fetch: (request, server) => this.handleApplication(request, server, port),
        });
        if (!existing) created.push(listener);
        nextListeners.set(port, listener);
      }
    } catch {
      discard();
      throw new Error("Machine 网关端口绑定失败");
    }
    return {
      discard,
      activate: () => {
        if (finished) return;
        finished = true;
        this.pending = undefined;
        for (const [id, previous] of this.routes) {
          if (nextRoutes.get(id)?.retired !== previous.retired) previous.retired.abort();
        }
        if (this.sharedPort !== config.sharedPort) {
          this.sharedRetired.abort();
          this.sharedRetired = new AbortController();
        }
        for (const [port, listener] of this.listeners) {
          if (!nextListeners.has(port)) void listener.stop(true);
        }
        this.routes = nextRoutes;
        this.labels = nextLabels;
        this.ports = nextPorts;
        this.sharedPort = config.sharedPort;
        this.listeners = nextListeners;
      },
    };
  }

  replace(config: MachineGatewayConfig): void {
    this.prepare(config).activate();
  }

  close(): void {
    this.pending?.();
    this.sharedRetired.abort();
    for (const route of this.routes.values()) route.retired.abort();
    for (const listener of this.listeners.values()) void listener.stop(true);
    this.routes.clear();
    this.ports.clear();
    this.labels.clear();
    this.listeners.clear();
    this.sharedPort = undefined;
  }

  async handleManagement(request: Request, server: GatewayServer): Promise<Match> {
    const url = new URL(request.url);
    const label = this.isolationLabel(url.hostname);
    const isolated = label ? this.labels.get(label) : undefined;
    const hostname = url.hostname.replace(/\.$/, "");
    if (this.isolatedDomain && hostname.endsWith(this.isolatedDomain)) {
      if (isolated?.onManagementPort) return { matched: true, response: await this.isolatedRoute(request, server, url, isolated) };
      if (isolated?.onSharedPort && this.sharedPort !== undefined) {
        return { matched: true, response: await this.isolatedRoute(request, server, url, isolated, { shared: true }) };
      }
      return { matched: true, response: new Response(null, { status: 404 }) };
    }
    if (label) {
      return { matched: true, response: await this.isolatedRoute(request, server, url, isolated?.onManagementPort ? isolated : undefined) };
    }
    if (hostname === this.applicationOrigin?.hostname && url.host !== this.managementOrigin?.host) {
      const response = url.host === this.applicationOrigin.host
        ? await this.handleShared(request, server, url)
        : new Response(null, { status: 421 });
      return { matched: true, response };
    }
    if (this.crossesManagementBoundary(request, url)) {
      return { matched: true, response: new Response(null, { status: 403 }) };
    }
    const route = [...this.routes.values()].find(candidate => candidate.onManagementPort && matchesPath(candidate, url.pathname));
    if (!route) return { matched: false };
    return { matched: true, response: await this.expose(request, server, url, route, "management", this.managementPort) };
  }

  private async handleApplication(request: Request, server: GatewayServer, port: number): Promise<Response | undefined> {
    const url = new URL(request.url);
    const independent = this.ports.get(port);
    const label = this.isolationLabel(url.hostname);
    if (label) {
      const route = this.labels.get(label);
      if (independent) return await this.isolatedRoute(request, server, url, independent === route ? route : undefined, { port });
      return await this.isolatedRoute(request, server, url, port === this.sharedPort && route?.onSharedPort ? route : undefined, { shared: true });
    }
    if (independent) return await this.expose(request, server, url, independent, "independent", port);
    if (port !== this.sharedPort) return new Response(null, { status: 503 });
    return await this.handleShared(request, server, url);
  }

  private async handleShared(request: Request, server: GatewayServer, url: URL): Promise<Response | undefined> {
    if (this.sharedPort === undefined) return new Response(null, { status: 404 });
    const route = [...this.routes.values()].find(candidate => candidate.onSharedPort && matchesPath(candidate, url.pathname));
    return route ? await this.expose(request, server, url, route, "shared", this.sharedPort) : new Response(null, { status: 404 });
  }

  private isolationLabel(host: string): string | undefined {
    const dot = host.indexOf(".");
    if (dot < 0) return undefined;
    const label = host.slice(0, dot);
    const domain = host.slice(dot);
    if (appHostLabel.test(label) && (domain === ".localhost" || domain === this.isolatedDomain)) return label;
  }

  private crossesManagementBoundary(request: Request, url: URL): boolean {
    for (const key of ["origin", "referer"]) {
      const value = request.headers.get(key);
      if (!value) continue;
      try {
        const source = new URL(value);
        if (this.isolationLabel(source.hostname)) return true;
        if (this.ports.has(Number(source.port)) && source.origin !== url.origin && loopbackHosts.has(source.hostname)) return true;
      } catch { /* Ignore syntactically invalid metadata. */ }
    }
    const site = request.headers.get("sec-fetch-site");
    if ((site === "cross-site" || site === "same-site") && this.routes.size > 0 && url.pathname.startsWith("/api/")) {
      return !process.env.MAO_CORS_ORIGIN || request.headers.get("origin") !== process.env.MAO_CORS_ORIGIN;
    }
    return false;
  }

  private async isolatedRoute(request: Request, server: GatewayServer, url: URL, route?: ActiveRoute,
    exposure: { port?: number; shared?: boolean } = {}): Promise<Response | undefined> {
    if (!route) return new Response(null, { status: 404 });
    const expected = this.isolatedOrigin
      ? this.isolatedOrigin.hostname.replace(/^[^.]+/, route.browserLabel)
      : route.browserLabel + ".localhost";
    if (url.hostname !== expected) return new Response(null, { status: 421 });
    const origin = this.isolatedOrigin ? new URL(this.isolatedOrigin.origin) : new URL(url.origin);
    origin.hostname = expected;
    if (exposure.port !== undefined) origin.port = String(exposure.port);
    if (url.host !== origin.host) return new Response(null, { status: 421 });
    return await this.proxy(request, server, route, url.pathname, origin, "", true, exposure.shared);
  }

  private async expose(request: Request, server: GatewayServer, url: URL, route: ActiveRoute, exposure: Exposure, port?: number) {
    const configured = exposure === "management" ? this.managementOrigin : this.applicationOrigin;
    const origin = new URL(configured?.origin ?? url.origin);
    if (configured && exposure === "independent" && port !== undefined) origin.port = String(port);
    if (!(configured ? url.host === origin.host : loopbackHosts.has(url.hostname))) return new Response(null, { status: 421 });
    const prefix = exposure === "independent" ? "" : route.path?.slice(0, -1) ?? "";
    const path = url.pathname.slice(prefix.length) || "/";
    if (isDocument(request)) {
      if (!route.upstreamPort) return gatewayProblem(request, 503, "unavailable");
      if (!this.isolatedOrigin && !loopbackHosts.has(url.hostname)) return gatewayProblem(request, 503, "missingOrigin");
      const source = this.isolatedOrigin ? new URL(this.isolatedOrigin.origin) : new URL("http://localhost");
      source.hostname = this.isolatedOrigin ? this.isolatedOrigin.hostname.replace(/^[^.]+/, route.browserLabel) : route.browserLabel + ".localhost";
      if (port && (!this.isolatedOrigin || exposure === "independent")) source.port = String(port);
      source.pathname = path;
      source.search = url.search;
      if (exposure === "independent") return new Response(null, { status: 307, headers: { location: source.href, "cache-control": "no-store" } });
      return wrappedApplication(request, route.name, source);
    }
    const destination = request.headers.get("sec-fetch-dest");
    if (destination && !["empty", "image", "audio", "video"].includes(destination)) return new Response(null, { status: 403 });
    return await this.proxy(request, server, route, path, origin, prefix, false, exposure === "shared");
  }

  private cookieSignature(route: ActiveRoute, until: string): string {
    return createHmac("sha256", this.sessionKey).update(JSON.stringify([route.machineId, route.tokenDigest, until])).digest("hex");
  }

  private session(request: Request, route: ActiveRoute): boolean {
    if (!route.tokenDigest) return false;
    const cookie = (request.headers.get("cookie") ?? "").split(";").map(value => value.trim())
      .find(value => value.startsWith(sessionCookie + "="));
    const [until, signature] = (cookie?.slice(sessionCookie.length + 1) ?? "").split(".");
    if (!/^\d{13}$/.test(until) || Number(until) <= this.clock.now().getTime() || !/^[0-9a-f]{64}$/.test(signature ?? "")) return false;
    return timingSafeEqual(Buffer.from(this.cookieSignature(route, until), "hex"), Buffer.from(signature, "hex"));
  }

  private async issueSession(request: Request, route: ActiveRoute, origin: URL): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    if (request.headers.get("origin") !== origin.origin || !secureTransport(origin)) return new Response(null, { status: 403 });
    if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return new Response(null, { status: 415 });
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    let size = 0;
    let body = "";
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) { await reader.cancel(); return new Response(null, { status: 413 }); }
      body += decoder.decode(value, { stream: true });
    }
    const fields = new URLSearchParams(body + decoder.decode());
    const returnPath = localPath(fields.get("return"), origin);
    if (!tokenMatches(route.tokenDigest, fields.get("token"))) return tokenPage(request, route, origin, returnPath, true);
    const seconds = 8 * 60 * 60;
    const until = String(this.clock.now().getTime() + seconds * 1000);
    const cookie = sessionCookie + "=" + until + "." + this.cookieSignature(route, until) +
      "; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=" + seconds;
    return new Response(null, { status: 303, headers: { location: returnPath, "set-cookie": cookie, "cache-control": "no-store" } });
  }

  private async proxy(request: Request, server: GatewayServer, route: ActiveRoute, path: string, origin: URL, prefix: string, isolated: boolean, shared = false) {
    const retired = shared ? AbortSignal.any([route.retired.signal, this.sharedRetired.signal]) : route.retired.signal;
    if (!route.upstreamPort || retired.aborted) return gatewayProblem(request, 503, "unavailable");
    if (route.access === "token") {
      if (isolated && path === accessPath) return await this.issueSession(request, route, origin);
      const token = request.headers.get("x-machine-token") ?? request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? null;
      if (!tokenMatches(route.tokenDigest, token) && !(isolated && this.session(request, route))) {
        if (isolated && isDocument(request)) return tokenPage(request, route, origin, path + new URL(request.url).search);
        return gatewayProblem(request, 401, "required");
      }
    }
    const target = new URL("http://127.0.0.1:" + route.upstreamPort);
    target.pathname = path;
    target.search = new URL(request.url).search;
    const headers = requestHeaders(request, origin, prefix, isolated, route.access);
    if (route.authorizeUpstream && !route.authorizeUpstream(headers)) return gatewayProblem(request, 503, "unavailable");
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const browserOrigin = request.headers.get("origin");
      if (!isolated && browserOrigin && browserOrigin !== origin.origin) return new Response(null, { status: 403 });
      const protocols = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map(value => value.trim()).filter(Boolean);
      if (protocols.length > 32 || protocols.some(value => !wsProtocol.test(value))) return new Response(null, { status: 400 });
      try {
        const socket = await MachineSocketProxy.connect(target, headers, protocols, retired);
        if (server.upgrade(request, { data: { viewer: socket }, headers: socket.protocol ? { "sec-websocket-protocol": socket.protocol } : {} })) return;
        socket.close();
        return new Response(null, { status: 400 });
      } catch { return gatewayProblem(request, 502, "socket"); }
    }
    server.timeout(request, 0);
    const options = {
      headers, method: request.method, body: request.body, redirect: "manual" as const, decompress: false,
      signal: AbortSignal.any([request.signal, retired]), proxy: "",
    };
    try {
      const upstream = await fetch(target.href, options);
      return new Response(request.method === "HEAD" || bodyless.has(upstream.status) ? null : upstream.body, {
        status: upstream.status, headers: responseHeaders(upstream, target, origin, prefix, isolated),
      });
    } catch { return gatewayProblem(request, 502, "upstream"); }
  }
}
