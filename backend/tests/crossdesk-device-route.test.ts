import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CrossDeskDeviceRegistry } from "../src/crossdesk-device-registry";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";

test("sync app permits authenticated CrossDesk self projection without an MAO bearer", async () => {
  const registry = new CrossDeskDeviceRegistry(":memory:");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", crossdeskDevices: registry, dispatchWork: false });
  try {
    const invite = registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-27T00:00:00.000Z" });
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
