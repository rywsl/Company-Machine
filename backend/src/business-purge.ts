import { foremanPlanScope } from "./foreman-plans";
import { assertIdentifier, buildInClause, type SqlDialect } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type TableName = { name: string };
type Filter = { sql: string; bindings: number; tables: readonly string[] };
type Scope = { table: string; key: string; filter: Filter };
type Deletion = readonly [table: string, filter: Filter];

function tableNamesQuery(dialect: SqlDialect | undefined): string {
  if (dialect === "postgres") {
    return "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'";
  }
  if (dialect === "mysql") {
    return "SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'";
  }
  return "SELECT name FROM sqlite_schema WHERE type='table'";
}

const exact = (expression: string): Filter => ({ sql: `${expression}=?`, bindings: 1, tables: [] });
const system = exact("business_system_id");
const scope = (table: string, filter: Filter = system, key = "id"): Scope => ({ table, key, filter });
const projects = scope("projects");
const units = scope("business_units");
const runs = scope("business_runs");
const signals = scope("operator_foreman_signals");

function through(expression: string, target: Scope): Filter {
  const safeTable = assertIdentifier(target.table, "table");
  const safeColumn = assertIdentifier(target.key, "column");
  return {
    sql: `${expression} IN (SELECT ${safeColumn} FROM ${safeTable} WHERE ${target.filter.sql})`,
    bindings: target.filter.bindings,
    tables: [safeTable, ...target.filter.tables],
  };
}

function either(...filters: Filter[]): Filter {
  return {
    sql: filters.map(({ sql }) => `(${sql})`).join(" OR "),
    bindings: filters.reduce((total, filter) => total + filter.bindings, 0),
    tables: filters.flatMap(({ tables }) => tables),
  };
}

const also = (filter: Filter, condition: string): Filter => ({
  ...filter,
  sql: `${condition} AND (${filter.sql})`,
});

function systemOrProject(systemField: string, projectField: string): Filter {
  return either(exact(systemField), also(through(projectField, projects), `${systemField} IS NULL`));
}

export function jsonField(dialect: SqlDialect | undefined, property: "business_system_id" | "project_id" | "projectId"): string {
  const column = property === "projectId" ? "config" : "metadata";
  if (dialect === "postgres") return `(CAST(${column} AS jsonb)->>'${property}')`;
  if (dialect === "mysql") return `(CASE WHEN JSON_VALID(${column}) THEN NULLIF(JSON_UNQUOTE(JSON_EXTRACT(${column},'$.${property}')),'null') END)`;
  return `(CASE WHEN json_valid(${column}) THEN json_extract(${column},'$.${property}') END)`;
}

function deletions(dialect: SqlDialect | undefined): Deletion[] {
  const unitRuns = scope("unit_runs", through("run_id", runs));
  const projectOwned = through("project_id", projects);
  const runOwned = through("run_id", runs);
  const unitRunOwned = through("unit_run_id", unitRuns);
  const reviewCalls = through("id", scope("unit_product_reviews", unitRunOwned, "call_id"));
  const unitOwned = through("unit_id", units);
  const artifacts = scope("artifacts", projectOwned);
  const secrets = scope("secret_requests", projectOwned);
  const cards = scope("human_action_cards", systemOrProject("business_system_id", "project_id"));
  const ingressRoutes = scope("ingress_routes");
  const deliveryWebhooks = scope("delivery_webhooks");
  const actions = scope("action_requests", either(runOwned, unitRunOwned,
    also(through("source_id", signals), "source='operator_signal'")));
  const messages = scope("business_talk_messages", systemOrProject(jsonField(dialect, "business_system_id"), jsonField(dialect, "project_id")));
  const inboxes = scope("foreman_outbox", through("message_id", messages));
  const browserTickets = scope("browser_authorizations", through(jsonField(dialect, "projectId"), projects));

  // Keep explicit ownership rules. A reference to a unit elsewhere (such as a
  // surviving run's upstream input) does not make that row owned by this unit.
  return [
    ["action_receipts", through("action_id", actions)],
    ["action_requests", actions.filter],
    ["business_resource_resolutions", through("signal_id", signals)],
    ["operator_fault_followups", through("signal_id", signals)],
    ["runtime_permission_grants", system],
    ["operator_foreman_signals", system],
    ["operator_fault_verifications", runOwned],
    ["operator_run_rebuilds", runOwned],
    ["authored_machine_database_claims", reviewCalls],
    ["authored_machine_calls", reviewCalls],
    ["unit_product_reviews", unitRunOwned],
    ["unit_machine_products", unitRunOwned],
    ["operator_faults", unitRunOwned],
    ["operator_skill_attempt_uses", unitRunOwned],
    ["operator_skill_tool_calls", unitRunOwned],
    ["supervision_events", unitRunOwned],
    ["script_repair_claims", unitRunOwned],
    ["supervised_work", unitRunOwned],
    ["operator_program_files", unitRunOwned],
    ["operator_programs", unitRunOwned],
    ["operator_skill_attempts", unitRunOwned],
    ["operator_skill_publications", system],
    ["operator_skill_heads", unitOwned],
    ["operator_skill_versions", system],
    ["unit_run_owners", unitRunOwned],
    ["machine_attempts", unitRunOwned],
    ["operator_binding_snapshots", unitRunOwned],
    ["async_unit_execution", unitRunOwned],
    ["async_unit_checkpoint_handoff", unitRunOwned],
    ["business_resource_uses", unitRunOwned],
    ["unit_recovery_calls", unitRunOwned],
    ["application_effect_keys", unitRunOwned],
    ["application_changes", unitRunOwned],
    ["capability_effects", unitRunOwned],
    ["unit_recovery_reviews", unitRunOwned],
    ["unit_secret_requests", either(unitRunOwned, through("request_id", secrets))],
    ["async_business_registry_runs", through("business_run_id", runs)],
    ["async_business_run_plans", runOwned],
    ["business_recycle_claims", runOwned],
    ["business_recycle_stops", runOwned],
    ["business_run_dispatch", runOwned],
    ["business_run_edges", runOwned],
    ["business_run_graphs", runOwned],
    ["business_run_upstream_inputs", runOwned],
    ["factory_run_continuations", either(exact("target_system_id"), through("source_run_id", runs), through("root_run_id", runs))],
    ["factory_run_joins", either(exact("target_system_id"), through("root_run_id", runs))],
    ["factory_run_plans", through("root_run_id", runs)],
    ["async_foreman_run_results", runOwned],
    ["unit_runs", runOwned],
    ["business_runs", system],
    ["browser_card_actions", through("authorization_id", browserTickets)],
    ["browser_session_health_rules", through("authorization_id", browserTickets)],
    ["browser_authorizations", browserTickets.filter],
    ["human_action_answers", through("card_id", cards)],
    ["validator_runs", either(through("card_id", cards), through("request_id", secrets))],
    ["human_action_cards", cards.filter],
    ["secret_requests", projectOwned],
    ["foreman_mailbox_receipts", through("message_id", inboxes)],
    ["business_foreman_sessions", through("source_inbox_id", inboxes)],
    ["foreman_conversations", systemOrProject("business_system_id", "project_id")],
    ["foreman_outbox", inboxes.filter],
    ["business_talk_messages", messages.filter],
    ["artifact_file_grants", through("artifact_id", artifacts)],
    ["artifacts", projectOwned],
    ["foreman_source_grants", projectOwned],
    ["project_sources", projectOwned],
    ["ingress_replays", through("route_id", ingressRoutes)],
    ["ingress_requests", system],
    ["ingress_routes", system],
    ["deliveries", through("subscription_id", deliveryWebhooks)],
    ["delivery_webhooks", system],
    ["improvement_requests", system],
    ["runtime_control_requests", system],
    ["runtime_revisions", system],
    ["business_graph_shadow_cases", system],
    ["production_release_inputs", exact("business_id")],
    ["production_release_seals", exact("business_id")],
    ["production_publications", exact("business_id")],
    ["business_graph_releases", system],
    ["business_conversions", system],
    ["business_resource_grants", unitOwned],
    ["ui_experience", system],
    ["authored_machine_state", unitOwned],
    ["authored_machine_trial_state", unitOwned],
    ["browser_machine_heads", through("machine_id", units)],
    ["browser_machine_recipes", through("machine_id", units)],
    ["machine_development", system],
    ["machine_postgres_resources", system],
    ["archive_publication_receipts", system],
    ["archive_resource_installations", system],
    ["factory_links", either(exact("source_system_id"), exact("target_system_id"))],
    ["production_operator_reviews", system],
    ["production_operator_reservations", system],
    ["business_units", system],
    ["projects", system],
    ["business_systems", exact("id")],
  ];
}

const foremanScopedRecords = [
  ["foreman_plans", "scope_key"],
  ["foreman_decisions", "scope_key"],
  ["foreman_experience", "scope_digest"],
  ["async_foreman_execution", "scope_key"],
  ["async_foreman_sessions", "scope_key"],
] as const;

function skillCandidatesQuery(known: Set<string>, dialect: SqlDialect | undefined) {
  if (!["business_systems", "operator_skill_versions", "operator_skill_publications"].every(table => known.has(table))) return;
  // Source and receiver purges can touch the same version. Lock candidates in
  // version order before removing publications so the last receiver can collect it.
  const lock = dialect === "mysql" || dialect === "postgres" ? " FOR UPDATE" : "";
  return `SELECT skill.id FROM operator_skill_versions AS skill WHERE skill.business_system_id=?
    OR EXISTS (SELECT 1 FROM operator_skill_publications AS publication
      WHERE publication.business_system_id=? AND publication.version_id=skill.id)
    ORDER BY skill.id` + lock;
}

const upstreamSnapshotTables = [
  "business_runs", "projects", "artifacts", "artifact_file_grants", "business_run_upstream_inputs",
  "business_upstream_artifact_snapshots", "business_upstream_artifact_files",
];
const affectedUpstreamSnapshots = `SELECT DISTINCT snapshot.id FROM business_upstream_artifact_snapshots AS snapshot
  JOIN business_run_upstream_inputs AS input_grant ON input_grant.artifact_id=snapshot.id
  JOIN business_runs AS run ON run.id=input_grant.run_id WHERE run.business_system_id=?`;
const saveUpstreamArtifacts = `INSERT INTO business_upstream_artifact_snapshots(id,project_id,source_id,kind,ref,metadata,created_at)
  SELECT artifact.id,artifact.project_id,artifact.source_id,artifact.kind,artifact.ref,artifact.metadata,artifact.created_at
  FROM artifacts AS artifact JOIN projects AS project ON project.id=artifact.project_id
  WHERE project.business_system_id=? AND EXISTS (
    SELECT 1 FROM business_run_upstream_inputs AS input_grant JOIN business_runs AS run ON run.id=input_grant.run_id
    WHERE input_grant.artifact_id=artifact.id AND run.business_system_id<>project.business_system_id)`;
const saveUpstreamFiles = `INSERT INTO business_upstream_artifact_files(artifact_id,position,digest,size)
  SELECT file_grant.artifact_id,file_grant.position,file_grant.digest,file_grant.size
  FROM artifact_file_grants AS file_grant JOIN business_upstream_artifact_snapshots AS snapshot ON snapshot.id=file_grant.artifact_id
  JOIN projects AS project ON project.id=snapshot.project_id WHERE project.business_system_id=?`;

function* statements(known: Set<string>, dialect: SqlDialect | undefined, id: string, projectIds: string[], skillIds?: string[],
  upstreamSnapshotIds?: string[]) {
  if (upstreamSnapshotIds) {
    yield { sql: saveUpstreamArtifacts, params: [id] };
    yield { sql: saveUpstreamFiles, params: [id] };
  }
  // The global scope hashes [null, null]. Never include it in a unit cleanup.
  const digests = [foremanPlanScope({ business_system_id: id })];
  for (const projectId of projectIds) {
    digests.push(foremanPlanScope({ business_system_id: id, project_id: projectId }), foremanPlanScope({ project_id: projectId }));
  }
  for (const [table, column] of foremanScopedRecords) {
    if (!known.has(table)) continue;
    const safeTable = assertIdentifier(table, "table");
    const safeColumn = assertIdentifier(column, "column");
    if (known.has("foreman_conversations") && known.has("projects")) {
      const owner = systemOrProject("business_system_id", "project_id");
      yield { sql: `DELETE FROM ${safeTable} WHERE ${safeColumn} IN (SELECT scope_key FROM foreman_conversations WHERE ${owner.sql})`,
        params: Array<string>(owner.bindings).fill(id) };
    }
    for (let offset = 0; offset < digests.length; offset += 500) {
      const list = buildInClause(digests.slice(offset, offset + 500));
      yield { sql: `DELETE FROM ${safeTable} WHERE ${safeColumn} IN (${list.sql})`, params: list.params };
    }
  }
  for (const [table, filter] of deletions(dialect)) {
    if (table === "operator_skill_versions" && skillIds !== undefined) continue;
    if (!known.has(table) || !filter.tables.every((dependency) => known.has(dependency))) continue;
    const safeTable = assertIdentifier(table, "table");
    yield {
      sql: `DELETE FROM ${safeTable} WHERE ${filter.sql}`,
      params: Array<string>(filter.bindings).fill(id),
    };
  }
  // The files and their metadata are private to the runs that selected them.
  // Collect the affected snapshots whose last run grant was just removed.
  for (let offset = 0; upstreamSnapshotIds && offset < upstreamSnapshotIds.length; offset += 500) {
    const list = buildInClause(upstreamSnapshotIds.slice(offset, offset + 500));
    yield {
      sql: `DELETE FROM business_upstream_artifact_files WHERE artifact_id IN (${list.sql})
        AND NOT EXISTS (SELECT 1 FROM business_run_upstream_inputs AS input_grant
          WHERE input_grant.artifact_id=business_upstream_artifact_files.artifact_id)`,
      params: list.params,
    };
    yield {
      sql: `DELETE FROM business_upstream_artifact_snapshots WHERE id IN (${list.sql})
        AND NOT EXISTS (SELECT 1 FROM business_run_upstream_inputs AS input_grant
          WHERE input_grant.artifact_id=business_upstream_artifact_snapshots.id)`,
      params: list.params,
    };
  }
  if (!skillIds) return;
  // A published version is a document that the receiving unit can adopt without
  // the source Operator or its runs. Only collect candidates with neither a
  // source system nor a publication after removing the target system's rows.
  for (let offset = 0; offset < skillIds.length; offset += 500) {
    const list = buildInClause(skillIds.slice(offset, offset + 500));
    yield {
      sql: `DELETE FROM operator_skill_versions WHERE id IN (${list.sql})
        AND NOT EXISTS (SELECT 1 FROM business_systems AS source WHERE source.id=operator_skill_versions.business_system_id)
        AND NOT EXISTS (SELECT 1 FROM operator_skill_publications AS publication WHERE publication.version_id=operator_skill_versions.id)`,
      params: list.params,
    };
  }
}

// Run these statements inside the transaction that verifies the deletion
// deadline. Audit streams, shared warehouse content and external storage have
// lifecycles independent of the selected unit.
export function purgeBusinessRows(db: StateDatabase, id: string): void {
  const known = new Set(db.query<TableName>(tableNamesQuery(db.dialect)).all().map(({ name }) => name));
  const projectIds = known.has("projects")
    ? db.query<{ id: string }>("SELECT id FROM projects WHERE business_system_id=?").all(id).map(({ id }) => id) : [];
  const skillQuery = skillCandidatesQuery(known, db.dialect);
  const skillIds = skillQuery ? db.query<{ id: string }>(skillQuery).all(id, id).map(({ id }) => id) : undefined;
  const upstreamSnapshotIds = upstreamSnapshotTables.every(table => known.has(table))
    ? db.query<{ id: string }>(affectedUpstreamSnapshots).all(id).map(({ id }) => id) : undefined;
  for (const { sql, params } of statements(known, db.dialect, id, projectIds, skillIds, upstreamSnapshotIds)) db.query(sql).run(...params);
}

export async function purgeAsyncBusinessRows(db: AsyncStateDatabase, id: string): Promise<void> {
  const known = new Set((await db.query<TableName>(tableNamesQuery(db.dialect)).all()).map(({ name }) => name));
  const projectIds = known.has("projects")
    ? (await db.query<{ id: string }>("SELECT id FROM projects WHERE business_system_id=?").all(id)).map(({ id }) => id) : [];
  const skillQuery = skillCandidatesQuery(known, db.dialect);
  const skillIds = skillQuery ? (await db.query<{ id: string }>(skillQuery).all(id, id)).map(({ id }) => id) : undefined;
  const upstreamSnapshotIds = upstreamSnapshotTables.every(table => known.has(table))
    ? (await db.query<{ id: string }>(affectedUpstreamSnapshots).all(id)).map(({ id }) => id) : undefined;
  for (const { sql, params } of statements(known, db.dialect, id, projectIds, skillIds, upstreamSnapshotIds)) await db.query(sql).run(...params);
}
