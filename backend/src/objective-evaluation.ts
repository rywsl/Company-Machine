import { compileExpr, type EvalEnvironment } from "../mrl/evaluator";
import { BOOL, DYN } from "../mrl/types";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import type { ObjectiveContractAuthority } from "./objective-authority";
import type { AsyncStateDatabase } from "./state-database";

type JsonObject = Record<string, unknown>;
type PortValues = Record<string, string[]>;
type Case = Awaited<ReturnType<ObjectiveContractAuthority["register"]>>["document"]["data"]["cases"][number];
type Evidence = Record<string, { kind: "job"; id: string }>;
type Scope = { id: string; objective_id: string; asset_id: string; plan_asset: string; watermark: number | string | bigint;
  context: string; standards: string; grant_json: string; created_at: string };
type Task = { id: string; agent: string; line: string; inputs: Record<string, string | string[]> };
type JobEvidenceRow = {
  run_id: string; task_id: string; agent: string; args_digest: string; payload: string;
  run_line: string; run_state: string; run_epoch: string; run_inputs: string; run_created: string;
  node_id: string; node_state: string; cache_hit: number | boolean | string; linked_at: string; node_outputs: string;
  station: string; job_epoch: string; job_state: string; phase: string; attempt: number | string | bigint;
  cost_usd: number | string; job_created: string; job_updated: string; job_inputs: string; job_outputs: string;
  run_value: string | null; job_error: string | null;
};
type BeanView = { id: string; type: string; meta: JsonObject; facts: JsonObject };

const maxCases = 64;
const maxBeanLinks = 128;
const maxRecordBytes = 256 * 1024;
const maxBeanViewBytes = 512 * 1024;
const maxEventRows = 512;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;

function invalid(cycleId: string, reason: string, name?: string): never {
  throw new FactoryError("OBJECTIVE_EVIDENCE_INVALID", "目标执行证据无效", { cycle_id: cycleId, ...(name === undefined ? {} : { case: name }), reason });
}

function stale(cycleId: string): never {
  throw new FactoryError("ASSET_CONTEXT_STALE", "目标周期的 Registry 或授权标准已变化", { id: cycleId });
}

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function readObject(raw: string | null | undefined, cycleId: string, reason: string, name?: string): JsonObject {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maxRecordBytes) invalid(cycleId, reason, name);
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { invalid(cycleId, reason, name); }
  return asObject(value) ?? invalid(cycleId, reason, name);
}

function hash(value: unknown): string {
  return digestBytes(canonicalBytes(value));
}

function resolveRefs(raw: unknown, cases: readonly Case[], cycleId: string): Evidence {
  const value = asObject(raw);
  if (cases.length > maxCases || !value || Object.keys(value).length !== cases.length) invalid(cycleId, "case-coverage");
  return Object.fromEntries(cases.map(({ name }) => {
    const ref = Object.hasOwn(value, name) ? asObject(value[name]) : undefined;
    if (!ref || Object.keys(ref).length !== 2 || !Object.hasOwn(ref, "kind") || !Object.hasOwn(ref, "id")
      || ref.kind !== "job" || typeof ref.id !== "string" || !identifier.test(ref.id)) {
      invalid(cycleId, "reference-invalid", name);
    }
    return [name, { kind: "job", id: ref.id }];
  }));
}

function readPorts(value: unknown, cycleId: string, name: string, allowScalar = false): PortValues {
  const object = asObject(value);
  if (!object || Object.keys(object).length > maxBeanLinks) invalid(cycleId, "ports-invalid", name);
  let count = 0;
  return Object.fromEntries(Object.entries(object).map(([port, raw]) => {
    const ids = allowScalar && typeof raw === "string" ? [raw] : raw;
    if (!identifier.test(port) || !Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string" || !digestPattern.test(id))) {
      invalid(cycleId, "ports-invalid", name);
    }
    count += ids.length;
    if (count > maxBeanLinks) invalid(cycleId, "ports-invalid", name);
    return [port, ids];
  }));
}

async function readJob(
  db: AsyncStateDatabase, scope: Scope, snapshot: Snapshot, entry: Case, id: string, tasks: ReadonlyMap<string, Task>,
) {
  const { id: cycleId } = scope;
  const rows = await db.query<JobEvidenceRow>(`
    SELECT run.id AS run_id, request.task_id, request.agent, request.args_digest, dispatch.payload,
      run.line AS run_line, run.state AS run_state, run.epoch AS run_epoch, run.inputs AS run_inputs, run.created_at AS run_created,
      node.node_id, node.state AS node_state, node.cache_hit, link.created_at AS linked_at, node.outputs AS node_outputs,
      job.station, job.epoch AS job_epoch, job.state AS job_state, job.phase, job.attempt, job.cost_usd,
      job.created_at AS job_created, job.updated_at AS job_updated, job.inputs AS job_inputs, job.outputs AS job_outputs,
      job.run_value, job.error AS job_error
    FROM execution_origins AS origin
    JOIN jobs AS job ON job.id=origin.execution_id
    JOIN runs AS run ON run.id=origin.parent_id
    JOIN run_requests AS request ON request.run_id=run.id AND request.cycle_id=origin.cycle_id AND request.task_id=origin.task_id
    JOIN objective_dispatches AS dispatch ON dispatch.cycle_id=request.cycle_id AND dispatch.task_id=request.task_id
    JOIN execution_origins AS run_origin ON run_origin.kind='run' AND run_origin.execution_id=run.id
      AND run_origin.objective_id=origin.objective_id AND run_origin.cycle_id=origin.cycle_id AND run_origin.task_id=origin.task_id
    JOIN execution_origins AS turn_origin ON run_origin.parent_kind='turn' AND turn_origin.kind='turn'
      AND turn_origin.execution_id=run_origin.parent_id AND turn_origin.objective_id=origin.objective_id
      AND turn_origin.cycle_id=origin.cycle_id AND turn_origin.task_id=origin.task_id
    JOIN execution_origins AS message_origin ON turn_origin.parent_kind='agent_message' AND message_origin.kind='agent_message'
      AND message_origin.execution_id=dispatch.message_id AND message_origin.execution_id=turn_origin.parent_id
      AND message_origin.objective_id=origin.objective_id AND message_origin.cycle_id=origin.cycle_id AND message_origin.task_id=origin.task_id
    JOIN run_node_jobs AS link ON link.run_id=run.id AND link.job_id=job.id
    JOIN run_nodes AS node ON node.run_id=run.id AND node.node_id=link.node_id AND node.job_id=job.id
    WHERE origin.kind='job' AND origin.parent_kind='run' AND origin.execution_id=? AND origin.cycle_id=?
      AND origin.objective_id=? AND dispatch.plan_asset=? AND dispatch.epoch=run.epoch
    LIMIT 2
  `).all(id, cycleId, scope.objective_id, scope.plan_asset);
  const job = rows[0];
  if (rows.length !== 1 || !job) invalid(cycleId, "job-origin-mismatch", entry.name);
  const subject = "station:" + job.station.replace(/^Station:/, "");
  if (subject !== entry.subject) invalid(cycleId, "subject-mismatch", entry.name);
  if (job.run_epoch !== snapshot.epoch || job.job_epoch !== job.run_epoch) stale(cycleId);
  const good = job.job_state === "SEALED" && job.node_state === "DONE";
  const failed = job.job_state === "DEAD" && job.node_state === "FAILED";
  if (Number(job.cache_hit) !== 0 || job.phase !== "execute" || (!good && !failed) ||
    !["SUCCEEDED", "FAILED", "CANCELLED"].includes(job.run_state)) invalid(cycleId, "job-not-fresh-terminal", entry.name);

  const task = tasks.get(job.task_id);
  const payload = readObject(job.payload, cycleId, "task-mismatch", entry.name);
  const runValue = readObject(job.run_value, cycleId, "job-run-mismatch", entry.name);
  if (!task || task.agent !== job.agent || task.line !== job.run_line || canonicalJson(payload.task) !== canonicalJson(task) ||
    runValue.id !== job.run_id || runValue.line !== job.run_line || runValue.epoch !== job.run_epoch) invalid(cycleId, "task-mismatch", entry.name);
  const fixed = readPorts(task.inputs, cycleId, entry.name, true);
  const inputs = readPorts(readObject(job.job_inputs, cycleId, "ports-invalid", entry.name), cycleId, entry.name);
  const actualRunInputs = readPorts(readObject(job.run_inputs, cycleId, "ports-invalid", entry.name), cycleId, entry.name);
  const outputs = readPorts(readObject(job.job_outputs, cycleId, "ports-invalid", entry.name), cycleId, entry.name);
  if (canonicalJson(fixed) !== canonicalJson(actualRunInputs) || hash({ line: task.line, inputs: fixed }) !== job.args_digest ||
    canonicalJson(outputs) !== canonicalJson(readObject(job.node_outputs, cycleId, "ports-invalid", entry.name))) {
    invalid(cycleId, "job-input-output-mismatch", entry.name);
  }
  if (entry.uses_target && canonicalJson(inputs) !== canonicalJson(fixed)) {
    invalid(cycleId, "target-inputs-unproven", entry.name);
  }
  if (!good && Object.keys(outputs).length) invalid(cycleId, "failed-job-outputs", entry.name);
  return { job, good, inputs, outputs, subject };
}

async function confirmExecution(db: AsyncStateDatabase, scope: Scope, job: JobEvidenceRow, id: string, name: string) {
  const watermark = Number(scope.watermark);
  if (!Number.isSafeInteger(watermark) || watermark < 0 || job.run_created < scope.created_at ||
    job.job_created < job.run_created || job.linked_at < job.job_created) invalid(scope.id, "execution-window", name);
  const runCreated = await db.query<{ seq: number | string | bigint }>(
    "SELECT seq FROM events WHERE run_id=? AND kind='run.created' ORDER BY seq LIMIT 1",
  ).get(job.run_id);
  const createdSeq = Number(runCreated?.seq);
  if (!Number.isSafeInteger(createdSeq) || createdSeq <= watermark) invalid(scope.id, "execution-window", name);
  const runNodes = await db.query<{ data: string }>(
    "SELECT data FROM events WHERE run_id=? AND kind='run.node' AND seq>? AND at>=? ORDER BY seq LIMIT ?",
  ).all(job.run_id, createdSeq, job.linked_at, maxEventRows + 1);
  if (runNodes.length > maxEventRows || !runNodes.some(({ data }) => {
    const event = readObject(data, scope.id, "execution-window", name);
    return event.node === job.node_id && event.job === id && event.to === "SUBMITTED";
  })) invalid(scope.id, "execution-window", name);

  // Job events have their own sequence, so order the attempt within that stream.
  const jobCreated = await db.query<{ seq: number | string | bigint; at: string }>(
    "SELECT seq,at FROM job_events WHERE job_id=? AND kind='job.created' ORDER BY seq LIMIT 1",
  ).get(id);
  const jobSeq = Number(jobCreated?.seq);
  const attempt = Number(job.attempt);
  if (!jobCreated || !Number.isSafeInteger(jobSeq) || jobSeq < 1 || jobCreated.at !== job.job_created ||
    !Number.isSafeInteger(attempt) || attempt < 1) invalid(scope.id, "execution-window", name);
  const transitions = await db.query<{ data: string; at: string }>(
    "SELECT data,at FROM job_events WHERE job_id=? AND kind='job.state' AND seq>? ORDER BY seq LIMIT ?",
  ).all(id, jobSeq, maxEventRows + 1);
  if (transitions.length > maxEventRows) invalid(scope.id, "execution-window", name);
  const events = transitions.map(({ data, at }) => ({ ...readObject(data, scope.id, "execution-window", name), at }));
  const ran = events.findIndex((event: JsonObject) => event.to === "RUNNING" && event.attempt === attempt && String(event.at) >= job.linked_at);
  const terminal = events.at(-1) as JsonObject | undefined;
  if (ran < 0 || ran >= events.length - 1 || terminal?.attempt !== attempt ||
    terminal.to !== job.job_state || terminal.at !== job.job_updated) invalid(scope.id, "execution-window", name);
  if (job.job_state === "SEALED") return null;

  // The runner stages the exact Job inputs before RUNNING. Require evidence
  // of the last attempted process result or subsequent Gate phase as well.
  const error = readObject(job.job_error, scope.id, "failure-outcome-unproven", name);
  const code = error.code;
  if (typeof code !== "string" || !/^[A-Z][A-Z0-9_]{1,79}$/.test(code)) invalid(scope.id, "failure-outcome-unproven", name);
  const exit = asObject(error.detail)?.exit_code;
  const hasExit = typeof exit === "number" && Number.isSafeInteger(exit);
  const attemptEvents = events.slice(ran + 1).filter((event: JsonObject) => event.attempt === attempt) as JsonObject[];
  if (!attemptEvents.some(({ to }) => to === "GATING")
    && !(attemptEvents.some(({ to }) => to === "FAILED") && (hasExit || code === "OPERATOR_TIMEOUT"))) {
    invalid(scope.id, "failure-outcome-unproven", name);
  }
  return { code, ...(hasExit ? { exit_code: exit } : {}) };
}

async function readBeans(
  db: AsyncStateDatabase, cycleId: string, entry: Case, id: string, job: JobEvidenceRow, good: boolean, inputs: PortValues, outputs: PortValues,
) {
  if (good) {
    const recorded = await db.query<{ direction: string; port: string; ordinal: number; bean_id: string }>(
      "SELECT direction,port,ordinal,bean_id FROM lineage WHERE job_id=? LIMIT ?",
    ).all(id, 2 * maxBeanLinks + 1);
    const links = new Set(recorded.map(({ direction, port, ordinal, bean_id }) => canonicalJson([direction, port, Number(ordinal), bean_id])));
    const expected = Object.entries({ in: inputs, out: outputs }).flatMap(([direction, ports]) => Object.entries(ports)
      .flatMap(([port, ids]) => ids.map((beanId, ordinal) => canonicalJson([direction, port, ordinal, beanId]))));
    if (links.size !== expected.length || expected.some((link) => !links.has(link))) {
      invalid(cycleId, "lineage-mismatch", entry.name);
    }
  }
  let bytes = 0;
  const readPorts = async (ports: PortValues, requireSeal: boolean) => {
    const result: Record<string, BeanView[]> = Object.create(null);
    for (const [port, ids] of Object.entries(ports)) {
      result[port] = [];
      for (const beanId of ids) {
        const row = await db.query<{ type: string; meta_json: string; facts_json: string }>(
          "SELECT type,meta_json,facts_json FROM beans WHERE id=? AND sealed=1 AND expired_at IS NULL",
        ).get(beanId);
        if (!row) invalid(cycleId, "bean-unavailable", entry.name);
        bytes += Buffer.byteLength(row.meta_json) + Buffer.byteLength(row.facts_json);
        if (bytes > maxBeanViewBytes) invalid(cycleId, "bean-evidence-too-large", entry.name);
        if (requireSeal) {
          const seals = await db.query<{ facts_json: string; report_digest: string }>(
            "SELECT facts_json,report_digest FROM seals WHERE job_id=? AND bean_id=? AND sealed_at>=? AND sealed_at<=? LIMIT 2",
          ).all(id, beanId, job.linked_at, job.job_updated);
          if (seals.length !== 1 || seals[0].facts_json !== row.facts_json || !digestPattern.test(seals[0].report_digest)) {
            invalid(cycleId, "output-seal-missing", entry.name);
          }
        }
        result[port].push({ id: beanId, type: row.type, meta: readObject(row.meta_json, cycleId, "bean-invalid", entry.name),
          facts: readObject(row.facts_json, cycleId, "bean-invalid", entry.name) });
      }
    }
    return result;
  };
  return { inputs: await readPorts(inputs, false), outputs: await readPorts(outputs, true) };
}

/** Read-only evaluator. The caller supplies its own transaction for closeout and retention updates. */
export async function evaluateObjectiveContract(
  db: AsyncStateDatabase, authority: ObjectiveContractAuthority, snapshot: Snapshot, cycleId: string, rawEvidence: unknown,
) {
  const scope = await db.query<Scope>(`
    SELECT cycle.id,cycle.objective_id,cycle.plan_asset,cycle.context,cycle.watermark,cycle.created_at,
      target.asset_id,target.standards,target.grant_json
    FROM objective_cycles AS cycle JOIN objectives AS target ON target.id=cycle.objective_id AND target.active_cycle=cycle.id
    WHERE cycle.id=? AND cycle.state='executing'
  `).get(cycleId);
  if (!scope?.plan_asset) invalid(cycleId, "executing-cycle-required");
  const context = readObject(scope.context, cycleId, "cycle-context-invalid");
  const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
  if (active?.epoch !== snapshot.epoch || context.epoch !== snapshot.epoch) stale(cycleId);

  const target = await authority.getObjective(scope.asset_id, db);
  const contractId = target.document.data.contract;
  const { standards_digest: contract } = await authority.requireAuthorized(contractId, snapshot, db);
  const grant = readObject(scope.grant_json, cycleId, "grant-invalid");
  const policyKeys = asObject(grant.extensions)?.policies ?? [];
  if (!Array.isArray(policyKeys) || policyKeys.some((key) => typeof key !== "string" || !Object.hasOwn(snapshot.docs, key))) stale(cycleId);
  const policies = Object.fromEntries(policyKeys.map((key) => [key, hash(snapshot.doc(key))]));
  if (canonicalJson({ contract, policies }) !== scope.standards) stale(cycleId);

  const assets = db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=? AND released_at IS NULL");
  const authorized = readObject((await assets.get(contractId))?.document, cycleId, "contract-unavailable");
  const cases = (authorized.data as { cases: Case[] }).cases;
  const evidence = resolveRefs(rawEvidence, cases, cycleId);
  const plan = readObject((await assets.get(scope.plan_asset))?.document, cycleId, "plan-unavailable");
  const data = asObject(plan.data);
  if ("asset:" + hash(plan) !== scope.plan_asset || plan.kind !== "objective_plan" || data?.cycle_id !== cycleId ||
    data.disposition !== "work" || !Array.isArray(data.tasks)) invalid(cycleId, "plan-mismatch");
  const tasks = new Map((data.tasks as Task[]).map((task) => [task.id, task]));
  const checks = [];
  for (const entry of cases) {
    const { id } = evidence[entry.name];
    const { job, good, inputs, outputs, subject } = await readJob(db, scope, snapshot, entry, id, tasks);
    const error = await confirmExecution(db, scope, job, id, entry.name);
    const beans = await readBeans(db, cycleId, entry, id, job, good, inputs, outputs);
    const cost = Number(job.cost_usd);
    if (!Number.isFinite(cost) || cost < 0) invalid(cycleId, "job-cost-invalid", entry.name);
    const out = { kind: "job", id, subject, state: good ? "ok" : "failed", error, cost_usd: cost, epoch: job.job_epoch,
      context_digest: hash(context), assets: [], fresh: true, handoff: null, ...beans, attempt: Number(job.attempt), receipts: [], actions: [] };
    let reason: "passed" | "assertion-false" | "assertion-error";
    try {
      reason = compileExpr(entry.assert, { environment: { out: DYN }, expect: BOOL })
        .evaluate({ out } as EvalEnvironment) === true ? "passed" : "assertion-false";
    } catch { reason = "assertion-error"; }
    checks.push({ case: entry.name, passed: reason === "passed", reason });
  }
  return { passed: checks.every((check) => check.passed), checks, evidence };
}
