import type { AsyncStateDatabase } from "../state-database";
import { registryRecovery } from "../registry-recovery";
import { insertIgnore } from "../sql";
import { AsyncRunRepository } from "./async-runs";
import { AsyncSchedulerRepository } from "./async-scheduler";
import { compileDynamicRunPlan } from "./dynamic-switch";
import { parseDuration } from "./foundation";
import type { RunPlan } from "./runplan";
import { nominalTypeId, type Snapshot } from "./snapshot";
import type { SchedulerConfig } from "./scheduler-config";

type Trigger = { on: string; schedule?: string; type?: string; label?: string };
type BeanRow = { id: string; type: string };
type BeanRule = { plan: RunPlan; type: string; input: string; expected: string; label?: { key: string; value: string } };
const beanBatch = 128;
const runBatch = 32;

export class AsyncRegistryTriggers {
  constructor(private readonly runs: AsyncRunRepository) {}

  async init(): Promise<void> {
    await this.runs.db.exec("CREATE TABLE IF NOT EXISTS async_registry_trigger_scan (id INTEGER PRIMARY KEY, after_id VARCHAR(255) NOT NULL)");
    await this.runs.db.query(insertIgnore(this.runs.db.dialect ?? "sqlite", "async_registry_trigger_scan", ["id", "after_id"], ["id"])).run(1, "");
  }

  async tick(snapshot: Snapshot, config: SchedulerConfig = {}): Promise<void> {
    const rules: BeanRule[] = [];
    const cron: Array<{ plan: RunPlan; schedule: string; interval: number }> = [];
    for (const key of snapshot.keys("Line")) {
      const document = snapshot.doc(key);
      const triggers = (document.spec.trigger ?? []).filter(({ on }: Trigger) => on === "cron" || on === "bean") as Trigger[];
      if ((document.metadata.lifecycle ?? "active") !== "active" || !triggers.length) continue;
      const plan = compileDynamicRunPlan(snapshot, key);
      if (plan.budgetCapUsd === null) continue;
      const ports = Object.entries(plan.inputs);
      for (const trigger of triggers) {
        if (trigger.on === "cron" && config.cron !== false) {
          const interval = /^every:(\d+(?:ms|s|m|h|d))$/.exec(trigger.schedule ?? "")?.[1];
          if (interval && !ports.length) cron.push({ plan, schedule: trigger.schedule!, interval: parseDuration(interval) * 1000 });
        } else if (trigger.on === "bean" && ports.length === 1 && trigger.type) {
          const [input, expected] = ports[0]!;
          const equal = trigger.label?.indexOf("=");
          if (equal === 0 || equal === -1) continue;
          const label = trigger.label && equal !== undefined ? { key: trigger.label.slice(0, equal), value: trigger.label.slice(equal + 1) } : undefined;
          rules.push({ plan, type: nominalTypeId(trigger.type), input, expected: nominalTypeId(expected.replace(/^list<(.+)>$/, "$1")), label });
        }
      }
    }
    if (!cron.length && !rules.length) return;
    await this.runs.db.transaction(async (db) => {
      await db.query("UPDATE async_registry_trigger_scan SET after_id=after_id WHERE id=1").run();
      const recovery = await registryRecovery(db);
      if (recovery.pending) return;
      const pointer = await db.query<{ commit: string }>('SELECT "commit" FROM epoch_pointers WHERE name=?').get("active");
      if (pointer?.commit !== snapshot.epoch) return;
      const runs = new AsyncRunRepository(db, this.runs.clock, this.runs.ids);
      const scheduler = new AsyncSchedulerRepository(db, this.runs.clock, this.runs.ids);
      const active = config.run_cap == null ? 0 : Number((await db.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM runs WHERE state NOT IN ('SUCCEEDED','FAILED','CANCELLED')",
      ).get())?.count ?? 0);
      const limit = Math.min(runBatch, config.run_cap == null ? runBatch : config.run_cap - active);
      let created = 0;
      for (const action of cron) {
        if (created >= limit) return;
        if (action.interval <= 0 || !await scheduler.cronDue(action.plan.line, action.interval, this.runs.clock.now(), recovery)) continue;
        const run = await runs.create(action.plan, { inputs: {}, trigger: { on: "cron", schedule: action.schedule, by: "scheduler" } });
        await scheduler.recordCron(action.plan.line, run.id);
        created++;
      }
      if (rules.length && created < limit) await this.fireBeans(db, snapshot, rules, runs, scheduler, limit - created);
    });
  }

  private async fireBeans(db: AsyncStateDatabase, snapshot: Snapshot, rules: readonly BeanRule[], runs: AsyncRunRepository, scheduler: AsyncSchedulerRepository, limit: number): Promise<void> {
    const cursor = await db.query<{ after_id: string }>("SELECT after_id FROM async_registry_trigger_scan WHERE id=1").get();
    const beans = await db.query<BeanRow>("SELECT id,type FROM beans WHERE sealed=1 AND expired_at IS NULL AND id>? ORDER BY id LIMIT ?").all(cursor?.after_id ?? "", beanBatch);
    const matches = (type: string, expected: string) => expected === "any" || type === expected || snapshot.isSubtype(type, expected);
    let created = 0;
    let next = "";
    for (const bean of beans) {
      const type = nominalTypeId(bean.type);
      for (const rule of rules) {
        if (!matches(type, rule.type) || !matches(type, rule.expected)) continue;
        if (rule.label) {
          const label = await db.query("SELECT 1 FROM bean_labels WHERE bean_id=? AND key=? AND value=?").get(bean.id, rule.label.key, rule.label.value);
          if (!label) continue;
        }
        if (await db.query("SELECT 1 FROM async_trigger_fires WHERE line=? AND bean_id=?").get(rule.plan.line, bean.id)) continue;
        if (created >= limit) {
          await db.query("UPDATE async_registry_trigger_scan SET after_id=? WHERE id=1").run(next || cursor?.after_id || "");
          return;
        }
        const run = await runs.create(rule.plan, { inputs: { [rule.input]: [bean.id] }, trigger: { on: "bean", bean: bean.id, label: rule.label ? `${rule.label.key}=${rule.label.value}` : null } });
        await scheduler.recordBeanFire(rule.plan.line, bean.id, run.id);
        created++;
      }
      next = bean.id;
    }
    await db.query("UPDATE async_registry_trigger_scan SET after_id=? WHERE id=1").run(beans.length === beanBatch ? next : "");
  }
}
