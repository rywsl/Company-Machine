import { tr } from "./translations";
import { t } from "./i18n";
import { documentLocale } from "./locale";
import { useEffect, useState } from "react";
import { api } from "./api";

type Target = { runtime?: string; model?: string; base_url?: string; execution_mode?: string; image?: string | null };

export function thinkingLabel(value?: string | null, locale = documentLocale()) {
  return value === "on" ? t(locale, "enabled") : value === "off" || value === "none" ? t(locale, "disabled") : value || tr(locale, "模型默认");
}

export function useThinkingOptions(target?: Target | null) {
  const query = new URLSearchParams({
    runtime: target?.runtime ?? "", model: target?.model?.trim() ?? "", base_url: target?.base_url ?? "",
    execution_mode: target?.execution_mode ?? "", image: target?.execution_mode === "trusted_container" ? target.image ?? "" : "",
  }).toString();
  const [result, setResult] = useState<{ query: string; options: string[] }>();
  useEffect(() => {
    const controller = new AbortController();
    api<{ options: string[] }>(`/api/web/harnesses/thinking?${query}`, { signal: controller.signal })
      .then(({ options }) => { if (!controller.signal.aborted) setResult({ query, options }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ query, options: [] }); });
    return () => controller.abort();
  }, [query]);
  return result?.query === query ? result.options : undefined;
}
