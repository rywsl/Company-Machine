import type { IngressRequest } from "./db";

export const countRecentIngress = "SELECT COUNT(*) AS count FROM ingress_requests WHERE route_id=? AND received_at>?";

export function ingressCutoff(now: number) {
  return new Date(now - 60_000).toISOString();
}

// Use the same rule before uploading and again while holding the route lock.
// Imported historical receipts may lack the original body digest.
export function ingressIdentity(byKey?: IngressRequest, byEvent?: IngressRequest, bodyDigest?: string) {
  if (byKey && byEvent && byKey.id !== byEvent.id) return { status: "identity-conflict" as const };
  const request = byKey ?? byEvent;
  if (!request) return;
  if (request.bodyDigest && bodyDigest && request.bodyDigest !== bodyDigest) return { status: "identity-conflict" as const };
  return { status: "duplicate" as const, request };
}
