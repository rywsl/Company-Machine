import source from "../../spec/mrl/machine/responsibility.mrl" with { type: "text" };
import { buildRuleProgram } from "../mrl/rules";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

const roles = new Set(["operator", "foreman"]);
const contextStates = new Set(["resume", "rebuild", "unavailable"]);
const phases = new Set(["initial", "contain"]);

export type ResponsibilityFrame = {
  release: string;
  entry: string;
  origin: string;
  authored: { role: string; actor: string; context: string };
  contextState: string;
  businessForeman: { actor: string; context: string };
  phase: string;
  assessed: string;
};

export type ResponsibilityDecision = {
  boundary: "inside" | "exit";
  role: string;
  actor: string;
  context: string;
  dispatch: string;
  revision: string;
};

/**
 * Runtime guard for the author-repair path.  The repair worker is allowed to
 * rebuild a script only when the responsibility policy still assigns the
 * inside boundary to the script's original Operator context.  Keeping this
 * check next to the MRL compiler prevents the repair dispatcher from silently
 * growing a second, unverified ownership rule.
 */
export function assertAuthorRepairResponsibility(input: {
  originId: string;
  release: string;
  entry: string;
  operatorId: string;
  contextRef: string;
  businessForeman: string;
}) {
  const decision = scriptResponsibility.decide({
    release: input.release,
    entry: input.entry,
    origin: input.originId,
    authored: { role: "operator", actor: input.operatorId, context: input.contextRef },
    contextState: "rebuild",
    businessForeman: { actor: input.businessForeman, context: input.businessForeman },
    phase: "initial",
    // The compiled policy names the in-boundary retry action `retry_script`.
    // `author-repair` is the runtime dispatcher for that action, while
    // `repair_script` is an exit-side diagnostic in older frames.
    assessed: "retry_script",
  });
  if (decision.boundary !== "inside" || decision.role !== "operator" || decision.actor !== input.operatorId
    || decision.context !== input.contextRef || decision.dispatch !== "script") {
    throw new Error("SCRIPT_RESPONSIBILITY_DENIED");
  }
  return decision;
}

function validateFrame(frame: ResponsibilityFrame): void {
  if (!frame || typeof frame !== "object") throw new Error("SCRIPT_RESPONSIBILITY_INVALID_FRAME");
  for (const key of ["release", "entry", "origin", "contextState", "phase", "assessed"] as const) {
    if (typeof frame[key] !== "string" || !frame[key]) throw new Error("SCRIPT_RESPONSIBILITY_INVALID_FRAME");
  }
  if (!roles.has(frame.authored?.role) || !frame.authored.actor || !frame.authored.context
    || !frame.businessForeman?.actor || !frame.businessForeman.context
    || !contextStates.has(frame.contextState) || !phases.has(frame.phase)) {
    throw new Error("SCRIPT_RESPONSIBILITY_INVALID_FRAME");
  }
}

function rowsFor(program: ReturnType<typeof buildRuleProgram>, frame: ResponsibilityFrame) {
  const result = program.evaluate({
    frame: [[frame.release, frame.entry, frame.origin]],
    authored: [[frame.origin, frame.release, frame.entry, frame.authored.role, frame.authored.actor, frame.authored.context]],
    context_state: [[frame.contextState]],
    business_foreman: [[frame.businessForeman.actor, frame.businessForeman.context]],
    phase: [[frame.phase]],
    assessed: [[frame.assessed]],
  }, 256);
  const boundaries = result.rowsOf("boundary");
  const responsibilities = result.rowsOf("responsibility");
  if (boundaries.length !== 1 || responsibilities.length !== 1 || responsibilities[0]!.length !== 4) {
    throw new Error("SCRIPT_RESPONSIBILITY_NON_UNIQUE");
  }
  return { boundary: boundaries[0]![0], responsibility: responsibilities[0]! };
}

function assertRepresentativePaths(program: ReturnType<typeof buildRuleProgram>): void {
  const base = {
    release: "release-1", entry: "main.ts", origin: "origin-1",
    businessForeman: { actor: "foreman-1", context: "business-1" }, phase: "initial", assessed: "publish",
  };
  const operator = rowsFor(program, { ...base, authored: { role: "operator", actor: "operator-1", context: "ctx-1" }, contextState: "resume" });
  if (operator.boundary !== "exit" || operator.responsibility.join("/") !== "operator/operator-1/ctx-1/resume") {
    throw new Error("SCRIPT_RESPONSIBILITY_COUNTEREXAMPLE operator-authored");
  }
  const unavailable = rowsFor(program, { ...base, authored: { role: "operator", actor: "operator-1", context: "ctx-1" }, contextState: "unavailable" });
  if (unavailable.responsibility.join("/") !== "foreman/foreman-1/business-1/escalate") {
    throw new Error("SCRIPT_RESPONSIBILITY_COUNTEREXAMPLE unavailable-context");
  }
  const foreman = rowsFor(program, { ...base, authored: { role: "foreman", actor: "foreman-1", context: "ctx-foreman" }, contextState: "unavailable" });
  if (foreman.responsibility.join("/") !== "foreman/foreman-1/business-1/foreman_inbox") {
    throw new Error("SCRIPT_RESPONSIBILITY_COUNTEREXAMPLE foreman-authored");
  }
}

/**
 * The responsibility language has a deliberately finite control domain.  The
 * compiler must prove that every supported author, context state, phase and
 * assessed action yields exactly one boundary and one accountable owner.  A
 * few hand-picked examples are insufficient because a policy can accidentally
 * omit an entire phase while still passing those examples.
 */
function assertCompleteControlDomain(program: ReturnType<typeof buildRuleProgram>): void {
  const actions = ["retry", "verify", "retry_script", "verify_repair", "publish", "unknown"];
  for (const role of roles) for (const contextState of contextStates) for (const phase of phases) for (const assessed of actions) {
    const frame: ResponsibilityFrame = {
      release: "release-domain", entry: "main.ts", origin: "origin-domain",
      authored: { role, actor: role === "foreman" ? "foreman-domain" : `${role}-author`, context: `${role}-context` },
      contextState, businessForeman: { actor: "foreman-domain", context: "business-domain" }, phase, assessed,
    };
    try {
      rowsFor(program, frame);
    } catch (error) {
      throw new Error(`SCRIPT_RESPONSIBILITY_INCOMPLETE_DOMAIN:${role}:${contextState}:${phase}:${assessed}`, { cause: error });
    }
  }
}

export function compileScriptResponsibility(text: string) {
  const program = buildRuleProgram([{ name: "machine/responsibility.mrl", source: text }]);
  if (program.warnings.length) throw new Error("SCRIPT_RESPONSIBILITY_INCOMPLETE");
  assertRepresentativePaths(program);
  assertCompleteControlDomain(program);
  const revision = digestBytes(canonicalBytes(["mao.script-responsibility/1", text.replaceAll("\r\n", "\n")]));
  return {
    revision,
    decide(frame: ResponsibilityFrame): ResponsibilityDecision {
      validateFrame(frame);
      const { boundary, responsibility } = rowsFor(program, frame);
      return {
        boundary: boundary as ResponsibilityDecision["boundary"],
        role: String(responsibility[0]), actor: String(responsibility[1]),
        context: String(responsibility[2]), dispatch: String(responsibility[3]), revision,
      };
    },
  };
}

export const scriptResponsibility = compileScriptResponsibility(source);
