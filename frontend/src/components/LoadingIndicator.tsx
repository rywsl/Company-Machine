import { tr } from "../translations";
import { useLocale } from "../locale";
import type { ReactElement } from "react";

export function LoadingIndicator({ label: provided }: { label?: string }): ReactElement {
  const locale = useLocale();
  return <div className="loading-indicator" role="status"><span className="loading-spinner" aria-hidden="true" /><span>{provided ?? tr(locale, "正在加载…")}</span></div>;
}
