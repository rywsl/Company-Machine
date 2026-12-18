import type { BusinessSystem, BusinessUnit } from "./models";
import { productionQuality, reviewerBinding } from "./production-quality";
import { primaryMachineReadiness } from "./production-machine";

export const productionLifecycleStates = ["staged", "produced", "validated", "archived", "superseded", "rejected"] as const;
export type ProductionLifecycleState = typeof productionLifecycleStates[number];

/**
 * An Operator is an execution role, not an architectural dependency. A unit
 * may start with an AI agent and later be served by a script or a program as
 * long as the value contract stays the same.
 */
export const productionImplementationModes = ["agent", "script", "program", "hybrid"] as const;
export type ProductionImplementationMode = typeof productionImplementationModes[number];
export const productionReplacementModes = ["script", "program"] as const;
export type ProductionReplacementMode = typeof productionReplacementModes[number];

export const productionBoundaryReasons = ["archive", "phase", "reuse", "branch", "retry", "replacement"] as const;
export type ProductionBoundaryReason = typeof productionBoundaryReasons[number];

export type ProductionAutomationContract = {
  preferredMode: ProductionImplementationMode;
  /** The concrete non-agent implementation this contract is designed to reach. */
  replacementMode: ProductionReplacementMode;
  replaceable: true;
  deterministicInput: boolean;
  /** Why an AI Operator is still needed, if it is the current implementation. */
  agentOnlyReason?: string;
};

export type ProductionPort = {
  portId: string;
  /** How a system input is offered in the run console. */
  inputMode?: "manual" | "material";
  materialKind?: string;
  artifactKind?: string;
  phaseKey?: string;
  schema?: unknown;
  required?: boolean;
  acceptance?: unknown;
  /** The value boundary is explicit; it must not be hidden in an internal loop. */
  boundaryReasons?: ProductionBoundaryReason[];
  branchKey?: string;
  /** Optional binding for a system input/output to a concrete unit port. */
  targetUnitId?: string;
  targetPortId?: string;
};

export type ProductionUnitDesign = {
  rationale: string;
  failurePolicy: string;
  validation: string;
  changeNote: string;
};

export type ProductionUnitContract = {
  unitId: string;
  systemId: string;
  stageKey: string;
  name: string;
  purpose: string;
  design?: ProductionUnitDesign;
  primaryOperatorId: string;
  primaryMachineId: string;
  inputs: ProductionPort[];
  outputs: ProductionPort[];
  retryBoundary: "unit";
  archivePolicy: "retain" | "supersede";
  /** A unit is a value boundary and its implementation must be replaceable. */
  boundaryReasons?: ProductionBoundaryReason[];
  /**
   * The current implementation and its replacement boundary are part of the
   * unit contract.  A legacy architecture may omit this field while it is
   * being read, but new declarations must provide it.
   */
  automation?: ProductionAutomationContract;
  metadata?: Record<string, unknown>;
};

export type ProductionConversion = {
  sourceUnitId: string;
  sourcePortId: string;
  targetUnitId: string;
  targetPortId: string;
  materialKind?: string;
  metadata?: Record<string, unknown>;
};

export type BusinessArchitecture = {
  schemaVersion: "mao.business-architecture/1";
  systemId: string;
  revisionId: string;
  complexityHint?: "singleStage" | "multiStage" | "unknown";
  units: ProductionUnitContract[];
  conversions: ProductionConversion[];
  systemInputs: ProductionPort[];
  systemOutputs: ProductionPort[];
  warnings?: string[];
};

export type ArchitectureValidation = {
  errors: string[];
  warnings: string[];
  machineReadiness: ReturnType<typeof primaryMachineReadiness>[];
};

export type ProductionGraphNode = Record<string, unknown> & { id: string };
export type ProductionGraphEdge = Record<string, unknown> & { source: string; target: string };

export type ArchitectureInputGraph = {
  declared: true;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
  inputs: ProductionPort[];
  rootInputs: Array<ProductionPort & { unitId: string; stageKey: string; external: boolean }>;
  missingExternalInputs: Array<ProductionPort & { unitId: string; stageKey: string; external: boolean }>;
  architecture: BusinessArchitecture;
};

export const businessArchitectureSchema = {
  schemaVersion: "mao.business-architecture/1",
  required: ["schemaVersion", "systemId", "revisionId", "units", "conversions", "systemInputs", "systemOutputs"],
  unitRequired: ["unitId", "stageKey", "name", "purpose", "primaryOperatorId", "primaryMachineId", "inputs", "outputs", "automation"],
  automationRequired: ["preferredMode", "replacementMode", "replaceable", "deterministicInput"],
  designFields: ["rationale", "failurePolicy", "validation", "changeNote"],
  inputPortRequired: ["portId", "materialKind", "schema"],
  systemInputModes: { manual: "One form field per scalar port", material: "Select a material by materialKind" },
  outputPortRequired: ["portId", "artifactKind", "phaseKey", "schema", "acceptance"],
  quality: { numeric: { criteria: "total >= 100" }, subjective: { criteria: "表述专业", reviewMachineId: "machine:review", reviewTool: "check" } },
  conversionRequired: ["sourceUnitId", "sourcePortId", "targetUnitId", "targetPortId", "materialKind"],
} as const;

export function emptyBusinessArchitecture(systemId: string, revisionId = `architecture:${systemId}`): BusinessArchitecture {
  return {
    schemaVersion: "mao.business-architecture/1", systemId, revisionId, complexityHint: "unknown",
    units: [], conversions: [], systemInputs: [], systemOutputs: [],
  };
}

export function architectureSchemaHelp() {
  const topic = { portId: "topic", materialKind: "search.topic", schema: { type: "string", title: "采集主题", minLength: 1 }, required: true };
  return { schema: businessArchitectureSchema, example: {
    schemaVersion: "mao.business-architecture/1", revisionId: "architecture:revision",
    units: [{ unitId: "unit:collect", systemId: "system", stageKey: "collect", name: "采集", purpose: "形成可归档采集物料",
      design: { rationale: "Operator 判断相关性，Machine 去重并归档", failurePolicy: "来源不可用时保留进度并停止",
        validation: "核对来源、去重结果和 captured 的产物回执", changeNote: "首次发布主题采集" },
      primaryOperatorId: "operator:collect", primaryMachineId: "machine:collect", retryBoundary: "unit", archivePolicy: "retain",
      inputs: [topic],
      outputs: [{ portId: "captured", artifactKind: "captured.material", phaseKey: "captured", boundaryReasons: ["archive", "phase", "reuse"], schema: { type: "object" }, acceptance: { required: true } }],
      automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true } }],
    conversions: [], systemInputs: [{ ...topic, inputMode: "manual" }], systemOutputs: [],
  } };
}

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());

export function containsProductionArchitecture(value: unknown): boolean {
  return object(value) && (value.productionArchitecture !== undefined || value.production_architecture !== undefined);
}

export function initialArchitectureProblem(metadata: unknown) {
  if (containsProductionArchitecture(metadata) || object(metadata) && containsProductionArchitecture(metadata.graph)) {
    return { code: "BUSINESS_ARCHITECTURE_INVALID", nextAction: "business.graph",
      message: "请厂长先创建业务系统并登记工位，再通过生产架构校验和发布主 Machine、验收条件与独立质检 Machine。" };
  }
}

function port(value: unknown, direction: "input" | "output"): ProductionPort | undefined {
  if (!object(value) || !text(value.portId)) return undefined;
  const result: ProductionPort = { portId: value.portId };
  if (value.inputMode !== undefined) {
    if (direction !== "input" || (value.inputMode !== "manual" && value.inputMode !== "material")) return undefined;
    result.inputMode = value.inputMode;
  }
  if (text(value.materialKind)) result.materialKind = value.materialKind;
  if (text(value.artifactKind)) result.artifactKind = value.artifactKind;
  if (text(value.phaseKey)) result.phaseKey = value.phaseKey;
  if (value.schema !== undefined) result.schema = value.schema;
  if (value.required !== undefined) {
    if (typeof value.required !== "boolean") return undefined;
    result.required = value.required;
  }
  if (value.acceptance !== undefined) result.acceptance = value.acceptance;
  if (value.boundaryReasons !== undefined) {
    if (!Array.isArray(value.boundaryReasons) || value.boundaryReasons.some((item) => !productionBoundaryReasons.includes(item as ProductionBoundaryReason))) return undefined;
    result.boundaryReasons = [...new Set(value.boundaryReasons)] as ProductionBoundaryReason[];
  }
  if (text(value.branchKey)) result.branchKey = value.branchKey;
  if (value.targetUnitId !== undefined && !text(value.targetUnitId)) return undefined;
  if (value.targetPortId !== undefined && !text(value.targetPortId)) return undefined;
  if (text(value.targetUnitId)) result.targetUnitId = value.targetUnitId;
  if (text(value.targetPortId)) result.targetPortId = value.targetPortId;
  if (direction === "input" && !result.materialKind && !result.schema) return undefined;
  if (direction === "output" && !result.artifactKind && !result.schema) return undefined;
  return result;
}

export function parseProductionDesign(value: unknown): ProductionUnitDesign | undefined {
  if (!object(value)) return;
  const design = {} as ProductionUnitDesign;
  for (const field of businessArchitectureSchema.designFields) {
    const entry = value[field];
    if (!text(entry) || entry.length > 2048 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(entry)) return;
    design[field] = entry.trim();
  }
  return design;
}

function unit(value: unknown, systemId: string, options: { allowLegacy?: boolean } = {}): ProductionUnitContract | undefined {
  if (!object(value) || !text(value.unitId) || !text(value.stageKey) || !text(value.name)
    || !text(value.purpose) || !text(value.primaryOperatorId) || !text(value.primaryMachineId)) return undefined;
  const allowLegacy = options.allowLegacy === true;
  if (value.retryBoundary !== "unit" && !(allowLegacy && value.retryBoundary === undefined)) return undefined;
  if (value.archivePolicy !== "retain" && value.archivePolicy !== "supersede" && !(allowLegacy && value.archivePolicy === undefined)) return undefined;
  if (!Array.isArray(value.inputs) || !Array.isArray(value.outputs)) return undefined;
  const inputs = value.inputs.map((item) => port(item, "input"));
  const outputs = value.outputs.map((item) => port(item, "output"));
  if (inputs.some((item) => !item) || outputs.some((item) => !item) || !object(value.automation)) return undefined;
  const automation = parseAutomationContract(value.automation, options);
  if (!automation) return undefined;
  const design = parseProductionDesign(value.design);
  if (value.design !== undefined && !design) return undefined;
  return {
    unitId: value.unitId,
    systemId,
    stageKey: value.stageKey,
    name: value.name,
    purpose: value.purpose,
    ...(design && { design }),
    primaryOperatorId: value.primaryOperatorId,
    primaryMachineId: value.primaryMachineId,
    inputs: inputs as ProductionPort[],
    outputs: outputs as ProductionPort[],
    retryBoundary: "unit",
    archivePolicy: value.archivePolicy === "retain" ? "retain" : "supersede",
    boundaryReasons: Array.isArray(value.boundaryReasons)
      ? [...new Set(value.boundaryReasons.filter((item): item is ProductionBoundaryReason => productionBoundaryReasons.includes(item as ProductionBoundaryReason)))]
      : undefined,
    automation,
    ...(object(value.metadata) ? { metadata: value.metadata } : {}),
  };
}

function parseAutomationContract(value: unknown, options: { allowLegacy?: boolean } = {}): ProductionAutomationContract | undefined {
  if (!object(value) || !productionImplementationModes.includes(value.preferredMode as ProductionImplementationMode)) return undefined;
  const allowLegacy = options.allowLegacy === true;
  if (value.replaceable !== true && !(allowLegacy && value.replaceable === undefined)) return undefined;
  if (value.deterministicInput !== undefined && typeof value.deterministicInput !== "boolean") return undefined;
  if (!allowLegacy && typeof value.deterministicInput !== "boolean") return undefined;
  if (value.replacementMode !== undefined && !productionReplacementModes.includes(value.replacementMode as ProductionReplacementMode)) return undefined;
  if (!allowLegacy && !productionReplacementModes.includes(value.replacementMode as ProductionReplacementMode)) return undefined;
  const preferredMode = value.preferredMode as ProductionImplementationMode;
  const replacementMode = productionReplacementModes.includes(value.replacementMode as ProductionReplacementMode)
    ? value.replacementMode as ProductionReplacementMode
    : preferredMode === "script" ? "script" : "program";
  return {
    preferredMode,
    replacementMode,
    replaceable: true,
    deterministicInput: value.deterministicInput !== false,
    ...(text(value.agentOnlyReason) ? { agentOnlyReason: value.agentOnlyReason } : {}),
  };
}

export function parseProductionUnitContract(value: unknown, systemId: string, options: { allowLegacy?: boolean } = {}): ProductionUnitContract | undefined {
  return unit(value, systemId, options);
}

function conversion(value: unknown): ProductionConversion | undefined {
  if (!object(value) || !text(value.sourceUnitId) || !text(value.sourcePortId)
    || !text(value.targetUnitId) || !text(value.targetPortId)) return undefined;
  return {
    sourceUnitId: value.sourceUnitId,
    sourcePortId: value.sourcePortId,
    targetUnitId: value.targetUnitId,
    targetPortId: value.targetPortId,
    ...(text(value.materialKind) ? { materialKind: value.materialKind } : {}),
    ...(object(value.metadata) ? { metadata: value.metadata } : {}),
  };
}

function ports(value: unknown, direction: "input" | "output"): ProductionPort[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.map((item) => port(item, direction));
  return result.some((item) => !item) ? undefined : result as ProductionPort[];
}

export function parseBusinessArchitecture(value: unknown, systemId: string, options: { allowLegacy?: boolean } = {}): BusinessArchitecture | undefined {
  if (!object(value) || value.schemaVersion !== "mao.business-architecture/1") return undefined;
  if (value.systemId !== systemId || !text(value.revisionId) || !Array.isArray(value.units) || !Array.isArray(value.conversions)) return undefined;
  const units = value.units.map((item) => unit(item, systemId, options));
  const conversions = value.conversions.map(conversion);
  const systemInputs = ports(value.systemInputs ?? [], "input");
  const systemOutputs = ports(value.systemOutputs ?? [], "output");
  if (units.some((item) => !item) || conversions.some((item) => !item) || !systemInputs || !systemOutputs) return undefined;
  return {
    schemaVersion: "mao.business-architecture/1",
    systemId,
    revisionId: value.revisionId,
    complexityHint: value.complexityHint === "singleStage" || value.complexityHint === "multiStage" || value.complexityHint === "unknown" ? value.complexityHint : undefined,
    units: units as ProductionUnitContract[],
    conversions: conversions as ProductionConversion[],
    systemInputs,
    systemOutputs,
    warnings: Array.isArray(value.warnings) ? value.warnings.filter(text) : undefined,
  };
}

export function readBusinessArchitecture(system: Pick<BusinessSystem, "id" | "metadata">): BusinessArchitecture | undefined {
  // Historical architecture snapshots remain readable; new API declarations use the strict parser.
  return parseBusinessArchitecture(system.metadata.productionArchitecture ?? system.metadata.production_architecture, system.id, { allowLegacy: true });
}

export function architectureWithUnit(system: Pick<BusinessSystem, "id" | "metadata">, definition: ProductionUnitContract): BusinessArchitecture {
  const existing = readBusinessArchitecture(system) ?? emptyBusinessArchitecture(system.id);
  const normalized = { ...definition, systemId: system.id };
  // stageKey is the stable idempotency key. A retry with a newly generated
  // unitId must update the same value boundary rather than create a duplicate.
  const units = existing.units.filter((item) => item.unitId !== normalized.unitId && item.stageKey !== normalized.stageKey);
  return { ...existing, units: [...units, normalized] };
}

export function architectureWithConversion(system: Pick<BusinessSystem, "id" | "metadata">, item: ProductionConversion): BusinessArchitecture {
  const existing = readBusinessArchitecture(system) ?? emptyBusinessArchitecture(system.id);
  const conversions = existing.conversions.filter((conversion) => !(conversion.sourceUnitId === item.sourceUnitId
    && conversion.sourcePortId === item.sourcePortId
    && conversion.targetUnitId === item.targetUnitId
    && conversion.targetPortId === item.targetPortId));
  return { ...existing, conversions: [...conversions, item] };
}

export function architectureGraph(architecture: BusinessArchitecture): { nodes: ProductionGraphNode[]; edges: ProductionGraphEdge[] } {
  const nodes = architecture.units.map((item) => ({
    id: item.primaryOperatorId,
    type: "operator",
    productionUnitId: item.unitId,
    stageKey: item.stageKey,
    label: item.name,
    primaryMachineId: item.primaryMachineId,
    inputs: item.inputs,
    outputs: item.outputs,
  }));
  const operatorByUnit = new Map(architecture.units.map((item) => [item.unitId, item.primaryOperatorId]));
  const edges = architecture.conversions.flatMap((item) => {
    const source = operatorByUnit.get(item.sourceUnitId);
    const target = operatorByUnit.get(item.targetUnitId);
    return source && target ? [{
      id: `${item.sourceUnitId}:${item.sourcePortId}->${item.targetUnitId}:${item.targetPortId}`,
      source,
      target,
      kind: "material",
      sourcePortId: item.sourcePortId,
      targetPortId: item.targetPortId,
      materialKind: item.materialKind,
    }] : [];
  });
  return { nodes, edges };
}

/**
 * Project the canonical architecture without turning a project grant into a
 * whole-system grant.  The canonical record remains the source of truth; a
 * scoped reader receives the value boundaries and conversions that are backed
 * by the units visible in its project scope.
 */
export function visibleBusinessArchitecture(
  architecture: BusinessArchitecture,
  visibleUnitIds?: ReadonlySet<string>,
): BusinessArchitecture {
  if (!visibleUnitIds) return architecture;
  const { roots, outputs } = resolveArchitecturePorts(architecture);
  const hidden = inaccessibleReviewUnits(outputs, visibleUnitIds);
  const units = architecture.units.filter((item) => !hidden.has(item.unitId)
    && (visibleUnitIds.has(item.primaryOperatorId) || visibleUnitIds.has(item.primaryMachineId)));
  const unitIds = new Set(units.map((item) => item.unitId));
  const conversions = architecture.conversions.filter((item) => unitIds.has(item.sourceUnitId) && unitIds.has(item.targetUnitId));
  const visible = (entries: BoundPort[]) => new Set(entries.filter(entry => unitIds.has(entry.unit.unitId)).flatMap(entry => entry.systemPorts));
  const inputs = visible(roots), exposed = visible(outputs);
  return {
    ...architecture,
    units,
    conversions,
    systemInputs: architecture.systemInputs.filter(port => inputs.has(port)),
    systemOutputs: architecture.systemOutputs.filter(port => exposed.has(port)),
  };
}

/**
 * Resolve an explicit production-unit reference.  The operator/machine aliases
 * are retained only for legacy callers; the returned identity is always the
 * canonical production unit id from the architecture.
 */
export function resolveProductionUnitReference(
  architecture: BusinessArchitecture | undefined,
  reference: string | undefined,
): ProductionUnitContract | undefined {
  if (!architecture || !reference) return undefined;
  return architecture.units.find((item) => item.unitId === reference
    || item.primaryOperatorId === reference
    || item.primaryMachineId === reference);
}

export function rootInputKey(unitId: string, portId: string): string {
  return `${unitId}:${portId}`;
}

function validateAcceptance(port: ProductionPort, location: string, errors: string[]) {
  const rules = port.acceptance;
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) return;
  const { required, requiredFiles, required_files } = rules as Record<string, unknown>;
  if (required !== undefined && (typeof required !== "boolean" || port.required !== undefined && required !== port.required)) {
    errors.push(`acceptance.required must be boolean and match required: ${location}`);
  }
  const files = requiredFiles ?? required_files;
  if ((requiredFiles !== undefined && required_files !== undefined) || (files !== undefined &&
    (!Array.isArray(files) || files.some(path => typeof path !== "string" || !path.trim()) || new Set(files).size !== files.length))) {
    errors.push(`acceptance.requiredFiles must specify unique file paths: ${location}`);
  }
}

export function systemInputMatches(input: ProductionPort, unitId: string, portId: string): boolean {
  if (input.targetUnitId !== undefined && input.targetUnitId !== unitId) return false;
  if (input.targetPortId !== undefined) return input.targetPortId === portId;
  return input.portId === portId || input.portId === rootInputKey(unitId, portId);
}

type BoundPort = { unit: ProductionUnitContract; port: ProductionPort; systemPorts: ProductionPort[] };

export function inaccessibleReviewUnits(outputs: BoundPort[], visible: ReadonlySet<string>) {
  return new Set(outputs.filter(({ port, systemPorts }) => [port, ...systemPorts].some(({ acceptance }) =>
    object(acceptance) && typeof acceptance.reviewMachineId === "string" && !visible.has(acceptance.reviewMachineId)))
    .map(entry => entry.unit.unitId));
}

// Compare declared types in the direction of data flow. The existing untyped
// material schemas ({}) describe opaque values and impose no type constraint.
function compatibleTypes(source: unknown, target: unknown): boolean {
  if (!object(source) || !object(target)) return true;
  const types = (value: unknown) => Array.isArray(value) ? value : [value];
  if (source.type !== undefined && target.type !== undefined) {
    const expected = types(target.type);
    if (!types(source.type).every(kind => expected.includes(kind) || kind === "integer" && expected.includes("number"))) return false;
  }
  if (!compatibleTypes(source.items, target.items)) return false;
  const properties = source.properties;
  if (object(properties) && object(target.properties)) {
    for (const [field, schema] of Object.entries(target.properties)) {
      if (Object.hasOwn(properties, field) && !compatibleTypes(properties[field], schema)) return false;
    }
  }
  return true;
}

/** Resolve once against the complete architecture, before projecting or freezing a subset. */
export function resolveArchitecturePorts(architecture: BusinessArchitecture) {
  const errors: string[] = [];
  const byId = new Map(architecture.units.map(unit => [unit.unitId, unit]));
  const incoming = new Map<string, Set<string>>();
  for (const edge of architecture.conversions) {
    const source = byId.get(edge.sourceUnitId)?.outputs.find(port => port.portId === edge.sourcePortId);
    const target = byId.get(edge.targetUnitId)?.inputs.find(port => port.portId === edge.targetPortId);
    const name = edge.sourceUnitId + "." + edge.sourcePortId + " -> " + edge.targetUnitId + "." + edge.targetPortId;
    if (!source || !target) {
      errors.push("conversion references a missing port: " + name);
      continue;
    }
    if (!edge.materialKind || source.artifactKind !== edge.materialKind || target.materialKind !== edge.materialKind) {
      errors.push("conversion material kind does not match: " + name);
    }
    if (!compatibleTypes(source.schema, target.schema)) errors.push("conversion schema type does not match: " + name);
    const connected = incoming.get(edge.targetUnitId) ?? new Set<string>();
    connected.add(target.portId);
    incoming.set(edge.targetUnitId, connected);
  }
  const collect = (direction: "inputs" | "outputs"): BoundPort[] => architecture.units.flatMap(unit =>
    unit[direction].filter(port => direction === "outputs" || !incoming.get(unit.unitId)?.has(port.portId))
      .map(port => ({ unit, port, systemPorts: [] })));
  const roots = collect("inputs"), outputs = collect("outputs");
  function bind(port: ProductionPort, entries: BoundPort[], direction: "input" | "output") {
    let matches = entries.filter(entry => systemInputMatches(port, entry.unit.unitId, entry.port.portId));
    // A unit-only alias is safe only when it identifies a single port.
    if (!matches.length && port.targetUnitId && !port.targetPortId) matches = entries.filter(entry => entry.unit.unitId === port.targetUnitId);
    const name = "system " + direction;
    if (matches.length !== 1) {
      errors.push(name + (matches.length ? " has an ambiguous target: " : " does not reference a declared production " + direction + ": ") + port.portId);
      return;
    }
    const target = matches[0];
    const location = port.portId + " -> " + target.unit.unitId + "." + target.port.portId;
    const key = direction === "input" ? "materialKind" : "artifactKind";
    if (!port[key] || port[key] !== target.port[key]) errors.push(name + " " + key + " does not match: " + location);
    const [from, to] = direction === "input" ? [port, target.port] : [target.port, port];
    if (!compatibleTypes(from.schema, to.schema)) errors.push(name + " schema type does not match: " + location);
    target.systemPorts.push(port);
  }
  for (const [ports, entries, direction] of [[architecture.systemInputs, roots, "input"], [architecture.systemOutputs, outputs, "output"]] as const) {
    const keys = new Set<string>();
    for (const port of ports) {
      if (keys.has(port.portId)) errors.push("duplicate system " + direction + " port: " + port.portId);
      keys.add(port.portId);
      bind(port, entries, direction);
    }
  }
  for (const { unit, port, systemPorts } of roots) {
    if (port.required !== false && !systemPorts.length) errors.push("required root input has no system input contract: " + unit.unitId + "." + port.portId);
    if (port.required === false && port.inputMode === "manual" && !systemPorts.length) {
      errors.push("manual input has no system input contract: " + unit.unitId + "." + port.portId);
    }
  }
  const resolved = outputs.map(entry => {
    const { unit, port, systemPorts } = entry;
    const linked = architecture.conversions.some(c => c.sourceUnitId === unit.unitId && c.sourcePortId === port.portId
      && byId.get(c.targetUnitId)?.inputs.find(input => input.portId === c.targetPortId)?.required !== false);
    const required = linked || [port, ...systemPorts].some(p =>
      (p.required ?? (p.acceptance as { required?: boolean } | undefined)?.required) !== false);
    return { ...entry, required };
  });
  const deliveries = new Map<ProductionUnitContract, ProductionPort[]>();
  for (const { unit, port, required } of resolved) {
    const ports = deliveries.get(unit) ?? [];
    ports.push({ ...port, required });
    deliveries.set(unit, ports);
  }
  const delivery = (unit: ProductionUnitContract) => ({ ...unit, outputs: deliveries.get(unit) ?? [] });
  return { roots, outputs: resolved, errors, delivery };
}

/** Check a replacement against the units that already use this Machine, independently of drafts in other units. */
export function machinePublicationProblem(system: BusinessSystem | undefined, candidate: BusinessUnit) {
  const architecture = system && readBusinessArchitecture(system);
  if (!architecture || !architecture.units.some(unit => unit.primaryMachineId === candidate.id)) return;
  const { delivery } = resolveArchitecturePorts(architecture);
  for (const unit of architecture.units) {
    if (unit.primaryMachineId !== candidate.id) continue;
    const state = primaryMachineReadiness(architecture.systemId, delivery(unit), candidate);
    // A project-scoped publisher need not have visibility of every consumer.
    if (!state.ready) return "此次发布无法覆盖已有单元的必交产物。请保留所需的 productKinds，或另行发布并调整主 Machine 绑定。";
  }
}

export function validateBusinessArchitecture(
  architecture: BusinessArchitecture,
  businessUnits: readonly (BusinessUnit | Pick<BusinessUnit, "id" | "kind" | "businessSystemId">)[],
): ArchitectureValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!architecture.units.length) errors.push("architecture requires at least one production unit");
  const byId = new Map(businessUnits.map((item) => [item.id, item]));
  const units = new Set<string>();
  const stages = new Set<string>();
  const operators = new Set<string>();
  const unitById = new Map<string, ProductionUnitContract>();
  for (const item of architecture.units) {
    if (units.has(item.unitId)) errors.push(`duplicate production unit: ${item.unitId}`);
    units.add(item.unitId);
    unitById.set(item.unitId, item);
    if (stages.has(item.stageKey)) errors.push(`duplicate production stage: ${item.stageKey}`);
    stages.add(item.stageKey);
    const operator = byId.get(item.primaryOperatorId);
    const machine = byId.get(item.primaryMachineId);
    if (!operator || operator.kind !== "operator" || operator.businessSystemId !== architecture.systemId) errors.push(`primary operator is invalid: ${item.primaryOperatorId}`);
    if (!machine || machine.kind !== "machine" || machine.businessSystemId !== architecture.systemId) errors.push(`primary machine is invalid: ${item.primaryMachineId}`);
    if (operators.has(item.primaryOperatorId)) errors.push(`operator is assigned to multiple production units: ${item.primaryOperatorId}`);
    operators.add(item.primaryOperatorId);
    if (!item.outputs.length) errors.push(`production unit must declare at least one value output: ${item.unitId}`);
    const inputIds = new Set<string>();
    for (const input of item.inputs) {
      if (!input.materialKind) errors.push(`input port requires materialKind: ${item.unitId}.${input.portId}`);
      if (input.schema === undefined) errors.push(`input port requires schema: ${item.unitId}.${input.portId}`);
      if (inputIds.has(input.portId)) errors.push(`duplicate input port: ${item.unitId}.${input.portId}`); else inputIds.add(input.portId);
    }
    const outputIds = new Set<string>();
    for (const output of item.outputs) {
      validateAcceptance(output, `${item.unitId}.${output.portId}`, errors);
      if (!output.artifactKind) errors.push(`output port requires artifactKind: ${item.unitId}.${output.portId}`);
      if (!output.phaseKey) errors.push(`output port requires phaseKey: ${item.unitId}.${output.portId}`);
      if (output.schema === undefined) errors.push(`output port requires schema: ${item.unitId}.${output.portId}`);
      if (output.acceptance === undefined) errors.push(`output port requires acceptance: ${item.unitId}.${output.portId}`);
      if (output.boundaryReasons?.some((reason) => !productionBoundaryReasons.includes(reason))) errors.push(`output port has an invalid value boundary reason: ${item.unitId}.${output.portId}`);
      if (outputIds.has(output.portId)) errors.push(`duplicate output port: ${item.unitId}.${output.portId}`); else outputIds.add(output.portId);
    }
    if (item.automation?.replaceable !== true) errors.push(`production unit must declare a replaceable implementation: ${item.unitId}`);
    if (item.automation && !productionReplacementModes.includes(item.automation.replacementMode)) {
      errors.push(`production unit must declare a script/program replacement target: ${item.unitId}`);
    }
  }
  for (const input of architecture.systemInputs) {
    if (!input.materialKind) errors.push(`system input requires materialKind: ${input.portId}`);
    if (input.schema === undefined) errors.push(`system input requires schema: ${input.portId}`);
  }
  for (const output of architecture.systemOutputs) {
    validateAcceptance(output, output.portId, errors);
    if (!output.artifactKind) errors.push(`system output requires artifactKind: ${output.portId}`);
    if (!output.phaseKey) errors.push(`system output requires phaseKey: ${output.portId}`);
    if (output.schema === undefined) errors.push(`system output requires schema: ${output.portId}`);
    if (output.acceptance === undefined) errors.push(`system output requires acceptance: ${output.portId}`);
  }

  const resolved = resolveArchitecturePorts(architecture);
  errors.push(...resolved.errors);
  for (const { unit, port, systemPorts } of resolved.outputs) {
    const quality = productionQuality([port, ...systemPorts], unit.primaryMachineId);
    const reviewer = quality.policy?.reviewer;
    if (reviewer && !reviewerBinding(reviewer, byId.get(reviewer.machineId), architecture.systemId)) {
      quality.errors.push("请厂长配置本系统已就绪的独立质检 Machine 并核对 reviewTool");
    }
    for (const message of quality.errors) errors.push(`quality: ${unit.unitId}.${port.portId} ${message}`);
  }
  const edges = new Map<string, string[]>();
  for (const item of architecture.conversions) {
    const source = unitById.get(item.sourceUnitId);
    const target = unitById.get(item.targetUnitId);
    if (!source || !target) {
      errors.push(`conversion references an unknown production unit: ${item.sourceUnitId} -> ${item.targetUnitId}`);
      continue;
    }
    if (source.unitId === target.unitId) errors.push(`conversion cannot connect a production unit to itself: ${source.unitId}`);
    const sourcePort = source.outputs.find((port) => port.portId === item.sourcePortId);
    const targetPort = target.inputs.find((port) => port.portId === item.targetPortId);
    if (!sourcePort) errors.push(`conversion source port is missing: ${item.sourceUnitId}.${item.sourcePortId}`);
    if (!targetPort) errors.push(`conversion target port is missing: ${item.targetUnitId}.${item.targetPortId}`);
    if (!item.materialKind) errors.push(`conversion requires materialKind: ${item.sourceUnitId}.${item.sourcePortId} -> ${item.targetUnitId}.${item.targetPortId}`);
    const next = edges.get(item.sourceUnitId) ?? [];
    next.push(item.targetUnitId);
    edges.set(item.sourceUnitId, next);
  }
  const incomingCounts = new Map(architecture.units.map((item) => [item.unitId, 0]));
  for (const targets of edges.values()) for (const target of targets) incomingCounts.set(target, (incomingCounts.get(target) ?? 0) + 1);
  const ready = [...incomingCounts.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index += 1) {
    for (const target of edges.get(ready[index]!) ?? []) {
      const count = (incomingCounts.get(target) ?? 0) - 1;
      incomingCounts.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  if (ready.length !== architecture.units.length) errors.push("production architecture must be acyclic");
  if (architecture.complexityHint === "multiStage" && architecture.units.length === 1) {
    warnings.push("MULTI_STAGE_SINGLE_UNIT: this architecture may contain multiple independent stages but declares only one production unit");
  }
  const valueOutputs = architecture.units.flatMap((item) => item.outputs.filter((output) => Boolean(output.artifactKind && output.phaseKey)));
  if (architecture.units.length === 1 && valueOutputs.length > 1) {
    warnings.push("MULTI_VALUE_BOUNDARY_SINGLE_UNIT: multiple archivable or branchable value outputs are hidden inside one production unit");
  }
  if (architecture.units.some((item) => item.automation?.preferredMode === "agent" && !item.automation.agentOnlyReason)) {
    warnings.push("AGENT_IMPLEMENTATION_WITHOUT_REPLACEMENT_REASON: record why an AI Operator is still needed and keep a program/script replacement contract");
  }
  const undocumented = architecture.units.filter(item => !item.design).map(item => item.stageKey);
  if (undocumented.length) warnings.push("UNIT_DESIGN_MISSING: " + undocumented.join(", ") + " (rationale, failurePolicy, validation, changeNote)");
  if (architecture.units.some((item) => (item.automation?.preferredMode === "agent" || item.automation?.preferredMode === "hybrid") && item.automation.deterministicInput === false)) {
    warnings.push("AGENT_NON_DETERMINISTIC_INPUT: stabilize the unit input contract before replacing the AI Operator");
  }
  if (architecture.units.length > 1 && !architecture.conversions.length) {
    warnings.push("MULTI_UNIT_NO_CONVERSION: multiple production units are declared without a material conversion edge");
  }
  const machineReadiness = architecture.units.map(unit => primaryMachineReadiness(architecture.systemId,
    resolved.delivery(unit), byId.get(unit.primaryMachineId)));
  return { errors, warnings, machineReadiness };
}

export function architectureInputGraph(architecture: BusinessArchitecture): ArchitectureInputGraph {
  const fields = architecture.systemInputs.filter(item => item.inputMode !== "material");
  const inputSchema = {
    type: "object" as const,
    properties: Object.fromEntries(fields.map((item) => [item.portId, item.schema ?? { type: "string", title: item.portId }])),
    required: fields.filter((item) => item.required !== false).map((item) => item.portId),
  };
  const rootInputs = resolveArchitecturePorts(architecture).roots.map(({ unit, port, systemPorts }) =>
    ({ unitId: unit.unitId, stageKey: unit.stageKey, ...port, external: systemPorts.length > 0 }));
  const missingExternalInputs = rootInputs.filter((input) => input.required !== false && !input.external);
  return {
    declared: true,
    inputSchema,
    inputs: architecture.systemInputs,
    rootInputs,
    missingExternalInputs,
    architecture,
  };
}
