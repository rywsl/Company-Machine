import { perceptionWallMs } from "./perception-clock";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { migratePerceptionEvents, migratePerceptionEventsAsync } from "./perception-events-migration";

export type PerceptionPriority = "P0" | "P1" | "P2" | "P3" | "P4";
export type PerceptionEventScope = Readonly<Record<string, string>>;
export type PerceptionEventSubscription = Readonly<{
  subscriptionId: string;
  scope: PerceptionEventScope;
  sourceGeneration: string;
  createdAt: number;
  status: "active" | "closed";
}>;
export type PerceptionEvent = Readonly<{
  eventId: string;
  subscriptionId: string;
  sequence: number;
  sourceGeneration: string;
  priority: PerceptionPriority;
  type: string;
  frameId?: number;
  actionId?: string;
  observedAt: number;
  evidenceRefs: string[];
  requiresAck: boolean;
}>;
export type NewPerceptionEvent = Omit<PerceptionEvent, "eventId" | "subscriptionId" | "sequence">;
export type PerceptionEventRead = Readonly<{
  events: PerceptionEvent[];
  lastSequence: number;
  acknowledgedThrough: number;
  highWatermark: number;
  gap?: Readonly<{ code: "EVENT_GAP"; from: number; to: number }>;
  blocked: boolean;
}>;
export type PerceptionEventAck = Readonly<{ acknowledgedThrough: number; blocked: boolean }>;
export type Awaitable<T> = T | Promise<T>;

export interface PerceptionEventStore {
  bind(scope: PerceptionEventScope, sourceGeneration: string, createdAt: number): Awaitable<PerceptionEventSubscription>;
  append(subscriptionId: string, event: NewPerceptionEvent, maxBufferedEvents: number): Awaitable<PerceptionEvent>;
  demoteCompletion?(event: PerceptionEvent): Awaitable<PerceptionEvent>;
  read(subscriptionId: string, afterSequence: number, limit: number): Awaitable<PerceptionEventRead>;
  ack(subscriptionId: string, throughSequence: number): Awaitable<PerceptionEventAck>;
  hasBlockingEvents(subscriptionId: string): Awaitable<boolean>;
  close(subscriptionId: string): Awaitable<void>;
}

const priorityRank: Record<PerceptionPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
// A caller may mark a lower-priority completion or wake event as requiring
// acknowledgement. Its priority must never make it eligible for eviction.
const critical = (e: Pick<PerceptionEvent, "priority" | "requiresAck">) => e.priority === "P0" || e.priority === "P1" || e.requiresAck;
const asJson = (value: unknown) => canonicalJson(value);
/** Only a still-pending, byte-identical completion may be corrected. Never
 * reinsert deleted history or move a consumer's acknowledgement backwards. */
async function demoteCompletion(db: StateDatabase | AsyncStateDatabase, event: PerceptionEvent) {
  if (event.type !== "VERIFIED" || !event.requiresAck) throw Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
  const next = { ...event, type: "COMPLETION_CANDIDATE" };
  const result = await db.query(`UPDATE perception_events SET type=?,payload_json=?
    WHERE subscription_id=? AND sequence=? AND event_id=? AND type='VERIFIED'
      AND requires_ack=1 AND payload_json=? AND EXISTS (
        SELECT 1 FROM perception_event_subscriptions WHERE subscription_id=? AND acknowledged_through<?)`)
    .run(next.type, asJson(next), event.subscriptionId, event.sequence, event.eventId, asJson(event),
      event.subscriptionId, event.sequence);
  if (result.changes !== 1) throw Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
  return next;
}
const parseEvent = (row: Record<string, unknown>): PerceptionEvent => {
  const e = JSON.parse(String(row.payload_json)) as PerceptionEvent;
  return { ...e, subscriptionId: String(row.subscription_id), sequence: Number(row.sequence), eventId: String(row.event_id) };
};
const subFromRow = (row: Record<string, unknown>): PerceptionEventSubscription => ({
  subscriptionId: String(row.subscription_id), scope: JSON.parse(String(row.scope_json)),
  sourceGeneration: String(row.source_generation), createdAt: Number(row.created_at),
  status: row.status === "closed" ? "closed" : "active",
});

/** Synchronous StateDatabase adapter. Call migration before constructing it. */
export class SyncPerceptionEventStore implements PerceptionEventStore {
  constructor(private readonly db: StateDatabase) { migratePerceptionEvents(db); }
  demoteCompletion(event: PerceptionEvent) { return demoteCompletion(this.db, event); }
  bind(scope: PerceptionEventScope, sourceGeneration: string, createdAt: number) {
    const scopeJson = asJson(scope);
    const existing = this.db.query("SELECT * FROM perception_event_subscriptions WHERE scope_json=? AND source_generation=? AND status='active' ORDER BY created_at DESC LIMIT 1").get(scopeJson, sourceGeneration);
    if (existing) return subFromRow(existing);
    const subscriptionId = randomUuid();
    this.db.query("INSERT INTO perception_event_subscriptions(subscription_id,scope_json,source_generation,created_at,status) VALUES(?,?,?,?, 'active')").run(subscriptionId, scopeJson, sourceGeneration, createdAt);
    return { subscriptionId, scope: { ...scope }, sourceGeneration, createdAt, status: "active" as const };
  }
  append(subscriptionId: string, input: NewPerceptionEvent, maxBufferedEvents: number) {
    const result = this.db.transaction(() => {
    const sub = this.db.query("SELECT source_generation,status,gap_from,gap_to,acknowledged_through,next_sequence FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub || sub.status !== "active" || sub.source_generation !== input.sourceGeneration) throw new Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
    const pending = this.db.query("SELECT * FROM perception_events WHERE subscription_id=? AND sequence>? ORDER BY sequence").all(subscriptionId, Number(sub.acknowledged_through ?? 0));
    if (pending.length >= maxBufferedEvents) {
      const droppable = pending.map(parseEvent).filter(e => !critical(e))
        .sort((a, b) => priorityRank[b.priority] - priorityRank[a.priority] || a.sequence - b.sequence)[0];
      if (!droppable) {
        const lostSequence = Number(sub.next_sequence ?? 1);
        const from = sub.gap_from == null ? lostSequence : Number(sub.gap_from);
        this.db.query("UPDATE perception_event_subscriptions SET gap_from=?,gap_to=?,next_sequence=? WHERE subscription_id=?").run(from, lostSequence, lostSequence + 1, subscriptionId);
        return undefined;
      }
      this.db.query("DELETE FROM perception_events WHERE subscription_id=? AND sequence=?").run(subscriptionId, droppable.sequence);
      const from = sub.gap_from == null ? droppable.sequence : Math.min(Number(sub.gap_from), droppable.sequence);
      const to = sub.gap_to == null ? droppable.sequence : Math.max(Number(sub.gap_to), droppable.sequence);
      this.db.query("UPDATE perception_event_subscriptions SET gap_from=?,gap_to=? WHERE subscription_id=?").run(from, to, subscriptionId);
    }
    const sequence = Number(sub.next_sequence ?? 1);
    const event: PerceptionEvent = { ...input, requiresAck: input.priority === "P0" || input.priority === "P1" || input.requiresAck, evidenceRefs: [...input.evidenceRefs], eventId: randomUuid(), subscriptionId, sequence };
    this.db.query("INSERT INTO perception_events(subscription_id,sequence,event_id,priority,type,source_generation,frame_id,action_id,observed_at,evidence_refs_json,requires_ack,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(subscriptionId, event.sequence, event.eventId, event.priority, event.type, event.sourceGeneration, event.frameId ?? null, event.actionId ?? null, event.observedAt, asJson(event.evidenceRefs), event.requiresAck ? 1 : 0, asJson(event));
    this.db.query("UPDATE perception_event_subscriptions SET next_sequence=? WHERE subscription_id=?").run(sequence + 1, subscriptionId);
    return event;
    }).immediate();
    if (!result) throw new Error("PERCEPTION_EVENT_PERSISTENCE_FAILED:EVENT_GAP");
    return result;
  }
  read(subscriptionId: string, afterSequence: number, limit: number): PerceptionEventRead {
    const sub = this.db.query("SELECT * FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub) throw new Error("PERCEPTION_SUBSCRIPTION_NOT_FOUND");
    const rows = this.db.query("SELECT * FROM perception_events WHERE subscription_id=? AND sequence>? ORDER BY sequence LIMIT ?").all(subscriptionId, afterSequence, limit);
    const gapFrom = sub.gap_from == null ? undefined : Number(sub.gap_from);
    const gap = gapFrom !== undefined && afterSequence < Number(sub.gap_to)
      ? { code: "EVENT_GAP" as const, from: Math.max(gapFrom, afterSequence + 1), to: Number(sub.gap_to) } : undefined;
    const events = rows.map(parseEvent);
    const blocking = events.some(critical) || gap !== undefined || this.db.query("SELECT 1 AS yes FROM perception_events WHERE subscription_id=? AND sequence>? AND requires_ack=1 LIMIT 1").get(subscriptionId, Number(sub.acknowledged_through ?? 0)) !== null;
    const highWatermark = Number(sub.next_sequence ?? 1) - 1;
    return {
      events,
      lastSequence: events.at(-1)?.sequence ?? gap?.to ?? afterSequence,
      acknowledgedThrough: Number(sub.acknowledged_through ?? 0),
      highWatermark,
      ...(gap ? { gap } : {}),
      blocked: Boolean(blocking),
    };
  }
  ack(subscriptionId: string, throughSequence: number): PerceptionEventAck {
    const sub = this.db.query("SELECT * FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub) throw new Error("PERCEPTION_SUBSCRIPTION_NOT_FOUND");
    const current = Number(sub.acknowledged_through ?? 0);
    if (!Number.isSafeInteger(throughSequence) || throughSequence < current) throw new Error("PERCEPTION_EVENT_ACK_INVALID");
    const gap = sub.gap_from != null && throughSequence >= Number(sub.gap_from) && current < Number(sub.gap_to);
    const seqs = this.db.query("SELECT sequence FROM perception_events WHERE subscription_id=? AND sequence>? AND sequence<=? ORDER BY sequence").all(subscriptionId, current, throughSequence);
    const present = new Set(seqs.map(item => Number(item.sequence)));
    for (let sequence = current + 1; sequence <= throughSequence; sequence++) {
      const isRecordedGap = sub.gap_from != null && sequence >= Number(sub.gap_from) && sequence <= Number(sub.gap_to);
      if (!present.has(sequence) && !isRecordedGap) throw new Error("PERCEPTION_EVENT_ACK_NONCONTIGUOUS");
    }
    const max = Number(sub.next_sequence ?? 1) - 1;
    if (throughSequence > max) throw new Error("PERCEPTION_EVENT_ACK_INVALID");
    this.db.query("UPDATE perception_event_subscriptions SET acknowledged_through=? WHERE subscription_id=?").run(throughSequence, subscriptionId);
    this.db.query("DELETE FROM perception_events WHERE subscription_id=? AND sequence<=?").run(subscriptionId, throughSequence);
    if (gap && throughSequence >= Number(sub.gap_to)) this.db.query("UPDATE perception_event_subscriptions SET gap_from=NULL,gap_to=NULL WHERE subscription_id=?").run(subscriptionId);
    return { acknowledgedThrough: throughSequence, blocked: this.hasBlockingEvents(subscriptionId) };
  }
  hasBlockingEvents(subscriptionId: string) {
    const sub = this.db.query("SELECT gap_from,acknowledged_through FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub) return false;
    return sub.gap_from != null || this.db.query("SELECT 1 AS yes FROM perception_events WHERE subscription_id=? AND sequence>? AND requires_ack=1 LIMIT 1").get(subscriptionId, Number(sub.acknowledged_through ?? 0)) !== null;
  }
  close(subscriptionId: string) { this.db.query("UPDATE perception_event_subscriptions SET status='closed' WHERE subscription_id=?").run(subscriptionId); }
}

/** Promise-based adapter for Bun.SQL storage providers. */
export class AsyncPerceptionEventStore implements PerceptionEventStore {
  constructor(private readonly db: AsyncStateDatabase) {}
  demoteCompletion(event: PerceptionEvent) { return demoteCompletion(this.db, event); }
  async initialize() { await migratePerceptionEventsAsync(this.db); }
  async bind(scope: PerceptionEventScope, sourceGeneration: string, createdAt: number) {
    const scopeJson = asJson(scope);
    const existing = await this.db.query("SELECT * FROM perception_event_subscriptions WHERE scope_json=? AND source_generation=? AND status='active' ORDER BY created_at DESC LIMIT 1").get(scopeJson, sourceGeneration);
    if (existing) return subFromRow(existing);
    const subscriptionId = randomUuid();
    await this.db.query("INSERT INTO perception_event_subscriptions(subscription_id,scope_json,source_generation,created_at,status) VALUES(?,?,?,?, 'active')").run(subscriptionId, scopeJson, sourceGeneration, createdAt);
    return { subscriptionId, scope: { ...scope }, sourceGeneration, createdAt, status: "active" as const };
  }
  async append(subscriptionId: string, input: NewPerceptionEvent, maxBufferedEvents: number) {
    const result = await this.db.transaction(async tx => {
      const sub = await tx.query("SELECT source_generation,status,gap_from,gap_to,acknowledged_through,next_sequence FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
      if (!sub || sub.status !== "active" || sub.source_generation !== input.sourceGeneration) throw new Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
      const pending = await tx.query("SELECT * FROM perception_events WHERE subscription_id=? AND sequence>? ORDER BY sequence").all(subscriptionId, Number(sub.acknowledged_through ?? 0));
      if (pending.length >= maxBufferedEvents) {
        const droppable = pending.map(parseEvent).filter(e => !critical(e))
          .sort((a, b) => priorityRank[b.priority] - priorityRank[a.priority] || a.sequence - b.sequence)[0];
        if (!droppable) {
          const lostSequence = Number(sub.next_sequence ?? 1);
          const from = sub.gap_from == null ? lostSequence : Number(sub.gap_from);
          await tx.query("UPDATE perception_event_subscriptions SET gap_from=?,gap_to=?,next_sequence=? WHERE subscription_id=?").run(from, lostSequence, lostSequence + 1, subscriptionId);
          return undefined;
        }
        await tx.query("DELETE FROM perception_events WHERE subscription_id=? AND sequence=?").run(subscriptionId, droppable.sequence);
        const from = sub.gap_from == null ? droppable.sequence : Math.min(Number(sub.gap_from), droppable.sequence);
        const to = sub.gap_to == null ? droppable.sequence : Math.max(Number(sub.gap_to), droppable.sequence);
        await tx.query("UPDATE perception_event_subscriptions SET gap_from=?,gap_to=? WHERE subscription_id=?").run(from, to, subscriptionId);
      }
      const sequence = Number(sub.next_sequence ?? 1);
      const event: PerceptionEvent = { ...input, requiresAck: input.priority === "P0" || input.priority === "P1" || input.requiresAck, evidenceRefs: [...input.evidenceRefs], eventId: randomUuid(), subscriptionId, sequence };
      await tx.query("INSERT INTO perception_events(subscription_id,sequence,event_id,priority,type,source_generation,frame_id,action_id,observed_at,evidence_refs_json,requires_ack,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(subscriptionId, event.sequence, event.eventId, event.priority, event.type, event.sourceGeneration, event.frameId ?? null, event.actionId ?? null, event.observedAt, asJson(event.evidenceRefs), event.requiresAck ? 1 : 0, asJson(event));
      await tx.query("UPDATE perception_event_subscriptions SET next_sequence=? WHERE subscription_id=?").run(sequence + 1, subscriptionId);
      return event;
    });
    if (!result) throw new Error("PERCEPTION_EVENT_PERSISTENCE_FAILED:EVENT_GAP");
    return result;
  }
  async read(subscriptionId: string, afterSequence: number, limit: number): Promise<PerceptionEventRead> {
    const sub = await this.db.query("SELECT * FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub) throw new Error("PERCEPTION_SUBSCRIPTION_NOT_FOUND");
    const rows = await this.db.query("SELECT * FROM perception_events WHERE subscription_id=? AND sequence>? ORDER BY sequence LIMIT ?").all(subscriptionId, afterSequence, limit);
    const gapFrom = sub.gap_from == null ? undefined : Number(sub.gap_from);
    const gap = gapFrom !== undefined && afterSequence < Number(sub.gap_to)
      ? { code: "EVENT_GAP" as const, from: Math.max(gapFrom, afterSequence + 1), to: Number(sub.gap_to) } : undefined;
    const events = rows.map(parseEvent);
    const pendingAck = await this.db.query("SELECT 1 AS yes FROM perception_events WHERE subscription_id=? AND sequence>? AND requires_ack=1 LIMIT 1").get(subscriptionId, Number(sub.acknowledged_through ?? 0));
    const highWatermark = Number(sub.next_sequence ?? 1) - 1;
    return {
      events,
      lastSequence: events.at(-1)?.sequence ?? gap?.to ?? afterSequence,
      acknowledgedThrough: Number(sub.acknowledged_through ?? 0),
      highWatermark,
      ...(gap ? { gap } : {}),
      blocked: events.some(critical) || gap !== undefined || pendingAck !== null,
    };
  }
  async ack(subscriptionId: string, throughSequence: number): Promise<PerceptionEventAck> {
    return this.db.transaction(async tx => {
      const sub = await tx.query("SELECT * FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
      if (!sub) throw new Error("PERCEPTION_SUBSCRIPTION_NOT_FOUND");
      const current = Number(sub.acknowledged_through ?? 0);
      if (!Number.isSafeInteger(throughSequence) || throughSequence < current) throw new Error("PERCEPTION_EVENT_ACK_INVALID");
      const gap = sub.gap_from != null && throughSequence >= Number(sub.gap_from) && current < Number(sub.gap_to);
      const seqs = await tx.query("SELECT sequence FROM perception_events WHERE subscription_id=? AND sequence>? AND sequence<=? ORDER BY sequence").all(subscriptionId, current, throughSequence);
      const present = new Set(seqs.map(item => Number(item.sequence)));
      for (let sequence = current + 1; sequence <= throughSequence; sequence++) {
        const isRecordedGap = sub.gap_from != null && sequence >= Number(sub.gap_from) && sequence <= Number(sub.gap_to);
        if (!present.has(sequence) && !isRecordedGap) throw new Error("PERCEPTION_EVENT_ACK_NONCONTIGUOUS");
      }
      const max = Number(sub.next_sequence ?? 1) - 1;
      if (throughSequence > max) throw new Error("PERCEPTION_EVENT_ACK_INVALID");
      await tx.query("UPDATE perception_event_subscriptions SET acknowledged_through=? WHERE subscription_id=?").run(throughSequence, subscriptionId);
      await tx.query("DELETE FROM perception_events WHERE subscription_id=? AND sequence<=?").run(subscriptionId, throughSequence);
      if (gap && throughSequence >= Number(sub.gap_to)) await tx.query("UPDATE perception_event_subscriptions SET gap_from=NULL,gap_to=NULL WHERE subscription_id=?").run(subscriptionId);
      const pending = await tx.query("SELECT gap_from FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
      const event = await tx.query("SELECT 1 AS yes FROM perception_events WHERE subscription_id=? AND sequence>? AND requires_ack=1 LIMIT 1").get(subscriptionId, throughSequence);
      return { acknowledgedThrough: throughSequence, blocked: pending?.gap_from != null || event !== null };
    });
  }
  async hasBlockingEvents(subscriptionId: string) {
    const sub = await this.db.query("SELECT gap_from,acknowledged_through FROM perception_event_subscriptions WHERE subscription_id=?").get(subscriptionId);
    if (!sub) return false;
    return sub.gap_from != null || await this.db.query("SELECT 1 AS yes FROM perception_events WHERE subscription_id=? AND sequence>? AND requires_ack=1 LIMIT 1").get(subscriptionId, Number(sub.acknowledged_through ?? 0)) !== null;
  }
  async close(subscriptionId: string) { await this.db.query("UPDATE perception_event_subscriptions SET status='closed' WHERE subscription_id=?").run(subscriptionId); }
}

export class PerceptionEventService {
  private readonly completions = new Map<string, Promise<boolean>>();
  constructor(readonly store: PerceptionEventStore, private readonly options: { maxBufferedEvents?: number; maxReadEvents?: number } = {}) {}
  bind(scope: PerceptionEventScope, sourceGeneration: string, createdAt = perceptionWallMs()) { return this.store.bind(scope, sourceGeneration, createdAt); }
  append(subscriptionId: string, event: NewPerceptionEvent) {
    if (!event.type || event.type.length > 255 || !event.sourceGeneration || event.sourceGeneration.length > 256 || event.actionId !== undefined && event.actionId.length > 128 || event.frameId !== undefined && !Number.isSafeInteger(event.frameId) || !Number.isSafeInteger(event.observedAt) || !Array.isArray(event.evidenceRefs) || event.evidenceRefs.some(ref => typeof ref !== "string") || !["P0","P1","P2","P3","P4"].includes(event.priority)) throw new Error("PERCEPTION_EVENT_INVALID");
    return this.store.append(subscriptionId, event, this.options.maxBufferedEvents ?? 1024);
  }
  demoteCompletion(event: PerceptionEvent) {
    if (!this.store.demoteCompletion) throw Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
    return this.store.demoteCompletion(event);
  }
  /** A concurrent wake probe must not consume a provisional receipt while
   * its writer is still deciding whether a blocking event overtook it. */
  beginCompletion(subscriptionId: string) {
    if (this.completions.has(subscriptionId)) throw Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
    let finish!: (success: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    this.completions.set(subscriptionId, pending);
    return (success: boolean) => {
      if (this.completions.get(subscriptionId) !== pending) return;
      this.completions.delete(subscriptionId);
      finish(success);
    };
  }
  read(subscriptionId: string, afterSequence = 0, limit = this.options.maxReadEvents ?? 256) {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new Error("PERCEPTION_EVENT_CURSOR_INVALID");
    const pending = this.completions.get(subscriptionId);
    if (pending) return pending.then(success => {
      if (!success) throw Error("PERCEPTION_EVENT_PERSISTENCE_FAILED");
      return this.store.read(subscriptionId, afterSequence, limit);
    });
    return this.store.read(subscriptionId, afterSequence, limit);
  }
  ack(subscriptionId: string, throughSequence: number) { return this.store.ack(subscriptionId, throughSequence); }
  hasBlockingEvents(subscriptionId: string) { return this.store.hasBlockingEvents(subscriptionId); }
  close(subscriptionId: string) { return this.store.close(subscriptionId); }
}

export function createPerceptionEventService(store: PerceptionEventStore, options?: { maxBufferedEvents?: number; maxReadEvents?: number }) {
  return new PerceptionEventService(store, options);
}
export { priorityRank };
