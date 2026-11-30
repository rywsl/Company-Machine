import { useEffect, useRef, type ReactElement } from "react";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "../../node_modules/monaco-editor/min/vs/editor/editor.main.css";

export function ReadonlyMonacoEditor({ value, ariaLabel = "JavaScript 脚本" }: { value: string; ariaLabel?: string }): ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | undefined>(undefined);

  useEffect(() => {
    if (!container.current) return;
    const model = monaco.editor.createModel(value, "javascript");
    editor.current = monaco.editor.create(container.current, {
      model,
      ariaLabel,
      theme: "vs-dark",
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      lineNumbers: "on",
      folding: true,
      wordWrap: "on",
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      contextmenu: false,
      padding: { top: 12, bottom: 12 },
      fontSize: 12,
    });
    return () => {
      editor.current?.dispose();
      editor.current = undefined;
      model.dispose();
    };
  }, [ariaLabel, value]);

  return <div ref={container} className="readonly-monaco-editor" aria-label={ariaLabel} />;
}
