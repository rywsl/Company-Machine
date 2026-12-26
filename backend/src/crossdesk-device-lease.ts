import { FactoryError } from "./legacy/errors";

export type CrossDeskDeviceHeartbeatResult = { status?: string; [key: string]: unknown };
export type CrossDeskDeviceRegistration = {
  endpoint: string;
  deviceId: string;
  authToken: string;
  intervalMs?: number;
};
export type CrossDeskDeviceProjectionBootstrap = {
  nodeId: string;
  machineId: string;
  surfaceId: string;
  title: string;
  endpoint: string;
  token: string;
  platform?: string;
};
export type CrossDeskDeviceBootstrap = {
  endpoint: string;
  token: string;
  platform: string;
  arch: string;
  intervalMs?: number;
  /** Internal binding fence supplied by MAO when a desktop Machine is known. */
  expectedMachineId?: string;
  /** Optional self projection. Omit this field to preserve registration-only bootstrap. */
  projection?: CrossDeskDeviceProjectionBootstrap;
};
export type CrossDeskDeviceLeaseOptions = {
  deviceId: string;
  authToken: string;
  heartbeat: () => Promise<CrossDeskDeviceHeartbeatResult | unknown>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
  /** Called once when the registry permanently rejects this device. */
  onRevoked?: (error: unknown) => void;
};

export function crossDeskDeviceHeartbeat(endpoint: string, deviceId: string, authToken: string,
  fetcher: typeof fetch = fetch): () => Promise<CrossDeskDeviceHeartbeatResult> {
  const url = new URL(endpoint);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && url.hostname !== "[::1]" && url.protocol !== "https:")) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 心跳地址必须为 HTTPS 或本机回环 HTTP");
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(deviceId) || typeof authToken !== "string" || authToken.length < 16) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 心跳凭据无效");
  }
  return async () => {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ deviceId, authToken }),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    const body = await response.json().catch(() => undefined);
    if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
      throw new FactoryError(response.status === 404 || response.status === 409
        ? "CROSSDESK_DEVICE_NOT_FOUND" : "CROSSDESK_DEVICE_HEARTBEAT_FAILED", "CrossDesk 设备心跳失败");
    }
    const result = body as CrossDeskDeviceHeartbeatResult;
    // The registry contract returns an explicit lifecycle status. A successful
    // HTTP response without that status is malformed and must not keep a lease
    // alive by accident.
    if (result.status !== "active") {
      throw new FactoryError(result.status === "revoked"
        ? "CROSSDESK_DEVICE_NOT_FOUND" : "CROSSDESK_DEVICE_HEARTBEAT_FAILED", "CrossDesk 设备心跳状态无效");
    }
    return result;
  };
}

export async function registerCrossDeskDevice(input: CrossDeskDeviceBootstrap, fetcher: typeof fetch = fetch): Promise<CrossDeskDeviceRegistration> {
  const url = new URL(input.endpoint);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && url.hostname !== "[::1]" && url.protocol !== "https:")) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 注册地址必须为 HTTPS 或本机回环 HTTP");
  }
  if (!url.pathname.endsWith("/crossdesk/devices/register") || typeof input.token !== "string" || input.token.length < 16
    || !/^[A-Za-z0-9_.:-]{1,64}$/.test(input.platform) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(input.arch)) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 注册配置无效");
  }
  const response = await fetcher(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ token: input.token, platform: input.platform, arch: input.arch }), redirect: "error", signal: AbortSignal.timeout(10_000) });
  const body = await response.json().catch(() => undefined);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)
    || typeof (body as any).deviceId !== "string" || typeof (body as any).authToken !== "string" || typeof (body as any).endpoint !== "string") {
    throw new FactoryError("CROSSDESK_DEVICE_REGISTRATION_FAILED", "CrossDesk 设备注册失败");
  }
  return { deviceId: body.deviceId, authToken: body.authToken, endpoint: body.endpoint, ...(input.intervalMs !== undefined && { intervalMs: input.intervalMs }) };
}

async function registerCrossDeskProjection(registration: CrossDeskDeviceRegistration, projection: CrossDeskDeviceProjectionBootstrap,
  platform: string, fetcher: typeof fetch, expectedMachineId?: string): Promise<void> {
  if (expectedMachineId !== undefined && projection.machineId !== expectedMachineId) {
    throw new FactoryError("CROSSDESK_MACHINE_BINDING_CONFLICT", "CrossDesk 投影的 Machine 与本机桌面 Machine 不一致");
  }
  // Validate the server-provided heartbeat endpoint before deriving the
  // projection route. This prevents a malformed registration response from
  // receiving the device credentials over an insecure or remote HTTP URL.
  crossDeskDeviceHeartbeat(registration.endpoint, registration.deviceId, registration.authToken, fetcher);
  const url = new URL(registration.endpoint);
  if (!url.pathname.endsWith("/crossdesk/devices/heartbeat")) {
    throw new FactoryError("CROSSDESK_DEVICE_REGISTRATION_FAILED", "CrossDesk 注册响应中的心跳地址无效");
  }
  url.pathname = url.pathname.replace(/\/heartbeat$/, "/projection/self");
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      deviceId: registration.deviceId,
      authToken: registration.authToken,
      nodeId: projection.nodeId,
      machineId: projection.machineId,
      surfaceId: projection.surfaceId,
      title: projection.title,
      platform: projection.platform ?? platform,
      endpoint: projection.endpoint,
      token: projection.token,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json().catch(() => undefined);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)
    || (body as Record<string, unknown>).status !== "active") {
    throw new FactoryError("CROSSDESK_DEVICE_REGISTRATION_FAILED", "CrossDesk 桌面投影注册失败");
  }
}

export class CrossDeskDeviceBootstrapLease {
  private current?:CrossDeskDeviceLease;
  // Keep a successful registration when self-projection publication is
  // temporarily unavailable. The invite is single-use, so discarding this
  // registration would make a later retry impossible.
  private registration?:CrossDeskDeviceRegistration;
  constructor(
    private readonly bootstrap: CrossDeskDeviceBootstrap,
    private readonly fetcher: typeof fetch = fetch,
    private readonly onRevoked?: (error: unknown) => void,
  ) {}
  async start() {
    if (!this.current) {
      const registration = this.registration ?? await registerCrossDeskDevice(this.bootstrap, this.fetcher);
      this.registration = registration;
      if (this.bootstrap.projection) {
        await registerCrossDeskProjection(registration, this.bootstrap.projection, this.bootstrap.platform, this.fetcher, this.bootstrap.expectedMachineId);
      }
      this.current = new CrossDeskDeviceLease({ deviceId: registration.deviceId, authToken: registration.authToken,
        intervalMs: registration.intervalMs,
        heartbeat: crossDeskDeviceHeartbeat(registration.endpoint, registration.deviceId, registration.authToken, this.fetcher),
        onRevoked: this.onRevoked,
      });
    }
    await this.current.start();
  }
  stop() { this.current?.stop(); }
}

/**
 * Keeps a registered CrossDesk device projection alive while the local desktop
 * runtime is enabled. The registration token remains in the host process and
 * is never written to the public desktop projection. Transport failures are
 * retried on the next pulse. A revoked device stops the lease permanently.
 */
export class CrossDeskDeviceLease {
  readonly deviceId: string;
  private readonly authToken: string;
  private readonly heartbeat: CrossDeskDeviceLeaseOptions["heartbeat"];
  private readonly intervalMs: number;
  private readonly onError?: (error: unknown) => void;
  private readonly onRevoked?: (error: unknown) => void;
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private inFlight = false;

  constructor(options: CrossDeskDeviceLeaseOptions) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(options.deviceId)) {
      throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 设备标识无效");
    }
    if (typeof options.authToken !== "string" || options.authToken.length < 16) {
      throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 设备令牌无效");
    }
    if (typeof options.heartbeat !== "function") {
      throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 心跳传输不可用");
    }
    const intervalMs = options.intervalMs ?? 10_000;
    if (!Number.isFinite(intervalMs) || intervalMs < 1_000 || intervalMs > 25_000) {
      throw new FactoryError("CROSSDESK_DEVICE_INVALID", "CrossDesk 心跳间隔无效");
    }
    this.deviceId = options.deviceId;
    this.authToken = options.authToken;
    this.heartbeat = options.heartbeat;
    this.intervalMs = Math.trunc(intervalMs);
    this.onError = options.onError;
    this.onRevoked = options.onRevoked;
  }

  active() { return this.running; }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.heartbeatNow(true);
    if (!this.running) return;
    this.timer = setInterval(() => { void this.heartbeatNow(); }, this.intervalMs);
    (this.timer as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Public for deterministic host and acceptance tests. */
  async heartbeatNow(initial = false): Promise<void> {
    if (!this.running || this.inFlight) return;
    this.inFlight = true;
    try {
      const result = await this.heartbeat();
      if (result && typeof result === "object" && "status" in result
        && (result as CrossDeskDeviceHeartbeatResult).status !== "active") {
        this.stop();
        throw new FactoryError("CROSSDESK_DEVICE_NOT_FOUND", "CrossDesk 设备不存在或已撤销");
      }
    } catch (error) {
      if (error instanceof FactoryError && error.code === "CROSSDESK_DEVICE_NOT_FOUND") {
        this.stop();
        this.onRevoked?.(error);
      }
      this.onError?.(error);
      if (initial) {
        this.stop();
        throw error;
      }
    } finally {
      this.inFlight = false;
    }
  }
}
