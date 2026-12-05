import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { viewerWebSocket, type ViewerSocket } from "../src/browser-socket";
import { machineBrowserLabel, MachineWebGateway } from "../src/machine-web-gateway";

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
    expect(websocket.protocol).toBe("echo");
    const disconnected = new Promise<number>(resolve => websocket.addEventListener("close", event => resolve(event.code), { once: true }));
    gateway.replace({ routes: [], sharedPort });
    expect(await disconnected).toBe(1008);
    expect(await (await fetch(url(admin.port, "/orders"), { signal: AbortSignal.timeout(2000) })).text()).toBe("admin");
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
