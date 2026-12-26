import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * These files contain checks against real host integrations. This command runs
 * the marked files as a separate suite with explicitly supplied integrations,
 * without downloading or installing anything.
 */
const externalFiles = [
  "backend/tests/authored-machine.test.ts",
  "backend/tests/browser-authorization.test.ts",
  "backend/tests/browser-continuous-perception.test.ts",
  "backend/tests/browser-login-observer.test.ts",
  "backend/tests/browser-machine.test.ts",
  "backend/tests/crossdesk-local.test.ts",
  "backend/tests/host-browser.test.ts",
  "backend/tests/inside-capabilities.test.ts",
  "backend/tests/machine-postgres.test.ts",
  "backend/tests/managed-browser.test.ts",
  "backend/tests/postgres-native-credentials.test.ts",
  "backend/tests/web-runtime-settings.test.ts",
].map((file) => join(root, file));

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
console.error("✔ 外部软件验收已完成。未配置的主机集成按条件跳过，默认不会下载或安装软件");
