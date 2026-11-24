import { FactoryError } from "./errors";

export type ChangeSignoffMode = "auto" | "review" | "human";

export function changeSignoffPolicy(config: Record<string, unknown>): (tier: string) => ChangeSignoffMode {
  const invalid = (field: string): never => {
    throw new FactoryError("AUTONOMY_CONFIG_INVALID", "自治签核配置无效", { field });
  };
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === "object" && !Array.isArray(value));
  const autonomy: unknown = config.autonomy === undefined ? {} : config.autonomy;
  if (!isRecord(autonomy)) return invalid("autonomy");
  for (const field of Object.keys(autonomy)) if (field !== "mode" && field !== "changesets") invalid(field);
  const { mode = "standard", changesets = {} } = autonomy;
  if (mode !== "standard" && mode !== "bypass") invalid("mode");
  if (!isRecord(changesets)) return invalid("changesets");
  const routes = new Map<string, ChangeSignoffMode>();
  for (const [tier, route] of Object.entries(changesets)) {
    if (!/^T[0-3]$/.test(tier) || (route !== "auto" && route !== "review" && route !== "human")) return invalid(`changesets.${tier}`);
    routes.set(tier, route);
  }
  return (tier) => {
    if (!/^T[0-3]$/.test(tier)) return invalid("tier");
    return mode === "bypass" ? "auto" : (routes.get(tier) ?? "review");
  };
}
