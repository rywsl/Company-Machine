import { tr } from "../translations";
import { useLocale } from "../locale";
import { useLayoutEffect, useRef, useState } from "react";

const minWidth = 25;
const maxWidth = 50;
const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minWidth, width));

export function ForemanResizeHandle({ open }: { open: boolean }) {
  const locale = useLocale();
  const [width, setWidth] = useState(maxWidth);
  const drag = useRef({ x: 0, width: maxWidth });

  // Drawers portalled to document.body must share the same panel boundary.
  useLayoutEffect(() => {
    if (!open) return;
    document.body.style.setProperty("--foreman-width", `${width}vw`);
    return () => { document.body.style.removeProperty("--foreman-width"); };
  }, [open, width]);

  if (!open) return null;
  return (
    <div
      className="foreman-resize-handle"
      role="separator"
      tabIndex={0}
      aria-label={tr(locale, "调整厂长对话宽度")}
      aria-controls="global-foreman-panel"
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      aria-valuetext={tr(locale, "窗口宽度的 {0}%", Math.round(width))}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const delta = (drag.current.x - event.clientX) * 100 / window.innerWidth;
        setWidth(clampWidth(drag.current.width + delta));
      }}
      onKeyDown={(event) => {
        const next = { ArrowLeft: width + 1, ArrowRight: width - 1, Home: minWidth, End: maxWidth }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        setWidth(clampWidth(next));
      }}
    />
  );
}
