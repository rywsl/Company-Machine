import { perceptionWallMs } from "./perception-clock";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import { createHash } from "node:crypto";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import type { PerceptionEvent, PerceptionEventService } from "./perception-events";

export type PerceptionWakeScope = Readonly<{
  businessSystemId: string; projectId: string; unitId: string; runId: string; unitRunId: string; attempt: number;
}>;
export type PerceptionWakeBinding = Readonly<{
  sessionId?: string;
  leaseId: string;
  surfaceId: string;
  kind: "desktop" | "browser";
  sourceGeneration: string;
  expiresAt: number;
  eventTypes?: readonly string[];
  watch: Readonly<Record<string, unknown>>;
  focus: readonly string[];
  purpose: string;
  startedAt: number;
  grantDigest?: string;
}>;
export type PerceptionWakeReceipt = Readonly<{
  sessionId: string; leaseId: string; surfaceId: string; kind: "desktop" | "browser";
  eventTypes: readonly string[]; through: number; gap?: Readonly<{ from: number; to: number }>;
}>;
export type PerceptionWakeWaitOptions = Readonly<{
  sessionId?: string;
  signal?: AbortSignal;
  active?: () => boolean | Promise<boolean>;
}>;
type Database = StateDatabase | AsyncStateDatabase;
type WakeRow = { scope_key: string; scope_json: string; subscription_id: string; binding_json: string; created_at: number };
type Deferred = { id: string; scope: PerceptionWakeScope; scopeKey: string; subscriptionId: string; resolve: (value: PerceptionWakeReceipt | undefined) => void; signal?: AbortSignal; active?: () => boolean | Promise<boolean>; timer?: ReturnType<typeof setTimeout>; abort?: () => void };

const schema = `CREATE TABLE IF NOT EXISTS perception_wake_waits (
  scope_key VARCHAR(64) NOT NULL,
  scope_json TEXT NOT NULL,
  subscription_id VARCHAR(128) NOT NULL,
  binding_json TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY(scope_key, subscription_id)
);`;
const scoped = (scope: PerceptionWakeScope) => canonicalJson({
  businessSystemId: scope.businessSystemId, projectId: scope.projectId, unitId: scope.unitId,
  runId: scope.runId, unitRunId: scope.unitRunId, attempt: scope.attempt,
});
const scopeKey = (scope: PerceptionWakeScope) => createHash("sha256").update(scoped(scope)).digest("hex");
const validScope = (scope: PerceptionWakeScope) => [scope.businessSystemId, scope.projectId, scope.unitId, scope.runId, scope.unitRunId].every(value => typeof value === "string" && value.length > 0)
  && Number.isSafeInteger(scope.attempt) && scope.attempt > 0;
const parseBinding = (row: WakeRow): PerceptionWakeBinding => JSON.parse(row.binding_json) as PerceptionWakeBinding;

/** Durable wait registration with an in-process pulse. The database remains
 * the source of truth, so process restart recovery drains pending events first. */
export class PerceptionWakeScheduler {
  private ready?: Promise<void>;
  private waiters = new Map<string, Deferred>();
  private turns = new Set<string>();
  private afterTurn = new Map<string, Array<() => void>>();
  private closed = false;
  constructor(private readonly db: Database, private readonly events: PerceptionEventService, private readonly now: () => number = perceptionWallMs) {}

  private ensureReady(): Promise<void> {
    if (!this.ready) this.ready = Promise.resolve(this.db.exec(schema)).then(() => undefined);
    return this.ready;
  }
  private async rows(scope: PerceptionWakeScope): Promise<WakeRow[]> {
    await this.ensureReady();
    return await this.db.query<WakeRow>("SELECT scope_key,scope_json,subscription_id,binding_json,created_at FROM perception_wake_waits WHERE scope_key=? ORDER BY created_at,subscription_id").all(scopeKey(scope));
  }

  async watch(scope: PerceptionWakeScope, subscriptionId: string, binding: PerceptionWakeBinding): Promise<void> {
    if (!validScope(scope) || !subscriptionId || !binding.leaseId || !binding.surfaceId || !binding.sourceGeneration
        || !Number.isSafeInteger(binding.expiresAt) || !Number.isSafeInteger(binding.startedAt) || binding.expiresAt <= this.now()) {
      throw new Error("PERCEPTION_WAKE_BINDING_INVALID");
    }
    await this.ensureReady();
    const key = scopeKey(scope);
    const existing = await this.db.query("SELECT 1 AS present FROM perception_wake_waits WHERE scope_key=? AND subscription_id=?").get(key, subscriptionId);
    if (existing) await this.db.query("UPDATE perception_wake_waits SET scope_json=?,binding_json=?,created_at=? WHERE scope_key=? AND subscription_id=?")
      .run(scoped(scope), canonicalJson(binding), this.now(), key, subscriptionId);
    else await this.db.query("INSERT INTO perception_wake_waits(scope_key,scope_json,subscription_id,binding_json,created_at) VALUES(?,?,?,?,?)")
      .run(key, scoped(scope), subscriptionId, canonicalJson(binding), this.now());
  }

  beginTurn(scope: PerceptionWakeScope): () => void {
    const key = scopeKey(scope);
    if (this.turns.has(key)) throw new Error("PERCEPTION_WAKE_TURN_ACTIVE");
    this.turns.add(key);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.turns.delete(key);
      for (const resume of this.afterTurn.get(key) ?? []) resume();
      this.afterTurn.delete(key);
    };
  }

  async binding(scope: PerceptionWakeScope): Promise<(PerceptionWakeBinding & { subscriptionId: string }) | undefined> {
    const row = (await this.rows(scope)).at(-1);
    return row ? { ...parseBinding(row), subscriptionId: row.subscription_id } : undefined;
  }

  async event(scope: PerceptionWakeScope, subscriptionId: string, event: PerceptionEvent): Promise<void> {
    const key = scopeKey(scope);
    for (const waiter of [...this.waiters.values()]) {
      if (waiter.scopeKey !== key || waiter.subscriptionId !== subscriptionId) continue;
      const rows = await this.rows(scope);
      const row = rows.find(item => item.subscription_id === subscriptionId);
      if (row) {
        const receipt = await this.pendingReceipt(parseBinding(row), subscriptionId, { signal: waiter.signal, active: waiter.active });
        if (receipt && (receipt.through >= event.sequence || receipt.gap)) waiter.resolve(receipt);
      }
    }
  }

  async waitForWake(scope: PerceptionWakeScope, options: PerceptionWakeWaitOptions = {}): Promise<PerceptionWakeReceipt | undefined> {
    if (!validScope(scope) || this.closed || options.signal?.aborted || options.active && !await options.active()) return;
    const turnKey = scopeKey(scope);
    if (this.turns.has(turnKey)) {
      await new Promise<void>(resolve => {
        const resume = () => { options.signal?.removeEventListener("abort", resume); resolve(); };
        const queue = this.afterTurn.get(turnKey) ?? [];
        queue.push(resume);
        this.afterTurn.set(turnKey, queue);
        options.signal?.addEventListener("abort", resume, { once: true });
      });
      if (this.closed || options.signal?.aborted || options.active && !await options.active()) return;
    }
    const allRows = await this.rows(scope);
    const rows: WakeRow[] = [];
    for (const row of allRows) {
      if (parseBinding(row).expiresAt <= this.now()) {
        await this.db.query("DELETE FROM perception_wake_waits WHERE scope_key=? AND subscription_id=?").run(row.scope_key, row.subscription_id);
      } else rows.push(row);
    }
    for (const row of rows) {
      let binding = parseBinding(row);
      if (options.sessionId && binding.sessionId !== options.sessionId) {
        binding = { ...binding, sessionId: options.sessionId };
        await this.db.query("UPDATE perception_wake_waits SET binding_json=? WHERE scope_key=? AND subscription_id=?")
          .run(canonicalJson(binding), row.scope_key, row.subscription_id);
      }
      const immediate = await this.pendingReceipt(binding, row.subscription_id, options);
      if (immediate) return immediate;
    }
    if (!rows.length || this.closed || options.signal?.aborted) return;
    return new Promise(resolve => {
      const waiters: Deferred[] = [];
      let finished = false;
      const finish = (receipt?: PerceptionWakeReceipt) => {
        if (finished) return;
        finished = true;
        for (const waiter of waiters) {
          this.waiters.delete(waiter.id);
          if (waiter.timer) clearTimeout(waiter.timer);
          if (waiter.abort) waiter.signal?.removeEventListener("abort", waiter.abort);
        }
        resolve(receipt);
      };
      const maximumExpiry = Math.max(...rows.map(row => parseBinding(row).expiresAt));
      for (const row of rows) {
        const binding = parseBinding(row);
        const waiter: Deferred = { id: randomUuid(), scope, scopeKey: row.scope_key, subscriptionId: row.subscription_id,
          resolve: finish, signal: options.signal, active: options.active };
        waiter.timer = setTimeout(() => finish(), Math.min(Math.max(0, maximumExpiry - this.now()), 2 ** 31 - 1));
        waiter.abort = () => finish();
        waiter.signal?.addEventListener("abort", waiter.abort, { once: true });
        waiters.push(waiter);
        this.waiters.set(waiter.id, waiter);
        // Recheck after registration to close the event/subscribe race.
        void this.pendingReceipt(binding, row.subscription_id, options).then(receipt => { if (receipt) finish(receipt); }, () => finish());
        // A concurrent cancel/revoke may delete the durable registration while
        // this wait is still loading its initial rows.
        void this.rows(scope).then(current => {
          if (!current.some(item => item.subscription_id === row.subscription_id)) finish();
        }, () => finish());
      }
    });
  }

  restoreWait(scope: PerceptionWakeScope, options: Omit<PerceptionWakeWaitOptions, "sessionId"> = {}): Promise<PerceptionWakeReceipt | undefined> {
    return this.waitForWake(scope, options);
  }

  async release(scope: Partial<PerceptionWakeScope>): Promise<void> {
    const match = [...this.waiters.values()].filter(waiter => {
      const key = waiter.scope;
      return Object.entries(scope).every(([field, value]) => (key as unknown as Record<string, unknown>)[field] === value);
    });
    for (const waiter of match) waiter.resolve(undefined);
    if (!Object.keys(scope).length) return;
    await this.ensureReady();
    // Scope predicates are matched in memory to avoid treating partial scope as SQL.
    const allRows = await this.db.query<WakeRow>("SELECT scope_key,scope_json,subscription_id,binding_json,created_at FROM perception_wake_waits").all();
    for (const row of allRows) {
      const key = JSON.parse(row.scope_json) as PerceptionWakeScope;
      if (Object.entries(scope).every(([field, value]) => (key as unknown as Record<string, unknown>)[field] === value)) {
        await this.db.query("DELETE FROM perception_wake_waits WHERE scope_key=? AND subscription_id=?").run(row.scope_key, row.subscription_id);
      }
    }
  }

  async acknowledge(subscriptionId: string, through: number): Promise<void> {
    // Pending rows are retained as the recovery record. DB event acknowledgement
    // makes them inert, and a future wait will only return a later sequence.
    void subscriptionId; void through;
  }

  close(): void {
    this.closed = true;
    for (const waiter of [...this.waiters.values()]) waiter.resolve(undefined);
    this.waiters.clear();
    for (const resumes of this.afterTurn.values()) for (const resume of resumes) resume();
    this.afterTurn.clear();
  }

  private async pendingReceipt(binding: PerceptionWakeBinding, subscriptionId: string, options: PerceptionWakeWaitOptions): Promise<PerceptionWakeReceipt | undefined> {
    if (binding.expiresAt <= this.now() || options.signal?.aborted || options.active && !await options.active()) return;
    let cursor = 0;
    let highWatermark = 0;
    const matching: PerceptionEvent[] = [];
    let gap: { from: number; to: number } | undefined;
    do {
      const page = await this.events.read(subscriptionId, cursor, 4096);
      highWatermark = page.highWatermark;
      const expectedStart = Math.max(cursor, page.acknowledgedThrough) + 1;
      if (page.gap) { gap = page.gap; break; }
      if (!page.events.length && page.highWatermark >= expectedStart) {
        gap = { from: expectedStart, to: page.highWatermark };
        break;
      }
      matching.push(...page.events.filter(event => (event.requiresAck || event.priority === "P0" || event.priority === "P1"
        || !binding.eventTypes?.length || binding.eventTypes.includes(event.type)) && event.sourceGeneration === binding.sourceGeneration));
      cursor = page.events.at(-1)?.sequence ?? page.highWatermark;
    } while (cursor < highWatermark);
    const last = matching.at(-1);
    const sessionId = options.sessionId ?? binding.sessionId;
    if ((!last && !gap) || !sessionId) return;
    return Object.freeze({ sessionId, leaseId: binding.leaseId, surfaceId: binding.surfaceId, kind: binding.kind,
      eventTypes: [...new Set(matching.map(event => event.type))], through: gap?.to ?? last!.sequence, ...(gap ? { gap } : {}) });
  }
}

/** Synchronous Operator startup probe for a persisted wait registration. */
export function hasWaitingPerception(db: StateDatabase, scope: PerceptionWakeScope, now = perceptionWallMs()): boolean {
  if (!validScope(scope)) return false;
  db.exec(schema);
  const rows = db.query<{ binding_json: string }>("SELECT binding_json FROM perception_wake_waits WHERE scope_key=?").all(scopeKey(scope));
  return rows.some(row => (JSON.parse(row.binding_json) as PerceptionWakeBinding).expiresAt > now);
}

export function createPerceptionWakeScheduler(db: Database, events: PerceptionEventService, now?: () => number): PerceptionWakeScheduler {
  return new PerceptionWakeScheduler(db, events, now);
}
