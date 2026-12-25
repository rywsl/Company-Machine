import { cliText } from "../backend/src/cli-messages";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], { cwd: root, stdout: "inherit", stderr: "inherit",
    ...(process.platform==="win32" && {windowsHide:true}) });
  const result = await child.exited;
  if (result !== 0) throw new Error(cliText("startup", args[0], result));
}

export async function prepareFactory() {
  if (existsSync(join(root, "frontend/dist/index.html"))) return;
  await run(["install", "--frozen-lockfile", "--ignore-scripts", "--filter", "@mao/web"]);
  await run(["--bun", "run", "--cwd", "frontend", "build"]);
}

if (import.meta.main) {
  await prepareFactory();
  const { controlPlaneMode, startServer, startAsyncServer } = await import("../backend/src/index");
  const app = controlPlaneMode() === "async" ? await startAsyncServer() : startServer();
  console.log(`MAO ${app.server.url}`);
}
