import { expect, test } from "bun:test";
import { crossDeskProjectionSource, crossDeskProjectionSources } from "../src/crossdesk-device-source";

test("authenticated CrossDesk projection source reads relay credentials from the internal endpoint", async () => {
  const requests: Request[] = [];
  const source = crossDeskProjectionSource({
    endpoint: "https://mao-peer.example.invalid/api/v1/crossdesk/devices/relay-projections",
    token: "admin-token-123456",
    clusterId: "cluster-a",
  }, async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json({ projections: [{
      id: "desktop:one", deviceId: "desktop:one", clusterId: "cluster-a", nodeId: "node-a", machineId: "machine-a",
      surfaceId: "surface-a", title: "Windows", platform: "win32", endpoint: "https://node.example.invalid/relay",
      token: "relay-token", status: "active", lastSeen: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z",
      connectionEpoch: 2,
    }] });
  });
  await expect(source()).resolves.toMatchObject([{ id: "desktop:one", token: "relay-token", connectionEpoch: 2 }]);
  expect(requests[0]!.url).toBe("https://mao-peer.example.invalid/api/v1/crossdesk/devices/relay-projections?clusterId=cluster-a");
  expect(requests[0]!.headers.get("authorization")).toBe("Bearer admin-token-123456");
});

test("CrossDesk projection source rejects malformed relay entries and unsafe peers", async () => {
  expect(() => crossDeskProjectionSource({ endpoint: "http://remote.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-123456", clusterId: "cluster-a" })).toThrow();
  const source = crossDeskProjectionSource({ endpoint: "https://mao-peer.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-123456", clusterId: "cluster-a" }, async () => Response.json({ projections: [{ id: "bad" }] }));
  await expect(source()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });
});

test("CrossDesk projection source fences cross-cluster, duplicate and inactive relay entries", async () => {
  const source = crossDeskProjectionSource({ endpoint: "https://mao-peer.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-123456", clusterId: "cluster-a" }, async () => Response.json({ projections: [{
    id: "desktop:one", deviceId: "desktop:one", clusterId: "cluster-b", nodeId: "node-a", machineId: "machine-a", surfaceId: "surface-a",
    title: "Windows", platform: "win32", endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active", connectionEpoch: 1,
  }] }));
  await expect(source()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });
  const duplicate = crossDeskProjectionSource({ endpoint: "https://mao-peer.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-123456", clusterId: "cluster-a" }, async () => Response.json({ projections: [
    { id: "desktop:one", deviceId: "desktop:one", clusterId: "cluster-a", nodeId: "node-a", machineId: "machine-a", surfaceId: "surface-a", title: "Windows", platform: "win32", endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active", connectionEpoch: 1 },
    { id: "desktop:one", deviceId: "desktop:one", clusterId: "cluster-a", nodeId: "node-b", machineId: "machine-b", surfaceId: "surface-b", title: "Linux", platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active", connectionEpoch: 1 },
  ] }));
  await expect(duplicate()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });
});

test("CrossDesk projection sources merge identical receipts and reject conflicting peers", async () => {
  const peers = [
    { endpoint: "https://mao-a.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-a-123456", clusterId: "cluster-a" },
    { endpoint: "https://mao-b.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-b-123456", clusterId: "cluster-a" },
  ] as const;
  const registration = {
    id: "desktop:one", deviceId: "desktop:one", clusterId: "cluster-a", nodeId: "node-a", machineId: "machine-a",
    surfaceId: "surface-a", title: "Windows", platform: "win32", endpoint: "https://node.example.invalid/relay",
    token: "relay-token", status: "active" as const, connectionEpoch: 1,
  };
  const source = crossDeskProjectionSources(peers, async input => Response.json({ projections: [registration] }));
  await expect(source()).resolves.toEqual([registration]);
  const conflict = crossDeskProjectionSources(peers, async input => Response.json({ projections: [new URL(String(input)).hostname === "mao-a.example.invalid" ? registration : { ...registration, nodeId: "node-b" }] }));
  await expect(conflict()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });
  expect(() => crossDeskProjectionSources([])).toThrow();
});

test("CrossDesk projection sources retain healthy peers during a partial outage", async () => {
  const registration = {
    id: "desktop:healthy", deviceId: "desktop:healthy", clusterId: "cluster-a", nodeId: "node-a",
    machineId: "machine-a", surfaceId: "surface-a", title: "Windows", platform: "win32",
    endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active" as const,
    connectionEpoch: 3,
  };
  const source = crossDeskProjectionSources([
    { endpoint: "https://mao-down.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-a-123456", clusterId: "cluster-a" },
    { endpoint: "https://mao-up.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-b-123456", clusterId: "cluster-a" },
  ], async input => {
    if (new URL(String(input)).hostname === "mao-down.example.invalid") throw new Error("peer unavailable");
    return Response.json({ projections: [registration] });
  });
  await expect(source()).resolves.toEqual([registration]);

  const allDown = crossDeskProjectionSources([
    { endpoint: "https://mao-down-a.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-a-123456", clusterId: "cluster-a" },
    { endpoint: "https://mao-down-b.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-b-123456", clusterId: "cluster-a" },
  ], async () => { throw new Error("peer unavailable"); });
  await expect(allDown()).rejects.toThrow("peer unavailable");
});

test("CrossDesk projection sources retain the last receipt from a temporarily unavailable peer", async () => {
  const first = {
    id: "desktop:first", deviceId: "desktop:first", clusterId: "cluster-a", nodeId: "node-a",
    machineId: "machine-a", surfaceId: "surface-a", title: "Windows", platform: "win32",
    endpoint: "https://node-a.example.invalid/relay", token: "relay-a", status: "active" as const, connectionEpoch: 1,
  };
  const second = {
    id: "desktop:second", deviceId: "desktop:second", clusterId: "cluster-a", nodeId: "node-b",
    machineId: "machine-b", surfaceId: "surface-b", title: "Linux", platform: "linux",
    endpoint: "https://node-b.example.invalid/relay", token: "relay-b", status: "active" as const, connectionEpoch: 1,
  };
  let secondAvailable = true;
  const source = crossDeskProjectionSources([
    { endpoint: "https://mao-a.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-a-123456", clusterId: "cluster-a" },
    { endpoint: "https://mao-b.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-b-123456", clusterId: "cluster-a" },
  ], async input => {
    const host = new URL(String(input)).hostname;
    if (host === "mao-b.example.invalid" && !secondAvailable) throw new Error("peer unavailable");
    return Response.json({ projections: [host === "mao-a.example.invalid" ? first : second] });
  });
  await expect(source()).resolves.toEqual([first, second]);
  secondAvailable = false;
  await expect(source()).resolves.toEqual([first, second]);
});

test("CrossDesk projection sources do not mask invalid or unauthorized peer receipts", async () => {
  const registration = {
    id: "desktop:healthy", deviceId: "desktop:healthy", clusterId: "cluster-a", nodeId: "node-a",
    machineId: "machine-a", surfaceId: "surface-a", title: "Windows", platform: "win32",
    endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active" as const,
    connectionEpoch: 3,
  };
  const peers = [
    { endpoint: "https://mao-bad.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-a-123456", clusterId: "cluster-a" },
    { endpoint: "https://mao-good.example.invalid/api/v1/crossdesk/devices/relay-projections", token: "admin-token-b-123456", clusterId: "cluster-a" },
  ] as const;
  const malformed = crossDeskProjectionSources(peers, async input =>
    new URL(String(input)).hostname === "mao-bad.example.invalid"
      ? Response.json({ projections: [{ id: "malformed" }] })
      : Response.json({ projections: [registration] }));
  await expect(malformed()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });

  const unauthorized = crossDeskProjectionSources(peers, async input =>
    new URL(String(input)).hostname === "mao-bad.example.invalid"
      ? Response.json({ code: "FORBIDDEN_ROLE" }, { status: 403 })
      : Response.json({ projections: [registration] }));
  await expect(unauthorized()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_FORBIDDEN" });

  const invalidStatus = crossDeskProjectionSources(peers, async input =>
    new URL(String(input)).hostname === "mao-bad.example.invalid"
      ? Response.json({ error: "wrong route" }, { status: 404 })
      : Response.json({ projections: [registration] }));
  await expect(invalidStatus()).rejects.toMatchObject({ code: "CROSSDESK_PROJECTION_INVALID" });

  const transient = crossDeskProjectionSources(peers, async input =>
    new URL(String(input)).hostname === "mao-bad.example.invalid"
      ? Response.json({ error: "temporary outage" }, { status: 503 })
      : Response.json({ projections: [registration] }));
  await expect(transient()).resolves.toEqual([registration]);
});
