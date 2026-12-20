import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { viewerWebSocket, type ViewerSocket } from "../src/browser-socket";
import { machineBrowserLabel, MachineWebGateway } from "../src/machine-web-gateway";
import { locales, type Locale } from "../../shared/locales";
import { getActivePlatformSettings } from "../src/platform-settings";

const host = "127.0.0.1";
const label = (id: string) => machineBrowserLabel(id) + ".localhost";
const url = (port: number, path: string) => "http://" + host + ":" + port + path;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function freePorts(count: number) {
  const reservations = Array.from({ length: count }, () => Bun.serve({ port: 0, hostname: host, fetch: () => new Response(null) }));
  const ports = reservations.map(server => server.port);
  await Promise.all(reservations.map(server => server.stop(true)));
  return ports;
}

async function setup(options?: ConstructorParameters<typeof MachineWebGateway>[0]) {
  const gateway = new MachineWebGateway(options);
  const admin = Bun.serve({
    port: 0, hostname: host, websocket: viewerWebSocket,
    async fetch(request, server) {
      const match = await gateway.handleManagement(request, server);
      return match.matched ? match.response : new Response("admin");
    },
  });
  gateway.setManagementPort(admin.port);
  const backend = Bun.serve({
    port: 0, hostname: host, websocket: viewerWebSocket,
    async fetch(request, server) {
      const { pathname, search } = new URL(request.url);
      if (pathname === "/socket") {
        let peer: ViewerSocket | undefined;
        if (server.upgrade(request, { data: { viewer: {
          open(socket) { peer = socket; socket.send("opened"); },
          receive(message) { peer?.send(message); },
          refresh() {},
          close() { peer = undefined; },
        } }, headers: { "sec-websocket-protocol": "echo" } })) return;
        return new Response(null, { status: 400 });
      }
      if (pathname === "/download") return new Response("<script>document.write('app')</script>", { headers: {
        "content-type": "text/html", "content-disposition": "attachment; filename=machine.html", "clear-site-data": '"storage"',
      } });
      if (pathname === "/redirect") return new Response(null, { status: 302, headers: { location: "/next?one=1" } });
      if (pathname === "/stream") {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode("data: live\n\n"));
            setTimeout(() => { try { controller.close(); } catch { /* Client disconnected. */ } }, 50);
          },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({
        pathname, search, prefix: request.headers.get("x-forwarded-prefix"), authorization: request.headers.get("authorization"),
        cookie: request.headers.get("cookie"), host: request.headers.get("x-forwarded-host"),
        body: request.body ? await request.text() : null,
      }, { headers: { "set-cookie": "app=yes; Domain=.localhost; Path=/" } });
    },
  });
  const [sharedPort, independentPort] = await freePorts(2);
  const route = { machineId: "orders", name: "Orders", path: "/orders", onManagementPort: true,
    port: independentPort, upstreamPort: backend.port, access: "machine" as const };
  return {
    gateway, route, sharedPort, independentPort, admin, backend,
    close() { gateway.close(); void admin.stop(true); void backend.stop(true); },
  };
}

test("management, shared and independent listeners route the same Machine and isolate executable content", async () => {
  const { gateway, route, sharedPort, independentPort, admin, close } = await setup();
  try {
    gateway.replace({ routes: [route], sharedPort });
    for (const [port, path, prefix] of [[admin.port, "/orders/nested?x=1", "/orders"], [sharedPort, "/orders/nested?x=1", "/orders"],
      [independentPort, "/nested?x=1", null]] as const) {
      const response = await fetch(url(port, path), { headers: {
        authorization: "Bearer management-secret", cookie: "control=secret", "x-forwarded-host": "wrong.example.com",
      } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ pathname: "/nested", search: "?x=1", prefix, authorization: null, cookie: null, host: host + ":" + port });
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    const wrapper = await fetch(url(admin.port, "/orders/deep?keep=yes"), { headers: { accept: "text/html" } });
    expect(await wrapper.text()).toContain("http://" + label("orders") + ":" + admin.port + "/deep?keep=yes");
    expect(wrapper.headers.get("content-security-policy")).toContain("frame-src http://" + label("orders"));
    const isolated = await fetch(url(admin.port, "/deep?keep=yes"), { headers: { host: label("orders") + ":" + admin.port } });
    expect(await isolated.json()).toMatchObject({ pathname: "/deep", search: "?keep=yes" });
    expect(isolated.headers.get("set-cookie")).toBe("app=yes; Path=/");
    expect((await fetch(url(admin.port, "/api/v1/important"), { headers: { origin: "http://" + label("orders") + ":" + admin.port } })).status).toBe(403);
    expect((await fetch(url(admin.port, "/api/v1/important"), { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(await (await fetch(url(admin.port, "/orders-old"))).text()).toBe("admin");
    expect((await fetch(url(admin.port, "/"), { headers: { host: label("unknown") + ":" + admin.port } })).status).toBe(404);
    const download = await fetch(url(admin.port, "/orders/download"));
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("clear-site-data")).toBeNull();
    expect(download.headers.get("content-disposition")).toBe("attachment; filename=machine.html");
    expect((await fetch(url(admin.port, "/orders/download"), { headers: { "sec-fetch-dest": "script" } })).status).toBe(403);
    const direct = await fetch(url(independentPort, "/nested"), { headers: { accept: "text/html" }, redirect: "manual" });
    expect(direct.headers.get("location")).toBe("http://" + label("orders") + ":" + independentPort + "/nested");
    const selfManaged = await fetch(url(sharedPort, "/orders"), { headers: {
      authorization: "Bearer control-token", "x-machine-authorization": "Bearer orders-token",
    } });
    expect(await selfManaged.json()).toMatchObject({ authorization: "Bearer orders-token" });
  } finally { close(); }
});

test("an independent-port mapping stays separate from path mappings and browser origins", async () => {
  const { gateway, route, sharedPort, independentPort, admin, close } = await setup();
  try {
    const portOnly = { ...route, path: undefined, onManagementPort: false, onSharedPort: false };
    const pathOnly = { ...route, machineId: "reports", port: undefined };
    gateway.replace({ routes: [portOnly, pathOnly], sharedPort });

    const independent = await fetch(url(independentPort, "/report-data"));
    expect(await independent.json()).toMatchObject({ pathname: "/report-data", prefix: null });
    expect(await (await fetch(url(admin.port, "/orders"))).json()).toMatchObject({ pathname: "/", prefix: "/orders" });
    expect(await (await fetch(url(sharedPort, "/orders"))).json()).toMatchObject({ pathname: "/", prefix: "/orders" });
    expect((await fetch(url(sharedPort, "/"), { headers: { host: label(route.machineId) + ":" + sharedPort } })).status).toBe(404);
    expect((await fetch(url(admin.port, "/"), { headers: { host: label(route.machineId) + ":" + admin.port } })).status).toBe(404);

    gateway.replace({ routes: [{ ...route, port: undefined, onSharedPort: false }], sharedPort });
    expect(await (await fetch(url(admin.port, "/orders"))).json()).toMatchObject({ prefix: "/orders" });
    expect((await fetch(url(sharedPort, "/orders"))).status).toBe(404);
  } finally { close(); }
});

test("an externally configured hostname preserves the approved independent HTTPS port", async () => {
  const { gateway, route, sharedPort, independentPort, close } = await setup({
    managementOrigin: "https://control.example.com", applicationOrigin: "https://apps.example.net",
    isolatedOriginTemplate: "https://{machine}.apps.example.net",
  });
  try {
    gateway.replace({ routes: [route], sharedPort });
    const alias = machineBrowserLabel(route.machineId) + ".apps.example.net:" + independentPort;
    const publicHost = "apps.example.net:" + independentPort;
    const publicHttp = await fetch(url(independentPort, "/data"), { headers: { host: publicHost } });
    expect(await publicHttp.json()).toMatchObject({ host: publicHost });
    const direct = await fetch(url(independentPort, "/catalog"), {
      headers: { host: publicHost, accept: "text/html" }, redirect: "manual",
    });
    expect(direct.headers.get("location")).toBe("https://" + alias + "/catalog");
    const isolated = await fetch(url(independentPort, "/catalog"), { headers: { host: alias } });
    expect(await isolated.json()).toMatchObject({ host: alias, pathname: "/catalog" });
    expect((await fetch(url(independentPort, "/catalog"), { headers: { host: "spoof.example.net:" + independentPort } })).status).toBe(421);
  } finally { close(); }
});

test("a fixed production proxy serves each approved exposure across shared port changes", { timeout: 15_000 }, async () => {
  const managementHost = "control.example.com";
  const appsHost = "apps.example.net";
  const { gateway, route, sharedPort, independentPort, admin, close } = await setup({
    managementOrigin: "https://" + managementHost,
    applicationOrigin: "https://" + appsHost,
    isolatedOriginTemplate: "https://{machine}." + appsHost,
  });
  const routes = [
    { ...route, port: undefined },
    { ...route, machineId: "reports", path: "/reports", onManagementPort: false, port: undefined },
    { ...route, machineId: "stock", path: "/stock", onManagementPort: false },
  ];
  const browserHost = (id: string) => machineBrowserLabel(id) + "." + appsHost;
  const request = (hostname: string, path: string, accept = "application/json", port = admin.port) =>
    fetch(url(port, path), { headers: { host: hostname, accept }, redirect: "manual" });
  try {
    gateway.replace({ routes });
    expect(await (await request(managementHost, "/orders/deep?keep=yes", "text/html")).text())
      .toContain("https://" + browserHost("orders") + "/deep?keep=yes");
    expect(await (await request(browserHost("orders"), "/deep?keep=yes")).json()).toMatchObject({
      pathname: "/deep", search: "?keep=yes", host: browserHost("orders"),
    });
    expect((await request(browserHost("reports"), "/deep")).status).toBe(404);
    expect((await request(browserHost("stock"), "/deep")).status).toBe(404);
    expect((await request(appsHost, "/orders/deep")).status).toBe(404);
    expect((await request(browserHost("stock") + ":" + independentPort, "/deep", undefined, independentPort)).status).toBe(200);
    expect((await request(browserHost("orders") + ":" + independentPort, "/deep", undefined, independentPort)).status).toBe(404);
    expect((await request("unknown." + appsHost, "/api/v1/important")).status).toBe(404);
    expect((await request("unknown." + appsHost + ".", "/api/v1/important")).status).toBe(404);
    expect((await request(appsHost + ".", "/api/v1/important")).status).toBe(421);

    gateway.replace({ routes, sharedPort });
    const reports = await request(appsHost, "/reports/deep?keep=yes", "text/html");
    expect(await reports.text()).toContain("https://" + browserHost("reports") + "/deep?keep=yes");
    expect((await request(browserHost("reports"), "/deep?keep=yes")).status).toBe(200);
    expect(await (await request(managementHost, "/reports/deep")).text()).toBe("admin");
    expect((await request(appsHost, "/api/v1/important")).status).toBe(404);
    expect(await (await request(appsHost, "/reports/deep")).json()).toMatchObject({ pathname: "/deep", prefix: "/reports" });

    const [replacement] = await freePorts(1);
    gateway.replace({ routes, sharedPort: replacement });
    expect((await request(appsHost, "/reports/deep")).status).toBe(200);
    expect((await request(browserHost("reports"), "/deep")).status).toBe(200);
    gateway.replace({ routes });
    expect((await request(browserHost("orders"), "/deep")).status).toBe(200);
    expect((await request(browserHost("reports"), "/deep")).status).toBe(404);
    expect((await request(browserHost("stock") + ":" + independentPort, "/deep", undefined, independentPort)).status).toBe(200);
  } finally { close(); }
});

test("reconfiguring only the shared port keeps management and independent WebSockets connected", { timeout: 15_000 }, async () => {
  const appsHost = "apps.example.net";
  const { gateway, route, sharedPort, independentPort, admin, close } = await setup({
    managementOrigin: "https://control.example.com",
    applicationOrigin: "https://" + appsHost,
    isolatedOriginTemplate: "https://{machine}." + appsHost,
  });
  const routes = [route, { ...route, machineId: "reports", path: "/reports", onManagementPort: false, port: undefined }];
  const Socket = WebSocket as unknown as new (url: string, options: { headers: { host: string }; protocols: string[] }) => WebSocket;
  const sockets: WebSocket[] = [];
  const nextMessage = (socket: WebSocket) => new Promise<string>((resolve, reject) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
    socket.addEventListener("close", () => reject(new Error("WebSocket closed")), { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const connect = async (port: number, hostname: string, path: string) => {
    const socket = new Socket("ws://" + host + ":" + port + path, { headers: { host: hostname }, protocols: ["echo"] });
    sockets.push(socket);
    expect(await nextMessage(socket)).toBe("opened");
    return socket;
  };
  const expectEcho = async (socket: WebSocket) => {
    const response = nextMessage(socket);
    socket.send("still connected");
    expect(await response).toBe("still connected");
  };
  try {
    gateway.replace({ routes, sharedPort });
    const [management, independent, shared, sharedBrowser] = await Promise.all([
      connect(admin.port, "control.example.com", "/orders/socket"),
      connect(independentPort, appsHost + ":" + independentPort, "/socket"),
      connect(admin.port, appsHost, "/reports/socket"),
      connect(admin.port, machineBrowserLabel("reports") + "." + appsHost, "/socket"),
    ]);
    const closed = [shared, sharedBrowser].map(socket =>
      new Promise<number>(resolve => socket.addEventListener("close", event => resolve(event.code), { once: true })));
    const [replacement] = await freePorts(1);
    gateway.replace({ routes, sharedPort: replacement });
    expect(await Promise.all(closed)).toEqual([1008, 1008]);
    await Promise.all([expectEcho(management), expectEcho(independent)]);
    gateway.replace({ routes });
    await Promise.all([expectEcho(management), expectEcho(independent)]);
  } finally {
    for (const socket of sockets) socket.close();
    close();
  }
});

test("redirects, streaming request bodies, SSE and WebSocket stay on approved routes", { timeout: 15_000 }, async () => {
  const { gateway, route, sharedPort, admin, close } = await setup();
  try {
    gateway.replace({ routes: [route], sharedPort });
    const upstreamRedirect = await fetch(url(admin.port, "/orders/redirect"), { redirect: "manual" });
    expect(upstreamRedirect.headers.get("location")).toBe(url(admin.port, "/orders/next?one=1"));
    const upload = await fetch(url(sharedPort, "/orders/create"), {
      method: "POST", body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode("upload"));
        controller.close();
      } }),
    });
    expect(await upload.json()).toMatchObject({ body: "upload" });
    const stream = await fetch(url(admin.port, "/orders/stream"));
    expect(stream.headers.get("content-type")).toBe("text/event-stream");
    expect(await stream.text()).toBe("data: live\n\n");
    const websocket = new WebSocket(url(admin.port, "/orders/socket").replace("http:", "ws:"), ["echo"]);
    const received = await new Promise<string[]>((resolve, reject) => {
      const messages: string[] = [];
      websocket.addEventListener("message", ({ data }) => {
        messages.push(String(data));
        if (messages.length === 1) websocket.send("ping");
        if (messages.length === 2) resolve(messages);
      });
      websocket.addEventListener("error", () => reject(new Error("WebSocket failed")));
    });
    expect(received).toEqual(["opened", "ping"]);
    websocket.binaryType = "arraybuffer";
    const frame = new Promise<ArrayBuffer>((resolve, reject) => {
      websocket.addEventListener("message", event => resolve(event.data), { once: true });
      websocket.addEventListener("close", () => reject(new Error("WebSocket closed before binary echo")), { once: true });
    });
    websocket.send(new Uint8Array([1, 0, 255, 254, 2]).subarray(1, 4));
    expect([...new Uint8Array(await frame)]).toEqual([0, 255, 254]);
    expect(websocket.protocol).toBe("echo");
    const disconnected = new Promise<number>(resolve => websocket.addEventListener("close", event => resolve(event.code), { once: true }));
    gateway.replace({ routes: [], sharedPort });
    expect(await disconnected).toBe(1008);
    expect(await (await fetch(url(admin.port, "/orders"), { signal: AbortSignal.timeout(2000) })).text()).toBe("admin");
  } finally { close(); }
});

test("Machine access pages negotiate all nine languages without translating application data", async () => {
  const { gateway, route, admin, close } = await setup();
  const buttons: Record<Locale, string> = {
    "zh-CN": "访问", "en-US": "Open", "ja-JP": "開く", "ko-KR": "열기", "fr-FR": "Ouvrir",
    "de-DE": "Öffnen", "es-ES": "Abrir", "pt-BR": "Acessar", "ru-RU": "Открыть",
  };
  const isolatedHost = label(route.machineId) + ":" + admin.port;
  const protectedRoute = { ...route, name: "Orders & 账单", access: "token" as const, tokenDigest: digest("fixture") };
  try {
    gateway.replace({ routes: [protectedRoute] });
    for (const locale of locales) {
      const page = await fetch(url(admin.port, "/"), { headers: {
        host: isolatedHost, accept: "text/html", "accept-language": "it, de;q=0, ja;q=0.1, " + locale + ";q=0.9",
      } });
      expect(page.status).toBe(401);
      expect(page.headers.get("content-language")).toBe(locale);
      expect(page.headers.get("vary")).toBe("Accept-Language");
      expect(page.headers.get("content-security-policy")).toContain("form-action http://" + isolatedHost);
      const body = await page.text();
      expect(body).toContain('<html lang="' + locale + '">');
      expect(body).toContain("<button>" + buttons[locale] + "</button>");
      expect(body).toContain("Orders &amp; 账单");
      expect(body).toContain('<label for="token">');
      expect(body).toContain('<input id="token" name="token" type="password" autocomplete="current-password" required maxlength="128">');
      expect(body).not.toContain('id="token-error"');
      expect(body).toContain("prefers-color-scheme: dark");
      expect(body).toContain("overflow-wrap: anywhere");
      expect(body).toContain("input:focus-visible");
      expect(body).toContain("button:focus-visible");
    }
    const failed = await fetch(url(admin.port, "/.mao-machine/access"), {
      method: "POST", headers: { host: isolatedHost, origin: "http://" + isolatedHost, "accept-language": "fr-CA" },
      body: new URLSearchParams({ token: "wrong", return: "/" }),
    });
    expect(failed.status).toBe(401);
    const errorPage = await failed.text();
    expect(errorPage).toContain("Jeton d’accès invalide");
    expect(errorPage).toContain('<label for="token">Saisissez le jeton d’accès à cette Machine</label>');
    expect(errorPage).toContain('aria-invalid="true" aria-describedby="token-error"');
    expect(errorPage).toContain('<span id="token-error" role="alert">Jeton d’accès invalide</span>');
    const rejected = await fetch(url(admin.port, "/orders"), { headers: { "accept-language": "pt" } });
    expect(rejected.headers.get("www-authenticate")).toBe("Bearer");
    expect(await rejected.text()).toContain("requer um token de acesso");
    const wrapper = await fetch(url(admin.port, "/orders"), { method: "HEAD", headers: { accept: "text/html", "accept-language": "de;q=0, xx, fr;q=bad" } });
    expect(wrapper.headers.get("content-language")).toBe(getActivePlatformSettings().uiLocale);
    expect(await wrapper.text()).toBe("");
    const api = await fetch(url(admin.port, "/orders/original"), { headers: { "accept-language": "ru", "x-machine-token": "fixture" } });
    expect(api.headers.has("content-language")).toBe(false);
    expect(await api.json()).toMatchObject({ pathname: "/original" });
    gateway.replace({ routes: [{ ...route, upstreamPort: undefined }] });
    const waiting = await fetch(url(admin.port, "/orders"), { headers: { "accept-language": "es-MX" } });
    expect(waiting.status).toBe(503);
    expect(await waiting.text()).toContain("aún no está listo");
  } finally { close(); }
});

test("route changes reserve ports before activation and enforce Machine-specific access", async () => {
  const { gateway, route, sharedPort, admin, close } = await setup();
  const occupied = Bun.serve({ port: 0, hostname: host, fetch: () => new Response("occupied") });
  try {
    const token = "a-machine-access-token";
    const protectedRoute = { ...route, access: "token" as const, tokenDigest: digest(token) };
    gateway.replace({ routes: [protectedRoute], sharedPort });
    expect(() => gateway.replace({ routes: [protectedRoute], sharedPort: occupied.port })).toThrow("端口");
    expect(() => gateway.replace({ routes: [protectedRoute, { ...protectedRoute, machineId: "different", path: "/orders/deep", port: undefined }], sharedPort })).toThrow("路径");
    expect(() => gateway.replace({ routes: [{ ...protectedRoute, path: "/api/v1" }], sharedPort })).toThrow("路径");
    expect(() => gateway.replace({ routes: [{ ...protectedRoute, path: "/healthz" }], sharedPort })).toThrow("路径");
    expect(() => gateway.replace({ routes: [{ ...protectedRoute, path: "/readyz" }], sharedPort })).toThrow("路径");
    const [replacement] = await freePorts(1);
    const update = gateway.prepare({ routes: [{ ...protectedRoute, path: "/new-orders" }], sharedPort: replacement });
    expect((await fetch(url(replacement, "/new-orders"))).status).toBe(503);
    expect((await fetch(url(sharedPort, "/orders"))).status).toBe(401);
    update.activate();
    expect(await (await fetch(url(admin.port, "/orders"))).text()).toBe("admin");
    expect((await fetch(url(replacement, "/new-orders"), { headers: { authorization: "Bearer admin-token" } })).status).toBe(401);
    const accepted = await fetch(url(replacement, "/new-orders"), { headers: { authorization: "Bearer " + token } });
    expect(await accepted.json()).toMatchObject({ authorization: null });
    const isolatedHost = label("orders") + ":" + admin.port;
    const login = await fetch(url(admin.port, "/"), { headers: { host: isolatedHost, accept: "text/html" } });
    expect(login.status).toBe(401);
    const session = await fetch(url(admin.port, "/.mao-machine/access"), {
      method: "POST", headers: { host: isolatedHost, origin: "http://" + isolatedHost },
      body: new URLSearchParams({ token, return: "/deep" }), redirect: "manual",
    });
    expect(session.status).toBe(303);
    expect(session.headers.get("location")).toBe("/deep");
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const authenticated = await fetch(url(admin.port, "/deep"), { headers: { host: isolatedHost, cookie } });
    expect(await authenticated.json()).toMatchObject({ pathname: "/deep", cookie: null });
    gateway.replace({ routes: [{ ...protectedRoute, tokenDigest: digest("rotated") }], sharedPort: replacement });
    expect((await fetch(url(admin.port, "/deep"), { headers: { host: isolatedHost, cookie } })).status).toBe(401);
  } finally { void occupied.stop(true); close(); }
});
