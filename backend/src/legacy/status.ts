import { activeActionSql, pendingActions, secretRequestState } from "../pending-actions";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ManagedDatabase } from "../sqlite";
import { assertIdentifier } from "../sql";
import type { AsyncStateProvider } from "../storage-bun-sql";
import { type Clock, SystemClock, utcIso } from "./foundation";
import { hasColumn } from "./schema";

type Counts = Record<string, number>;
type Alert = { code: string; severity: "error" | "warning"; detail: Record<string, unknown> };
type Lease = { owner: string; expires_at: string };
type EpochPointer = { name: string; commit: string };
type SafeMode = { on_flag: number; level: number; since: string | null; until: string | null };
type Cost = { total: number; today: number };
type CostSource = "model" | "transcript" | "foreman";
type CountRow = { label: string; count: number | string | bigint };
type StatusPaths = { root: string; factory: string; business: string };
const noCost: Cost = { total: 0, today: 0 };

function readDocument(path: string): Record<string, unknown> {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (error) {
    if (error instanceof SyntaxError || (error as { code?: string }).code === "ENOENT") return {};
    throw error;
  }
}

function readDatabase<T>(path: string, read: (db?: ManagedDatabase) => T): T {
  if (!existsSync(path)) return read();
  const db = new ManagedDatabase(path, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return db.transaction(() => read(db))();
  } finally { db.close(); }
}

function hasTable(db: ManagedDatabase | undefined, table: string): boolean {
  return Boolean(db?.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table));
}

function countQuery(table: string, column: string): string {
  const safeTable = assertIdentifier(table, "table");
  const safeColumn = assertIdentifier(column, "column");
  return `SELECT ${safeColumn} AS label, count(*) AS count FROM ${safeTable} GROUP BY ${safeColumn} ORDER BY ${safeColumn}`;
}

function countMap(rows: readonly CountRow[]): Counts {
  return Object.fromEntries(rows.map(({ label, count }) => [label, Number(count)]));
}

function counts(db: ManagedDatabase | undefined, table: string, column = "state"): Counts {
  return db && hasTable(db, table) ? countMap(db.query<CountRow>(countQuery(table, column)).all()) : {};
}

function readLease(db: ManagedDatabase | undefined, resource: string, now: Date) {
  return db && hasTable(db, "leases")
    ? db.query<Lease>("SELECT owner, expires_at FROM leases WHERE resource = ? AND expires_at > ?").get(resource, utcIso(now)) : null;
}

function round(value: number): number { return Number(value.toFixed(6)); }

function spendWindow(day: string) {
  const start = new Date(`${day}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  return [start.toISOString(), end.toISOString()];
}

function spendQueries(usage: boolean, jobs: boolean, historicalSessions: boolean): Partial<Record<CostSource, string>> {
  const result: Partial<Record<CostSource, string>> = {};
  if (usage) result.model = `SELECT COALESCE(sum(cost_usd), 0) AS total,
    COALESCE(sum(CASE WHEN at >= ? AND at < ? THEN cost_usd END), 0) AS today FROM model_usage AS model_entry
    ${historicalSessions ? "WHERE NOT EXISTS (SELECT 1 FROM foreman_sessions WHERE id = model_entry.job_id)" : ""}`;
  if (jobs) result.transcript = `SELECT COALESCE(sum(cost_usd), 0) AS total,
    COALESCE(sum(CASE WHEN updated_at >= ? AND updated_at < ? THEN cost_usd END), 0) AS today FROM jobs AS job
    ${usage ? "WHERE NOT EXISTS (SELECT 1 FROM model_usage WHERE job_id = job.id)" : ""}`;
  if (historicalSessions) result.foreman = `SELECT COALESCE(sum(cost_usd), 0) AS total,
    COALESCE(sum(CASE WHEN started_at >= ? AND started_at < ? THEN cost_usd END), 0) AS today FROM foreman_sessions`;
  return result;
}

function summarizeSpend({ model = noCost, transcript = noCost, foreman = noCost }: Partial<Record<CostSource, Cost>>, sessions: Counts) {
  return {
    today: { today_usd: round(Number(model.today) + Number(transcript.today) + Number(foreman.today)), foreman_today_usd: round(Number(foreman.today)) },
    total: { foreman: round(Number(foreman.total)), model: round(Number(model.total)), transcript: round(Number(transcript.total)) },
    sessions,
  };
}

function spend(db: ManagedDatabase | undefined, day: string) {
  const historicalSessions = Boolean(db && hasTable(db, "foreman_sessions") && hasColumn(db, "foreman_sessions", "cost_usd"));
  const statements = spendQueries(hasTable(db, "model_usage"), hasTable(db, "jobs"), historicalSessions);
  const values = Object.fromEntries(Object.entries(statements).map(([source, sql]) => [source, db?.query<Cost>(sql).get(...spendWindow(day)) ?? noCost]));
  return summarizeSpend(values, historicalSessions ? counts(db, "foreman_sessions") : {});
}

const pendingCardQuery = `SELECT status, kind, payload FROM human_action_cards WHERE ${activeActionSql}`;
const pendingSecretQuery = "SELECT id, status FROM secret_requests WHERE status <> 'available'";
type CardRow = { status: string; kind: string; payload: string };
type SecretRow = { id: string; status: string };

function countPending(cards: CardRow[], secrets: SecretRow[]) {
  return pendingActions(cards.map(card => ({ ...card, payload: JSON.parse(card.payload) })), secrets.map(secretRequestState)).count;
}

function readBusiness(db?: ManagedDatabase) {
  const outbox = counts(db, "foreman_outbox", "status");
  return {
    outbox,
    pendingActions: countPending(hasTable(db, "human_action_cards") ? db!.query<CardRow>(pendingCardQuery).all() : [],
      hasTable(db, "secret_requests") ? db!.query<SecretRow>(pendingSecretQuery).all() : []),
    systems: hasTable(db, "business_systems") ? db!.query<{ count: number }>("SELECT count(*) AS count FROM business_systems").get()?.count ?? 0 : 0,
    sessions: hasTable(db, "business_events") ? db!.query<{ count: number }>("SELECT count(*) AS count FROM business_events WHERE type = 'foreman.session.started'").get()?.count ?? 0 : 0,
  };
}

type StatusObservation = {
  business: ReturnType<typeof readBusiness>;
  serve: Lease | null;
  supervisor: Lease | null;
  pointers: EpochPointer[];
  mode: SafeMode | null;
  jobs: Counts;
  runs: Counts;
  changesets: Counts;
  wakes: Counts;
  approvals: Counts;
  spendSummary: ReturnType<typeof summarizeSpend>;
};

function summarizeStatus(root: string, now: Date, data: StatusObservation) {
  const at = utcIso(now);
  const config = readDocument(join(root, "factory.json"));
  const heartbeat = readDocument(join(root, "serve.json"));
  const { business, pointers, mode, jobs, runs, changesets, approvals, spendSummary } = data;
  const lease = (active: Lease | null) => ({ online: Boolean(active), owner: active?.owner ?? null, expires_at: active?.expires_at ?? null });
  const serve = { ...lease(data.serve), heartbeat_at: typeof heartbeat.last_tick_at === "string" ? heartbeat.last_tick_at : null,
    tick: typeof heartbeat.tick === "number" ? heartbeat.tick : null };
  const supervisor = lease(data.supervisor);
  const epochs = pointers.length || config.governance
    ? { active: null, candidate: null, previous: null, ...Object.fromEntries(pointers.map(({ name, commit }) => [name, commit])) } : null;
  const safe_mode = epochs ? { on: mode?.on_flag === 1, level: mode?.level ?? 0, since: mode?.since ?? null, until: mode?.until ?? null } : null;
  const outboxNames: Record<string, string> = { queued: "open", claimed: "taken", done: "done", failed: "failed" };
  const wakes = { ...data.wakes };
  for (const [state, count] of Object.entries(business.outbox)) {
    const label = outboxNames[state];
    if (label) wakes[label] = (wakes[label] ?? 0) + count;
  }
  const alerts: Alert[] = [];
  if (config.serve && !serve.online) alerts.push({ code: "SERVE_DOWN", severity: "error", detail: {} });
  if (safe_mode?.on) alerts.push({ code: "SAFE_MODE", severity: "error", detail: { level: safe_mode.level } });
  const serveConfig = config.serve as { supervise?: boolean; tick_s?: unknown } | undefined;
  if (config.foreman && !(serveConfig?.supervise ? serve.online : supervisor.online)) alerts.push({ code: "SUPERVISOR_DOWN", severity: "warning", detail: {} });
  if (jobs.DEAD) alerts.push({ code: "DLQ_NONEMPTY", severity: "warning", detail: { count: jobs.DEAD } });
  const tickSeconds = typeof serveConfig?.tick_s === "number" ? Math.max(serveConfig.tick_s, 1) : 1;
  if (serve.online && serve.heartbeat_at && Date.parse(serve.heartbeat_at) < now.getTime() - 3000 * tickSeconds) {
    alerts.push({ code: "HEARTBEAT_STALE", severity: "warning", detail: { heartbeat_at: serve.heartbeat_at } });
  }
  return {
    status: {
      ok: !alerts.some(({ severity }) => severity === "error"), at, serve, supervisor, epochs, safe_mode, jobs,
      runs, changesets, wakes: Object.fromEntries(Object.entries(wakes).sort()),
      approvals_pending: approvals.pending ?? 0, spend: spendSummary.today, alerts,
      pendingActions: business.pendingActions, businessSystems: business.systems, foremanInbox: (business.outbox.queued ?? 0) + (business.outbox.claimed ?? 0),
    },
    spendTotal: spendSummary.total,
    sessions: { ...spendSummary.sessions, ...(business.sessions ? { started: business.sessions } : {}) },
  };
}

export function factoryStatus(paths: StatusPaths, clock: Clock = new SystemClock()) {
  const now = clock.now();
  const separateBusiness = resolve(paths.factory) !== resolve(paths.business);
  return readDatabase(paths.factory, (db) => summarizeStatus(paths.root, now, {
    business: separateBusiness ? readDatabase(paths.business, readBusiness) : readBusiness(db),
    serve: readLease(db, "serve", now), supervisor: readLease(db, "supervisor", now),
    pointers: db && hasTable(db, "epoch_pointers") ? db.query<EpochPointer>('SELECT name, "commit" FROM epoch_pointers').all() : [],
    mode: db && hasTable(db, "governance_mode") ? db.query<SafeMode>('SELECT on_flag, level, since, "until" FROM governance_mode WHERE id = 1').get() : null,
    jobs: counts(db, "jobs"), runs: counts(db, "runs"), changesets: counts(db, "changesets"),
    wakes: counts(db, "wakes", "status"), approvals: counts(db, "approvals", "status"),
    spendSummary: spend(db, utcIso(now).slice(0, 10)),
  }));
}

type AggregateRow = {
  metric: string;
  label: string;
  value: number | string | bigint;
  secondary: number | string | bigint;
  first_text: string | null;
  second_text: string | null;
};

/** Query-only state reader for a factory using one shared SQL database. */
export async function remoteFactoryStatus(root: string, provider: Pick<AsyncStateProvider, "kind" | "query">, clock: Clock = new SystemClock()) {
  const now = clock.now();
  const at = utcIso(now);
  const catalogQuery = provider.kind === "postgres"
    ? "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()"
    : "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.columns WHERE table_schema = DATABASE()";
  const catalog = await provider.query<{ table_name: string; column_name: string }>(catalogQuery);
  const tables = new Set(catalog.map(({ table_name }) => table_name));
  const hasHistoricalSessions = catalog.some(({ table_name, column_name }) => table_name === "foreman_sessions" && column_name === "cost_usd");
  const statements: string[] = [];
  const params: string[] = [];
  const add = (sql: string, ...values: string[]) => { statements.push(sql); params.push(...values); };
  const group = (table: string, column = "state") => {
    if (tables.has(table)) add(`SELECT ? AS metric, label, count AS value, 0 AS secondary, NULL AS first_text, NULL AS second_text
      FROM (${countQuery(table, column)}) AS grouped`, table);
  };
  group("jobs");
  group("runs");
  group("changesets");
  group("wakes", "status");
  group("approvals", "status");
  group("foreman_outbox", "status");
  if (tables.has("human_action_cards")) add(`SELECT 'pending_card', status, 0, 0, kind, payload FROM (${pendingCardQuery}) AS cards`);
  if (tables.has("secret_requests")) add(`SELECT 'pending_secret', status, 0, 0, id, NULL FROM (${pendingSecretQuery}) AS requests`);
  if (hasHistoricalSessions) group("foreman_sessions");
  if (tables.has("business_systems")) add("SELECT 'systems', '', count(*), 0, NULL, NULL FROM business_systems");
  if (tables.has("business_events")) add("SELECT 'sessions', '', count(*), 0, NULL, NULL FROM business_events WHERE type = 'foreman.session.started'");
  if (tables.has("leases")) add("SELECT 'leases', resource, 0, 0, owner, expires_at FROM leases WHERE resource IN ('serve','supervisor') AND expires_at > ?", at);
  if (tables.has("epoch_pointers")) add('SELECT \'epochs\', name, 0, 0, "commit", NULL FROM epoch_pointers');
  if (tables.has("governance_mode")) add('SELECT \'safe_mode\', \'\', on_flag, level, since, "until" FROM governance_mode WHERE id = 1');
  const window = spendWindow(at.slice(0, 10));
  for (const [source, sql] of Object.entries(spendQueries(tables.has("model_usage"), tables.has("jobs"), hasHistoricalSessions))) {
    add(`SELECT 'spend', ?, total, today, NULL, NULL FROM (${sql}) AS recorded`, source, ...window);
  }

  // The first SELECT defines the common shape and types. Each aggregate is
  // evaluated in the same statement snapshot even under READ COMMITTED.
  const shape = "SELECT '' AS metric, '' AS label, 0 AS value, 0 AS secondary, '' AS first_text, '' AS second_text WHERE 1 = 0";
  const statement = [shape, ...statements].join(" UNION ALL ");
  const rows = statements.length ? await provider.query<AggregateRow>(statement, params) : [];
  const items = (metric: string) => rows.filter((entry) => entry.metric === metric);
  const one = (metric: string) => items(metric)[0];
  const measuredCounts = (metric: string) => countMap(items(metric).map(({ label, value }) => ({ label, count: value })));
  const measuredLease = (resource: string) => {
    const active = items("leases").find(({ label }) => label === resource);
    return active?.first_text != null && active.second_text != null ? { owner: active.first_text, expires_at: active.second_text } : null;
  };
  const mode = one("safe_mode");
  const costs = Object.fromEntries(items("spend").map(({ label, value, secondary }) => [label, { total: Number(value), today: Number(secondary) }]));
  return summarizeStatus(root, now, {
    business: { pendingActions: countPending(
      items("pending_card").map(row => ({ status: row.label, kind: row.first_text!, payload: row.second_text! })),
      items("pending_secret").map(row => ({ id: row.first_text!, status: row.label }))),
      outbox: measuredCounts("foreman_outbox"), systems: Number(one("systems")?.value ?? 0), sessions: Number(one("sessions")?.value ?? 0) },
    serve: measuredLease("serve"), supervisor: measuredLease("supervisor"),
    pointers: items("epochs").flatMap(({ label, first_text }) => first_text === null ? [] : [{ name: label, commit: first_text }]),
    mode: mode ? { on_flag: Number(mode.value), level: Number(mode.secondary), since: mode.first_text, until: mode.second_text } : null,
    jobs: measuredCounts("jobs"), runs: measuredCounts("runs"), changesets: measuredCounts("changesets"),
    wakes: measuredCounts("wakes"), approvals: measuredCounts("approvals"),
    spendSummary: summarizeSpend(costs, measuredCounts("foreman_sessions")),
  });
}

function label(value: string): string { return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll('"', '\\"'); }

export function renderMetrics({ status, spendTotal, sessions }: ReturnType<typeof factoryStatus>): string {
  const lines: string[] = [];
  const family = (name: string, help: string, type: "gauge" | "counter", value: number | Counts, key?: string) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    if (typeof value === "number") lines.push(`${name} ${value}`);
    else for (const sample of Object.keys(value).sort()) lines.push(`${name}{${key}="${label(sample)}"} ${value[sample]}`);
  };
  family("mao_up", "Whether a factory component holds its runtime lease.", "gauge", { serve: Number(status.serve.online), supervisor: Number(status.supervisor.online) }, "component");
  family("mao_jobs", "Jobs by current state.", "gauge", status.jobs, "state");
  family("mao_runs", "Line runs by current state.", "gauge", status.runs, "state");
  family("mao_changesets", "Registry changes by current state.", "gauge", status.changesets, "state");
  family("mao_wakes", "Foreman work by status.", "gauge", status.wakes, "status");
  family("mao_safe_mode", "Whether governance safe mode is active.", "gauge", Number(status.safe_mode?.on ?? false));
  family("mao_spend_usd_total", "Recorded historical spending in USD.", "counter", spendTotal, "source");
  family("mao_foreman_sessions_total", "Recorded Foreman sessions by state.", "counter", sessions, "state");
  family("mao_alerts", "Current factory alerts.", "gauge", Object.fromEntries(status.alerts.map(({ code }) => [code, 1])), "code");
  return lines.join("\n");
}
