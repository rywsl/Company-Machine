import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cliText } from "./cli-messages";
import { FactoryError } from "./legacy/errors";

const pending = new Map<string, Promise<void>>();

async function prepareDriver(root: string) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const required = manifest.dependencies["rebrowser-puppeteer-core"];
  const installed = join(root, "node_modules/rebrowser-puppeteer-core/package.json");
  async function ready() {
    try {
      if (JSON.parse(readFileSync(installed, "utf8")).version !== required) return false;
      // A long-lived Bun resolver may cache a missing module across installation.
      const probe = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e",
        'const driver = await import("rebrowser-puppeteer-core"); if (typeof driver.default?.launch !== "function") process.exit(1)'],
      { cwd: root, stdout: "ignore", stderr: "ignore", timeout: 15_000 });
      return await probe.exited === 0;
    } catch { return false; }
  }
  if (await ready()) return;
  // A matching manifest can survive an interrupted install with missing files.
  const install = Bun.spawn([process.execPath, "--no-env-file", "install", "--frozen-lockfile", "--ignore-scripts",
    "--production", "--filter", manifest.name, ...(existsSync(installed) ? ["--force"] : [])],
  { cwd: root, stdout: "ignore", stderr: "ignore", timeout: 180_000 });
  if (await install.exited !== 0 || !await ready()) throw new Error("browser-driver-install");
}

/** Concurrent workbench, research and print sessions share one install. A failed attempt can be retried. */
export function ensureBrowserDriver(root: string): Promise<void> {
  const active = pending.get(root);
  if (active) return active;
  const work = prepareDriver(root).catch(() => {
    throw new FactoryError("BROWSER_DRIVER_UNAVAILABLE", cliText("driver"));
  }).finally(() => pending.delete(root));
  pending.set(root, work);
  return work;
}
