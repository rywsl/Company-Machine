import source from "../../spec/mrl/machine/script-boundary.mrl" with { type: "text" };
import { buildRuleProgram } from "../mrl/rules";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { ScriptOrigin, OperatorSkillScope } from "./operator-skills";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { pendingExecution, pendingUnitCalls, unitRecoveryHold, type RecoveryCall } from "./unit-recovery";

const owners = ["current", "other", "foreman", "missing"] as const;
const triggers = ["transient", "fault", "unknown"] as const;
const balances = ["open", "spent"] as const;
type Owner = typeof owners[number];
type Trigger = typeof triggers[number];
type Balance = typeof balances[number];
type Decision = ["repair" | "dispatch" | "foreman" | "escalate" | "retry" | "hold" | "reconcile", "author" | "foreman", number];
type Frame = [Owner, Trigger, Balance, Balance];

function mandatory([owner, cause, waits, attempts]: Frame): Decision {
  if (owner === "missing") return ["hold", "foreman", 60];
  if (cause === "unknown") return ["reconcile", "author", 60];
  if (attempts === "spent") return ["escalate", "foreman", 60];
  if (cause === "transient" && waits === "open") return ["retry", "author", 0];
  // The current attempt already owns its lease. A new assignee must claim separately.
  if (owner === "current") return ["repair", "author", 300];
  return [owner === "other" ? "dispatch" : "foreman", "author", 60];
}

/** Validate all legal frames against the host contract, independently of the rule's own domain. */
export function compileScriptBoundary(text: string) {
  const program = buildRuleProgram([{ name: "machine/script-boundary.mrl", source: text }]);
  if (program.warnings.length) throw new Error("SCRIPT_BOUNDARY_INCOMPLETE");
  const cells = new Map<string, Decision>();
  for (const owner of owners) for (const cause of triggers) for (const waits of balances) for (const attempts of balances) {
    const frame: Frame = [owner, cause, waits, attempts];
    const actual = program.evaluate({ frame: [frame] }, 256).rowsOf("decision");
    const expected = mandatory(frame);
    if (actual.length !== 1 || actual[0].length !== 3 || expected.some((v,i) => v !== actual[0][i])) {
      throw new Error("SCRIPT_BOUNDARY_COUNTEREXAMPLE " + JSON.stringify({ frame, expected, actual }));
    }
    cells.set(frame.join("/"), actual[0] as Decision);
  }
  const revision = digestBytes(canonicalBytes(["mao.script-boundary/1", text.replaceAll("\r\n", "\n")]));
  return { revision, size: cells.size, decide(frame: Frame) {
    const value = cells.get(frame.join("/"));
    if (!value) throw new Error("SCRIPT_BOUNDARY_UNKNOWN");
    return { action: value[0], responsible: value[1], claimSeconds: value[2], revision };
  } };
}
export const scriptBoundary = compileScriptBoundary(source);

export function decideScriptExit(scope: OperatorSkillScope, origin: ScriptOrigin | undefined,
  trigger: Trigger, waits: number, interventions: number) {
  if (![waits, interventions].every(v => Number.isSafeInteger(v) && v >= 0)) throw new Error("SCRIPT_BOUNDARY_INVALID_COUNTER");
  const author = origin?.context;
  const owner = !author ? "missing" : author.businessSystemId === scope.businessSystemId && author.unitId === scope.unitId
    && author.runId === scope.runId && author.unitRunId === scope.unitRunId && author.attempt === scope.attempt ? "current" : "other";
  return scriptBoundary.decide([owner, trigger, waits >= 5 ? "spent" : "open", interventions >= 2 ? "spent" : "open"]);
}

export async function scriptEffectUnknown(db: StateDatabase | AsyncStateDatabase, scope: OperatorSkillScope) {
  const calls = await db.query<RecoveryCall>(pendingUnitCalls).all(scope.unitRunId, scope.attempt);
  const tasks = new Map<string, string>();
  for (const call of calls) if (call.kind === "execution") {
    const row = await db.query<{ state: string }>(pendingExecution).get(call.call_id);
    if (row) tasks.set(call.call_id, row.state);
  }
  return unitRecoveryHold(undefined, calls, tasks, false) === "UNIT_RESULT_UNKNOWN";
}
