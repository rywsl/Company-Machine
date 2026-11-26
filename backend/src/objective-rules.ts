import { compileExpr, type EvalEnvironment } from "../mrl/evaluator";
import { BOOL, DYN } from "../mrl/types";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, RandomIds, utcIso, type Clock } from "./legacy/foundation";
import { ObjectiveBudgetLedger, objectiveWrite } from "./objective-budget";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";

export const objectiveRuleEvents = [
  "collaboration.started", "collaboration.progress", "collaboration.blocked", "collaboration.completed", "collaboration.failed", "collaboration.cancelled",
  "objective.task.completed", "objective.cycle.discovered", "objective.cycle.completed", "objective.cycle.failed", "objective.cycle.blocked",
  "objective.plan.committed", "objective.closeout.evidence.rejected",
  "run.completed", "run.failed", "business.run.cancelled",
  "budget.reserved", "budget.settled", "budget.near_limit", "machine.result",
] as const;

export const objectiveRuleActions = ["notify_foreman", "request_budget", "schedule_review", "pause_objective", "resume_objective"] as const;
export type ObjectiveRuleEventType = typeof objectiveRuleEvents[number];
export type ObjectiveRuleAction = typeof objectiveRuleActions[number];

export type ObjectiveRule = {
  id: string;
  on: ObjectiveRuleEventType;
  when: string;
  action: ObjectiveRuleAction;
  amountUsd?: number;
  reviewAfterS?: number;
  cooldownS?: number;
  evidence?: string[];
};

export type ObjectiveRuleEvent = {
  id: string;
  type: ObjectiveRuleEventType;
  objectiveId?: string;
  cycleId?: string;
  data: Record<string, unknown>;
  at?: string;
};

export type ObjectiveRuleRequest = {
  id: string;
  objectiveId: string;
  cycleId?: string;
  ruleId: string;
  eventId: string;
  action: ObjectiveRuleAction;
  amountUsd?: number;
  payload: Record<string, unknown>;
  status: "pending" | "notified";
  foremanInboxId?: string;
  createdAt: string;
};

const eventSet = new Set<string>(objectiveRuleEvents);
const actionSet = new Set<string>(objectiveRuleActions);

function invalid(field: string, reason: string): never {
  throw new FactoryError("OBJECTIVE_INVALID", "目标规则无效", { field, reason });
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 4096) return invalid(field, "text-required");
  return value;
}

function positiveInteger(value: unknown, field: string, max: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > max) return invalid(field, "positive-integer-required");
  return Number(value);
}

export function normalizeObjectiveRules(value: unknown): ObjectiveRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) return invalid("data.rules", "list-required");
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid(`data.rules[${index}]`, "object-required");
    const item = raw as Record<string, unknown>;
    const id = text(item.id, `data.rules[${index}].id`);
    if (seen.has(id)) return invalid(`data.rules[${index}].id`, "duplicate-id");
    seen.add(id);
    const on = text(item.on, `data.rules[${index}].on`);
    if (!eventSet.has(on)) return invalid(`data.rules[${index}].on`, "unknown-event");
    const when = text(item.when, `data.rules[${index}].when`);
    try { compileExpr(when, { environment: { event: DYN, metrics: DYN, budget: DYN, objective: DYN }, expect: BOOL }); }
    catch { return invalid(`data.rules[${index}].when`, "invalid-boolean-mrl"); }
    const action = text(item.action, `data.rules[${index}].action`);
    if (!actionSet.has(action)) return invalid(`data.rules[${index}].action`, "unknown-action");
    const amountValue = item.amount_usd ?? item.amountUsd;
    const amountUsd = amountValue === undefined ? undefined : Number(amountValue);
    if (action === "request_budget" && (amountUsd === undefined || !Number.isFinite(amountUsd) || amountUsd <= 0)) {
      return invalid(`data.rules[${index}].amount_usd`, "positive-number-required");
    }
    if (amountUsd !== undefined && (!Number.isFinite(amountUsd) || amountUsd <= 0)) return invalid(`data.rules[${index}].amount_usd`, "positive-number-required");
    const reviewValue = item.review_after_s ?? item.reviewAfterS;
    const cooldownValue = item.cooldown_s ?? item.cooldownS;
    const reviewAfterS = reviewValue === undefined ? undefined : positiveInteger(reviewValue, `data.rules[${index}].review_after_s`, 86_400);
    const cooldownS = cooldownValue === undefined ? undefined : positiveInteger(cooldownValue, `data.rules[${index}].cooldown_s`, 86_400);
    const evidenceValue = item.evidence ?? item.evidence_refs;
    if (evidenceValue !== undefined && (!Array.isArray(evidenceValue) || evidenceValue.length > 32
      || evidenceValue.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 512))) {
      return invalid(`data.rules[${index}].evidence`, "evidence-reference-list-required");
    }
    if (action === "request_budget" && (!Array.isArray(evidenceValue) || evidenceValue.length === 0)) {
      return invalid(`data.rules[${index}].evidence`, "required-for-budget-request");
    }
    if (action === "schedule_review" && reviewAfterS === undefined) {
      return invalid(`data.rules[${index}].review_after_s`, "required-for-schedule-review");
    }
    return { id, on: on as ObjectiveRuleEventType, when, action: action as ObjectiveRuleAction,
      ...(amountUsd === undefined ? {} : { amountUsd }), ...(reviewAfterS === undefined ? {} : { reviewAfterS }),
      ...(cooldownS === undefined ? {} : { cooldownS }), ...(evidenceValue === undefined ? {} : { evidence: [...new Set(evidenceValue as string[])] }) };
  });
}

export function evaluateObjectiveRules(rules: readonly ObjectiveRule[], event: ObjectiveRuleEvent): ObjectiveRule[] {
  const environment: EvalEnvironment = {
    event: event.data as never,
    metrics: (event.data.metrics ?? {}) as never,
    budget: (event.data.budget ?? {}) as never,
    objective: { id: event.objectiveId, cycle_id: event.cycleId } as never,
  };
  return rules.filter((rule) => {
    if (rule.on !== event.type) return false;
    try { return compileExpr(rule.when, { environment: { event: DYN, metrics: DYN, budget: DYN, objective: DYN }, expect: BOOL }).evaluate(environment) === true; }
    catch { return false; }
  });
}

function createSchema(db: AsyncStateDatabase): Promise<void> {
  const schema = `CREATE TABLE IF NOT EXISTS objective_rule_requests (
    id VARCHAR(128) PRIMARY KEY, objective_id VARCHAR(128) NOT NULL, cycle_id VARCHAR(128), rule_id VARCHAR(256) NOT NULL,
    event_id VARCHAR(256) NOT NULL, action VARCHAR(64) NOT NULL, amount_usd DOUBLE, payload TEXT NOT NULL,
    status VARCHAR(32) NOT NULL, foreman_inbox_id VARCHAR(128), created_at VARCHAR(64) NOT NULL,
    UNIQUE(objective_id,rule_id,event_id)
  ); CREATE TABLE IF NOT EXISTS objective_rule_cursors (singleton INTEGER PRIMARY KEY CHECK(singleton=1), event_seq BIGINT NOT NULL)`;
  return db.exec(db.dialect === "postgres" ? schema.replace(/\bDOUBLE\b/g, "DOUBLE PRECISION") : schema);
}

export class ObjectiveRuleStore {
  private constructor(private readonly db: AsyncStateDatabase, private readonly clock: Clock, private readonly budget: ObjectiveBudgetLedger) {}

  static async open(db: AsyncStateDatabase, clock: Clock): Promise<ObjectiveRuleStore> {
    await createSchema(db);
    return new ObjectiveRuleStore(db, clock, await ObjectiveBudgetLedger.open(db, clock));
  }

  private async appendAuditEvent(db: AsyncStateDatabase, request: ObjectiveRuleRequest): Promise<void> {
    try {
      const sequence = await db.query<{ value: number | string | bigint }>("SELECT value FROM business_sequences WHERE name='business_events'").get();
      if (!sequence) return;
      const maximum = Number((await db.query<{ value: number | string | bigint }>("SELECT COALESCE(MAX(seq),0) AS value FROM business_events").get())?.value ?? 0);
      const next = Math.max(Number(sequence.value), maximum) + 1;
      await db.query("UPDATE business_sequences SET value=? WHERE name='business_events'").run(next);
      await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
        .run(next, new RandomIds().new("evt"), "objective.rule.triggered", canonicalJson({
          objective_id: request.objectiveId, ...(request.cycleId === undefined ? {} : { cycle_id: request.cycleId }), rule_id: request.ruleId,
          event_id: request.eventId, action: request.action, request_id: request.id,
          ...(request.amountUsd === undefined ? {} : { amount_usd: request.amountUsd }),
        }), request.createdAt);
    } catch (error) {
      const detail = error && typeof error === "object" && "detail" in error ? (error as { detail?: { reason?: unknown } }).detail?.reason : undefined;
      if (/no such table|does not exist|unknown table|unknown column|business_sequences|business_events/i.test(String(detail ?? error))) return;
      throw error;
    }
  }

  async recordEvent(event: ObjectiveRuleEvent): Promise<ObjectiveRuleRequest[]> {
    return objectiveWrite(this.db, async (db) => {
      const rows = event.objectiveId
        ? await db.query<{ id: string; asset_id: string }>("SELECT id,asset_id FROM objectives WHERE id=? AND state IN ('active','paused')").all(event.objectiveId)
        : await db.query<{ id: string; asset_id: string }>("SELECT id,asset_id FROM objectives WHERE state IN ('active','paused') ORDER BY id").all();
      const created: ObjectiveRuleRequest[] = [];
      for (const target of rows) {
        await db.query("UPDATE objectives SET state=state WHERE id=?").run(target.id);
        const asset = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=? AND released_at IS NULL").get(target.asset_id);
        if (!asset) continue;
        let document: { data?: { rules?: unknown } };
        try { document = JSON.parse(asset.document); } catch { continue; }
        let rules: ObjectiveRule[];
        try { rules = normalizeObjectiveRules(document.data?.rules); } catch { continue; }
        for (const rule of evaluateObjectiveRules(rules, { ...event, objectiveId: target.id })) {
          if (rule.cooldownS !== undefined) {
            const prior = await db.query<{ created_at: string }>(
              "SELECT created_at FROM objective_rule_requests WHERE objective_id=? AND rule_id=? ORDER BY created_at DESC LIMIT 1",
            ).get(target.id, rule.id);
            if (prior) {
              const previous = Date.parse(prior.created_at);
              const current = Date.parse(event.at ?? utcIso(this.clock.now()));
              if (Number.isFinite(previous) && Number.isFinite(current) && current - previous < rule.cooldownS * 1_000) continue;
            }
          }
          const request: ObjectiveRuleRequest = {
            id: new RandomIds().new("obr"), objectiveId: target.id, cycleId: event.cycleId, ruleId: rule.id, eventId: event.id,
            action: rule.action, ...(rule.amountUsd === undefined ? {} : { amountUsd: rule.amountUsd }),
            payload: { event_id: event.id, event_type: event.type, rule_id: rule.id, objective_id: target.id,
              ...(event.cycleId === undefined ? {} : { cycle_id: event.cycleId }),
              ...(rule.reviewAfterS === undefined ? {} : { review_after_s: rule.reviewAfterS }),
              ...(rule.evidence === undefined ? {} : { evidence: rule.evidence }),
              ...(rule.action === "request_budget" ? { budget: await this.budget.summary(target.id, db) } : {}), data: event.data }, status: "pending",
            createdAt: event.at ?? utcIso(this.clock.now()),
          };
          const result = await db.query(insertIgnore(db.dialect ?? "sqlite", "objective_rule_requests",
            ["id", "objective_id", "cycle_id", "rule_id", "event_id", "action", "amount_usd", "payload", "status", "created_at"],
            ["objective_id", "rule_id", "event_id"]))
            .run(request.id, request.objectiveId, request.cycleId ?? null, request.ruleId, request.eventId, request.action,
              request.amountUsd ?? null, canonicalJson(request.payload), request.status, request.createdAt);
          if (result.changes) {
            await this.appendAuditEvent(db, request);
            if (rule.action === "pause_objective") await db.query("UPDATE objectives SET state='paused',reason=?,updated_at=? WHERE id=? AND state='active'").run(`rule:${rule.id}`, request.createdAt, target.id);
            if (rule.action === "resume_objective") await db.query("UPDATE objectives SET state='active',reason='',updated_at=? WHERE id=? AND state='paused' AND reason LIKE 'rule:%'").run(request.createdAt, target.id);
            if (rule.action === "schedule_review" && rule.reviewAfterS !== undefined) {
              const base = Date.parse(request.createdAt);
              if (!Number.isFinite(base)) throw new FactoryError("OBJECTIVE_INVALID", "规则事件时间无效", { field: "created_at" });
              const nextDue = utcIso(new Date(base + rule.reviewAfterS * 1_000));
              await db.query("UPDATE objectives SET next_due_at=?,updated_at=? WHERE id=? AND state IN ('active','paused')")
                .run(nextDue, request.createdAt, target.id);
            }
            created.push(request);
          }
        }
      }
      return created;
    });
  }

  async listPending(limit = 100): Promise<ObjectiveRuleRequest[]> {
    const rows = await this.db.query<any>("SELECT * FROM objective_rule_requests WHERE status='pending' ORDER BY created_at,id LIMIT ?").all(limit);
    return rows.map((row: any) => ({ id: row.id, objectiveId: row.objective_id, cycleId: row.cycle_id ?? undefined, ruleId: row.rule_id,
      eventId: row.event_id, action: row.action, amountUsd: row.amount_usd === null ? undefined : Number(row.amount_usd),
      payload: JSON.parse(row.payload), status: row.status, foremanInboxId: row.foreman_inbox_id ?? undefined, createdAt: row.created_at }));
  }

  async markNotified(id: string, inboxId: string): Promise<void> {
    await this.db.query("UPDATE objective_rule_requests SET status='notified',foreman_inbox_id=? WHERE id=? AND status='pending'").run(inboxId, id);
  }

  async drainBusinessEvents(limit = 100): Promise<ObjectiveRuleRequest[]> {
    await this.db.query(insertIgnore(this.db.dialect ?? "sqlite", "objective_rule_cursors", ["singleton", "event_seq"], ["singleton"])).run(1, 0);
    const cursor = Number((await this.db.query<{ event_seq: number | string | bigint }>("SELECT event_seq FROM objective_rule_cursors WHERE singleton=1").get())?.event_seq ?? 0);
    const events = await this.db.query<{ seq: number | string | bigint; id: string; type: string; data: string; created_at: string }>(
      "SELECT seq,id,type,data,created_at FROM business_events WHERE seq>? ORDER BY seq LIMIT ?").all(cursor, limit);
    const created: ObjectiveRuleRequest[] = [];
    for (const event of events) {
      if (eventSet.has(event.type)) {
        let data: Record<string, unknown> = {};
        try { data = JSON.parse(event.data) as Record<string, unknown>; } catch { data = {}; }
        const requests = await this.recordEvent({ id: event.id, type: event.type as ObjectiveRuleEventType,
          objectiveId: typeof data.objective_id === "string" ? data.objective_id : undefined,
          cycleId: typeof data.cycle_id === "string" ? data.cycle_id : undefined, data, at: event.created_at });
        created.push(...requests);
      }
      await this.db.query("UPDATE objective_rule_cursors SET event_seq=? WHERE singleton=1 AND event_seq<?").run(Number(event.seq), Number(event.seq));
    }
    return created;
  }
}
