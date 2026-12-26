import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CrossDeskDeviceRegistry } from "../src/crossdesk-device-registry";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import type { DesktopControl, DesktopFrame, DesktopTab } from "../src/crossdesk-local";

function routeDesktop(id = "remote"): DesktopControl {
  let mode = "watch", token: string | undefined, frame = 0, changed = () => {};
  const tab: DesktopTab = { accountId: "::mao-desktop", id, title: "Linux", url: "", desktop: true };
  const image = (): DesktopFrame => ({ width: 1, height: 1, frame: ++frame, pixels: new Uint8Array([1, 2, 3, 0]), generation: id });
  return {
    onChange(callback) { changed = callback; }, status: () => mode, tab: () => mode === "off" ? undefined : tab,
    matches: (account, current) => account === tab.accountId && current === tab.id,
    controlStatus: () => token ? "human" : "free", frame: async () => image(),
    checkHumanControl(account, current, value) { if (account !== tab.accountId || current !== tab.id || value !== token) throw Error("stale"); },
    claim: async (_account, _current, active) => { if (!await active()) throw Error("inactive"); token = "token-" + id; mode = "paused"; changed(); return { token }; },
    renew(_account, _current, value) { if (value !== token) throw Error("stale"); },
    finishControl: async (_account, _current, value, kind, active) => { if (value !== token) throw Error("stale"); token = undefined; if (kind === "handback" && active && await active()) mode = "watch"; changed(); },
    input: async (_account, _current, value, input, active) => { if (value !== token || !await active()) throw Error("stale"); return input; },
    enable: async () => { mode = "watch"; changed(); }, disable: async () => { mode = "off"; changed(); },
  };
}

test("sync app permits authenticated CrossDesk self projection without an MAO bearer", async () => {
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const invite = registry.issue({ clusterId: "cluster-a", expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() });
    const registered = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token, platform: "linux", arch: "x64" }),
    }));
    expect(registered.status).toBe(201);
    const host = await registered.json() as { deviceId: string; authToken: string };
    const projection = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/projection/self", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: host.deviceId, authToken: host.authToken, nodeId: "node-a", machineId: "machine-a",
        surfaceId: "desktop-a", title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-token" }),
    }));
    expect(projection.status).toBe(201);
    expect((await projection.json()).deviceId).toBe(host.deviceId);
  } finally {
    await app.shutdown();
    registry.close();
  }
});

test("sync app still rejects malformed self projection credentials", async () => {
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const response = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/projection/self", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: "desktop:missing", authToken: "invalid-device-token" }),
    }));
    expect(response.status).toBe(409);
  } finally {
    await app.shutdown();
    registry.close();
  }
});

test("sync app exposes device-authenticated clustered desktop lease mutations", async () => {
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const invite = registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-27T00:00:00.000Z" });
    const device = registry.register(invite.token, { platform: "linux", arch: "x64" });
    registry.upsertDesktopProjection(device.device.deviceId, { nodeId: "node-a", machineId: "machine-a", surfaceId: "surface-a",
      title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-token" });
    const body = (extra: object) => JSON.stringify({ deviceId: device.device.deviceId, authToken: device.authToken,
      machineId: "machine-a", surfaceId: "surface-a", holderId: "agent-a", ...extra });
    const acquire = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/lease/acquire", {
      method: "POST", headers: { "content-type": "application/json" }, body: body({ kind: "agent" }),
    }));
    expect(acquire.status).toBe(201);
    const grant = await acquire.json() as { token: string; lease: { epoch: number } };
    const renew = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/lease/renew", {
      method: "POST", headers: { "content-type": "application/json" }, body: body({ epoch: grant.lease.epoch, leaseToken: grant.token }),
    }));
    expect(renew.status).toBe(200);
    const release = await app.fetch(new Request("http://localhost/api/v1/crossdesk/devices/lease/release", {
      method: "POST", headers: { "content-type": "application/json" }, body: body({ epoch: grant.lease.epoch, leaseToken: grant.token }),
    }));
    expect(release.status).toBe(200);
  } finally {
    await app.shutdown();
    registry.close();
  }
});

test("sync app exposes authenticated relay projections and browser desktop relay", async () => {
  const oldToken = process.env.MAO_AUTH_TOKEN;
  const oldCsrf = process.env.MAO_CSRF_TOKEN;
  process.env.MAO_AUTH_TOKEN = "cluster-route-token";
  process.env.MAO_CSRF_TOKEN = "cluster-route-csrf";
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const device = registry.register(registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-27T00:00:00.000Z" }).token, { platform: "linux", arch: "x64" }).device;
    registry.upsertDesktopProjection(device.deviceId, { nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-secret" });
    const relay = await app.fetch(new Request("https://mao.example/api/v1/crossdesk/devices/relay-projections?clusterId=cluster-a", { headers: { authorization: "Bearer cluster-route-token" } }));
    expect(relay.status).toBe(200);
    expect((await relay.json()).projections[0]).toMatchObject({ deviceId: device.deviceId, token: "relay-secret" });
    const publicListing = await app.fetch(new Request("https://mao.example/api/v1/crossdesk/devices/projections?clusterId=cluster-a", { headers: { authorization: "Bearer cluster-route-token" } }));
    expect(publicListing.status).toBe(200);
    expect((await publicListing.json()).projections[0]).not.toHaveProperty("token");
    const remote = routeDesktop("remote");
    app.desktop.add({ id: "remote", machineId: "machine-a", surfaceId: "desktop-a", desktop: remote });
    const bound = await app.fetch(new Request("https://mao.example/api/v1/browser/desktop/relay", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer cluster-route-token", "x-mao-csrf": "cluster-route-csrf" }, body: JSON.stringify({ desktopId: "remote", op: "bind" }),
    }));
    expect(bound.status).toBe(200);
    expect(await bound.json()).toMatchObject({ generation: "remote", surfaceId: "desktop-a" });
    const denied = await app.fetch(new Request("https://outside.example/api/v1/browser/desktop/relay", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ desktopId: "remote", op: "bind" }),
    }));
    expect(denied.status).toBe(401);
  } finally {
    await app.shutdown(); registry.close();
    if (oldToken === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = oldToken;
    if (oldCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = oldCsrf;
  }
});

test("sync app exposes redacted CrossDesk desktop events to administrators with cursor pagination", async () => {
  const oldToken = process.env.MAO_AUTH_TOKEN;
  const oldCsrf = process.env.MAO_CSRF_TOKEN;
  process.env.MAO_AUTH_TOKEN = "cluster-event-route-token";
  process.env.MAO_CSRF_TOKEN = "cluster-event-route-csrf";
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const registration = registry.register(
      registry.issue({ clusterId: "cluster-events", expiresAt: "2027-01-01T00:00:00.000Z" }).token,
      { platform: "linux", arch: "x64" },
    );
    registry.upsertDesktopProjection(registration.device.deviceId, {
      nodeId: "node-events", machineId: "machine-events", surfaceId: "desktop-events", title: "Linux",
      platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-secret",
    });
    const headers = { authorization: "Bearer cluster-event-route-token" };
    const first = await app.fetch(new Request("https://mao.example/api/v1/crossdesk/devices/events?clusterId=cluster-events&limit=1", { headers }));
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { events: Array<{ id: string; kind: string; token?: string }> };
    expect(firstBody.events).toHaveLength(1);
    expect(firstBody.events[0]).toMatchObject({ kind: "device_registered" });
    expect(firstBody.events[0]).not.toHaveProperty("token");
    const next = await app.fetch(new Request(`https://mao.example/api/v1/crossdesk/devices/events?clusterId=cluster-events&after=${encodeURIComponent(firstBody.events[0]!.id)}`, { headers }));
    expect((await next.json() as { events: Array<{ kind: string }> }).events[0]).toMatchObject({ kind: "projection_upserted" });
    const denied = await app.fetch(new Request("https://outside.example/api/v1/crossdesk/devices/events?clusterId=cluster-events"));
    expect(denied.status).toBe(401);
  } finally {
    await app.shutdown();
    registry.close();
    if (oldToken === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = oldToken;
    if (oldCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = oldCsrf;
  }
});

test("async app permits authenticated CrossDesk self projection without an MAO bearer", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-crossdesk-device-route-"));
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, crossdeskDevices: registry });
  try {
    const invite = registry.issue({ clusterId: "cluster-a", expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() });
    const registered = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token, platform: "linux", arch: "x64" }),
    }));
    expect(registered.status).toBe(201);
    const host = await registered.json() as { deviceId: string; authToken: string };
    const projection = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/projection/self", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: host.deviceId, authToken: host.authToken, nodeId: "node-a", machineId: "machine-a",
        surfaceId: "desktop-a", title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-token" }),
    }));
    expect(projection.status).toBe(201);
    const revoked = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/projection/self/revoke", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: host.deviceId, authToken: host.authToken }),
    }));
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ removed: true });
  } finally {
    await app.shutdown();
    registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async app exposes device-authenticated clustered desktop lease mutations", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-crossdesk-device-lease-async-"));
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, crossdeskDevices: registry });
  try {
    const device = registry.register(registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-27T00:00:00.000Z" }).token, { platform: "linux", arch: "x64" });
    registry.upsertDesktopProjection(device.device.deviceId, { nodeId: "node-a", machineId: "machine-a", surfaceId: "surface-a", title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-token" });
    const body = (extra: object) => JSON.stringify({ deviceId: device.device.deviceId, authToken: device.authToken, machineId: "machine-a", surfaceId: "surface-a", holderId: "agent-a", ...extra });
    const acquire = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/lease/acquire", { method: "POST", headers: { "content-type": "application/json" }, body: body({ kind: "agent" }) }));
    expect(acquire.status).toBe(201);
    const grant = await acquire.json() as { token: string; lease: { epoch: number } };
    const renew = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/lease/renew", { method: "POST", headers: { "content-type": "application/json" }, body: body({ epoch: grant.lease.epoch, leaseToken: grant.token }) }));
    expect(renew.status).toBe(200);
    const release = await app.fetch(new Request("http://localhost/api/async/crossdesk/devices/lease/release", { method: "POST", headers: { "content-type": "application/json" }, body: body({ epoch: grant.lease.epoch, leaseToken: grant.token }) }));
    expect(release.status).toBe(200);
  } finally { await app.shutdown(); registry.close(); rmSync(root, { recursive: true, force: true }); }
});
