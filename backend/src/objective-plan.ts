import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { nominalTypeId, type Snapshot } from "./legacy/snapshot";
import type { Bean } from "./legacy/warehouse";

type ExecutionReference = { kind: "job" | "turn" | "run" | "receipt" | "trial"; id: string };
type Reference = { kind: "asset"; id: string } | ExecutionReference;
type Task = {
  id: string;
  candidate: string;
  agent: string;
  line: string;
  inputs: Record<string, string | string[]>;
};

export type ObjectivePlanContext = {
  cycleId: string;
  objectiveAssetId: string;
  epoch: string;
  snapshot: Snapshot;
  grant: { agents: readonly string[]; lines: readonly string[]; every_s: number };
  // Readers are bound by the control plane to the cycle, authority snapshot and
  // transaction. A reference is allowed only after its source and scope agree.
  canReference(reference: Reference): Promise<boolean>;
  readInputBean(input: { id: string; agent: string; line: string; port: string }): Promise<Pick<Bean, "id" | "type" | "sealed" | "expiredAt"> | undefined>;
};

type Data = Record<string, unknown>;
const namePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const assetPattern = /^asset:sha256:[a-f0-9]{64}$/;
const beanPattern = /^sha256:[a-f0-9]{64}$/;
const evidenceKinds = new Set<string>(["job", "turn", "run", "receipt", "trial"]);

function invalid(field: string, reason: string): never {
  throw new FactoryError("OBJECTIVE_INVALID", "目标计划无效", { field, reason });
}

function text(value: unknown, field: string, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || (pattern && !pattern.test(value))) {
    return invalid(field, "invalid-text");
  }
  return value;
}

function record(value: unknown, field: string, keys?: readonly string[]): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field, "object-required");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid(field, "object-required");
  const data = value as Data;
  if (keys && Object.keys(data).some((key) => !keys.includes(key))) return invalid(field, "unknown-field");
  return data;
}

function list<T>(value: unknown, field: string, read: (item: unknown, field: string) => T): T[] {
  if (!Array.isArray(value)) return invalid(field, "list-required");
  return Array.from(value, (item, index) => read(item, field + "." + index));
}

function unique(values: string[], field: string): Set<string> {
  const ids = new Set(values);
  if (ids.size !== values.length) invalid(field, "duplicate-id");
  return ids;
}

function referenceIds(value: unknown, field: string, pattern: RegExp): string[] {
  return [...new Set(list(value, field, (item, path) => text(item, path, pattern)))].sort();
}

function readTask(value: unknown, field: string): Task {
  const task = record(value, field, ["id", "candidate", "agent", "line", "inputs"]);
  const inputs = Object.entries(record(task.inputs, field + ".inputs")).map(([port, refs]) => {
    text(port, field + ".inputs.port", namePattern);
    const path = field + ".inputs." + port;
    const value = Array.isArray(refs)
      ? list(refs, path, (item, path) => text(item, path, beanPattern))
      : text(refs, path, beanPattern);
    return [port, value] as const;
  });
  return {
    id: text(task.id, field + ".id", namePattern),
    candidate: text(task.candidate, field + ".candidate", namePattern),
    agent: text(task.agent, field + ".agent", namePattern),
    line: text(task.line, field + ".line"),
    inputs: Object.fromEntries(inputs),
  };
}

function readExecutionReference(value: unknown, field: string): ExecutionReference {
  const reference = record(value, field, ["kind", "id"]);
  if (typeof reference.kind !== "string" || !evidenceKinds.has(reference.kind)) return invalid(field + ".kind", "unknown-kind");
  return { kind: reference.kind as ExecutionReference["kind"], id: text(reference.id, field + ".id", namePattern) };
}

async function validateTask(task: Task, field: string, context: ObjectivePlanContext): Promise<void> {
  const { snapshot, grant } = context;
  if (task.agent === "foreman" || !grant.agents.includes(task.agent)
    || !task.line.startsWith("Line:") || !grant.lines.includes(task.line)
    || !Object.hasOwn(snapshot.docs, task.line)) {
    throw new FactoryError("OBJECTIVE_FORBIDDEN", "计划任务超出目标授权", { id: context.cycleId, reason: "task-out-of-scope" });
  }
  const agents = snapshot.keys("Agent").map((key) => snapshot.doc(key))
    .filter(({ metadata }) => metadata.name === task.agent && (metadata.lifecycle ?? "active") === "active")
    .sort((left, right) => Number(right.metadata.version) - Number(left.metadata.version));
  const first = agents[0];
  const line = snapshot.doc(task.line);
  if (!first?.spec.lines?.some((ref: string) => snapshot.key("Line", ref) === task.line)
    || line.metadata.lifecycle === "retired") {
    throw new FactoryError("OBJECTIVE_FORBIDDEN", "计划工位无法执行该产线", { id: context.cycleId, reason: "task-out-of-scope" });
  }
  const ports = (line.spec.interface?.inputs ?? {}) as Record<string, { type: string }>;
  for (const port of Object.keys(task.inputs)) {
    if (!Object.hasOwn(ports, port)) invalid(field, "extra-input-port");
  }
  for (const [port, { type }] of Object.entries(ports)) {
    const value = Object.hasOwn(task.inputs, port) ? task.inputs[port] : undefined;
    const ids = typeof value === "string" ? [value] : value;
    const element = /^list<([^<>]+)>$/.exec(type)?.[1];
    const path = field + "." + port;
    if (!ids?.length || (!element && ids.length !== 1)) invalid(path, "input-cardinality");
    const expected = nominalTypeId(element ?? type);
    for (const id of ids) {
      const bean = await context.readInputBean({ id, port, agent: task.agent, line: task.line });
      if (bean?.id !== id || !bean.sealed || bean.expiredAt) invalid(path, "input-unavailable");
      const actual = nominalTypeId(bean.type);
      if (expected !== "any" && actual !== expected && !snapshot.isSubtype(actual, expected)) {
        invalid(path, "input-type-mismatch");
      }
    }
  }
}

export async function validateObjectivePlan(input: unknown, context: ObjectivePlanContext) {
  if (context.epoch !== context.snapshot.epoch) {
    throw new FactoryError("ASSET_CONTEXT_STALE", "目标周期的 Registry epoch 已变化", { id: context.cycleId });
  }
  const raw = record(input, "document", ["key", "kind", "summary", "scope", "beans", "requires", "evidence", "data"]);
  if (raw.kind !== "objective_plan") invalid("kind", "unexpected-kind");
  const scope = record(raw.scope, "scope", ["subject", "conditions"]);
  if (scope.subject !== "factory") invalid("scope.subject", "unexpected-subject");
  const data = record(raw.data, "data", ["cycle_id", "observations", "candidates", "selected", "disposition", "tasks", "review_after_s", "reason"]);
  if (data.cycle_id !== context.cycleId) invalid("data.cycle_id", "cycle-mismatch");
  const disposition = data.disposition;
  if (disposition !== "work" && disposition !== "idle" && disposition !== "blocked") invalid("data.disposition", "unknown-disposition");
  const reviewAfter = data.review_after_s;
  if (typeof reviewAfter !== "number" || !Number.isInteger(reviewAfter) || reviewAfter < context.grant.every_s || reviewAfter > 86_400) {
    invalid("data.review_after_s", "review-interval");
  }
  const observations = list(data.observations, "data.observations", (item, field) => {
    const observation = record(item, field, ["asset_id", "note"]);
    return { asset_id: text(observation.asset_id, field + ".asset_id", assetPattern), note: text(observation.note, field + ".note") };
  });
  if (!observations.length) invalid("data.observations", "observation-required");
  const candidates = list(data.candidates, "data.candidates", (item, field) => {
    const candidate = record(item, field, ["id", "reason", "evidence"]);
    return { id: text(candidate.id, field + ".id", namePattern), reason: text(candidate.reason, field + ".reason"),
      evidence: referenceIds(candidate.evidence, field + ".evidence", assetPattern) };
  });
  const candidateIds = unique(candidates.map(({ id }) => id), "data.candidates");
  const selected = list(data.selected, "data.selected", (item, field) => text(item, field, namePattern));
  const selectedIds = unique(selected, "data.selected");
  if (selected.some((id) => !candidateIds.has(id))) invalid("data.selected", "unknown-candidate");
  const tasks = list(data.tasks, "data.tasks", readTask);
  unique(tasks.map(({ id }) => id), "data.tasks");
  if (tasks.some(({ candidate }) => !selectedIds.has(candidate))) invalid("data.tasks", "candidate-not-selected");
  if (disposition === "work" ? !candidates.length || !selected.length || !tasks.length : selected.length || tasks.length) {
    invalid("data.disposition", "invalid-disposition-content");
  }

  const assetIds = new Set([context.objectiveAssetId, ...observations.map(({ asset_id }) => asset_id),
    ...candidates.flatMap(({ evidence }) => evidence)]);
  const requires = referenceIds(raw.requires === undefined ? [] : raw.requires, "requires", assetPattern);
  if ([...assetIds].some((id) => !requires.includes(id))) invalid("requires", "missing-asset-reference");
  const taskBeans = new Set(tasks.flatMap(({ inputs }) => Object.values(inputs).flat()));
  const beans = referenceIds(raw.beans === undefined ? [] : raw.beans, "beans", beanPattern);
  if (beans.length !== taskBeans.size || beans.some((id) => !taskBeans.has(id))) invalid("beans", "input-reference-mismatch");
  const execution = list(raw.evidence === undefined ? [] : raw.evidence, "evidence", readExecutionReference);
  const byKey = new Map(execution.map((entry) => [entry.kind + ":" + entry.id, entry]));
  const evidence = [...byKey.keys()].sort().map((key) => byKey.get(key)!);
  const document = {
    key: text(raw.key, "key", namePattern),
    kind: "objective_plan" as const,
    summary: text(raw.summary, "summary"),
    scope: { subject: "factory" as const, ...(scope.conditions !== undefined && { conditions: text(scope.conditions, "scope.conditions") }) },
    requires, beans, evidence,
    data: { cycle_id: context.cycleId, disposition, observations, candidates, selected, tasks,
      review_after_s: reviewAfter, reason: text(data.reason, "data.reason") },
  };
  const bytes = canonicalBytes(document);
  if (bytes.length > 256 * 1024) invalid("document", "plan-too-large");
  for (const id of requires) {
    if (!await context.canReference({ kind: "asset", id })) invalid("requires", "asset-unavailable");
  }
  for (const reference of evidence) {
    if (!await context.canReference(reference)) invalid("evidence", "execution-unavailable");
  }
  for (const [index, task] of tasks.entries()) await validateTask(task, "data.tasks." + index + ".inputs", context);
  return { id: "asset:" + digestBytes(bytes), document };
}
