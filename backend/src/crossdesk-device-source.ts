import { FactoryError } from "./legacy/errors";
import type { RemoteDesktopRegistration } from "./desktop-sharing";

export type CrossDeskProjectionPeer = { endpoint: string; token: string; clusterId: string };

function parseEndpoint(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new FactoryError("CROSSDESK_DEVICE_INVALID", "集群投影地址无效"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && url.hostname !== "[::1]" && url.protocol !== "https:")) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "集群投影地址必须为 HTTPS 或本机回环 HTTP");
  }
  if (!url.pathname.endsWith("/crossdesk/devices/relay-projections")) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "集群投影地址必须指向 relay-projections 接口");
  }
  return url;
}

function validRegistration(value: unknown): value is RemoteDesktopRegistration {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (!["id", "deviceId", "clusterId", "nodeId", "machineId", "surfaceId", "endpoint", "token", "platform"].every(key => typeof item[key] === "string" && item[key])) return false;
  if (item.id !== item.deviceId || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(item.id))
    || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(item.clusterId))
    || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(item.nodeId))
    || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(item.machineId))
    || !/^[A-Za-z0-9_.:-]{1,128}$/.test(String(item.surfaceId))
    || typeof item.token !== "string" || item.token.length < 1 || item.token.length > 512) return false;
  if (item.status !== undefined && item.status !== "active") return false;
  if (item.title !== undefined && typeof item.title !== "string") return false;
  if (item.accountId !== undefined && typeof item.accountId !== "string") return false;
  if (item.connectionEpoch !== undefined && (!Number.isSafeInteger(item.connectionEpoch) || Number(item.connectionEpoch) < 1)) return false;
  try {
    const relay = new URL(String(item.endpoint));
    return ["https:", "http:"].includes(relay.protocol) && !relay.username && !relay.password && !relay.search && !relay.hash
      && (relay.hostname === "localhost" || relay.hostname === "127.0.0.1" || relay.hostname === "[::1]" || relay.protocol === "https:");
  } catch { return false; }
}

/** Build an authenticated MAO-to-MAO projection source. Relay credentials are
 * returned only by the protected internal endpoint and never by public listing. */
export function crossDeskProjectionSource(peer: CrossDeskProjectionPeer, fetcher: typeof fetch = fetch): () => Promise<RemoteDesktopRegistration[]> {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(peer.clusterId) || typeof peer.token !== "string" || peer.token.length < 16 || peer.token.length > 4096) {
    throw new FactoryError("CROSSDESK_DEVICE_INVALID", "集群投影凭据无效");
  }
  const url = parseEndpoint(peer.endpoint);
  return async () => {
    const target = new URL(url.href);
    target.searchParams.set("clusterId", peer.clusterId);
    const response = await fetcher(target, { method: "GET", headers: { authorization: "Bearer " + peer.token, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5_000) });
    const body = await response.json().catch(() => undefined);
    if (!response.ok || !body || typeof body !== "object" || Array.isArray(body) || !Array.isArray((body as Record<string, unknown>).projections)) {
      throw new FactoryError(response.status === 401 || response.status === 403 ? "CROSSDESK_DEVICE_FORBIDDEN" : "CROSSDESK_DEVICE_HEARTBEAT_FAILED", "集群桌面投影读取失败");
    }
    const projections = (body as { projections: unknown[] }).projections;
    if (projections.length > 512 || projections.some(item => !validRegistration(item))) throw new FactoryError("CROSSDESK_PROJECTION_INVALID", "集群桌面投影回执无效");
    const seen = new Set<string>();
    const selected = projections.filter(item => {
      const value = item as Record<string, unknown>;
      if (value.clusterId !== peer.clusterId || seen.has(String(value.id))) return false;
      seen.add(String(value.id));
      return true;
    });
    if (selected.length !== projections.length) throw new FactoryError("CROSSDESK_PROJECTION_INVALID", "集群桌面投影归属或标识重复");
    return selected as RemoteDesktopRegistration[];
  };
}
