import { cliText } from "../backend/src/cli-messages";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], { cwd: root, stdout: "inherit", stderr: "inherit" });
  const result = await child.exited;
  if (result !== 0) throw new Error(cliText("startup", args[0], result));
}

async function browserDriverReady() {
  try {
    const version = JSON.parse(readFileSync(join(root, "node_modules/rebrowser-puppeteer-core/package.json"), "utf8")).version;
    const required = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["rebrowser-puppeteer-core"];
    if (version !== required) return false;
    // A long-lived Bun resolver can cache the package as missing before the
    // first install. Verify the import in a fresh resolver without auto-install.
    const probe = Bun.spawn([process.execPath, "--no-install", "-e", 'await import("rebrowser-puppeteer-core")'],
      { cwd: root, stdout: "ignore", stderr: "ignore" });
    return await probe.exited === 0;
  } catch { return false; }
}

export async function prepareFactory() {
  const built = existsSync(join(root, "frontend/dist/index.html"));
  if (!built || !await browserDriverReady()) {
    // Release archives include the Web App. Keep development packages out of
    // the first-run download and use the same lock file on all platforms.
    await run(["install", "--frozen-lockfile", "--ignore-scripts",
      ...(built ? ["--production", "--filter", "machine-agent-org-ui"] : [])]);
    if (!await browserDriverReady()) throw new Error(cliText("driver"));
  }
  if (!built) await run(["--bun", "run", "--cwd", "frontend", "build"]);
}

if (import.meta.main) {
  await prepareFactory();
  const { controlPlaneMode, startServer, startAsyncServer } = await import("../backend/src/index");
  const app = controlPlaneMode() === "async" ? await startAsyncServer() : startServer();
  console.log(`MAO ${app.server.url}`);
}
