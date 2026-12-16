import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkBunReleaseArtifacts } from "../src/factory-release-builder";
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
  const files = ["native-release.ts", "container-launchers.mjs", "zcode-bun.mjs",
    "deepseek-bun.mjs", "deepseek-ptc.mjs", "deepseek-ptc-types.mjs"]
    .map(name => ({ path: "deploy/harness/" + name }));
  for (const { path } of files) expect(read(path).length).toBeGreaterThan(0);
  checkBunReleaseArtifacts([...files, { path: "node_modules/@types/node/index.d.ts" }]);
  for (const path of ["node_modules/node-linux-x64/bin/node", "deploy/bin/node.exe", "tools/NODE.EXE"]) {
    expect(() => checkBunReleaseArtifacts([...files, { path }])).toThrow("source-release-node-runtime");
  }
  const container = read("deploy/mao-foreman.Containerfile");
  for (const file of files) {
    expect(container).toContain(file.path.slice("deploy/".length));
    expect(() => checkBunReleaseArtifacts(files.filter(item => item !== file))).toThrow("source-release-harness-entry-missing");
  }
});
