import type { Context } from "./context";
import { FactoryError } from "./errors";
import { canonicalJson, parseDuration, utcIso } from "./foundation";
import type { Run, RunStore } from "./runs";
import type { Snapshot } from "./snapshot";
import { assertAllowedColumn, assertAllowedTable } from "../sql";
import { tableColumns } from "./schema";
import { registryCronDue, syncRegistryRecovery } from "../registry-recovery";

type JsonObject = Record<string, unknown>;
type Trigger = { on: "manual" | "cron" | "bean"; type?: string; label?: string; schedule?: string };
type Line = { key: string; rules: Trigger[]; inputs: Record<string, { type: string }> };
type LineStarter = { start(line: string, options: Parameters<RunStore["create"]>[1]): Run };
type SealedBean = { id: string; type: string };
type BeanRule = { line: string; type: string; label?: string; port?: [string, string] };

const inputType = (value: string) => value.replace(/^list<(.+)>$/, "$1").replace(/(@\d+)\.\d+$/, "$1");
const CRON_SCHEDULE = /^every:(\d+(?:ms|s|m|h|d))$/;
const PENDING_BATCH_SIZE = 256;

export class TriggerEngine {
  constructor(
    readonly context: Pick<Context, "db" | "clock" | "ids">,
    readonly snapshot: Snapshot,
    readonly lines: LineStarter,
  ) {
    this.context.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL,
        kind TEXT NOT NULL, job_id TEXT, data TEXT NOT NULL, run_id TEXT
      );
      CREATE TABLE IF NOT EXISTS legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS trigger_events_kind ON events(kind, seq);
      CREATE TABLE IF NOT EXISTS trigger_fires (
        line TEXT NOT NULL, bean_id TEXT NOT NULL, run_id TEXT NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY (line, bean_id)
      );
      CREATE TABLE IF NOT EXISTS cron_fires (line TEXT PRIMARY KEY, last_at TEXT NOT NULL, run_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors (name TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS trigger_epoch (id INTEGER PRIMARY KEY CHECK (id = 1), epoch TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trigger_pending (
        seq INTEGER PRIMARY KEY, bean_id TEXT NOT NULL UNIQUE
      );
    `);
    // SQLite supports the trigger syntax used by the legacy fast path. Remote
    // providers reconcile the same queue in process() and therefore skip these
    // engine-specific accelerators.
    if (this.context.db.dialect === "sqlite" || this.context.db.dialect === undefined) {
      this.context.db.exec(`
        DROP TRIGGER IF EXISTS enqueue_trigger_on_seal;
        DROP TRIGGER IF EXISTS enqueue_trigger_on_label_insert;
        DROP TRIGGER IF EXISTS enqueue_trigger_on_label_change;
        CREATE TRIGGER IF NOT EXISTS enqueue_trigger_on_seal
          AFTER UPDATE OF sealed ON beans WHEN NEW.sealed = 1 AND OLD.sealed <> 1 BEGIN
            UPDATE legacy_sequences SET value = value + 1 WHERE name = 'trigger_pending';
            INSERT INTO trigger_pending (seq,bean_id)
            SELECT value, NEW.id FROM legacy_sequences
            WHERE name = 'trigger_pending' AND NOT EXISTS (SELECT 1 FROM trigger_pending WHERE bean_id = NEW.id);
        END;
        CREATE TRIGGER IF NOT EXISTS enqueue_trigger_on_label_insert
          AFTER INSERT ON bean_labels BEGIN
            UPDATE legacy_sequences SET value = value + 1 WHERE name = 'trigger_pending';
            INSERT INTO trigger_pending (seq,bean_id)
            SELECT value, NEW.bean_id FROM legacy_sequences
            WHERE name = 'trigger_pending' AND NOT EXISTS (SELECT 1 FROM trigger_pending WHERE bean_id = NEW.bean_id);
        END;
        CREATE TRIGGER IF NOT EXISTS enqueue_trigger_on_label_change
          AFTER UPDATE OF value ON bean_labels WHEN NEW.value <> OLD.value BEGIN
            UPDATE legacy_sequences SET value = value + 1 WHERE name = 'trigger_pending';
            INSERT INTO trigger_pending (seq,bean_id)
            SELECT value, NEW.bean_id FROM legacy_sequences
            WHERE name = 'trigger_pending' AND NOT EXISTS (SELECT 1 FROM trigger_pending WHERE bean_id = NEW.bean_id);
        END;
      `);
    }
    if (!this.context.db.query("SELECT 1 FROM legacy_sequences WHERE name = 'events'").get()) {
      this.context.db.query("INSERT INTO legacy_sequences(name,value) SELECT 'events',COALESCE(MAX(seq),0) FROM events").run();
    } else {
      const eventMax = Number(this.context.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM events").get()?.value ?? 0);
      if (Number(this.context.db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='events'").get()?.value ?? 0) < eventMax) {
        this.context.db.query("UPDATE legacy_sequences SET value=? WHERE name='events'").run(eventMax);
      }
    }
    if (!this.context.db.query("SELECT 1 FROM legacy_sequences WHERE name = 'trigger_pending'").get()) {
      this.context.db.query("INSERT INTO legacy_sequences(name,value) SELECT 'trigger_pending',COALESCE(MAX(seq),0) FROM trigger_pending").run();
    } else {
      const pendingMax = Number(this.context.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM trigger_pending").get()?.value ?? 0);
      if (Number(this.context.db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='trigger_pending'").get()?.value ?? 0) < pendingMax) {
        this.context.db.query("UPDATE legacy_sequences SET value=? WHERE name='trigger_pending'").run(pendingMax);
      }
    }
    if (!tableColumns(this.context.db, "events").has("run_id")) this.context.db.exec("ALTER TABLE events ADD COLUMN run_id TEXT");
    if (this.hasJobEvents()) this.context.db.exec("CREATE INDEX IF NOT EXISTS trigger_job_events_kind ON job_events(kind)");
  }

  process(options: { limit?: number } = {}): string[] {
    const limit = options.limit ?? Infinity;
    if (limit <= 0) return [];
    const rules = this.beanRules();
    if (!rules.length) return [];
    const { db } = this.context;
    return db.transaction(() => {
      if (syncRegistryRecovery(db).pending) return [];
      this.enqueueEvents("events", "trigger.bean", "seq");
      if (this.hasJobEvents()) this.enqueueEvents("job_events", "trigger.bean.job-events", "seq");
      this.enqueueExistingBeans();
      const pending = db.query<SealedBean | { id: string; type: null }>(`
        SELECT pending.bean_id AS id, bean.type FROM trigger_pending AS pending
        LEFT JOIN beans AS bean ON bean.id = pending.bean_id AND bean.sealed = 1 AND bean.expired_at IS NULL
        ORDER BY pending.seq
        LIMIT ?
      `);
      const remove = db.query("DELETE FROM trigger_pending WHERE bean_id = ?");
      const readLabels = db.query<{ key: string; value: string }>("SELECT key, value FROM bean_labels WHERE bean_id = ?");
      const hasLabelRules = rules.some((rule) => rule.label !== undefined);
      const created: string[] = [];
      while (true) {
        const rows = pending.all(PENDING_BATCH_SIZE);
        for (const bean of rows) {
          if (bean.type !== null) {
            const labels = new Map(hasLabelRules ? readLabels.all(bean.id).map((row) => [row.key, row.value]) : []);
            for (const rule of rules) {
              if (created.length >= limit) return created.sort();
              const started = this.fireBean(rule, { id: bean.id, type: bean.type }, labels);
              if (started) created.push(started);
            }
          }
          remove.run(bean.id);
        }
        if (rows.length < PENDING_BATCH_SIZE) return created.sort();
      }
    }).immediate();
  }

  processCron(options: { enabled?: boolean; limit?: number } = {}): string[] {
    const limit = options.limit ?? Infinity;
    if (limit <= 0) return [];
    const { db, clock } = this.context;
    return db.transaction(() => {
      const recovery = syncRegistryRecovery(db);
      if (recovery.pending) return [];
      const now = clock.now();
      const at = utcIso(now);
      const created: string[] = [];
      for (const { key: line, inputs, rules } of this.activeLines()) {
        if (created.length >= limit) break;
        const previous = db.query<{ last_at: string }>("SELECT last_at FROM cron_fires WHERE line = ?").get(line);
        for (const rule of rules) {
          if (rule.on !== "cron") continue;
          const schedule = rule.schedule ?? "";
          const duration = CRON_SCHEDULE.exec(schedule)?.[1];
          const interval = duration ? parseDuration(duration) * 1000 : NaN;
          if (!Number.isFinite(interval)) {
            this.event("scheduler.cron", { line, schedule, code: "CRON_INVALID" });
            continue;
          }
          if (Object.keys(inputs).length) {
            this.event("scheduler.cron", { line, code: "CRON_INPUT_REQUIRED" });
            continue;
          }
          if (options.enabled === false || !registryCronDue(previous?.last_at, interval, now.getTime(), recovery.acceptedAt)) continue;
          const run = this.start(line, { inputs: {}, trigger: { on: "cron", schedule, by: "scheduler" } }, "scheduler.cron");
          if (!run) continue;
          if (db.query("SELECT 1 FROM cron_fires WHERE line = ?").get(line)) {
            db.query("UPDATE cron_fires SET last_at = ?, run_id = ? WHERE line = ?").run(at, run.id, line);
          } else {
            db.query("INSERT INTO cron_fires (line, last_at, run_id) VALUES (?, ?, ?)").run(line, at, run.id);
          }
          this.event("scheduler.cron", { line, run: run.id }, run.id);
          created.push(run.id);
          break;
        }
      }
      return created.sort();
    }).immediate();
  }

  private activeLines(): Line[] {
    return this.snapshot.keys("Line").flatMap((key) => {
      const { metadata, spec } = this.snapshot.doc(key);
      if ((metadata.lifecycle ?? "active") !== "active") return [];
      return [{ key, rules: spec.trigger ?? [], inputs: spec.interface?.inputs ?? {} }];
    });
  }

  private beanRules(): BeanRule[] {
    return this.activeLines().flatMap(({ key, inputs, rules }) => {
      const entries = Object.entries(inputs);
      const port: BeanRule["port"] = entries.length === 1 ? [entries[0][0], inputType(entries[0][1].type)] : undefined;
      return rules.filter((rule) => rule.on === "bean").map((rule) => ({
        line: key, type: inputType(rule.type ?? ""), label: rule.label, port,
      }));
    });
  }

  private fireBean(rule: BeanRule, bean: SealedBean, labels: ReadonlyMap<string, string>): string | undefined {
    const { db } = this.context;
    const { line, label } = rule;
    const type = inputType(bean.type);
    if (!rule.type || !this.matches(type, rule.type)) return undefined;
    if (label !== undefined) {
      const parts = label.split("=");
      if (parts.length !== 2 || !parts[0]) {
        this.event("run.trigger", { line, code: "TRIGGER_INVALID", reason: "label 不是 k=v" });
        return undefined;
      }
      if (labels.get(parts[0]) !== parts[1]) return undefined;
    }
    if (!rule.port || !this.matches(type, rule.port[1])) {
      this.event("run.trigger", { line, code: "TRIGGER_INVALID", reason: "产线需要一个兼容的接口输入" });
      return undefined;
    }
    if (db.query("SELECT 1 FROM trigger_fires WHERE line = ? AND bean_id = ?").get(line, bean.id)) return undefined;
    const details = { on: "bean", bean: bean.id, label: label ?? null };
    const run = this.start(line, { inputs: { [rule.port[0]]: bean.id }, trigger: details }, "run.trigger");
    if (!run) return undefined;
    db.query("INSERT INTO trigger_fires (line, bean_id, run_id, at) VALUES (?, ?, ?, ?)")
      .run(line, bean.id, run.id, utcIso(this.context.clock.now()));
    this.event("run.trigger", { line, bean: bean.id, label: label ?? null }, run.id);
    return run.id;
  }

  private matches(type: string, expected: string): boolean {
    return expected === "any" || type === expected || this.snapshot.isSubtype(type, expected);
  }

  private enqueueEvents(table: "events" | "job_events", name: string, column: "seq"): void {
    const { db } = this.context;
    const safeTable = assertAllowedTable(table, ["events", "job_events"] as const);
    const safeColumn = assertAllowedColumn(column, ["seq"] as const);
    const last = db.query<{ seq: number }>("SELECT seq FROM cursors WHERE name = ?").get(name)?.seq ?? 0;
    const latest = db.query<{ seq: number | null }>(`SELECT MAX(${safeColumn}) AS seq FROM ${safeTable} WHERE kind = 'bean.sealed'`).get()?.seq;
    if (latest === null || latest === undefined || latest <= last) return;
    const pending = db.query("SELECT 1 FROM trigger_pending WHERE bean_id = ?");
    const insert = db.query("INSERT INTO trigger_pending (seq, bean_id) VALUES (?, ?)");
    const allocate = () => {
      db.query("UPDATE legacy_sequences SET value = value + 1 WHERE name = 'trigger_pending'").run();
      return db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name = 'trigger_pending'").get()!.value;
    };
    const rows = db.query<{ data: string }>(
      `SELECT data FROM ${safeTable} WHERE kind = 'bean.sealed' AND ${safeColumn} > ? ORDER BY ${safeColumn}`,
    ).all(last);
    for (const { data } of rows) {
      let bean: unknown;
      try { bean = (JSON.parse(data) as { bean?: unknown }).bean; } catch { bean = undefined; }
      if (typeof bean === "string" && !pending.get(bean)) insert.run(allocate(), bean);
    }
    if (db.query("SELECT 1 FROM cursors WHERE name = ?").get(name)) {
      db.query("UPDATE cursors SET seq = ? WHERE name = ?").run(latest, name);
    } else {
      db.query("INSERT INTO cursors (name, seq) VALUES (?, ?)").run(name, latest);
    }
  }

  private enqueueExistingBeans(): void {
    const { db } = this.context;
    const previous = db.query<{ epoch: string }>("SELECT epoch FROM trigger_epoch WHERE id = 1").get();
    if (previous?.epoch === this.snapshot.epoch) return;
    const pending = db.query("SELECT 1 FROM trigger_pending WHERE bean_id = ?");
    const insert = db.query("INSERT INTO trigger_pending (seq, bean_id) VALUES (?, ?)");
    const allocate = () => {
      db.query("UPDATE legacy_sequences SET value = value + 1 WHERE name = 'trigger_pending'").run();
      return db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name = 'trigger_pending'").get()!.value;
    };
    for (const { id } of db.query<{ id: string }>("SELECT id FROM beans WHERE sealed = 1 AND expired_at IS NULL ORDER BY created_at, id").all()) {
      if (!pending.get(id)) insert.run(allocate(), id);
    }
    if (db.query("SELECT 1 FROM trigger_epoch WHERE id = 1").get()) {
      db.query("UPDATE trigger_epoch SET epoch = ? WHERE id = 1").run(this.snapshot.epoch);
    } else {
      db.query("INSERT INTO trigger_epoch (id, epoch) VALUES (1, ?)").run(this.snapshot.epoch);
    }
  }

  private hasJobEvents(): boolean {
    try {
      this.context.db.query("SELECT 1 FROM job_events LIMIT 1").get();
      return true;
    } catch {
      return false;
    }
  }

  private start(line: string, options: Parameters<LineStarter["start"]>[1], kind: "run.trigger" | "scheduler.cron"): Run | undefined {
    try {
      return this.context.db.transaction(() => this.lines.start(line, options))();
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      this.event(kind, { line, code: kind === "run.trigger" ? "TRIGGER_INVALID" : error.code, reason: error.code });
      return undefined;
    }
  }

  private event(kind: string, data: JsonObject, runId: string | null = null): void {
    const { db, clock, ids } = this.context;
    const seq = db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0)+1 AS value FROM events").get()?.value ?? 1;
    db.query("INSERT INTO events (seq,id,at,kind,data,run_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(seq, ids.new("ev"), utcIso(clock.now()), kind, canonicalJson(data), runId);
  }
}
