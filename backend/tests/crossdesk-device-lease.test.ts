import { expect, test } from "bun:test";
import { CrossDeskDeviceBootstrapLease, CrossDeskDeviceLease, crossDeskDeviceHeartbeat, registerCrossDeskDevice } from "../src/crossdesk-device-lease";
import { LocalDesktop } from "../src/crossdesk-local";

test("CrossDesk device lease sends an authenticated heartbeat and retries transient failures", async () => {
  const requests: Array<{ url: string; body: string }> = [];
  let attempts = 0;
  const heartbeat = crossDeskDeviceHeartbeat("https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat", "desktop:test", "a".repeat(32), async (input, init) => {
    requests.push({ url: String(input), body: String(init?.body) });
    attempts++;
    if (attempts === 1) return new Response(JSON.stringify({ status: "active" }), { status: 200 });
    return new Response(JSON.stringify({ status: "active" }), { status: 200 });
  });
  const errors: unknown[] = [];
  const lease = new CrossDeskDeviceLease({ deviceId: "desktop:test", authToken: "a".repeat(32), heartbeat, intervalMs: 1000, onError: error => errors.push(error) });
  await lease.start();
  await lease.heartbeatNow();
  lease.stop();
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[0]!.body)).toEqual({ deviceId: "desktop:test", authToken: "a".repeat(32) });
  expect(errors).toEqual([]);
});

test("initial device heartbeat failure prevents LocalDesktop readiness and stops the lease", async () => {
  let leaseStarts = 0;
  let leaseStops = 0;
  const events: string[] = [];
  const desktop = new LocalDesktop({ enable: async () => "signed", disable() {} }, () => ({
    send: async op => {
      if (op === "bind") return { ok: true, epoch: 1 };
      if (op === "capture") return { ok: true, epoch: 1, width: 1, height: 1, pixels: "AQIDBA==", frame: 1, format: "bgrx32" };
      throw new Error(`unexpected ${op}`);
    },
    exited: new Promise(() => {}),
    close: async () => {},
  }));
  desktop.setDeviceLease({ start: async () => { leaseStarts++; throw new Error("heartbeat unavailable"); }, stop: () => { leaseStops++; } });
  desktop.setRuntimeLifecycleHook(async type => { events.push(type); });
  await expect(desktop.enable()).rejects.toMatchObject({ code: "CROSSDESK_UNAVAILABLE" });
  expect(leaseStarts).toBe(1);
  expect(leaseStops).toBeGreaterThanOrEqual(1);
  expect(events).toEqual(["start", "degrade"]);
  expect(desktop.status()).toBe("failed");
});

test("a revoked device stops the active lease and reports the revocation", async () => {
  const errors: unknown[] = [];
  const revoked: unknown[] = [];
  const lease = new CrossDeskDeviceLease({
    deviceId: "desktop:test", authToken: "b".repeat(32), intervalMs: 1000,
    heartbeat: async () => ({ status: "revoked" }), onError: error => errors.push(error), onRevoked: error => revoked.push(error),
  });
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_NOT_FOUND" });
  expect(lease.active()).toBe(false);
  expect(errors[0]).toMatchObject({ code: "CROSSDESK_DEVICE_NOT_FOUND" });
  expect(revoked[0]).toMatchObject({ code: "CROSSDESK_DEVICE_NOT_FOUND" });
});

test("a successful heartbeat without an active status is rejected", async () => {
  const heartbeat = crossDeskDeviceHeartbeat("https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat", "desktop:test", "c".repeat(32), async () =>
    new Response(JSON.stringify({ ok: true }), { status: 200 }));
  const lease = new CrossDeskDeviceLease({ deviceId: "desktop:test", authToken: "c".repeat(32), heartbeat });
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_HEARTBEAT_FAILED" });
  expect(lease.active()).toBe(false);
});

test("a revoked heartbeat response stops the lease even when HTTP succeeds", async () => {
  const heartbeat = crossDeskDeviceHeartbeat("https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat", "desktop:test", "d".repeat(32), async () =>
    new Response(JSON.stringify({ status: "revoked" }), { status: 200 }));
  const lease = new CrossDeskDeviceLease({ deviceId: "desktop:test", authToken: "d".repeat(32), heartbeat });
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_NOT_FOUND" });
  expect(lease.active()).toBe(false);
});

test("CrossDesk bootstrap registers on first enable and keeps the resulting device lease", async () => {
  const requests: Request[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/register")) return Response.json({ deviceId: "desktop:boot", authToken: "z".repeat(32), endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat" }, { status: 201 });
    return Response.json({ status: "active" });
  };
  await expect(registerCrossDeskDevice({ endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register", token: "invite-token-123456", platform: "win32", arch: "x64" }, fetcher)).resolves.toMatchObject({ deviceId: "desktop:boot" });
  const lease = new CrossDeskDeviceBootstrapLease({ endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register", token: "invite-token-123456", platform: "win32", arch: "x64" }, fetcher);
  await lease.start();
  lease.stop();
  expect(requests.filter(request => request.url.endsWith("/register"))).toHaveLength(2);
});

test("CrossDesk bootstrap optionally publishes a self projection after registration", async () => {
  const requests: Request[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/register")) return Response.json({ deviceId: "desktop:boot", authToken: "z".repeat(32), endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat" }, { status: 201 });
    if (request.url.endsWith("/projection/self")) return Response.json({ deviceId: "desktop:boot", status: "active" }, { status: 201 });
    return Response.json({ status: "active" });
  };
  const lease = new CrossDeskDeviceBootstrapLease({
    endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register", token: "invite-token-123456", platform: "win32", arch: "x64",
    projection: { nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Windows", endpoint: "https://node.example.invalid/relay", token: "relay-token" },
  }, fetcher);
  await lease.start();
  lease.stop();
  expect(requests.map(request => new URL(request.url).pathname)).toEqual([
    "/api/v1/crossdesk/devices/register", "/api/v1/crossdesk/devices/projection/self", "/api/v1/crossdesk/devices/heartbeat",
  ]);
  const projection = requests[1]!;
  expect(JSON.parse(await projection.text())).toMatchObject({ deviceId: "desktop:boot", platform: "win32", machineId: "machine-a" });
});

test("CrossDesk bootstrap retries self projection without consuming the invite twice", async () => {
  const requests: Request[] = [];
  let projectionAttempts = 0;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/register")) return Response.json({ deviceId: "desktop:retry", authToken: "r".repeat(32), endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat" }, { status: 201 });
    if (request.url.endsWith("/projection/self")) {
      projectionAttempts++;
      if (projectionAttempts === 1) return Response.json({ error: "temporarily unavailable" }, { status: 503 });
      return Response.json({ deviceId: "desktop:retry", status: "active" }, { status: 201 });
    }
    return Response.json({ status: "active" });
  };
  const lease = new CrossDeskDeviceBootstrapLease({
    endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register", token: "invite-token-123456", platform: "win32", arch: "x64",
    projection: { nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Windows", endpoint: "https://node.example.invalid/relay", token: "relay-token" },
  }, fetcher);
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_REGISTRATION_FAILED" });
  await lease.start();
  lease.stop();
  expect(requests.filter(request => request.url.endsWith("/register"))).toHaveLength(1);
  expect(requests.filter(request => request.url.endsWith("/projection/self"))).toHaveLength(2);
});

test("CrossDesk bootstrap rejects malformed registration responses without starting a lease", async () => {
  const lease = new CrossDeskDeviceBootstrapLease({
    endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register",
    token: "invite-token-123456",
    platform: "win32",
    arch: "x64",
  }, async () => Response.json({ deviceId: "desktop:boot" }, { status: 201 }));
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_REGISTRATION_FAILED" });
  lease.stop();
});

test("CrossDesk bootstrap rejects an insecure server-provided heartbeat endpoint before projection", async () => {
  const requests: Request[] = [];
  const lease = new CrossDeskDeviceBootstrapLease({
    endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register",
    token: "invite-token-123456",
    platform: "win32",
    arch: "x64",
    projection: { nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Windows", endpoint: "https://node.example.invalid/relay", token: "relay-token" },
  }, async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json({ deviceId: "desktop:boot", authToken: "z".repeat(32), endpoint: "http://remote.example.invalid/api/v1/crossdesk/devices/heartbeat" }, { status: 201 });
  });
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_INVALID" });
  expect(requests).toHaveLength(1);
});

test("CrossDesk bootstrap rejects invalid endpoint and token before network access", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return Response.json({});
  };
  await expect(new CrossDeskDeviceBootstrapLease({
    endpoint: "http://remote.example.invalid/api/v1/crossdesk/devices/register",
    token: "short",
    platform: "win32",
    arch: "x64",
  }, fetcher).start()).rejects.toMatchObject({ code: "CROSSDESK_DEVICE_INVALID" });
  expect(calls).toBe(0);
});

test("CrossDesk bootstrap fences a projection to the configured desktop Machine", async () => {
  const requests: Request[] = [];
  const lease = new CrossDeskDeviceBootstrapLease({
    endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/register",
    token: "invite-token-123456", platform: "win32", arch: "x64", expectedMachineId: "machine.expected",
    projection: { nodeId: "node-a", machineId: "machine.other", surfaceId: "desktop.a", title: "Windows",
      endpoint: "https://node.example.invalid/relay", token: "relay-token" },
  }, async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return request.url.endsWith("/register")
      ? Response.json({ deviceId: "desktop:bound", authToken: "z".repeat(32), endpoint: "https://mao.example.invalid/api/v1/crossdesk/devices/heartbeat" }, { status: 201 })
      : Response.json({ status: "active" });
  });
  await expect(lease.start()).rejects.toMatchObject({ code: "CROSSDESK_MACHINE_BINDING_CONFLICT" });
  expect(requests.map(request => request.url.endsWith("/register"))).toEqual([true]);
  lease.stop();
});
