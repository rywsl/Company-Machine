import { createHash } from "node:crypto";
import type { GraphGuard } from "./production-coordination";
import { randomUuid } from "./legacy/foundation";
import type { BusinessSystem, BusinessUnit } from "./models";
import { productionArgumentError } from "./production-arguments";
import { previewRunInputs, usableRunParameter } from "./business-run-parameters";
import { qualityReviewerIds } from "./production-quality";
import type { operatorConfigurationState } from "./operator-binding";
import {
  architectureGraph, architectureSchemaHelp, emptyBusinessArchitecture, inaccessibleReviewUnits, parseBusinessArchitecture,
  parseProductionUnitContract, readBusinessArchitecture, resolveArchitecturePorts, systemInputMatches, validateBusinessArchitecture,
  type BusinessArchitecture, type ProductionConversion, type ProductionUnitContract, type ProductionPort,
} from "./production-architecture";

export type SetupRequest = {
  guard?:GraphGuard;
  inboxId?: string;
  action: "ensure" | "validate" | "declare" | "graph" | "conversion";
  systemId: string;
  projectId?: string;
  input: Record<string, unknown>;
};
export type Reservation = { stage_key: string; unit_id: string; project_id: string; name: string };
export type SetupPlan = {
  status: number;
  body: Record<string, unknown>;
  reservation?: Reservation;
  review?: { id: string; stageKey: string; origin: string; projectId: string };
  architecture?: BusinessArchitecture;
  version?: string;
  newUnits?: BusinessUnit[];
  mappings?: { id: string; metadata: Record<string, unknown> }[];
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const setupRevision = (system: BusinessSystem) =>
  digest([system.id, readBusinessArchitecture(system), system.metadata.productionSetupVersion]);
export const reservationKey = (systemId: string, stageKey: string) => digest([systemId, stageKey]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fail = (code: string, message: string, status = 400, extra: Record<string, unknown> = {}): SetupPlan =>
  ({ status, body: { code, message, ...extra } });
const forbidden = () => fail("FORBIDDEN_SCOPE", "涉及项目范围外的资源，请由系统级 Foreman 处理", 403,
  { nextAction: "systemForeman", requiredScope: "businessSystem" });
const stale = () => fail("BUSINESS_ARCHITECTURE_REVISION_CONFLICT", "请重新读取架构、合并变更并以 baseRevision 作为 expectedRevision 提交", 409,
  { field: "expectedRevision", nextAction: "business.architecture" });

function uses(port: ProductionPort, units: ProductionUnitContract[], direction: "inputs" | "outputs") {
  return units.some(unit => unit[direction].some(p => systemInputMatches(port, unit.unitId, p.portId))
    || port.targetUnitId === unit.unitId && !port.targetPortId && unit[direction].length === 1);
}

export function setupProjection(current: BusinessArchitecture, available: BusinessUnit[]): BusinessArchitecture {
  const ids = new Set(available.map(u => u.id));
  const { roots, outputs } = resolveArchitecturePorts(current);
  const hidden = inaccessibleReviewUnits(outputs, ids);
  const units = current.units.filter(u => ids.has(u.primaryOperatorId) && ids.has(u.primaryMachineId) && !hidden.has(u.unitId));
  const unitIds = new Set(units.map(u => u.unitId));
  const visible = new Set([...roots, ...outputs].filter(entry => unitIds.has(entry.unit.unitId)).flatMap(entry => entry.systemPorts));
  return {
    ...current, warnings: undefined, units,
    conversions: current.conversions.filter(c => unitIds.has(c.sourceUnitId) && unitIds.has(c.targetUnitId)),
    systemInputs: current.systemInputs.filter(p => visible.has(p)),
    systemOutputs: current.systemOutputs.filter(p => visible.has(p)),
  };
}

function setupSchemaHelp(systemId: string) {
  const { schema, example } = architectureSchemaHelp();
  return { schema, example: { ...example, systemId, units: example.units.map(unit => ({ ...unit, systemId })) } };
}

function diagnostics(errors: string[], architecture: BusinessArchitecture) {
  const fields = new Set<string>();
  for (const error of errors) {
    const path = error.match(/^systemInputs\[\d+\]\.\w+/)?.[0];
    if (path) fields.add(path);
  }
  for (const [i, u] of architecture.units.entries()) {
    if (errors.includes("primary operator is invalid: " + u.primaryOperatorId)) fields.add("units[" + i + "].primaryOperatorId");
    if (errors.includes("primary machine is invalid: " + u.primaryMachineId)) fields.add("units[" + i + "].primaryMachineId");
    for (const direction of ["inputs", "outputs"] as const) {
      for (const [j, p] of u[direction].entries()) {
        if (errors.some(e => e.includes(u.unitId + "." + p.portId))) fields.add("units[" + i + "]." + direction + "[" + j + "]");
      }
    }
  }
  if (errors.some(e => e.includes("conversion"))) fields.add("conversions");
  if (errors.length && !fields.size) fields.add("architecture");
  const missingInputs = architecture.units.flatMap(u => u.inputs.flatMap(p =>
    errors.includes("required root input has no system input contract: " + u.unitId + "." + p.portId)
      ? [{ targetUnitId: u.unitId, targetPortId: p.portId, materialKind: p.materialKind,
        sources: architecture.units.filter(s => s !== u).flatMap(s => s.outputs.filter(o => o.artifactKind === p.materialKind)
          .map(o => ({ sourceUnitId: s.unitId, sourcePortId: o.portId }))) }] : []));
  const quality = errors.find(e => e.startsWith("quality:"));
  const input = errors.find(e => e.startsWith("systemInputs["));
  return { fields: [...fields], field: [...fields][0], missingInputs,
    nextAction: quality || errors.some(e => e.startsWith("primary ")) ? "business.units" : "business.graph",
    ...(input && { hint: input }),
    ...(quality && { hint: quality }),
    ...(missingInputs.length ? { hint: "内部输入请将上游产物端口、下游输入端口和 conversions 组装为整图，校验后一次提交 business.graph" } : {}) };
}

export function setupRead(system: BusinessSystem, units: BusinessUnit[], projectId?: string) {
  const current = readBusinessArchitecture(system);
  const visible = projectId ? units.filter(u => u.projectId === projectId) : units;
  const architecture = current ? (projectId ? setupProjection(current, visible) : current) : emptyBusinessArchitecture(system.id);
  const declared = !!architecture.units.length;
  const validation = declared ? validateBusinessArchitecture(architecture, visible) : { errors: [], warnings: ["PRODUCTION_ARCHITECTURE_UNDECLARED"] };
  if (current && projectId) {
    const full = validateBusinessArchitecture(current, units);
    validation.errors = validation.errors.filter(e => full.errors.includes(e));
  }
  return { systemId: system.id, baseRevision: setupRevision(system), declared, architecture,
    validation, ...previewRunInputs(architecture), ...diagnostics(validation.errors, architecture), productionUnits: architecture.units };
}

// Check the actual projected fields on preview AND write, including writes without a preview.
// An unchanged legacy material port must not block unrelated edits to an existing graph.
function checkRunInputs(candidate: BusinessArchitecture, before: BusinessArchitecture, errors: string[]) {
  const preview = previewRunInputs(candidate);
  const fields = new Map(preview.parameters.map(field => [field.key, field]));
  const { roots } = resolveArchitecturePorts(candidate);
  const previous = new Map(resolveArchitecturePorts(before).roots.flatMap(root =>
    root.systemPorts.map(port => [port.portId, { unitId: root.unit.unitId, input: root.port, port }] as const)));
  for (const [index, port] of candidate.systemInputs.entries()) {
    const root = roots.find(entry => entry.systemPorts.includes(port));
    if (!root) continue; // Port resolution already reports a missing or ambiguous target.
    const path = "systemInputs[" + index + "]";
    const field = fields.get(port.portId);
    const unchanged = same(previous.get(port.portId), { unitId: root.unit.unitId, input: root.port, port });
    if (root.port.inputMode && root.port.inputMode !== (port.inputMode ?? "manual")) {
      errors.push(path + ".inputMode " + port.portId + " 请与目标输入的 inputMode 保持一致");
    }
    if (root.port.required !== false && root.systemPorts.every(p => p.required === false) && !unchanged) {
      errors.push(path + ".required " + port.portId + " 对应必填根输入，至少一个来源须设为必填");
    }
    if (port.inputMode === "material" || (unchanged && !port.inputMode)) continue;
    if (!field) {
      errors.push(path + ".schema " + port.portId + " 无法生成手填字段。手填值请逐项声明标量端口，只有通过物料提供的输入才使用 inputMode=material");
    } else if (!usableRunParameter(field)) {
      errors.push(path + ".schema " + port.portId + " 没有符合约束的表单值，请核对类型、范围与候选值");
    }
  }
  return preview;
}

// Hidden ports and inter-project connections are owned by the whole-system turn.
function mergeProjectGraph(current: BusinessArchitecture, before: BusinessArchitecture, candidate: BusinessArchitecture) {
  const hidden = current.units.filter(u => !before.units.includes(u));
  const local = new Set(candidate.units.map(u => u.unitId));
  if (hidden.some(h => candidate.units.some(u => u.unitId === h.unitId || u.stageKey === h.stageKey
    || u.primaryOperatorId === h.primaryOperatorId))) return;
  if (candidate.conversions.some(c => hidden.some(h => [c.sourceUnitId, c.targetUnitId].includes(h.unitId)))) return;
  const retained = current.conversions.filter(c => !before.conversions.includes(c));
  for (const edge of retained) {
    for (const [unitId, portId, direction] of [[edge.sourceUnitId, edge.sourcePortId, "outputs"], [edge.targetUnitId, edge.targetPortId, "inputs"]] as const) {
      const old = before.units.find(u => u.unitId === unitId);
      if (old && !same(old[direction].find(p => p.portId === portId), candidate.units.find(u => u.unitId === unitId)?.[direction].find(p => p.portId === portId))) return;
    }
  }
  const mergePorts = (key: "systemInputs" | "systemOutputs", direction: "inputs" | "outputs") => {
    const keep = current[key].filter(p => !before[key].includes(p) || uses(p, hidden, direction));
    if (candidate[key].some(p => (p.targetUnitId && !local.has(p.targetUnitId))
      || (uses(p, hidden, direction) && !keep.some(k => same(k, p))))) return;
    if (keep.some(p => before[key].includes(p) && !candidate[key].some(c => same(c, p)))) return;
    if (keep.some(p => !before[key].includes(p) && uses(p, candidate.units, direction))) return;
    return [...keep, ...candidate[key].filter(p => !keep.some(k => same(k, p)))];
  };
  const systemInputs = mergePorts("systemInputs", "inputs");
  const systemOutputs = mergePorts("systemOutputs", "outputs");
  if (!systemInputs || !systemOutputs) return;
  return { ...candidate, ...(hidden.length ? { complexityHint: current.complexityHint, warnings: current.warnings } : {}),
    units: [...hidden, ...candidate.units], conversions: [...retained, ...candidate.conversions], systemInputs, systemOutputs };
}

export function setupReadiness(body: Record<string, unknown>, configuration: ReturnType<typeof operatorConfigurationState>) {
  const missing = [...(body.reserved ? ["architecture"] : []), ...(configuration.reason ? ["scriptOrHarness"] : []),
    ...(Array.isArray(body.machineReadiness) && body.machineReadiness.some(item => !item.ready) ? ["primaryMachine"] : [])];
  return { ...body, ready: !missing.length, missing, operatorReadiness: configuration,
    nextAction: body.reserved ? "business.architecture.validate" : configuration.reason ? "business.script.update" : "business.units" };
}

function ensureOperator(req: SetupRequest, current: BusinessArchitecture, visible: BusinessUnit[], reservations: Reservation[], baseRevision: string): SetupPlan {
  const { systemId, projectId, input } = req;
  if (!projectId || !visible.some(u => u.projectId === projectId) || (input.projectId !== undefined && input.projectId !== projectId)) return forbidden();
  const error = productionArgumentError("business.operator.ensure", { ...input, systemId });
  if (error) return { status: 400, body: error };
  const stageKey = input.stageKey as string;
  const existing = current.units.find(u => u.stageKey === stageKey);
  const prior = reservations.find(r => r.stage_key === stageKey);
  const id = existing?.primaryOperatorId ?? prior?.unit_id;
  const eligible = visible.filter(u => u.kind === "operator" && u.status !== "archived" && u.metadata.operator_role !== "developer");
  const operator = id ? eligible.find(u => u.id === id) : eligible.find(u => u.metadata.source === "intake"
    && !current.units.some(c => c.primaryOperatorId === u.id) && !reservations.some(r => r.unit_id === u.id));
  if ((existing && (!operator || !visible.some(u => u.id === existing.primaryMachineId))) || (prior && prior.project_id !== projectId)) {
    if (input.requestSystemReview === true && req.inboxId) return {
      ...forbidden(), review: { id: digest([systemId, projectId, stageKey, req.inboxId]), origin: req.inboxId, projectId, stageKey },
    };
    return { ...forbidden(), body: { ...forbidden().body, nextAction: "business.operator.ensure",
      hint: "请换用独立 stageKey。确需协调时可显式设置 requestSystemReview=true，交由本业务系统厂长审核。" } };
  }
  const unitId = id ?? operator?.id ?? randomUuid();
  const reservation = id ? undefined : { stage_key: stageKey, project_id: projectId, unit_id: unitId, name: input.name as string };
  const missing = [...(!existing ? ["architecture"] : []), "scriptOrHarness"];
  const machineReadiness = existing ? validateBusinessArchitecture(current, visible).machineReadiness
    .filter(item => item.unitId === existing.unitId) : [];
  return { status: reservation ? 201 : 200, reservation, body: {
    systemId, projectId, stageKey, unitId, primaryOperatorId: unitId, reserved: !existing, idempotent: !!id, machineReadiness,
    baseRevision, ready: false, missing, nextAction: !existing ? "business.architecture.validate" : "business.script.update",
    configuration: ["business.script.update", "business.bind"],
  } };
}

export function planSetup(req: SetupRequest, system: BusinessSystem | undefined, units: BusinessUnit[], reservations: Reservation[]): SetupPlan {
  if (!system) return fail("BUSINESS_SYSTEM_NOT_FOUND", "business system was not found", 404);
  const { input, systemId, projectId, action } = req;
  const baseRevision = setupRevision(system);
  const saved = readBusinessArchitecture(system);
  const current = saved ?? emptyBusinessArchitecture(systemId);
  const visible = projectId ? units.filter(u => u.projectId === projectId) : units;
  if (action === "ensure") return ensureOperator(req, current, visible, reservations, baseRevision);
  if (projectId && (!visible.length || (input.projectId !== undefined && input.projectId !== projectId))) return forbidden();
  const before = projectId ? setupProjection(current, visible) : current;
  let candidate: BusinessArchitecture;
  let unit: ProductionUnitContract | undefined;
  let conversion: ProductionConversion | undefined;
  if (action === "declare") {
    unit = parseProductionUnitContract(input.unit ?? input, systemId);
    if (!unit) return fail("BUSINESS_PRODUCTION_UNIT_SCHEMA_INVALID", "unit 不符合生产单元契约", 400, { field: "unit", help: setupSchemaHelp(systemId) });
    const prior = before.units.find(u => u.stageKey === unit!.stageKey || u.unitId === unit!.unitId);
    if (prior && !same(prior, unit)) return fail("BUSINESS_PRODUCTION_UNIT_IDEMPOTENCY_CONFLICT", "stageKey 或 unitId 已绑定另一契约", 409, { nextAction: "business.graph" });
    candidate = prior ? before : { ...before, units: [...before.units, unit] };
    if (!prior && ["singleStage", "multiStage", "unknown"].includes(String(input.complexityHint))) candidate.complexityHint = input.complexityHint as BusinessArchitecture["complexityHint"];
  } else if (action === "conversion") {
    const raw = (input.architecture === undefined ? input : input.architecture) as Record<string, unknown>;
    const error = productionArgumentError("business.conversion.register", { ...raw, systemId });
    if (input.inputs !== undefined || input.outputs !== undefined) {
      return fail("BUSINESS_CONVERSION_REFS_INVALID", "架构连线只接受端口和材料类型，运行记录需由实际生产产生", 400,
        { field: input.inputs !== undefined ? "inputs" : "outputs", nextAction: "business.conversion.register" });
    }
    if (error) return { status: 400, body: error };
    const { sourceUnitId, sourcePortId, targetUnitId, targetPortId, materialKind } = raw;
    conversion = { sourceUnitId, sourcePortId, targetUnitId, targetPortId, materialKind } as ProductionConversion;
    const prior = before.conversions.find(c => c.sourceUnitId === sourceUnitId && c.sourcePortId === sourcePortId && c.targetUnitId === targetUnitId && c.targetPortId === targetPortId);
    if (prior && !same(prior, conversion)) return fail("BUSINESS_CONVERSION_CONFLICT", "已有连线契约不同，请重新读取后提交完整架构", 409);
    candidate = prior ? before : { ...before, conversions: [...before.conversions, conversion] };
  } else {
    const parsed = action === "validate" && input.architecture === undefined && !input.schemaVersion ? before
      : parseBusinessArchitecture(input.architecture === undefined ? input : input.architecture, systemId);
    if (!parsed) return fail("BUSINESS_ARCHITECTURE_SCHEMA_INVALID", "architecture 不符合 mao.business-architecture/1", 400,
      { field: "architecture", help: setupSchemaHelp(systemId), nextAction: "business.architecture.validate" });
    candidate = parsed;
  }
  const moved=action !== "validate" && (input.expectedRevision !== undefined ? input.expectedRevision !== baseRevision : action === "graph" && saved);
  if (moved && !req.guard) return stale();
  const newUnits: BusinessUnit[] = [];
  for (const u of candidate.units) {
    const r = reservations.find(r => r.stage_key === u.stageKey || r.unit_id === u.primaryOperatorId);
    if (r && (r.stage_key !== u.stageKey || r.unit_id !== u.primaryOperatorId || (projectId && r.project_id !== projectId))) return forbidden();
    if (r && !units.some(existing => existing.id === r.unit_id)) newUnits.push({
      id: r.unit_id, kind: "operator", businessSystemId: systemId, projectId: r.project_id, name: r.name,
      metadata: { source: "production" }, status: "pending", createdAt: "", updatedAt: "",
    });
    if (units.some(existing => [u.primaryOperatorId, u.primaryMachineId].includes(existing.id)
      && (!visible.includes(existing) || existing.status === "archived" || existing.metadata.operator_role === "developer"))) return forbidden();
  }
  if (projectId && qualityReviewerIds(candidate).some(id => !visible.some(machine => machine.id === id)
    && units.some(machine => machine.id === id))) return forbidden();
  const merged = projectId ? mergeProjectGraph(current, before, candidate) : candidate;
  if (!merged) return forbidden();
  const validation = validateBusinessArchitecture(merged, [...units, ...newUnits]);
  if (projectId) {
    const localValidation = validateBusinessArchitecture(candidate, [...visible, ...newUnits]);
    if (validation.errors.some(error => !localValidation.errors.includes(error))) return forbidden();
    validation.warnings = localValidation.warnings;
    validation.machineReadiness = localValidation.machineReadiness;
  }
  const preview = checkRunInputs(candidate, before, validation.errors);
  const detail = { ...preview, ...diagnostics(validation.errors, candidate) };
  if (action === "validate") return { status: 200, body: { baseRevision, valid: !validation.errors.length, ...validation, architecture: candidate, ...detail } };
  if (validation.errors.length) return fail("BUSINESS_ARCHITECTURE_INVALID", "架构校验失败", 400, { ...validation, ...detail });
  const idempotent = same(before, candidate);
  // Authorized, well-formed changes alone can enter the production review
  // queue. Identical replays and deterministic rejections do not need a case.
  if (moved && !idempotent) return stale();
  const version = randomUuid();
  const revision = idempotent ? baseRevision : setupRevision({ ...system, metadata: { productionArchitecture: merged, productionSetupVersion: version } });
  const body = { id: systemId, systemId, baseRevision: revision, idempotent, unit, conversion, architecture: candidate, validation,
    ...preview, graph: architectureGraph(candidate) };
  if (idempotent) return { status: 200, body };
  const mappings = [...units, ...newUnits].filter(u => !projectId || u.projectId === projectId).flatMap(u => {
    const contracts = merged.units.filter(c => c.primaryOperatorId === u.id || c.primaryMachineId === u.id);
    if (!contracts.length && !u.metadata.productionUnitId && !u.metadata.productionUnit && !u.metadata.productionUnitIds) return [];
    const contract = contracts.length === 1 ? contracts[0] : undefined;
    return [{ id: u.id, metadata: { productionUnit: contract, productionUnitId: contract?.unitId, productionStageKey: contract?.stageKey,
      productionUnitIds: contracts.length ? contracts.map(c => c.unitId) : undefined } }];
  });
  return { status: action === "graph" ? 200 : 201, body, architecture: merged, mappings, newUnits, version };
}

export const setupReviewOrigin = "SELECT m.metadata FROM foreman_outbox AS o JOIN business_talk_messages AS m ON o.message_id=m.id WHERE o.id=? AND o.status='claimed'";
export const insertSetupReview = "INSERT INTO production_operator_reviews(id,business_system_id,project_id,stage_key,origin_id,review_id) VALUES(?,?,?,?,?,?)";
export function setupReviewTask(systemId: string, stageKey: string, projectId: string) {
  return {
    role: "system" as const,
    body: "项目生产阶段键与范围外资源冲突。请独立核对当前业务系统中的工位和价值边界，确认是否可协调。保留现有归属和授权，不自动改派或启动运行。平台会通知原项目重新检查。项目 ID " + projectId + "，阶段键 " + stageKey,
    metadata: { source: "production-stage-review", business_system_id: systemId },
  };
}
export function setupReviewQueued(reviewId: string, idempotent: boolean, returned = false) {
  if (returned) return { status: 200, event: undefined, body: { status: "review_completed", reviewId, idempotent,
    nextAction: "business.architecture", hint: "本阶段审核已经结束，请复核当前架构。仍有冲突时请使用独立阶段键。" } as Record<string, unknown> };
  return { status: 202, event: undefined, body: { status: "pending_review", reviewId, idempotent, nextAction: "waitForSystemReview" } as Record<string, unknown> };
}
export function setupReviewReceipt(stageKey: string, outcome: string) {
  return "系统级厂长已结束阶段 " + stageKey + " 的协调，处理状态 " + outcome + "。请重新读取 business.architecture 和 business.units，核对该阶段是否可用。仍有冲突时使用独立 stageKey，不要重复发起同一请求。";
}

export function requireProjectRunScope(projectId: string, available: { id: string }[], execution: { id: string }[],
  architecture: BusinessArchitecture | undefined, materials: { record?: { projectId: string } }[]) {
  const ids = new Set(available.map(u => u.id));
  if (execution.some(u => !ids.has(u.id))
    || architecture?.units.some(u => !ids.has(u.primaryOperatorId) || !ids.has(u.primaryMachineId))
    || qualityReviewerIds(architecture).some(id => !ids.has(id))
    || materials.some(({ record }) => record && record.projectId !== projectId)) {
    throw new Error("FACTORY_LINE_SCOPE_REQUIRED");
  }
}
