import type { InsideSession } from "./capabilities/inside";
import { operatorFeedback } from "./prompt-feedback";
import { workLogDetail } from "./run-work-log";
import { sharedOutputScope } from "./machine-call-receipt";
import { authoredMachineForCaller, type AuthoredMachineCaller, type AuthoredMachineResult, type AuthoredMachineRuntime, type MachineProductDraft } from "./authored-machine";
import { browserMachineDefinition } from "./browser-machine";
import { runBrowserOperator } from "./browser-operator";
import { hasBusinessResourceGrant } from "./business-resource-grants";
import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { FactoryError } from "./legacy/errors";
import type { BusinessUnit, UnitRun } from "./models";
import type { AttemptBrowserVision } from "./browser-vision";
import { invokePerception, perceptionScope, perceptionTools, type OperatorWake } from "./operator-perception";
import type { PerceptionHarnessCapabilities } from "./perception-harness";
import { isMachineDevelopmentRead, machineDevelopmentOperations, machineOwnershipDigest, privateMachineTrial, type MachineDevelopment, type MachineWorkspace } from "./machine-development";
import { configurationTaskRef as configurationTaskReference } from "./machine-lifecycle-contract";
import type { ResearchBrowserRuntime } from "./research-browser";
import type { A2AClient } from "./a2a-client";
import { a2aMailboxError } from "./a2a-mailbox";
import { browserCapabilityOperations, sessionBrowserActions, machineBrowserActions } from "./browser-capabilities";
import { evaluateDelivery, frozenProduction, productionInputs, selectFrozen, selectProducts, selectSources, type FrozenRow, type ProductRow, type ReviewRequest, type SourceRow } from "./production-delivery";
import { reviewPassed, reviewerBinding } from "./production-quality";
import { primaryMachineReadiness } from "./production-machine";
import { BusinessRunContractError } from "./business-run-parameters";
import { sanitizePortableValue } from "./portable-sanitizer";
import { buildInClause } from "./sql";

const objectAction = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  && typeof (value as { type?: unknown }).type === "string" ? String((value as { type: string }).type).slice(0, 32) : "";

// Only known observations can be repeated automatically. A script or CDP command
// may send a request even when the guest describes it as a read.
const observations = new Set(["browser.session.list", "browser.session.capabilities", "browser.session.observe", "browser.research.observe",
  "browser.session.watch", "browser.session.target.list", "browser.session.clipboard.read", "browser.session.permission.get"]);
function browserObservation(op: string, args: Record<string, unknown>) {
  const read = (item: unknown) => ["snapshot", "read", "waitFor"].includes(objectAction(item));
  if (op === "browser.session.step" || op === "browser.research.step") return read(args.action);
  if (op === "browser.session.batch") return Array.isArray(args.actions) && args.actions.every(read);
  if (op === "browser.session.captcha") return ["look", "scan"].includes(objectAction(args.action));
  return observations.has(op);
}

type OperatorStore = SqliteStore | AsyncBusinessStore;

/** Resolve only the calling UnitRun's ordered blocks. Guest paths and arbitrary CAS references are never mounted. */
async function authorizedProgramFiles(store: OperatorStore, attempt: UnitRun, value: unknown) {
  const denied = () => new FactoryError("AUTHORED_MACHINE_PROGRAM_FILE", "程序文件必须是当前工位运行已保存的分片");
  // Each call stages at most 32 MiB. Preserve repeated chunks and their order.
  if (!Array.isArray(value) || !value.length || value.length > 64) throw denied();
  const files = value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => key !== "digest" && key !== "size")
      || typeof item.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(item.digest)
      || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > 512 * 1024) throw denied();
    return { digest: item.digest as string, size: item.size as number, ref: "cas://" + item.digest };
  });
  const { sql, params } = buildInClause([...new Set(files.map(file => file.digest))]);
  const rows = await store.db.query<{digest: string; size: number}>(`
    SELECT f.digest, f.size FROM operator_program_files f JOIN unit_runs r ON f.unit_run_id=r.id
    WHERE r.id=? AND r.run_id=? AND r.unit_id=? AND r.attempt=? AND r.status='running' AND f.digest IN (${sql})`)
    .all(attempt.id, attempt.runId, attempt.unitId, attempt.attempt, ...params);
  const grants = new Map(rows.map(row => [row.digest, Number(row.size)]));
  if (files.some(file => grants.get(file.digest) !== file.size)) throw denied();
  return files;
}
export type OperatorTaskContext = {
  inside?: InsideSession;
  perception?: PerceptionHarnessCapabilities;
  waiting?: boolean;
  perceptionWake?: OperatorWake | { pending: boolean; blocked: boolean; gap: boolean };
  files?: readonly { artifactId: string; position: number; localPath?: string; containerPath: string }[];
  script?: boolean;
};

async function listMachines(runtime: AuthoredMachineRuntime, store: OperatorStore,
  caller: { businessSystemId: string; unitId: string }, args: Record<string, unknown>, primaryMachineId?: string) {
  const { machineId } = args;
  if (machineId !== undefined && (typeof machineId !== "string" || !machineId || machineId.length > 192)) {
    throw new FactoryError("CTL_REQUEST_INVALID", "Machine ID 无效");
  }
  const after = machineId ? "" : args.after ?? "";
  if (typeof after !== "string" || after.length > 192) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 列表游标无效");
  const db = store.db;
  const field = (type: "authoredMachine" | "browserMachine", key: "access" | "accountId") => db.dialect === "postgres"
    ? `u.metadata::jsonb -> '${type}' ->> '${key}'`
    : db.dialect === "mysql" ? `JSON_UNQUOTE(JSON_EXTRACT(u.metadata,'$.${type}.${key}'))` : `json_extract(u.metadata,'$.${type}.${key}')`;
  const grant = `EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.kind='machine' AND g.unit_id=? AND g.resource_id=u.id AND g.revoked_at IS NULL)`;
  const accountGrant = `EXISTS (SELECT 1 FROM business_resource_grants a WHERE a.kind='browser_account' AND a.unit_id=u.id AND a.resource_id=${field("browserMachine", "accountId")} AND a.revoked_at IS NULL)`;
  const ids = await db.query<{ id: string }>(`SELECT u.id FROM business_units u JOIN business_systems s ON s.id=u.business_system_id
    WHERE s.status='active' AND u.kind='machine' AND u.status='ready' AND u.id>? ${machineId ? 'AND u.id=?' : ''}
    AND ((u.machine_ref LIKE 'cas://sha256:%' AND (${field("authoredMachine", "access")}='factory' OR u.business_system_id=? OR ${grant}))
      OR (u.machine_ref LIKE 'browser://machine/%' AND ${accountGrant} AND (u.business_system_id=? OR ${grant})))
    ORDER BY u.id LIMIT 51`).all(after, ...(machineId ? [machineId] : []), caller.businessSystemId, caller.unitId, caller.businessSystemId, caller.unitId);
  const rows = await Promise.all(ids.slice(0, 50).map(({ id }) => store.getBusinessUnit(id)));
  const items = rows.flatMap((machine) => {
    if (!machine) return [];
    const browser = runtime.browser && browserMachineDefinition(machine);
    const definition = browser ?? authoredMachineForCaller(machine, caller.businessSystemId, true);
    const tools = definition && "tools" in definition && Array.isArray(definition.tools) ? definition.tools as Array<{ name: string; inputSchema?: unknown; outputSchema?: unknown; effects?: string[]; productKinds?: string[]; entrypoint: string }> : [];
    return definition ? [{ id: machine.id, name: machine.name, ...(machine.id === primaryMachineId && { primary: true }), systemId: machine.businessSystemId, access: definition.access, usage: definition.usage,
      ...(tools.length ? { tools: tools.map(tool => ({ name: tool.name, inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema, effects: tool.effects, productKinds: tool.productKinds,
        ...(machine.businessSystemId !== caller.businessSystemId && { productScope: sharedOutputScope(tool) }) })) } : {}),
      ...(browser && { kind: "browser" }) }] : [];
  });
  return { items, nextCursor: ids.length > 50 ? ids[49].id : null };
}

type TaskRunRow = FrozenRow & {
  run_trigger: string; project_id: string | null;
  rebuild_id: string | null; verification_id: string | null;
  source_run_id: string | null; source_unit_run_id: string | null; source_unit_id: string | null; source_attempt: number | null;
};

// The HTTP trigger is a channel label, not proof of an actor or a grant. In particular
// metadata.rebuiltFrom is caller-supplied. Only control-plane links establish recovery.
function operatorRunOrigin(row: TaskRunRow, attempt: UnitRun) {
  const trigger = ["web", "manual", "foreman", "foreman-rebuild", "factory-line", "improvement", "package-acceptance"]
    .includes(row.run_trigger) ? row.run_trigger : "other";
  let initialKind: "independent" | "rebuild" | "verification" | "unknown" = "unknown";
  if (row.rebuild_id || row.verification_id) {
    if (row.source_run_id && Boolean(row.rebuild_id) !== Boolean(row.verification_id)) {
      initialKind = row.rebuild_id ? "rebuild" : "verification";
    }
  } else if (!attempt.coordinationId && !attempt.contextRef && ["web", "manual", "foreman"].includes(trigger)) {
    initialKind = "independent";
  }
  // The entire graph belongs to the linked run. Only its target sees the prior unit's identity.
  const source = (initialKind === "rebuild" || initialKind === "verification") && row.source_unit_id === attempt.unitId
    ? { sourceRunId: row.source_run_id!, sourceUnitRunId: row.source_unit_run_id!, sourceAttempt: Number(row.source_attempt) } : {};
  return { kind: attempt.attempt > 1 ? "retry" : initialKind, trigger,
    ...(attempt.attempt > 1 && { initialKind }), ...source };
}

export async function operatorTask(runtime: AuthoredMachineRuntime | undefined, store: OperatorStore, unit: BusinessUnit,
  attempt: UnitRun, context: OperatorTaskContext) {
  const trigger = store.db.dialect === "mysql" ? "r.`trigger`" : "r.trigger";
  const row = await store.db.query<TaskRunRow>(`
    SELECT u.production_contract,${trigger} AS run_trigger,b.project_id,
      replacement.run_id AS rebuild_id,proof.run_id AS verification_id,original.id AS source_run_id,
      prior.id AS source_unit_run_id,prior.unit_id AS source_unit_id,
      COALESCE(replacement.source_attempt,proof.fault_attempt) AS source_attempt
    FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
    JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=r.business_system_id
    LEFT JOIN operator_run_rebuilds replacement ON replacement.run_id=r.id
    LEFT JOIN operator_fault_verifications proof ON proof.run_id=r.id
    LEFT JOIN unit_runs prior ON prior.id=COALESCE(replacement.source_unit_run_id,proof.fault_unit_run_id)
      AND prior.unit_id=COALESCE(replacement.unit_id,proof.unit_id)
      AND prior.attempt>=COALESCE(replacement.source_attempt,proof.fault_attempt)
    LEFT JOIN business_runs original ON original.id=prior.run_id AND original.business_system_id=r.business_system_id
      AND original.id<>r.id AND (replacement.run_id IS NULL OR replacement.source_run_id=original.id)
    WHERE u.id=? AND u.run_id=? AND u.unit_id=? AND u.attempt=? AND r.business_system_id=?
  `).get(attempt.id, attempt.runId, unit.id, attempt.attempt, unit.businessSystemId);
  if (!row || attempt.unitId !== unit.id || (row.project_id ?? undefined) !== unit.projectId) {
    throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
  }
  const contract = frozenProduction(row);
  const primaryMachineId = contract?.primaryMachineId;
  const caller = { unitId: unit.id, businessSystemId: unit.businessSystemId };
  const machine = runtime && primaryMachineId ? (await listMachines(runtime, store, caller, { machineId: primaryMachineId }, primaryMachineId)).items[0] : undefined;
  const state = contract && primaryMachineReadiness(unit.businessSystemId, contract, await store.getBusinessUnit(contract.primaryMachineId));
  const problem = state && !state.ready ? state.message : !primaryMachineId || machine ? undefined
    : !runtime ? operatorFeedback("machine-runtime") : operatorFeedback("machine-account");
  const bindings = contract && productionInputs(contract, await store.db.query<SourceRow>(selectSources).all(attempt.runId))?.bindings;
  const products = await store.db.query<ProductRow>(selectProducts).all(attempt.id, attempt.attempt);
  const receipt = evaluateDelivery(attempt, unit, contract, products, true);
  const faults = await store.db.query<{ reason: string; attempt: number }>(
    "SELECT reason,attempt FROM operator_faults WHERE unit_run_id=? AND status IN ('open','waiting_human') ORDER BY attempt DESC LIMIT 10",
  ).all(attempt.id);
  const previous = attempt.attempt > 1 ? await store.db.query<{ attempt: number; artifact_id: string; port_id: string | null; producer: string }>(
    "SELECT attempt,artifact_id,port_id,producer FROM unit_machine_products WHERE unit_run_id=? AND attempt<? ORDER BY attempt DESC,artifact_id LIMIT 50",
  ).all(attempt.id, attempt.attempt) : [];
  const summary = state && !state.ready ? state.message : problem && operatorFeedback("machine-help", { problem, primaryMachineId: primaryMachineId ?? "" });
  return {
    runId: attempt.runId, unitRunId: attempt.id, attempt: attempt.attempt, operatorId: unit.id,
    ...(runtime?.perceptionRuntime && (context.script || context.perception) && perceptionScope(unit, attempt)
      && { mcu: perceptionTools(context.script ? undefined : context.perception, runtime.perceptionRuntime.supportsWake) }),
    ...(context.inside && { capabilities: context.inside.summary() }),
    ...(context.perceptionWake && { perceptionWake: context.perceptionWake }),
    runOrigin: operatorRunOrigin(row, attempt),
    contract: sanitizePortableValue(contract, []), bindings: sanitizePortableValue(bindings, []),
    inputs: sanitizePortableValue(attempt.inputs, []),
    files: context.files?.map(({ artifactId, position, localPath, containerPath }) => ({
      artifactId, position, ...(localPath ? { localPath } : { containerPath }),
    })),
    primaryMachineId, primaryMachine: machine ? sanitizePortableValue({ ...machine, operation: "machine.call" }, []) : undefined,
    ...(summary && { problem, request: { op: context.script ? "mao.signal" : "operator.signal",
      args: { kind: "resource_request", summary, required_resource: primaryMachineId, requires_action: true } } }),
    receipts: receipt.accepted, outstanding: receipt.error, faults,
    previousProducts: previous.map(row => ({ attempt: Number(row.attempt), artifactId: row.artifact_id, portId: row.port_id, callId: JSON.parse(row.producer).callId })),
  };
}

/** Recheck the frozen assignment on retries, delayed dispatch and resumption, before calling a Harness or script. */
export async function operatorDispatchTask(...args: Parameters<typeof operatorTask>) {
  const task = await operatorTask(...args);
  if (task.request) throw new BusinessRunContractError(task.request.args.summary);
  return task;
}

// Machine state, arbitrary payloads, terminal environment, browser content and product bytes stay private.
function machineOutcome(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(["status", "reason", "code", "stopReason", "stop", "count", "delivered", "allowed", "risk", "completed", "success"]
    .filter(key => ["string", "number", "boolean"].includes(typeof fields[key]))
    .map(key => [key, workLogDetail(fields[key])]));
}

type ReviewSummary = { artifactId: string; machineId: string; callId: string; passed: boolean };
async function reviewProducts(runtime: AuthoredMachineRuntime, store: OperatorStore, unit: BusinessUnit,
  attempt: UnitRun, caller: AuthoredMachineCaller, result: AuthoredMachineResult, active: () => boolean | Promise<boolean>,
  log: (event: string, data: Record<string, unknown>) => unknown) {
  const contract = frozenProduction({ production_contract: caller.productionContract });
  const reviews: ReviewSummary[] = [];
  if (!contract?.outputs.some(port => port.quality?.reviewer)) return reviews;
  const pending: ReviewRequest[] = [];
  const rows = await store.db.query<ProductRow>(selectProducts).all(attempt.id, attempt.attempt);
  evaluateDelivery(attempt, unit, contract, rows, true, request => {
    if (request.input.artifact.producer?.callId === result.callId) pending.push(request);
  });
  for (const { reviewer, input, decision } of pending) {
    const artifactId = input.artifact.id;
    const { machineId, sourceRef, tool } = reviewer;
    if (decision) {
      reviews.push({ artifactId, machineId, callId: decision.callId, passed: decision.passed });
      continue;
    }
    const machine = await store.getBusinessUnit(machineId);
    const binding = reviewerBinding(reviewer, machine, caller.businessSystemId);
    const project = binding && machine?.projectId ? await store.getProject(machine.projectId) : undefined;
    if (!machine || !binding || !project || binding.sourceRef !== sourceRef || binding.definition !== reviewer.definition
      || binding.projectId !== reviewer.projectId || machineId === contract.primaryMachineId) {
      throw new FactoryError("MACHINE_REVIEW_UNAVAILABLE", "请厂长核对独立质检 Machine 的发布版本、工具和权限后重新运行");
    }
    const checked = await runtime.invokeWithReceipt({ machine, project, caller, input, active, sourceRef, tool,
      requestId: artifactId, review: { artifactId, attempt: attempt.attempt }, reviewFiles: input.artifact.files });
    const summary = { artifactId, machineId, callId: checked.callId, passed: reviewPassed(checked.output) };
    reviews.push(summary);
    await log("operator.machine.review.finished", { runId: attempt.runId, unitRunId: attempt.id, attempt: attempt.attempt, ...summary });
  }
  return reviews;
}

/** Capabilities of a single claimed Operator attempt. The guest supplies only the target and input. */
export function operatorMachines(
  runtime: AuthoredMachineRuntime | undefined, store: SqliteStore | AsyncBusinessStore, unit: BusinessUnit,
  attempt: UnitRun, ownerToken: string, active: () => boolean | Promise<boolean>,
  log: (event: string, data: Record<string, unknown>) => unknown,
  development?: { service: MachineDevelopment; workspace?: MachineWorkspace },
  recordProducts?: (input: { machine: BusinessUnit; caller: AuthoredMachineCaller; requestId: string; result: AuthoredMachineResult; products: MachineProductDraft[] }) => Promise<void> | void,
  researchBrowser?: ResearchBrowserRuntime, task?: OperatorTaskContext, a2a?: A2AClient,
) {
  if (!runtime && !development && !researchBrowser && !task && !a2a) return;
  const caller = { unitId: unit.id, unitRunId: attempt.id, runId: attempt.runId, businessSystemId: unit.businessSystemId, projectId: unit.projectId };
  const eventScope = { ...caller, attempt: attempt.attempt };
  const scope = perceptionScope(unit, attempt);
  return async (op: string, args: Record<string, unknown>, envelopeId: string, vision?:AttemptBrowserVision) => {
    if (task?.waiting) throw new FactoryError("MCU_AGENT_WAITING", "工位正在等待感知事件或原会话确认");
    if (!await active()) {
      if (op.startsWith("mcu.") && scope && vision?.active) runtime?.perceptionRuntime?.release(scope);
      if (op === "desktop.observe" || op === "desktop.annotate") vision?.desktop.close();
      throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
    }
    if (op.startsWith("capability.")) {
      if (!task?.inside) throw new FactoryError("CAPABILITY_UNAVAILABLE", "本次尝试没有绑定接口目录");
      if (op === "capability.cancel") return task.inside.cancel(args, task.script);
      if (op.startsWith("capability.resource.") || op.startsWith("capability.prompt.")) return task.inside.resource(op, args, task.script);
      return task.inside.handle(op,args,task.script);
    }
    if (op.startsWith("mcu.")) {
      if (op === "mcu.watch" && args.waitForWake === true &&
          (task?.script || !task?.perception?.resume || !runtime?.perceptionRuntime?.supportsWake)) {
        throw new FactoryError("MCU_WAKE_UNAVAILABLE", "当前调用方不支持恢复原会话");
      }
      return invokePerception(runtime?.perceptionRuntime, scope, store.db, vision, active, log, op, args, envelopeId);
    }
    if (op === "a2a.list" || op === "a2a.send" || op === "a2a.get" || op === "a2a.review") {
      if (!a2a || unit.kind !== "operator") throw new FactoryError("A2A_UNAVAILABLE", "当前工位未启用 A2A");
      const actor = { role: "operator" as const, unitId: unit.id, unitRunId: attempt.id, attempt: attempt.attempt };
      // A peer may have received a send even if the transport times out. Never auto-rebuild across this boundary.
      if (op === "a2a.send") await log("operator.a2a.send.started", eventScope);
      const result = await a2a.call(actor, op, args, active).catch(cause => { throw a2aMailboxError(cause); });
      if (!await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
      if (op === "a2a.send") await log("operator.a2a.send.finished", eventScope);
      return result;
    }
    if (op === "desktop.observe" || op === "desktop.annotate") {
      const host = runtime?.desktopPerception;
      if (!host || !vision || unit.kind !== "operator" || !caller.projectId) {
        throw new FactoryError("DESKTOP_PERCEPTION_DENIED", "当前工位未获桌面观察授权");
      }
      const desktopCaller = { ...caller, projectId: caller.projectId };
      return op === "desktop.annotate"
        ? vision.desktop.annotate(host, desktopCaller, args, active, store.db)
        : vision.desktop.observe(host, desktopCaller, args, active, store.db);
    }
    if(op==="browser.operator") {
      if(!runtime?.executionPlane)throw new FactoryError("HOST_SERVICE_UNAVAILABLE","当前工位没有远程浏览器执行权限");
      return runBrowserOperator(await runtime.executionPlane(),unit,attempt,ownerToken,
        "ownsRunningUnitRun" in store?"unit_run_owners":"session_id",args,active,log);
    }
    if (browserCapabilityOperations.has(op)) {
      const session = args.sessionId !== undefined;
      const machine = args.machineId !== undefined;
      const suffix = op.slice("browser.".length);
      if (session === machine) throw new FactoryError("CTL_REQUEST_INVALID",
        `请指定唯一目标。browser.session.${suffix} 需要 sessionId，machine.browser.${suffix} 需要 machineId 与原调用的 requestId、input`);
      op = (session ? "browser.session." : "machine.browser.") + suffix;
    }
    if (sessionBrowserActions.has(op) && (typeof args.sessionId !== "string" || !args.sessionId.trim() || args.machineId !== undefined))
      throw new FactoryError("CTL_REQUEST_INVALID", "请用 browser.session.list 选择 sessionId");
    if (machineBrowserActions.has(op) && (typeof args.machineId !== "string" || !args.machineId.trim() || args.sessionId !== undefined
      || op !== "machine.browser.capabilities" && !args.requestId))
      throw new FactoryError("CTL_REQUEST_INVALID", "请提供 machineId，继续时沿用 machine.call 的 requestId 和 input");
    if (op === "operator.task.get") {
      if (Object.keys(args).length) throw new FactoryError("CTL_REQUEST_INVALID", "只能读取当前工位任务，无须参数");
      const result = await operatorTask(runtime, store, unit, attempt, task ?? {});
      if (!await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
      return result;
    }
    if (machineDevelopmentOperations.has(op)) {
      if (!development?.workspace) throw new FactoryError("MACHINE_DEVELOPMENT_FORBIDDEN", "此工位没有 Machine 开发工作区");
      if (!isMachineDevelopmentRead(op) && op !== "machine.dev.checkout") {
        await log("operator.machine.development.started", { ...eventScope, tool: op });
      }
      return development.service.execute(op, args, { role: "operator", id: unit.id,
        businessSystemId: unit.businessSystemId, projectId: unit.projectId, active }, development.workspace);
    }
    const browserAction = async (perform: () => Promise<unknown>) => {
      const read = browserObservation(op, args);
      // Keep directory and page receipts separate from potential writes. Do
      // not store URLs, page bodies, login data or the browser session id.
      const browserCheck = op === "browser.session.list" ? "directory"
        : ["browser.session.observe", "browser.research.observe", "browser.research.open"].includes(op) ? "page" : undefined;
      if (read && !browserCheck) return perform();
      const detail = { ...eventScope, tool: op, callId: envelopeId, ...(browserCheck && { browserCheck }) };
      const event = read ? "operator.browser.observation.finished" : "operator.browser.action.finished";
      if (!read) await log("operator.browser.action.started", detail);
      try {
        const result = await perform();
        await log(event, { ...detail, status: "completed" });
        return result;
      } catch (error) {
        await log(event, { ...detail, status: "failed",
          error: error instanceof FactoryError ? error.code : "BROWSER_ACTION_FAILED" });
        throw error;
      }
    };
    if (["browser.research.open", "browser.research.observe", "browser.research.step", "browser.research.screenshot", "browser.research.close"].includes(op)) {
      if (!researchBrowser) throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "当前 Operator 没有独立研究浏览器");
      const owner = "operator:" + attempt.id;
      if (op === "browser.research.open") {
        if (typeof args.url !== "string") throw new FactoryError("CTL_REQUEST_INVALID", "研究浏览器需要 url");
        if (args.accountId !== undefined && typeof args.accountId !== "string") throw new FactoryError("CTL_REQUEST_INVALID", "研究浏览器账号标识无效");
        return browserAction(() => researchBrowser.open(owner, args.url as string, args.accountId as string | undefined));
      }
      if (typeof args.sessionId !== "string") throw new FactoryError("CTL_REQUEST_INVALID", "研究浏览器需要 sessionId");
      if (op === "browser.research.observe") return browserAction(() => researchBrowser.observe(owner, args.sessionId as string));
      if (op === "browser.research.step") return browserAction(async () => {
        const page = await researchBrowser.step(owner, args.sessionId as string, args.action);
        if (Object.hasOwn(page, "value") && !await active()) {
          throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
        }
        return page;
      });
      if (op === "browser.research.screenshot") {
        if (!vision) throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "当前 Operator 没有可用的浏览器截图能力");
        return { attachment: await vision.screenshot(await researchBrowser.screenshotSource(owner, args.sessionId)) };
      }
      return researchBrowser.close(owner, args.sessionId);
    }
    if (!runtime) throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 没有可用的 Machine 调用服务");
    if (["browser.watch.next","browser.watch.nextNotice","browser.watch.frame","browser.watch.notify","browser.watch.unmount"].includes(op) && vision) return vision.command(op,args);
    if (["browser.session.list", "browser.session.observe", "browser.session.step", "browser.session.watch", "browser.session.captcha"].includes(op)
      || sessionBrowserActions.has(op)) {
      if (!runtime.browser) throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "当前 Operator 没有可用的浏览器会话");
      const browser = runtime.browser;
      const result = await browserAction(() => browser.operatorSession(op, args, caller, async () => await active(), vision));
      if (op === "browser.session.captcha") {
        const captcha = (result as { captcha?: { found?: boolean; kind?: string; label?: string } } | null)?.captcha;
        await log("operator.browser.captcha", { ...eventScope, sessionId: args.sessionId,
          action: objectAction(args.action), found: captcha?.found === true, kind: captcha?.kind ?? "" });
      }
      return result;
    }
    if (op === "machine.list") {
      const primary = frozenProduction(await store.db.query<FrozenRow>(selectFrozen).get(attempt.id))?.primaryMachineId;
      return listMachines(runtime, store, caller, args, primary);
    }
    const { machineId, input } = args;
    const tool = args.tool === undefined ? undefined : typeof args.tool === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(args.tool) ? args.tool : undefined;
    const revisionId = args.revisionId === undefined ? undefined : typeof args.revisionId === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(args.revisionId) ? args.revisionId : undefined;
    if (args.tool !== undefined && tool === undefined || args.revisionId !== undefined && revisionId === undefined) {
      throw new FactoryError("CTL_REQUEST_INVALID", "Machine 工具或 revision 标识无效");
    }
    const requestId = args.requestId ?? envelopeId;
    if (!["machine.call", "machine.exec", "machine.browser.observe","machine.browser.watch", "machine.browser.step", "machine.browser.repair", "machine.browser.captcha"].includes(op)
      && !machineBrowserActions.has(op)
      || typeof machineId !== "string" || machineId.length > 192 || typeof requestId !== "string" || !/^[\w.:-]{1,128}$/.test(requestId)) {
      throw new FactoryError("CTL_REQUEST_INVALID", "Machine 调用需要 machineId 和有效的请求标识");
    }
    const machine = await store.getBusinessUnit(machineId);
    const grant = () => hasBusinessResourceGrant(store.db, caller.unitId, "machine", machineId);
    const browser = machine?.status === "ready" && runtime.browser && browserMachineDefinition(machine);
    if (args.programFiles !== undefined && (op !== "machine.call" || browser || revisionId || machine?.businessSystemId !== caller.businessSystemId)) {
      throw new FactoryError("AUTHORED_MACHINE_PROGRAM_FILE", "程序文件只能传入当前业务系统已发布的自编 Machine");
    }
    if (revisionId && (op !== "machine.call" || browser)) {
      throw new FactoryError("MACHINE_REVISION_FORBIDDEN", "私有修订仅支持通过 machine.call 试运行自编 Machine");
    }
    if (machine && browser && runtime.browser) {
      const allowed = async () => {
        if (!await active()) return false;
        const current = await store.getBusinessUnit(machineId);
        return current?.status === "ready" && current.machineRef === machine.machineRef
          && (await store.getBusinessSystem(machine.businessSystemId))?.status === "active"
          && (machine.businessSystemId === caller.businessSystemId || await grant())
          && await hasBusinessResourceGrant(store.db, machineId, "browser_account", browser.accountId);
      };
      const detail = { ...eventScope, machineId, callId: envelopeId, name: machine.name, ...(tool && { tool }), ...(revisionId && { revisionId }) };
      await log("operator.machine.call.started", detail);
      try {
        const result = await runtime.browser.invoke(op, args, { machine, caller, requestId, active: allowed, vision });
        if (op === "machine.browser.captcha") {
          const captcha = (result as { captcha?: { found?: boolean; kind?: string; label?: string } } | null)?.captcha;
          await log("operator.browser.captcha", { ...detail, action: objectAction(args.action),
            found: captcha?.found === true, kind: captcha?.kind ?? "" });
        }
        const outcome = result as {
          status?: string; reason?: string; tabId?: string; checkpoint?: number; uncertainStep?: boolean;
          captcha?: { found?: boolean; kind?: string; label?: string };
        };
        const needs = outcome.status === "needs_agent" ? {
          reason: outcome.reason, tabId: outcome.tabId, checkpoint: outcome.checkpoint,
          uncertainStep: outcome.uncertainStep,
          ...(outcome.captcha ? { captcha: { found: outcome.captcha.found, kind: outcome.captcha.kind, label: outcome.captcha.label } } : {}),
        } : {};
        await log("operator.machine.call.finished", { ...detail, status: outcome.status, ...needs });
        return result;
      } catch (error) {
        await log("operator.machine.call.finished", { ...detail, status: "failed", error: error instanceof FactoryError ? error.code : "BROWSER_MACHINE_FAILED" });
        if (error instanceof FactoryError) throw error;
        throw new FactoryError("BROWSER_MACHINE_FAILED", "网页 Machine 运行失败");
      }
    }
    const normallyAllowed = machine && authoredMachineForCaller(machine, caller.businessSystemId);
    const accessGranted = Boolean(machine && !normallyAllowed && await grant());
    const allowed = normallyAllowed || machine && (op === "machine.call" || op === "machine.exec") && authoredMachineForCaller(machine, caller.businessSystemId, accessGranted);
    const system = allowed && machine ? await store.getBusinessSystem(machine.businessSystemId) : undefined;
    const project = system?.status === "active" && machine?.projectId ? await store.getProject(machine.projectId) : undefined;
    if ((op !== "machine.call" && op !== "machine.exec") || !machine || !project) throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 无法调用此 Machine");
    if (!project.sources.length && "listProjectSources" in store) project.sources = await store.listProjectSources(project.id);
    const detail = { ...eventScope, machineId, callId: envelopeId, name: machine.name, ...(tool && { tool }), ...(revisionId && { revisionId }) };
    if (op === "machine.exec") {
      if (!runtime) throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 没有 Machine 运行时");
      if (!Array.isArray(args.argv) || args.argv.length < 1 || args.argv.length > 64
        || args.argv.some((value: unknown) => typeof value !== "string" || value.length > 4096 || /[\u0000-\u001f]/.test(value))) {
        throw new FactoryError("CTL_REQUEST_INVALID", "Machine 终端 argv 无效");
      }
      const cwd = args.cwd === undefined ? undefined : typeof args.cwd === "string" && args.cwd.length <= 512
        && !args.cwd.startsWith("/") && !args.cwd.split(/[\\/]/).some((part: string) => part === ".." || part === "") ? args.cwd : undefined;
      if (args.cwd !== undefined && cwd === undefined) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 终端 cwd 无效");
      const stdin = args.stdin === undefined ? undefined : typeof args.stdin === "string" && args.stdin.length <= 1024 * 1024
        ? new TextEncoder().encode(args.stdin) : undefined;
      if (args.stdin !== undefined && !stdin) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 终端 stdin 无效");
      const env = args.env === undefined ? undefined : args.env && typeof args.env === "object" && !Array.isArray(args.env)
        && Object.entries(args.env).every(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === "string" && value.length <= 8192)
        ? args.env as Record<string, string> : undefined;
      if (args.env !== undefined && !env) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 终端环境变量无效");
      const timeoutMs = args.timeoutMs === undefined ? undefined : typeof args.timeoutMs === "number" && Number.isSafeInteger(args.timeoutMs) ? args.timeoutMs : undefined;
      if (args.timeoutMs !== undefined && timeoutMs === undefined) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 终端超时时间无效");
      await log("operator.machine.exec.started", detail);
      try {
        const result = await runtime.execTerminal({ machine, project, caller: { ...caller, ownerToken, revisionId }, requestId,
          argv: args.argv as string[], cwd, stdin, env, timeoutMs, revisionId, accessGranted, active: accessGranted ? async () => await active() && await grant() : active });
        await log("operator.machine.exec.finished", { ...detail, status: result.timedOut ? "timeout" : "completed", exitCode: result.exitCode, durationMs: result.durationMs });
        return result;
      } catch (error) {
        await log("operator.machine.exec.finished", { ...detail, status: "failed", error: error instanceof FactoryError ? error.code : "AUTHORED_MACHINE_FAILED" });
        throw error;
      }
    }
    await log("operator.machine.call.started", detail);
    try {
      const developmentRecord = development && await development.service.get(machine.id);
      const trial = revisionId ? privateMachineTrial(developmentRecord?.state, unit.id, revisionId, machine.machineRef) : undefined;
      const ownershipDigest = trial?.ownershipDigest ?? (developmentRecord?.state.active?.runtime
        ? machineOwnershipDigest(developmentRecord.state.active.runtime) : undefined);
      const configurationRef = developmentRecord?.state.configurationTask
        ? configurationTaskReference(developmentRecord.state.configurationTask)
        : developmentRecord?.state.active?.configurationTaskRef;
      const definition = authoredMachineForCaller(machine, caller.businessSystemId, accessGranted)!;
      const sharedTool = definition.tools?.find(item => item.name === tool);
      if (machine.businessSystemId !== caller.businessSystemId) {
        const scope = sharedOutputScope(sharedTool);
        if (scope === "declaration-required" || (!tool && definition.tools?.some(item => item.productKinds?.length || item.effects?.length)))
          throw new FactoryError("MACHINE_SHARED_OUTPUT_UNAUTHORIZED", "请选择有明确产物类型或只读声明的共享工具");
        if (scope === "caller-project") {
          const current = await store.getBusinessUnit(unit.id);
          const target = current?.projectId && await store.getProject(current.projectId);
          if (!recordProducts || !target || target.businessSystemId !== caller.businessSystemId || target.id !== caller.projectId
            || current?.kind !== "operator" || current.status === "archived" || (await store.getBusinessSystem(caller.businessSystemId))?.status !== "active")
            throw new FactoryError("MACHINE_SHARED_OUTPUT_UNAUTHORIZED", "共享产物需要当前工位绑定可写的本项目，请联系厂长确认归属");
        }
      }
      const productionContract = (await store.db.query<FrozenRow>(selectFrozen).get(attempt.id))?.production_contract;
      const programFiles = args.programFiles === undefined ? undefined : await authorizedProgramFiles(store, attempt, args.programFiles);
      const invocation = { ...caller, ownerToken, revisionId, attempt: attempt.attempt, productionContract, unitInputs: attempt.inputs };
      const result = await runtime.invokeWithReceipt({ machine, project,
        caller: invocation, requestId, input, tool, programFiles,
        sourceRef: trial?.sourceRef, ownershipDigest, configurationTaskRef: configurationRef, trial,
        revisionId, accessGranted, active: accessGranted ? async () => await active() && await grant() : active });
      let reviews: ReviewSummary[] = [];
      if (!trial && result.products.length && recordProducts) {
        if (!await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "工位已失效，请在重试时使用原请求编号补办登记");
        const receiptResult = configurationRef ? { ...result, configurationTaskRef: configurationRef } : result;
        try { await recordProducts({ machine, caller, requestId, result: receiptResult, products: result.products }); }
        catch (error) {
          const code = error instanceof Error && /^MACHINE_[A-Z_]+/.test(error.message) ? error.message.split(":")[0] : "MACHINE_OUTPUT_REGISTRATION_PENDING";
          throw new FactoryError(code, "Machine 已执行。请核对授权和产物，使用原 requestId 和输入补办登记。");
        }
        reviews = await reviewProducts(runtime, store, unit, attempt, invocation, result, active, log);
      }
      await log("operator.machine.call.finished", { ...detail, status: "completed",
        output: { ...machineOutcome(result.output), productCount: result.products.length, replayed: result.replayed === true },
        ...(result.ownershipDigest && { ownershipDigest: result.ownershipDigest }) });
      if (trial) return { output: result.output, trial: true, revisionId, ownershipDigest,
        sourceRef: trial.sourceRef, publishedSourceRef: trial.publishedSourceRef };
      return { output: result.output, ...(reviews.length && { reviews }), ...(result.products.length && { callId: result.callId, requestId, replayed: result.replayed === true,
        originalAttempt: result.originalAttempt ?? attempt.attempt }) };
    } catch (error) {
      await log("operator.machine.call.finished", { ...detail, status: "failed", error: error instanceof FactoryError ? error.code : "AUTHORED_MACHINE_FAILED" });
      throw error;
    }
  };
}
