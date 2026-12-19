import { tr } from "./translations";
import { documentLocale } from "./locale";
export const operatorHarnessMismatch = "operator-harness-mismatch";

export function describeOperatorHarnessMismatch(requiredRuntime?: unknown, configuredRuntimes?: unknown, locale = documentLocale()): string {
  const runtimes = Array.isArray(configuredRuntimes)
    ? configuredRuntimes.filter((runtime): runtime is string => typeof runtime === "string")
    : [];
  if (typeof requiredRuntime === "string" && runtimes.length > 0) {
    return tr(locale, "此 Operator 需要 {0}，已配置的 Operator Harness 为 {1}。", requiredRuntime, runtimes.join("、"));
  }
  return tr(locale, "已配置的 Operator Harness 与单元绑定不匹配。");
}
