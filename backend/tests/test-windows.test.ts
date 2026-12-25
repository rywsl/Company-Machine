import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { exactBunTestPath } from "../../tools/acceptance-paths";
import { testProcessWindowPolicy } from "../../tools/test-windows";

test("Windows test processes hide console windows while the CrossDesk target remains visible", () => {
  const original = process.env.MAO_CROSSDESK_TEST_WINDOW;
  try {
    process.env.MAO_CROSSDESK_TEST_WINDOW = "D:/fixtures/crossdesk-window.exe";
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["bun", "test"], "win32")).toBe(true);
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["D:/fixtures/CROSSDESK-WINDOW.exe"], "win32")).toBe(false);
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture({ cmd: ["bun", "test"], windowsHide: false }, "win32")).toBe(true);
    expect(testProcessWindowPolicy.withHiddenConsole({ windowsHide: false }, "win32")).toEqual({ windowsHide: true });
    expect(testProcessWindowPolicy.withHiddenConsole(undefined, "linux")).toBeUndefined();
  } finally {
    if (original === undefined) delete process.env.MAO_CROSSDESK_TEST_WINDOW;
    else process.env.MAO_CROSSDESK_TEST_WINDOW = original;
  }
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

test("Bun acceptance uses exact repository-relative files and cannot select output copies", () => {
  const root = "D:/workspace/mao";
  const allowedRoots = ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes"];
  expect(exactBunTestPath(root, "D:/workspace/mao/backend/tests/example.test.ts", allowedRoots))
    .toBe("./backend/tests/example.test.ts");
  expect(() => exactBunTestPath(root, "D:/workspace/mao/output/old/backend/tests/example.test.ts", allowedRoots))
    .toThrow("Acceptance test path is outside the configured roots");
});
