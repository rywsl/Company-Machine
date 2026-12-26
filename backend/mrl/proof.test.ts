import { expect, test } from "bun:test";
import { buildRuleProgram, proveClosedLoop } from "./index";

const source = `module policy.
@input rel state(name: string, mode: string).
rel responsibility(role: string, actor: string, context: string, dispatch: string).
rel candidate(action: string, stage: string, seconds: int).
responsibility("operator", "op-1", "ctx-1", "script") :- state("job-1", "open").
candidate("verify", "checking", 30) :- state("job-1", "open").`;

test("MRL closed-loop proof establishes an owner and a finite next step", () => {
  const result = proveClosedLoop(buildRuleProgram([{ name: "policy", source }]), { state: [["job-1", "open"]] });
  expect(result.ok).toBe(true);
  expect(result.obligations.map(item => item.code)).toEqual(["MRL-PROOF-OWNER-COVERAGE", "MRL-PROOF-DECISION-COVERAGE"]);
});

test("MRL closed-loop proof rejects missing responsibility and non-positive deadlines", () => {
  const broken = `module broken.
@input rel state(name: string).
rel responsibility(role: string, actor: string, context: string, dispatch: string).
rel candidate(action: string, stage: string, seconds: int).
candidate("wait", "waiting", 0) :- state("job-1").`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "broken", source: broken }]), { state: [["job-1"]] });
  expect(result.ok).toBe(false);
  const codes = result.obligations.map(item => item.code);
  expect(codes.includes("MRL-PROOF-OWNER-MISSING")).toBe(true);
  expect(codes.includes("MRL-PROOF-TERMINATION")).toBe(true);
});

test("MRL closed-loop proof rejects ambiguous decisions and unreachable outputs", () => {
  const broken = `module broken.
    @input rel state(name: string).
    rel responsibility(role: string, actor: string, context: string, dispatch: string).
    rel candidate(action: string, stage: string, seconds: int).
    responsibility("operator", "op-1", "ctx-1", "script") :- state("job-1").
    candidate("verify", "checking", 30) :- state("job-1").
    candidate("wait", "checking", 30) :- state("job-1").`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "broken", source: broken }]), { state: [["job-1"]] });
  expect(result.ok).toBe(false);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-DECISION-AMBIGUOUS")).toBe(true);
});

test("MRL closed-loop proof allows zero deadlines only for declared terminal actions", () => {
  const source = `module terminal.
    @input rel state(name: string).
    rel responsibility(role: string, actor: string, context: string, dispatch: string).
    rel candidate(action: string, stage: string, seconds: int).
    responsibility("operator", "op-1", "ctx-1", "script") :- state("job-1").
    candidate("admit", "ready", 0) :- state("job-1").`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "terminal", source }]), { state: [["job-1"]] }, { terminalActions: ["admit"] });
  expect(result.ok).toBe(true);
});

test("MRL closed-loop proof requires an explicit responsibility dispatch", () => {
  const source = `module missing_dispatch.
    @input rel state(name: string).
    rel responsibility(role: string, actor: string, context: string, dispatch: string).
    rel candidate(action: string, stage: string, seconds: int).
    responsibility("operator", "op-1", "ctx-1", "") :- state("job-1").
    candidate("verify", "checking", 30) :- state("job-1").`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "missing_dispatch", source }]), { state: [["job-1"]] });
  expect(result.ok).toBe(false);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-OWNER-INVALID")).toBe(true);
});

test("MRL closed-loop proof rejects invalid or out-of-range identity columns", () => {
  const valid = buildRuleProgram([{ name: "policy", source }]);
  expect(proveClosedLoop(valid, { state: [["job-1", "open"]] }, { responsibilityKeyColumns: [], decisionKeyColumns: [99] }).ok).toBe(false);
  const shortRows = proveClosedLoop(valid, { state: [["job-1", "open"]] }, { responsibilityKeyColumns: [99] });
  expect(shortRows.obligations.some(item => item.code === "MRL-PROOF-KEY-INVALID")).toBe(true);
});

test("MRL closed-loop proof can require exact semantic case-key coverage", () => {
  const mapped = `module mapped.
    @input rel state(name: string).
    rel responsibility(role: string, actor: string, case_id: string, dispatch: string).
    rel candidate(action: string, case_id: string, seconds: int).
    responsibility("operator", "op-1", N, "script") :- state(N).
    candidate("verify", N, 30) :- state(N).`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "mapped", source: mapped }]), { state: [["job-1"]] }, {
    responsibilityCoverageKeyColumns: [2],
    decisionCoverageKeyColumns: [1],
    requireCoverageKeys: true,
  });
  expect(result.ok).toBe(true);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-COVERAGE-KEYS")).toBe(true);
});

test("MRL closed-loop proof rejects equal row counts with different semantic case keys", () => {
  const mismatched = `module mismatched.
    @input rel responsibility_fact(case_id: string).
    @input rel decision_fact(case_id: string).
    rel responsibility(role: string, actor: string, case_id: string, dispatch: string).
    rel candidate(action: string, case_id: string, seconds: int).
    responsibility("operator", "op-1", N, "script") :- responsibility_fact(N).
    candidate("verify", N, 30) :- decision_fact(N).`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "mismatched", source: mismatched }]), {
    responsibility_fact: [["job-1"]],
    decision_fact: [["job-2"]],
  }, {
    responsibilityCoverageKeyColumns: [2],
    decisionCoverageKeyColumns: [1],
    requireCoverageKeys: true,
  });
  expect(result.ok).toBe(false);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-COVERAGE-KEY-MISMATCH")).toBe(true);
});

test("MRL closed-loop proof rejects a partial semantic case-key configuration", () => {
  const result = proveClosedLoop(buildRuleProgram([{ name: "policy", source }]), { state: [["job-1", "open"]] }, {
    responsibilityCoverageKeyColumns: [2],
    requireCoverageKeys: true,
  });
  expect(result.ok).toBe(false);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-COVERAGE-KEY-INVALID")).toBe(true);
});

test("MRL closed-loop proof rejects duplicate explicit case keys", () => {
  const duplicate = `module duplicate_cases.
    @input rel state(name: string).
    rel responsibility(role: string, actor: string, case_id: string, dispatch: string).
    rel candidate(action: string, case_id: string, seconds: int).
    responsibility("operator", "op-1", N, "script") :- state(N).
    responsibility("operator", "op-2", N, "script") :- state(N).
    candidate("verify", N, 30) :- state(N).`;
  const result = proveClosedLoop(buildRuleProgram([{ name: "duplicate_cases", source: duplicate }]), { state: [["job-1"]] }, {
    responsibilityCoverageKeyColumns: [2],
    decisionCoverageKeyColumns: [1],
    requireCoverageKeys: true,
  });
  expect(result.ok).toBe(false);
  expect(result.obligations.some(item => item.code === "MRL-PROOF-COVERAGE-KEY-DUPLICATE")).toBe(true);
});
