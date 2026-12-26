import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { exactBunTestPath } from "../../tools/acceptance-paths";
import { testProcessWindowPolicy } from "../../tools/test-windows";
import { discoverExternalAcceptanceFiles, externalAcceptanceRelativeFiles, misplacedExternalAcceptanceMarkers, unmarkedExternalCommandTests } from "../../tools/external-acceptance-paths";
import { withoutExternalTestEnvironment } from "../../tools/test-environment";

test("Windows test processes hide console windows including CrossDesk fixtures", () => {
  const original = process.env.MAO_CROSSDESK_TEST_WINDOW;
  try {
    process.env.MAO_CROSSDESK_TEST_WINDOW = "D:/fixtures/crossdesk-window.exe";
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["bun", "test"], "win32")).toBe(true);
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["D:/fixtures/CROSSDESK-WINDOW.exe"], "win32")).toBe(true);
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture({ cmd: ["bun", "test"], windowsHide: false }, "win32")).toBe(true);
    expect(testProcessWindowPolicy.withHiddenConsole({ windowsHide: false }, "win32")).toEqual({ windowsHide: true });
    expect(() => testProcessWindowPolicy.rejectVisibleConsole({ windowsHide: false }, "win32")).toThrow("windowsHide=true");
    expect(() => testProcessWindowPolicy.rejectVisibleConsole({ windowsHide: true }, "win32")).not.toThrow();
    expect(testProcessWindowPolicy.withHiddenConsole(undefined, "linux")).toBeUndefined();
  } finally {
    if (original === undefined) delete process.env.MAO_CROSSDESK_TEST_WINDOW;
    else process.env.MAO_CROSSDESK_TEST_WINDOW = original;
  }
});

test("nested Bun test helpers inherit the hidden-console guard", () => {
  const command = testProcessWindowPolicy.withChildWindowGuard([
    process.execPath,
    "--no-env-file",
    "tools/execution-node.ts",
    "check",
    "https://manager.invalid",
  ]) as string[];
  expect(command[0]).toBe(process.execPath);
  expect(command[1]).toBe("--preload");
  expect(typeof command[2]).toBe("string");
  expect(command.at(-1)).toBe("https://manager.invalid");
  expect(testProcessWindowPolicy.withChildWindowGuard(command)).toEqual(command);
  expect(testProcessWindowPolicy.withChildWindowGuard(["git", "status"])).toEqual(["git", "status"]);
  expect(testProcessWindowPolicy.withChildWindowGuard([process.execPath, "install", "--frozen-lockfile"])).toEqual([
    process.execPath,
    "install",
    "--frozen-lockfile",
  ]);
  expect(testProcessWindowPolicy.withChildWindowGuard([process.execPath, "build", "entry.ts"])).toEqual([
    process.execPath,
    "build",
    "entry.ts",
  ]);
  expect(testProcessWindowPolicy.withChildWindowGuard([process.execPath, "-e", "console.log(1)"])).toEqual([
    process.execPath,
    "-e",
    "console.log(1)",
  ]);
});

test("test sources cannot spawn Node child processes without an explicit hidden-console option", () => {
  const root = resolve(import.meta.dir, "../..");
  const files: string[] = [];
  const collect = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && entry.name.endsWith(".test.ts")) files.push(path);
    }
  };
  for (const directory of ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes", "tools"]) collect(join(root, directory));
  const violations = files.flatMap(path => testProcessWindowPolicy.unhiddenChildProcessCalls(readFileSync(path, "utf8"))
    .map(call => `${path}: ${call}`));
  expect(violations).toEqual([]);
  const unsafeFixture = ["import { spawn", "Sync } from \"node:child_process\"; spawn", "Sync(\"tool\", [], { stdio: \"inherit\" });"].join("");
  expect(testProcessWindowPolicy.unhiddenChildProcessCalls(unsafeFixture)).toHaveLength(1);
});

test("standalone test helpers hide nested Bun launches outside the test preload", () => {
  const root = resolve(import.meta.dir,"../..");
  const violations:string[]=[];
  function check(path:string, source:string) {
    for (const match of source.matchAll(/\bBun\.spawn(?:Sync)?\s*\(/g)) {
      const call=source.slice(match.index!).split(/;\s*(?:\r?\n|$)/,1)[0];
      if (!/\bwindowsHide\s*:\s*true\b/.test(call) || /\bwindowsHide\s*:\s*false\b/.test(call))
        violations.push(path+"@"+match.index);
    }
  }
  function scan(directory:string) {
    for(const entry of readdirSync(directory,{withFileTypes:true})) {
      if (entry.name.startsWith(".") || entry.name==="node_modules" || entry.name==="tmp") continue;
      const path=join(directory,entry.name);
      if (entry.isDirectory()) scan(path);
      else if(entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
        const source=readFileSync(path,"utf8");
        check(path,source);
        violations.push(...testProcessWindowPolicy.unhiddenChildProcessCalls(source).map(call=>path+" "+call));
      }
    }
  }
  for(const directory of ["backend/tests","tests/fakes"]) scan(join(root,directory));
  for(const file of ["tools/acceptance-git-fixture.ts","tools/harness.ts","tools/start.ts","backend/runtime/local-supervisor.mjs"])
    check(file,readFileSync(join(root,file),"utf8"));
  expect(violations).toEqual([]);
  check("fixture",'Bun.spawn(["example"]);\nBun.spawnSync(["ok"],{windowsHide:true});');
  expect(violations).toEqual(["fixture@0"]);
});

test("review prototypes cannot launch visible Windows fixture consoles", () => {
  const root = resolve(import.meta.dir, "../..");
  const violations: string[] = [];
  const scan = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name)) {
        const source = readFileSync(path, "utf8");
        for (const match of source.matchAll(/\bBun\.spawn(?:Sync)?\s*\(/g)) {
          const start = match.index!;
          const end = source.indexOf(";", start);
          const statement = source.slice(start, end < 0 ? Math.min(source.length, start + 4000) : end);
          if (!/windowsHide\s*:\s*true/.test(statement)) violations.push(`${path}@${start}`);
        }
      }
    }
  };
  const reviewRoot = join(root, "output/design/mao-machine-v2");
  if (existsSync(reviewRoot)) scan(reviewRoot);
  expect(violations).toEqual([]);
});

test("CrossDesk fixture launches always hide the Windows console host", () => {
  const root = resolve(import.meta.dir, "../..");
  const files: string[] = [];
  const scan = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name)) files.push(path);
    }
  };
  for (const directory of ["backend/tests", "tools", "tests/fakes"]) scan(join(root, directory));
  const violations = files.filter(path => !path.endsWith("test-windows.test.ts")).flatMap(path => testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls(readFileSync(path, "utf8"))
    .map(call => `${path}: ${call}`));
  expect(violations).toEqual([]);
  expect(testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls(
    'Bun.spawn([process.env.MAO_CROSSDESK_TEST_WINDOW], { stderr: "inherit" });',
  )).toHaveLength(1);
  expect(testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls(
    'Bun.spawn([process.env.MAO_CROSSDESK_TEST_HOST], { stderr: "inherit" });',
  )).toHaveLength(1);
  expect(testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls(
    'Bun.spawn([process.env.MAO_CROSSDESK_TEST_HOST], { windowsHide: true });',
  )).toHaveLength(0);
  expect(testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls([
    'const fixture = process.env.MAO_CROSSDESK_TEST_WINDOW;',
    'Bun.spawn([fixture], { stderr: "inherit" });',
  ].join("\n"))).toHaveLength(1);
  expect(testProcessWindowPolicy.unhiddenCrossDeskFixtureCalls([
    'const fixture = process.env.MAO_CROSSDESK_TEST_WINDOW;',
    'Bun.spawn([fixture], { stderr: "inherit", windowsHide: true });',
  ].join("\n"))).toHaveLength(0);
});

test("external acceptance files are discovered from source markers and stay inside accepted roots", () => {
  const root = resolve(import.meta.dir, "../..");
  const files = discoverExternalAcceptanceFiles(root);
  expect(files.length).toBeGreaterThan(0);
  expect(externalAcceptanceRelativeFiles(root).every(file => file.startsWith("backend/tests/") || file.startsWith("backend/runtime/") || file.startsWith("backend/mrl/") || file.startsWith("tests/fakes/"))).toBe(true);
  expect(misplacedExternalAcceptanceMarkers(root)).toEqual([]);
});

test("direct Git process tests are explicitly separated from the default suite", () => {
  const root = resolve(import.meta.dir, "../..");
  expect(unmarkedExternalCommandTests(root)).toEqual([]);
});

test("default test runners strip external host and service configuration", () => {
  const env = withoutExternalTestEnvironment({
    MAO_TEST_UI_CHROME: "chrome",
    MAO_TEST_WEB_RUNTIME: "1",
    MAO_POSTGRES_DSN: "postgres://outside",
    MAO_CONTAINER_RUNTIME: "podman",
    GIT_CONFIG_GLOBAL: "host-config",
    MAO_UNRELATED_ENV: "keep",
  });
  expect(env).toEqual({ MAO_UNRELATED_ENV: "keep" });
});

test("Bun acceptance uses exact repository-relative files and cannot select output copies", () => {
  const root = "D:/workspace/mao";
  const allowedRoots = ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes"];
  expect(exactBunTestPath(root, "D:/workspace/mao/backend/tests/example.test.ts", allowedRoots))
    .toBe("./backend/tests/example.test.ts");
  expect(() => exactBunTestPath(root, "D:/workspace/mao/output/old/backend/tests/example.test.ts", allowedRoots))
    .toThrow("Acceptance test path is outside the configured roots");
});
