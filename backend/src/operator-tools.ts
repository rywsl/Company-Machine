import { FactoryError } from "./legacy/errors";
import type { Clock } from "./legacy/foundation";
import { printOperatorHtml, type OperatorPrintReceipt } from "./operator-print";
import { mountedProjectTools, type PreparedProjectSources } from "./project-source-mounts";

export const operatorOutputDirectoryEnv = "MAO_OPERATOR_OUTPUT_DIR";
export const operatorToolsContract = "Use Bun and the existing project tools first. Read contract/tools.md under MAO_PLATFORM_CONTRACT_ROOT to discover basic tools and the Machine catalog for this attempt. Use Machine tools for business operations and let the Machine own output generation, validation and collection. Do not emit mao.record or write business output files from the Operator.";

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
        const projects = await mountedProjectTools(options.projectSources?.(), options.container);
        return { runtime,
          projects,
          items: [],
          unavailable: [{ id: "tool.html.print", reason: "MACHINE_ONLY_OUTPUT" }] };
      }
      if (op === "tool.html.print") throw new FactoryError("OPERATOR_TOOL_FORBIDDEN", "业务产物必须由 Machine 生成");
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
