import type { ReactElement } from "react";

export function LoadingIndicator({ label = "正在加载…" }: { label?: string }): ReactElement {
  return <div className="loading-indicator" role="status"><span className="loading-spinner" aria-hidden="true" /><span>{label}</span></div>;
}
