import { MrlRuleError, type RuleClause } from "../rules";
import { documentKey, documentKind, type SpecDocument } from "./registry";

export type ConstitutionLimit = { name: string; value: number | string };
const budgets = new Set(["station_budget_usd", "line_budget_usd"]);

/** Reserved caps are unconditional. A conditional limit cannot be advertised as a factory-wide guarantee. */
export function constitutionLimits(rules: readonly RuleClause[]): ConstitutionLimit[] {
  const caps = new Map<string, number>();
  const limits: ConstitutionLimit[] = [];
  for (const rule of rules) {
    if (rule.relation !== "limit") continue;
    const [key, term] = rule.head;
    const name = key?.kind === "expression" && key.ast.kind === "literal" ? key.ast.value : undefined;
    if (typeof name !== "string") {
      throw new MrlRuleError("E-CONSTITUTION", "宪法 limit 名称必须是字符串字面量", rule.location);
    }
    const value = !rule.body.length && rule.head.length === 2 && term?.kind === "expression" && term.ast.kind === "literal"
      ? term.ast.value : undefined;
    if (budgets.has(name)) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
        throw new MrlRuleError("E-CONSTITUTION", name + " 必须是唯一、无条件的非负预算数值", rule.location);
      }
      if (caps.has(name)) {
        if (caps.get(name) !== value) throw new MrlRuleError("E-CONSTITUTION", name + " 上限冲突", rule.location);
        continue;
      }
      caps.set(name, value);
    }
    if (typeof value === "number" || typeof value === "string") limits.push({ name, value });
  }
  return limits;
}

/** The same obligation is checked on fresh facts and on pre-upgrade cached snapshots. */
export function budgetViolations(docs: readonly SpecDocument[], limits: readonly ConstitutionLimit[]) {
  const caps = new Map(limits.map(({ name, value }) => [name, value]));
  const failures: Array<{ subject: string; message: string }> = [];
  for (const doc of docs) {
    const kind = documentKind(doc);
    if (kind !== "Station" && kind !== "Line") continue;
    const station = kind === "Station";
    const name = station ? "station_budget_usd" : "line_budget_usd";
    const limit = caps.get(name);
    if (typeof limit !== "number") continue;
    const { spec } = doc.data as { spec?: { limits?: { budget_usd?: number }; budget?: { cap_usd?: number } } };
    const amount = station ? spec?.limits?.budget_usd : spec?.budget?.cap_usd;
    if (amount !== undefined && (typeof amount !== "number" || !Number.isFinite(amount) || amount > limit)) {
      failures.push({ subject: documentKey(doc) + (station ? "/limits" : "/budget"),
        message: name + " 声明预算 " + amount + " USD 超过宪法上限 " + limit + " USD" });
    }
  }
  return failures;
}
