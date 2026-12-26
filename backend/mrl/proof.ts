import type { RuleProgram } from "./rules";
import type { MrlValue } from "./evaluator";

type Row = MrlValue[];

export type ClosedLoopProofOptions = {
  responsibilityRelation?: string;
  decisionRelation?: string;
  responsibilityKeyColumns?: number[];
  decisionActionColumn?: number;
  decisionStageColumn?: number;
  decisionDeadlineColumn?: number;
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
  const keyColumns = options.responsibilityKeyColumns ?? [0, 1, 2];
  const actionColumn = options.decisionActionColumn ?? 0;
  const stageColumn = options.decisionStageColumn ?? 1;
  const deadlineColumn = options.decisionDeadlineColumn ?? 2;
  const obligations: ProofObligation[] = [];
  const rows: Record<string, Row[]> = {};
  const add = (code: string, status: ProofObligation["status"], message: string, relation?: string) => {
    obligations.push({ code, status, message, ...(relation ? { relation } : {}) });
  };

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
      const key = keyOf(row, keyColumns);
      if (seen.has(key)) add("MRL-PROOF-OWNER-AMBIGUOUS", "failed", `multiple owners were derived for ${key}`, responsibilityRelation);
      seen.add(key);
      if (!text(row[0]) || !text(row[1]) || !text(row[2])) {
        add("MRL-PROOF-OWNER-INVALID", "failed", "each responsibility row needs role, actor and context", responsibilityRelation);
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
    for (const row of decisions) {
      const action = row[actionColumn];
      const stage = row[stageColumn];
      const deadline = row[deadlineColumn];
      if (!text(action) || !text(stage)) add("MRL-PROOF-DECISION-INVALID", "failed", "each decision needs an action and next stage", decisionRelation);
      if (typeof deadline !== "number" || !Number.isSafeInteger(deadline) || deadline <= 0) {
        add("MRL-PROOF-TERMINATION", "failed", "each decision needs a positive finite wake deadline", decisionRelation);
      }
    }
    if (decisions.length && !obligations.some(item => item.status === "failed" && item.relation === decisionRelation)) {
      add("MRL-PROOF-DECISION-COVERAGE", "proved", `${decisions.length} decision row(s) have finite next steps`, decisionRelation);
    }
  }
  return { ok: obligations.every(item => item.status === "proved"), obligations, rows };
}
