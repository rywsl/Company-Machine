import type { SecretRequest } from "./models";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";

type Connector = { kind?: unknown; id?: unknown; enabled?: unknown };

function connectorOf(request: Pick<SecretRequest, "metadata">): Connector | undefined {
  const connector = request.metadata.connector;
  return connector && typeof connector === "object" && !Array.isArray(connector) ? connector : undefined;
}

export function requiredPackageCredential(request: Pick<SecretRequest, "metadata" | "status">): boolean {
  if (request.status !== "requested" && request.status !== "available") return false;
  const connector = connectorOf(request);
  return !connector || connector.enabled === true;
}

function webhookHost(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    return new URL(value).host || undefined;
  } catch {
    return undefined;
  }
}

export async function createImportedCredentialCards(db: AsyncStateDatabase, systemId: string, at: string, uuid: () => string): Promise<void> {
  const requests = await db.query<{
    id: string; project_id: string; name: string; status: "requested"; metadata: string; project_name: string; system_name: string;
  }>(
    `SELECT request.id,request.project_id,request.name,request.status,request.metadata,
        project.name AS project_name,owning_system.name AS system_name
      FROM secret_requests AS request JOIN projects AS project ON project.id=request.project_id
      JOIN business_systems AS owning_system ON owning_system.id=project.business_system_id
      WHERE project.business_system_id=? AND request.status='requested' ORDER BY request.created_at,request.id`,
  ).all(systemId);
  const required = requests.map(request => ({ ...request, metadata: JSON.parse(request.metadata) as Record<string, unknown> }))
    .filter(requiredPackageCredential);
  if (!required.length) return;
  const routes = await db.query<{ id: string; route: string }>("SELECT id,route FROM ingress_routes WHERE business_system_id=?").all(systemId);
  const webhooks = await db.query<{ id: string; target_url: string }>("SELECT id,target_url FROM delivery_webhooks WHERE business_system_id=?").all(systemId);
  const ingressLabels = new Map(routes.map(route => [route.id, route.route]));
  const deliveryLabels = new Map(webhooks.map(webhook => [webhook.id, webhookHost(webhook.target_url)]));
  const columns = ["id", "correlation_id", "kind", "status", "business_system_id", "project_id", "source_ref", "title", "summary", "payload", "answer_schema", "idempotency_key", "created_at", "updated_at"];
  const insert = db.query(insertIgnore(db.dialect ?? "sqlite", "human_action_cards", columns, ["idempotency_key"]));
  const schema = JSON.stringify({ type: "object", required: ["value"], properties: { value: { type: "secret" } } });
  for (const request of required) {
    const connector = connectorOf(request);
    const label = typeof connector?.id !== "string" ? undefined
      : connector.kind === "ingress" ? ingressLabels.get(connector.id) : deliveryLabels.get(connector.id);
    const description = connector?.kind === "ingress" ? `入站路由 ${label ?? request.name}`
      : connector?.kind === "delivery" ? `Webhook ${label ?? request.name}` : request.name;
    const summary = connector?.kind === "ingress" || connector?.kind === "delivery" ? `请配置 ${description}`
      : `请为 ${request.system_name} 下的 ${request.project_name} 项目配置 ${description}`;
    await insert.run(uuid(), `corr:${request.id}`, "secret_request", "open", systemId, request.project_id, request.id,
      "补充导入凭据", summary, JSON.stringify({ request_id: request.id, name: request.name, priority: "blocking", presentation: "modal" }),
      schema, `secret-request:${request.id}`, at, at);
  }
}
