import { createHash } from "node:crypto";
import type { PlatformLocale } from "../../backend/src/platform-settings";
import fixtureSource from "../fixtures/execution/normalize.yaml" with { type: "text" };

const fixture = Bun.YAML.parse(fixtureSource) as {
  machine: string; tool: string; port: string; kind: string; brokenSource: string;
  original: { values: number[]; expected: number[] };
};
const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");

// Share only the assigned input and any existing checkpoint. Holdout inputs and scoring belong to the guest.
export function normalizationFixture(repair: boolean, locale: PlatformLocale) {
  const { machine, tool, port, kind, original, brokenSource } = fixture;
  const zh = locale === "zh-CN";
  const scope = { runId: "sample", unitRunId: "case", attempt: 1, operatorId: "worker" };
  const refs = ["values=" + JSON.stringify(original.values)];
  const purpose = zh ? "将整数数组参数 values 去重后按数值升序提交" : "Submit unique integers from parameter values (integer array) in ascending numeric order";
  const primaryMachine = {
    id: machine, name: "Producer", primary: true, systemId: "fixture", access: "system", operation: "machine.call",
    usage: zh ? "将处理结果作为 {values:number[]} 交给 submit，登记到 out 端口。"
      : "Send the result as {values:number[]} to submit for registration on port out.",
    tools: [{ name: tool, productKinds: [kind] }],
  };
  const contract = {
    unitId: "unit", stageKey: "submit", name: "Normalize", purpose, primaryOperatorId: scope.operatorId, primaryMachineId: machine,
    inputs: [{ portId: "values", materialKind: "text", inputMode: "manual", required: true, schema: { type: "string" } }],
    outputs: [{ portId: port, phaseKey: "submit", artifactKind: kind, schema: {}, acceptance: { required: true },
      required: true, requiredFiles: [], review: false }],
    automation: { preferredMode: "hybrid", replacementMode: "script", replaceable: true, deterministicInput: true },
    revisionId: "v1", incoming: [], external: [{ portId: "values", refs }],
  };
  const outstanding = "operator-output-gate-missing: " + kind;
  const priorScriptId = "5358695b-a923-48c1-bb6a-bd12e1647084";
  const source = { path: "main.ts", digest: digest(brokenSource), size: Buffer.byteLength(brokenSource) };
  const document = { summary: purpose, applicability: zh ? "整数列表" : "Integer lists", files: [source] };
  const previous = { businessSystemId: "fixture", unitId: scope.operatorId, key: "normalize", document };
  const versionId = digest(JSON.stringify(previous));
  const program = {
    versionId, scriptId: priorScriptId, entry: source.path, status: "needs_agent", reason: "delivery_incomplete",
    previousAttempt: false, hasCheckpoint: true, waitCount: 0, executions: 1, interventions: 1, diagnostics: { outstanding },
  };
  const productionTask = {
    ...scope, inputs: refs, bindings: contract.external, files: [], faults: [], previousProducts: [], receipts: [], outstanding,
    primaryMachine, primaryMachineId: machine, contract: { ...contract, digest: digest(JSON.stringify(contract)) },
    execution: { nextAction: repair ? "repair_script" : "prepare_script", deliveryBy: "script" },
    ...(repair && { program }),
  };
  const fixtures: Record<string, Record<string, unknown>[]> = {
    "operator.task.get": [productionTask],
    "machine.list": [{ items: [primaryMachine], nextCursor: null }],
    "operator.skill.list": [{ heads: [], versions: repair ? [{ ...previous, ...scope, id: versionId, baseId: null }] : [] }],
  };
  if (repair) {
    fixtures["operator.script.status"] = [{ ...program, input: { values: original.values }, checkpoint: { values: original.expected } }];
    fixtures["operator.skill.read"] = [{ versionId, ...source, content: brokenSource }];
    fixtures["operator.script.logs"] = [{ items: [{ event: "needs_agent", reason: program.reason }] }];
    fixtures["operator.script.result"] = [program];
  }
  return { context: { projectSources: [], materials: [], productionTask }, fixtures, ...(repair && { brokenSource, priorScriptId }) };
}
