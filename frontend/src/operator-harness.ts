export const operatorHarnessMismatch = "operator-harness-mismatch";

export function describeOperatorHarnessMismatch(requiredRuntime?: unknown, configuredRuntimes?: unknown): string {
  const runtimes = Array.isArray(configuredRuntimes)
    ? configuredRuntimes.filter((runtime): runtime is string => typeof runtime === "string")
    : [];
  if (typeof requiredRuntime === "string" && runtimes.length > 0) {
    return `此 Operator 需要 ${requiredRuntime}，已配置的 Operator Harness 为 ${runtimes.join("、")}。`;
  }
  return "已配置的 Operator Harness 与单元绑定不匹配。";
}
