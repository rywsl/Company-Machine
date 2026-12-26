import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverExternalAcceptanceFiles, externalAcceptanceRelativeFiles, misplacedExternalAcceptanceMarkers } from "./external-acceptance-paths";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * These files contain checks against real host integrations. The source marker
 * is the registry. This command runs marked files as a separate suite with
 * explicitly supplied integrations, without downloading or installing anything.
 */
const misplaced = misplacedExternalAcceptanceMarkers(root);
if (misplaced.length) {
  console.error(`外部验收标记必须位于验收目录: ${misplaced.join(", ")}`);
  process.exit(1);
}
const externalFiles = discoverExternalAcceptanceFiles(root);
const relativeFiles = externalAcceptanceRelativeFiles(root);
if (!externalFiles.length) {
  console.error("未发现带 @external-acceptance-file 标记的外部验收文件");
  process.exit(1);
}

const missing = externalFiles.filter((file) => !existsSync(file));
if (missing.length) {
  console.error(`外部验收文件不存在: ${missing.join(", ")}`);
  process.exit(1);
}

const env = { ...process.env };
try {
  const { resolveChrome } = await import("../backend/src/chrome-install");
  const chrome = await resolveChrome({ chromeExecutable: env.MAO_TEST_CHROME });
  env.MAO_ACCEPTANCE_CHROME = chrome.executable;
} catch {
  // External acceptance remains conditional. A missing browser is reported by
  // the test registration itself and never triggers a download.
}

const result = Bun.spawnSync([
  process.execPath,
  "test",
  "--preload",
  join(root, "tools/test-windows.ts"),
  "--timeout=15000",
  ...externalFiles,
], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env,
  ...(process.platform === "win32" ? { windowsHide: true } : {}),
});

if (result.exitCode !== 0) process.exit(result.exitCode);
console.error(`✔ 外部软件验收已完成（${relativeFiles.length} 个文件）。未配置的主机集成按条件跳过，默认不会下载或安装软件`);
