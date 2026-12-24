import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cliText } from "./cli-messages";
import { FactoryError } from "./legacy/errors";
import { browserRuntimeSettings, cloakBrowserModulePath, type BrowserDriver } from "./browser-runtime";

const pending = new Map<string, Promise<void>>();

async function prepareRebrowserDriver(root: string) {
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

async function prepareCloakBrowserDriver(root: string, cloakRoot: string) {
  const moduleUrl = pathToFileURL(cloakBrowserModulePath(cloakRoot)).href;
  const probe = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e",
    `const driver = await import(${JSON.stringify(moduleUrl)}); if (typeof driver.launchPersistentContext !== "function") process.exit(1)`],
  { cwd: root, stdout: "ignore", stderr: "ignore", timeout: 15_000 });
  if (await probe.exited !== 0) {
    throw new FactoryError("BROWSER_CLOAKBROWSER_UNAVAILABLE",
      "CloakBrowser 或其 Puppeteer 依赖无法由 Bun 加载，请检查 MAO_CLOAKBROWSER_ROOT");
  }
}

/** Concurrent workbench, research and print sessions share one install. A failed attempt can be retried. */
export function ensureBrowserDriver(root: string, options: { driver?: BrowserDriver; cloakRoot?: string } = {}): Promise<void> {
  const runtime = options.driver ? options : browserRuntimeSettings();
  const key = runtime.driver === "cloakbrowser" ? root + "\n" + runtime.driver + "\n" + runtime.cloakRoot : root + "\n" + runtime.driver;
  const active = pending.get(key);
  if (active) return active;
  const work = (runtime.driver === "cloakbrowser"
    ? runtime.cloakRoot ? prepareCloakBrowserDriver(root, runtime.cloakRoot) : Promise.reject(new FactoryError("BROWSER_CLOAKBROWSER_UNAVAILABLE", cliText("driver")))
    : prepareRebrowserDriver(root)).catch(error => {
    if (error instanceof FactoryError) throw error;
    throw new FactoryError("BROWSER_DRIVER_UNAVAILABLE", cliText("driver"));
  }).finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}
