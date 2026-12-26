import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { listFiles } from "../backend/mrl/factory/paths";
import { discoverExternalAcceptanceFiles, misplacedExternalAcceptanceMarkers } from "./external-acceptance-paths";

const root = fileURLToPath(new URL("..", import.meta.url));
const external = new Set(discoverExternalAcceptanceFiles(root));
const misplaced = misplacedExternalAcceptanceMarkers(root);
if (misplaced.length) {
  console.error(`外部验收标记位于非验收目录: ${misplaced.join(", ")}`);
  process.exit(1);
}
const files = listFiles(join(root, "backend/tests"))
  .filter((file) => file.endsWith(".test.ts"))
  .filter((file) => !external.has(file))
  .map((file) => "./" + relative(root, file).replaceAll("\\", "/"))
  .sort();
if (!files.length) {
  console.error("未发现默认后端测试文件");
  process.exit(1);
}

const env = { ...process.env };
for (const key of [
  "LEAN_EXE", "MAO_ACCEPTANCE_CHROME", "MAO_TEST_CHROME", "MAO_TEST_CHROME_EXECUTABLE",
  "MAO_CROSSDESK_TEST_HOST", "MAO_CROSSDESK_TEST_WINDOW", "MAO_CROSSDESK_TEST_CHECKBOX",
  "MAO_CROSSDESK_PREFLIGHT_HOST", "MAO_CROSSDESK_CANDIDATE_MANIFEST", "MAO_MCU_TEST_MODULE",
  "MAO_MCU_TEST_LIBRARY", "MAO_MCU_TEST_ORT", "MAO_TEST_MACHINE_POSTGRES_DSN",
  "MAO_TEST_MACHINE_POSTGRES_PODMAN", "MAO_TEST_POSTGRES_NATIVE_DSN", "MAO_TEST_POSTGRES_NATIVE_CONTAINER",
  "MAO_TEST_AUTHORED_MACHINE_PODMAN", "MAO_PODMAN_EXECUTABLE", "MAO_TEST_DOCKERHUB_MIRROR",
]) delete env[key];

const result = Bun.spawnSync([
  process.execPath,
  "test",
  "--preload",
  join(root, "tools/test-windows.ts"),
  "--timeout=15000",
  ...files,
], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env,
  ...(process.platform === "win32" ? { windowsHide: true } : {}),
});
if (result.exitCode !== 0) process.exit(result.exitCode);
console.error(`✔ 默认后端单元测试已完成（${files.length} 个文件），未运行外部软件验收`);
