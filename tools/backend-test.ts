import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { listFiles } from "../backend/mrl/factory/paths";
import { discoverExternalAcceptanceFiles, misplacedExternalAcceptanceMarkers, unmarkedExternalCommandTests } from "./external-acceptance-paths";
import { withoutExternalTestEnvironment } from "./test-environment";

const root = fileURLToPath(new URL("..", import.meta.url));
const external = new Set(discoverExternalAcceptanceFiles(root));
const misplaced = misplacedExternalAcceptanceMarkers(root);
if (misplaced.length) {
  console.error(`外部验收标记位于非验收目录: ${misplaced.join(", ")}`);
  process.exit(1);
}
const unmarked = unmarkedExternalCommandTests(root);
if (unmarked.length) {
  console.error(`默认后端测试包含未标记的外部命令: ${unmarked.join(", ")}`);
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

const env = withoutExternalTestEnvironment(process.env);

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
