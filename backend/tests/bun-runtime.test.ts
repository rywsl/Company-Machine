import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { listFiles } from "../mrl/factory/paths";
import { checkBunReleaseArtifacts, stageArtifacts } from "../src/factory-release-builder";
import { officialHarnesses } from "../src/harness";

const root = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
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
