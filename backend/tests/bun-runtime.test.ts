import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { listFiles } from "../mrl/factory/paths";
import { ensureBrowserDriver } from "../src/browser-driver";
import { checkBunReleaseArtifacts, stageArtifacts } from "../src/factory-release-builder";
import { officialHarnesses } from "../src/harness";
import { copyWebLicenses } from "../../tools/web-licenses";

const root = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

// Exercise Bun's actual workspace filters and frozen installation without contacting a registry.
function driverFixture(dir: string) {
  const app = JSON.parse(read("package.json"));
  const name = "rebrowser-puppeteer-core";
  const version = app.dependencies[name];
  const write = (path: string, data: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  };
  const run = (...args: string[]) => {
    const child = Bun.spawnSync([process.execPath, "--no-env-file", ...args], {
      cwd: dir, env: { ...process.env, BUN_CONFIG_REGISTRY: "http://127.0.0.1:1" }, stdout: "pipe", stderr: "pipe", timeout: 30_000,
    });
    if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
  };
  write("package.json", JSON.stringify({ ...app, overrides: { [name]: "file:./driver" } }));
  write("driver/package.json", JSON.stringify({ name, version, main: "index.js" }));
  write("driver/index.js", "export default { launch() {} }");
  write("frontend/package.json", JSON.stringify({ name: "@mao/web", version: "0.1.0", scripts: { build: "bun build.ts" } }));
  write("frontend/build.ts", 'await Bun.write("dist/index.html", "built")');
  run("install", "--lockfile-only", "--ignore-scripts");
  return { run, write, installed: join(dir, "node_modules", name), version };
}

test("Bun runtime starts with prebuilt or missing Web assets without installing the browser driver", { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "mao-startup-"));
  try {
    const { run, write, installed } = driverFixture(dir);
    for (const path of ["tools/start.ts", "backend/src/cli-messages.ts", "shared/locales.ts"]) write(path, read(path));
    const prepare = () => run("--no-install", "-e", 'import { prepareFactory } from "./tools/start.ts"; await prepareFactory()');
    const index = join(dir, "frontend/dist/index.html");
    write("frontend/dist/index.html", "prebuilt");
    prepare();
    expect(readFileSync(index, "utf8")).toBe("prebuilt");
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    rmSync(index);
    prepare();
    expect(readFileSync(index, "utf8")).toBe("built");
    expect(existsSync(installed)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test("Bun runtime shares browser driver installation, retries a broken package and reuses a verified version offline", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mao-driver-"));
  try {
    const { write, installed, version } = driverFixture(dir);
    write("driver/index.js", "export default {}");
    const pending = ensureBrowserDriver(dir);
    expect(ensureBrowserDriver(dir)).toBe(pending);
    await expect(pending).rejects.toMatchObject({ code: "BROWSER_DRIVER_UNAVAILABLE" });
    expect(existsSync(join(installed, "package.json"))).toBe(true);
    rmSync(join(dir, "node_modules"), { recursive: true, force: true });
    write("driver/index.js", "export default { launch() {} }");
    write("node_modules/rebrowser-puppeteer-core/package.json", '{"version":"0.0.0","main":"index.js"}');
    write("node_modules/rebrowser-puppeteer-core/index.js", "export default { launch() {} }");
    await ensureBrowserDriver(dir);
    expect(JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version).toBe(version);
    write("bun.lock", "installation would fail");
    await ensureBrowserDriver(dir);
    expect(readFileSync(join(dir, "bun.lock"), "utf8")).toBe("installation would fail");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test("CloakBrowser can be loaded from a separately managed pinned runtime", { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mao-cloak-runtime-"));
  try {
    const packageRoot = join(dir, "node_modules", "cloakbrowser");
    mkdirSync(join(packageRoot, "dist"), { recursive: true });
    writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "cloakbrowser", version: "0.8.1", type: "module" }));
    writeFileSync(join(packageRoot, "dist", "puppeteer.js"), "export async function launchPersistentContext() {}\n");
    await ensureBrowserDriver(dir, { driver: "cloakbrowser", cloakRoot: dir });
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test("Web releases carry the project license and third-party notices", () => {
  const dir = mkdtempSync(join(tmpdir(), "mao-licenses-"));
  try {
    copyWebLicenses(dir);
    for (const [name, path] of [
      ["AGPL-3.0-only.txt", "LICENSE"],
      ["third-party-notices.txt", "docs/legal/third-party-notices.txt"],
    ]) {
      expect(readFileSync(join(dir, "licenses", name), "utf8")).toBe(read(path));
      expect(read("frontend/dist/licenses/" + name)).toBe(read(path));
    }
    for (const name of ["MAO.txt", "Explora-OFL.txt"]) {
      expect(read("frontend/dist/licenses/" + name)).toBe(read("frontend/public/licenses/" + name));
    }
    expect(read("frontend/dist/licenses/MAO.txt")).toContain("AGPL-3.0-only");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

const jsonc = (Bun as typeof Bun & { JSONC: { parse(source: string): unknown } }).JSONC;
const runtime = /^node(?:js|-(?:bin-)?(?:win(?:32)?|linux|darwin|freebsd|aix|sunos)-[\w-]+)?$/;
type Manifest = Partial<Record<"dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies", Record<string, string>>>;

function checkManifest(source: string, manifest: Manifest) {
  for (const group of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const) {
    for (const [name, value] of Object.entries(manifest[group] ?? {})) {
      const actual = /^npm:([^@]+)@/.exec(value)?.[1] ?? name;
      if (runtime.test(name) || runtime.test(actual)) throw new Error(source + " includes a Node runtime: " + name);
    }
  }
}

test("Bun runtime manifests and resolved Harness packages exclude Node binaries", () => {
  const directories = ["", ...officialHarnesses().map(harness => "deploy/harness/" + harness.id + "/")];
  checkManifest("frontend", JSON.parse(read("frontend/package.json")));
  for (const directory of directories) {
    checkManifest(directory, JSON.parse(read(directory + "package.json")));
    const lock = jsonc.parse(read(directory + "bun.lock")) as {
      workspaces: Record<string, Manifest>;
      packages: Record<string, [string, string?, Manifest?]>;
    };
    for (const workspace of Object.values(lock.workspaces)) checkManifest(directory, workspace);
    for (const [key, [resolved, , dependencies]] of Object.entries(lock.packages)) {
      const name = resolved.replace(/@[^@]+$/, "");
      if (runtime.test(name)) throw new Error(directory + "bun.lock resolves " + key + " to " + resolved);
      if (dependencies) checkManifest(directory + key, dependencies);
    }
  }
  expect(() => checkManifest("fixture", { optionalDependencies: { alias: "npm:node-linux-x64@22" } })).toThrow("Node runtime");
  expect(() => checkManifest("fixture", { dependencies: { "@types/node": "22" } })).not.toThrow();
});

test("Bun runtime release checks reject bundled executables and missing Harness launchers", () => {
  const launchers = ["native-release.ts", "container-launchers.mjs", "zcode-bun.mjs",
    "deepseek-bun.mjs", "deepseek-ptc.mjs", "deepseek-ptc-types.mjs"]
    .map(name => ({ path: "deploy/harness/" + name }));
  const resources = ["shared/locales.ts", "shared/api-messages.ts", "backend/src/prompt-resources.ts", "prompts/manifest.yaml",
    "skills/mao-factory/SKILL.md", "skills/mao-foreman/SKILL.md", "skills/mao-operator/SKILL.md"].map(path => ({ path }));
  const files = [...launchers, ...resources];
  for (const { path } of files) expect(read(path).length).toBeGreaterThan(0);
  checkBunReleaseArtifacts([...files, { path: "node_modules/@types/node/index.d.ts" }]);
  for (const path of ["node_modules/node-linux-x64/bin/node", "deploy/bin/node.exe", "tools/NODE.EXE"]) {
    expect(() => checkBunReleaseArtifacts([...files, { path }])).toThrow("source-release-node-runtime");
  }
  const container = read("deploy/mao-foreman.Containerfile");
  for (const file of launchers) {
    expect(container).toContain(file.path.slice("deploy/".length));
    expect(() => checkBunReleaseArtifacts(files.filter(item => item !== file))).toThrow("source-release-harness-entry-missing");
  }
  for (const file of resources) {
    expect(() => checkBunReleaseArtifacts(files.filter(item => item !== file))).toThrow("source-release-resource-missing: " + file.path);
  }
});

test("sealed source releases load their own locale catalog, prompts and skill mirrors", { timeout: 20_000 }, () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "mao-runtime-slot-")));
  const input = join(temp, "build");
  const slot = join(temp, "slot");
  try {
    mkdirSync(slot);
    mkdirSync(join(input, "node_modules"), { recursive: true });
    for (const path of ["backend/src", "backend/runtime", "backend/mrl", "deploy/harness", "spec/mrl",
      "tools/prompt-index.ts", "shared", "prompts", "skills", "package.json", "bun.lock", "frontend/dist/index.html"]) {
      mkdirSync(dirname(join(input, path)), { recursive: true });
      cpSync(join(root, path), join(input, path), { recursive: true });
    }
    const inventory = new Set(stageArtifacts(input, slot).map(file => file.path));
    for (const path of ["shared", "prompts", "skills"]) {
      for (const file of listFiles(join(root, path))) {
        expect(inventory.has(relative(root, file).replaceAll("\\", "/"))).toBe(true);
      }
    }
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, "--no-env-file", "--no-install", ...args], {
      cwd: slot, env: { ...process.env, MAO_LOCALE: "ja-JP" }, stdout: "pipe", stderr: "pipe",
    });
    const help = run("backend/src/cli.ts", "status", "--help");
    expect(help.exitCode).toBe(0);
    expect(new TextDecoder().decode(help.stdout)).toContain("正常時の例");
    expect(run("tools/prompt-index.ts", "--check").exitCode).toBe(0);
    rmSync(join(slot, "prompts/shared/harness.yaml"));
    expect(run("tools/prompt-index.ts", "--check").exitCode).not.toBe(0);
    expect(run("backend/src/cli.ts", "--help").exitCode).not.toBe(0);
  } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
});
