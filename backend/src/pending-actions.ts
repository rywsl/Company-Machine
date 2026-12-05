// Used by the Web workbench and read-only factory status.
export const activeActionStatuses = ["open", "claimed"];
export const activeActionSql = "status IN (" + activeActionStatuses.map(status => `'${status}'`).join(",") + ")";

type Card = { status: string; kind: string; payload: Record<string, unknown> };
type Secret = { configured: boolean; status?: string; request?: { id?: string; status?: string } | null };

export function pendingActions<C extends Card, S extends Secret>(cards: C[], secrets: S[]) {
  const covered = new Set<string>();
  const active = cards.filter(card => {
    if (!activeActionStatuses.includes(card.status)) return false;
    const id = card.kind === "secret_request" && card.payload.request_id;
    if (typeof id !== "string" || !id) return true;
    if (covered.has(id)) return false;
    covered.add(id);
    return true;
  });
  const standaloneSecrets = secrets.filter(secret => {
    const id = secret.request?.id;
    const status = secret.request?.status ?? secret.status;
    if (secret.configured || !id || covered.has(id) || (status !== undefined && status !== "requested")) return false;
    covered.add(id);
    return true;
  });
  return { active, standaloneSecrets, count: active.length + standaloneSecrets.length };
}

export function secretRequestState(request: { id: string; status: string }) {
  return { configured: request.status === "available", request: { id: request.id, status: request.status } };
}
