import { officialHarness, officialHarnesses } from "./harness";
import { ensureHarnessAdapter, localHarnessStatus } from "./harness-adapters";

export const localHarnessStatusPath = "/api/web/harnesses/local-status";
export const installAdapterPath = /^\/api\/(?:async|v1)\/harnesses\/([^/]+)\/install-adapter$/;

export function localHarnesses(root: string) {
  return { harnesses: officialHarnesses().map(definition => localHarnessStatus(definition, root)) };
}

export async function installLocalHarness(
  runtime: string, root: string,
  respond: (body: unknown, status?: number) => Response,
  installed: (runtime: string) => void | Promise<void>,
) {
  const definition = officialHarness(runtime);
  if (!definition) return respond({ error: "unknown official Harness" }, 404);
  // Do not forward installer output, which may include local paths and registry credentials.
  let failed = false;
  try { await ensureHarnessAdapter(definition, root); }
  catch { failed = true; }
  const status = localHarnessStatus(definition, root);
  if (failed || status.state !== "ready") {
    return respond({ code: "ACP_ADAPTER_INSTALL_FAILED", message: status.message ?? "本机 Harness 安装失败，请检查软件源和程序配置", status }, 502);
  }
  await installed(runtime);
  return respond({ ok: true, runtime, status });
}
