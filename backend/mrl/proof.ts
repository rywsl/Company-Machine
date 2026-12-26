import type { RuleProgram } from "./rules";
import type { MrlValue } from "./evaluator";

type Row = MrlValue[];

export type ClosedLoopProofOptions = {
  responsibilityRelation?: string;
  decisionRelation?: string;
  responsibilityKeyColumns?: number[];
  decisionKeyColumns?: number[];
  decisionActionColumn?: number;
  decisionStageColumn?: number;
  decisionDeadlineColumn?: number;
  terminalActions?: string[];
  allowUnbalanced?: boolean;
  rejectWarnings?: boolean;
  budget?: number;
};

export type ProofObligation = {
  code: string;
  status: "proved" | "failed";
  message: string;
  relation?: string;
};

export type ClosedLoopProof = {
  ok: boolean;
  obligations: ProofObligation[];
  rows: Record<string, Row[]>;
};

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const keyOf = (row: Row, columns: number[]) => JSON.stringify(columns.map(index => row[index]));
const validColumns = (columns: number[]) => Array.isArray(columns) && columns.length > 0
  && columns.every(index => Number.isSafeInteger(index) && index >= 0);

/**
 * Run the small, executable proof kernel used for responsibility policies.
 * RuleProgram already proves parsing, typing, ownership and stratification.
 * This layer adds the business closure obligations that cannot be expressed by
 * a relation declaration alone: every evaluated case needs one accountable
 * owner, one next decision, and a finite positive wake deadline.
 */
export function proveClosedLoop(program: RuleProgram, facts: Record<string, Row[]> = {}, options: ClosedLoopProofOptions = {}): ClosedLoopProof {
  const responsibilityRelation = options.responsibilityRelation ?? "responsibility";
  const decisionRelation = options.decisionRelation ?? "candidate";
  const keyColumns = options.responsibilityKeyColumns ?? [2];
  const decisionKeyColumns = options.decisionKeyColumns ?? [1];
  const actionColumn = options.decisionActionColumn ?? 0;
  const stageColumn = options.decisionStageColumn ?? 1;
  const deadlineColumn = options.decisionDeadlineColumn ?? 2;
  const obligations: ProofObligation[] = [];
  const rows: Record<string, Row[]> = {};
  const add = (code: string, status: ProofObligation["status"], message: string, relation?: string) => {
    obligations.push({ code, status, message, ...(relation ? { relation } : {}) });
  };

  // A closure proof must identify the rows it is proving with real columns.
  // Previously an out-of-range or empty key silently collapsed every row to
  // the same JSON key, allowing an ambiguous policy to appear unique.
  if (!validColumns(keyColumns)) add("MRL-PROOF-KEY-INVALID", "failed", "responsibility key columns must be non-empty non-negative integers", responsibilityRelation);
  if (!validColumns(decisionKeyColumns)) add("MRL-PROOF-KEY-INVALID", "failed", "decision key columns must be non-empty non-negative integers", decisionRelation);
  for (const [name, index] of [[decisionRelation, actionColumn], [decisionRelation, stageColumn], [decisionRelation, deadlineColumn]] as const) {
    if (!Number.isSafeInteger(index) || index < 0) add("MRL-PROOF-KEY-INVALID", "failed", `${name} decision columns must be non-negative integers`, name);
  }

  if (options.rejectWarnings !== false && program.warnings.length) {
    add("MRL-PROOF-WARNINGS", "failed", `${program.warnings.length} static warning(s) remain before proof`, "program");
  }

  const outputRelations = [responsibilityRelation, decisionRelation];
  for (const name of outputRelations) {
    const declaration = program.relations.get(name);
    const definitions = program.rules.filter(rule => rule.relation === name);
    if (declaration && (declaration.input || declaration.open)) {
      add("MRL-PROOF-OUTPUT-MUTABLE", "failed", `proof output relation ${name} must be closed and derived`, name);
    }
    if (declaration && !definitions.length) {
      add("MRL-PROOF-UNREACHABLE", "failed", `proof output relation ${name} has no defining rule`, name);
    }
  }

  let model;
  try {
    model = program.evaluate(facts, options.budget ?? 100_000);
  } catch (error) {
    add("MRL-PROOF-EVALUATION", "failed", error instanceof Error ? error.message : String(error));
    return { ok: false, obligations, rows };
  }
  for (const name of [responsibilityRelation, decisionRelation]) {
    if (!program.relations.has(name)) {
      add("MRL-PROOF-RELATION-MISSING", "failed", `required relation ${name} is not declared`, name);
      continue;
    }
    rows[name] = model.rowsOf(name);
  }

  const responsibilities = rows[responsibilityRelation] ?? [];
  if (!responsibilities.length && program.relations.has(responsibilityRelation)) {
    add("MRL-PROOF-OWNER-MISSING", "failed", "no accountable owner was derived", responsibilityRelation);
  } else {
    const seen = new Set<string>();
    for (const row of responsibilities) {
    if (keyColumns.some(index => index >= row.length)) {
        add("MRL-PROOF-KEY-INVALID", "failed", "responsibility key column is outside the derived row", responsibilityRelation);
        continue;
      }
      const key = keyOf(row, keyColumns);
      if (seen.has(key)) add("MRL-PROOF-OWNER-AMBIGUOUS", "failed", `multiple owners were derived for ${key}`, responsibilityRelation);
      seen.add(key);
      if (!text(row[0]) || !text(row[1]) || !text(row[2]) || !text(row[3])) {
        add("MRL-PROOF-OWNER-INVALID", "failed", "each responsibility row needs role, actor, context and dispatch", responsibilityRelation);
      }
    }
    if (responsibilities.length && !obligations.some(item => item.status === "failed" && item.relation === responsibilityRelation)) {
      add("MRL-PROOF-OWNER-COVERAGE", "proved", `${responsibilities.length} responsibility row(s) have a unique accountable owner`, responsibilityRelation);
    }
  }

  const decisions = rows[decisionRelation] ?? [];
  if (!decisions.length && program.relations.has(decisionRelation)) {
    add("MRL-PROOF-DECISION-MISSING", "failed", "no next decision was derived", decisionRelation);
  } else {
    const seenDecisions = new Set<string>();
    for (const row of decisions) {
      if (decisionKeyColumns.some(index => index >= row.length) || [actionColumn, stageColumn, deadlineColumn].some(index => index >= row.length)) {
        add("MRL-PROOF-KEY-INVALID", "failed", "decision key or action column is outside the derived row", decisionRelation);
        continue;
      }
      const key = keyOf(row, decisionKeyColumns);
      if (seenDecisions.has(key)) add("MRL-PROOF-DECISION-AMBIGUOUS", "failed", `multiple decisions were derived for ${key}`, decisionRelation);
      seenDecisions.add(key);
      const action = row[actionColumn];
      const stage = row[stageColumn];
      const deadline = row[deadlineColumn];
      if (!text(action) || !text(stage)) add("MRL-PROOF-DECISION-INVALID", "failed", "each decision needs an action and next stage", decisionRelation);
      const zeroAllowed = typeof action === "string" && (options.terminalActions ?? []).includes(action);
      if (typeof deadline !== "number" || !Number.isSafeInteger(deadline) || deadline < 0 || deadline === 0 && !zeroAllowed) {
        add("MRL-PROOF-TERMINATION", "failed", "each decision needs a finite non-negative wake deadline, with zero reserved for terminal actions", decisionRelation);
      }
    }
    if (!options.allowUnbalanced && responsibilities.length !== decisions.length) {
      add("MRL-PROOF-COVERAGE", "failed", `responsibility rows (${responsibilities.length}) and decision rows (${decisions.length}) are not balanced`);
    }
    if (decisions.length && !obligations.some(item => item.status === "failed" && item.relation === decisionRelation)) {
      add("MRL-PROOF-DECISION-COVERAGE", "proved", `${decisions.length} decision row(s) have finite next steps`, decisionRelation);
    }
  }
  return { ok: obligations.every(item => item.status === "proved"), obligations, rows };
}
