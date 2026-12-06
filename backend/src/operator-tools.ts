import { FactoryError } from "./legacy/errors";
import type { Clock } from "./legacy/foundation";
import { operatorPrintAvailable, printOperatorHtml, type OperatorPrintReceipt } from "./operator-print";
import { mountedProjectTools, type PreparedProjectSources } from "./project-source-mounts";

export const operatorOutputDirectoryEnv = "MAO_OPERATOR_OUTPUT_DIR";
export const operatorToolsContract = "Use Bun and the existing project tools first. Read contract/tools.md under MAO_PLATFORM_CONTRACT_ROOT to discover basic tools for this attempt. Use a Machine only for a separate business capability.";

interface ToolOptions {
  clock: Clock;
  container: boolean;
  managedImage?: boolean;
  chromeRoot?: string;
  chromeExecutable?: string;
  outputDirectory: () => string | undefined;
  projectSources?: () => PreparedProjectSources | undefined;
  verify: () => void | Promise<void>;
  printed?: (receipt: Omit<OperatorPrintReceipt, "checks">) => unknown;
}

export function createOperatorTools(options: ToolOptions) {
  const printReceipts = new Map<string, OperatorPrintReceipt>();
  const lifetime = new AbortController();
  let printing = false;
  const runtime = options.container
    ? { name: "bun", command: "bun", availability: options.managedImage ? "bundled" : "probe", probe: "bun --version" }
    : { name: "bun", command: process.execPath, version: Bun.version, availability: "available" };
  return {
    printReceipts: printReceipts as ReadonlyMap<string, OperatorPrintReceipt>,
    close: () => lifetime.abort(),
    async handle(op: string, args: Record<string, unknown>) {
      await options.verify();
      lifetime.signal.throwIfAborted();
      const directory = options.outputDirectory();
      if (op === "tool.list") {
        const [print, projects] = await Promise.all([
          directory && operatorPrintAvailable(options), mountedProjectTools(options.projectSources?.(), options.container),
        ]);
        return { runtime, outputDirectoryEnv: directory ? operatorOutputDirectoryEnv : undefined,
          projects,
          items: print ? [{ id: "tool.html.print", version: 1, input: ["html", "pdf", "requiredText"] }] : [],
          ...(directory && !print ? { unavailable: [{ id: "tool.html.print", reason: "BROWSER_CHROME_MISSING" }] } : {}) };
      }
      if (!directory) throw new FactoryError("OPERATOR_TOOL_UNAVAILABLE", "本次尝试没有产物暂存目录");
      if (printing) throw new FactoryError("OPERATOR_TOOL_BUSY", "本次尝试已有 PDF 渲染在执行");
      printing = true;
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(45_000)]);
        const previous = typeof args.pdf === "string" ? printReceipts.get(args.pdf) : undefined;
        const { receipt, size } = await printOperatorHtml(directory, args, options, options.verify, signal, previous);
        await options.verify();
        signal.throwIfAborted();
        printReceipts.set(receipt.pdf, receipt);
        const { html, pdf, htmlDigest, pdfDigest } = receipt;
        if (receipt !== previous) await options.printed?.({ html, pdf, htmlDigest, pdfDigest });
        return { file: { staged: pdf, path: pdf }, size, verifiedTextCount: receipt.checks.length, htmlDigest, pdfDigest };
      } catch (error) {
        if (error instanceof FactoryError) throw error;
        throw new FactoryError("OPERATOR_PRINT_FAILED", "无法生成 PDF，请检查本次尝试的暂存文件与 Chrome 环境");
      } finally {
        printing = false;
      }
    },
  };
}

export type OperatorTools = ReturnType<typeof createOperatorTools>;
