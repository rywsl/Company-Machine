import type { OfficialHarnessName } from "../../src/harness";

// Keep the expected set independent of the runtime registry. A newly registered
// adapter needs reviewed cases before the coverage check accepts it.
export const runtimes: OfficialHarnessName[] = [
  "codex", "claude-code", "deepseek-harness", "kimi-code", "qwen-code", "pi", "zcode", "antigravity-cli",
];
export const roles = ["foreman", "operator"] as const;
export const scenarios = {
  common: ["initialize", "credentials", "model", "thinking", "stream", "tools", "resume", "cancel", "disconnect", "terminal"],
  foreman: ["conversation", "plan", "approval", "research", "system", "workstation", "configure", "production", "operator-request", "recovery"],
  operator: ["task", "materials", "machines", "call", "submit", "delivery", "permission", "resources", "recovery", "retry"],
};
export type Scope = keyof typeof scenarios;
export type Cell = { role: typeof roles[number]; scope: Scope; scenario: string };

export const cells: Cell[] = roles.flatMap(role => (["common", role] as const).flatMap(scope =>
  scenarios[scope].map(scenario => ({ role, scope, scenario }))));
export const cellName = (runtime: string, { role, scope, scenario }: Cell) =>
  ["ACP", runtime, role, scope, scenario].join("/");
export const expected = runtimes.flatMap(runtime => cells.map(cell => cellName(runtime, cell)));
