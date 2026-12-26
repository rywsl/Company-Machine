import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chapters, exampleProblem, inspectComponents, inspectPages } from "./documentation-policy";
import { acceptanceProblems, parseAcceptanceReport } from "./spec-consistency";
import { expected as harnessMatrix } from "../backend/tests/harness-matrix/catalog";
import { testCompiler } from "../frontend/tests/compiler";

const api = testCompiler();

const roots: string[] = [];
const doc = "spec/system/demo.md";
const impl = "backend/src/work.ts";
const suite = "backend/tests/work.test.ts";

test("requires one JUnit success per Harness cell even when sibling cases pass", () => {
  const file = "backend/tests/harness-matrix.test.ts";
  const spec = { mappedFiles: new Set([file]), bindings: { cases: [] } };
  const rows = harnessMatrix.map(name => ({ file, name, passed: true }));
  expect(acceptanceProblems(spec, rows)).toEqual([]);
  expect(acceptanceProblems(spec, rows.slice(1)).join()).toContain(rows[0].name);
  expect(acceptanceProblems(spec, [...rows, rows[0]]).join()).toContain(rows[0].name);
  expect(acceptanceProblems(spec, [{ ...rows[0], passed: false }, ...rows.slice(1)]).join()).toContain(rows[0].name);
});
const sourceBinding = "- 实现：`" + impl + "#finish`";
const testBinding = "- 验收：`" + suite + "#settles a & b`";
const scripts = new Set(["factory", "mrl", "build:web"]);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mao-doc-policy-"));
  roots.push(root);
  const write = (path: string, value: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), value);
  };
  const section = ["范围", sourceBinding, "接口", "参数", "行为", "异常", testBinding, "示例", "风险"];
  const text = chapters.map((title, i) => "## " + (i + 1) + ". " + title + "\n\n" + section[i]).join("\n\n");
  write(doc, text);
  write(impl, "export class Run { finish() {} }");
  write(suite, 'describe("run", () => { test("settles a & b", () => {}); });');
  const check = () => inspectComponents(api, root, ["demo.md"], new Set([suite]));
  return { root, write, text, check };
}

test("resolves the component against a declaration and an exact literal case", async () => {
  const { check, write } = fixture();
  expect((await check()).problems).toEqual([]);
  expect((await check()).cases).toEqual([{ spec: doc, file: suite, name: "settles a & b" }]);
  write(impl, 'export function renamed() { service.finish(); } // function finish() {}');
  write(suite, '// test("settles a & b")\n test.skip("settles a & b", async () => {});');
  expect((await check()).problems.join("\n")).toContain("找不到实现声明");
  expect((await check()).problems.join("\n")).toContain("找不到验收声明");
});

test("binds managed Harness preload declarations without accepting arbitrary deployment scripts", async () => {
  const { text, check, write } = fixture();
  const path = "deploy/harness/example.mjs";
  write(path, "export function finish() {}");
  write(doc, text.replace(impl, path));
  expect((await check()).problems).toEqual([]);
  write(path, "export function renamed() {}");
  expect((await check()).problems.join("\n")).toContain("找不到实现声明");
  write("deploy/example.mjs", "export function finish() {}");
  write(doc, text.replace(impl, "deploy/example.mjs"));
  expect((await check()).problems.join("\n")).toContain("无效的实现文件");
});

test("binds the shipped Operator SDK and validates its declaration without allowing unrelated modules", async () => {
  const { text, check, write } = fixture();
  const sdk = "backend/src/operator-machine-client.mjs";
  write(sdk, "async function finish() {}");
  write(doc, text.replace(impl, sdk));
  expect((await check()).problems).toEqual([]);
  write(sdk, "async function renamed() {}");
  expect((await check()).problems.join("\n")).toContain("找不到实现声明");
  write("backend/src/other.mjs", "function finish() {}");
  write(doc, text.replace(impl, "backend/src/other.mjs"));
  expect((await check()).problems.join("\n")).toContain("无效的实现文件");
});

test("rejects wrong chapters, illustrative bindings and tests outside the mapped suite", async () => {
  const { text, check, write } = fixture();
  for (const invalid of [
    text.replace(sourceBinding, "```md\n" + sourceBinding + "\n```"),
    text.replace(testBinding, "<!-- " + testBinding + " -->"),
    text.replace(testBinding, "参见示例") + "\n" + testBinding,
    text.replace(impl, "backend/src/../src/work.ts"),
    text.replace(suite, "backend/tests/not-mapped.test.ts"),
    text.replace("## 3.", "## 2."),
    text + "\n## 10. 历史约定",
  ]) {
    write(doc, invalid);
    expect((await check()).problems.length).toBeGreaterThan(0);
  }
});

test("a passing sibling or a same-named test in a different file cannot cover a missing case", async () => {
  const { root, check } = fixture();
  const spec = { mappedFiles: new Set([suite]), bindings: await check() };
  const report = '<testcase name="settles a &amp; b" classname="run" file="backend\\tests\\work.test.ts"/>';
  const parsed = parseAcceptanceReport(root, report);
  expect(acceptanceProblems(spec, parsed)).toEqual([]);
  const sibling = { ...parsed[0], name: "different" };
  const another = { ...parsed[0], file: "backend/tests/another.test.ts" };
  expect(acceptanceProblems(spec, [sibling, another]).join()).toContain("绑定用例未通过或未执行");
  const skipped = parseAcceptanceReport(root, report.replace("/>", "><skipped/></testcase>"));
  expect(acceptanceProblems(spec, skipped).join()).toContain("失败或跳过");
  expect(acceptanceProblems(spec, skipped).join()).toContain("绑定用例未通过或未执行");
});

test("allows a documented conditional acceptance binding to be absent without allowing a failed run", () => {
  const file = "backend/tests/conditional.test.ts";
  const spec = {
    mappedFiles: new Set([file]),
    bindings: { cases: [{ spec: doc, file, name: "needs fixture" }] },
    optionalCases: new Set([file + "::needs fixture"]),
  };
  expect(acceptanceProblems(spec, [])).toEqual([]);
  expect(acceptanceProblems(spec, [{ file, name: "needs fixture", passed: false }]).join()).toContain("失败或跳过");
});

test("checks navigable Markdown and HTML targets without treating fenced examples as links", () => {
  const { root, write } = fixture();
  const index = "spec/system/README.md";
  const files = ["README.md", index, doc, "docs/guide.md"];
  const check = () => inspectPages(root, files, ["demo.md"], scripts);
  write("README.md", "[guide](docs/guide.md)");
  write("docs/guide.md", "```md\n[example](missing.md)\n```\n[spec](../spec/system/README.md)");
  write(index, "[demo](demo.md)");
  expect(check()).toEqual([]);
  write("README.md", '`[guide](docs/guide.md)` <img src="missing.png">');
  write(index, "[demo](gone.md)");
  const result = check().join("\n");
  for (const issue of ["missing.png", "gone.md", "从首页无法到达", "目录缺少 demo.md"]) expect(result).toContain(issue);
});

test("keeps a single root README and checks the Bun version on translated homepages", () => {
  const { root, write } = fixture();
  const translated = "docs/README_zh-CN.md";
  const files = ["README.md", translated];
  const check = () => inspectPages(root, files, [], scripts, "bun@1.2.3");
  write("README.md", "[Simplified Chinese](docs/README_zh-CN.md)");
  write(translated, "[English](../README.md) Bun 1.2.3");
  expect(check()).toEqual([]);
  write(translated, "[English](../README.md) Bun 1.2.0");
  expect(check().join()).toContain(translated + ": Bun 版本与 package.json 不符");
  files.push("README_zh-CN.md");
  write("README_zh-CN.md", "[English](README.md)");
  expect(check().join()).toContain("README_zh-CN.md: 根目录只保留 README.md");
});

test("checks CLI tables, obsolete toolchains and shell examples against active command groups", () => {
  const { root, write } = fixture();
  const files = ["README.md", "docs/en/cli.md"];
  write("README.md", "[CLI](docs/en/cli.md)");
  write(files[1], "| `business conversion ID` | invalid |\n```bash\nuv sync\nbun run old-script\n```");
  const result = inspectPages(root, files, [], scripts).join("\n");
  for (const issue of ["business conversion", "uv sync", "old-script"]) expect(result).toContain(issue);
  expect(exampleProblem(root, "bun test " + suite, scripts)).toContain("副本");
  expect(exampleProblem(root, "bun test ./" + suite, scripts)).toBeUndefined();
  for (const command of ["factory console", "factory serve --once --json", "bun run factory business artifact PROJECT",
    "bun run factory runtime qualify", "bun run mrl eval EXPR --yaml", "bun run mrl conformance", "bun test ./gone.test.ts"]) {
    expect(exampleProblem(root, command, scripts)).toBeDefined();
  }
  for (const command of ["bun run factory --help", "bun run factory runtime doctor --image DIGEST",
    "factory foreman conversion ls", "factory platform backup verify DEST", "factory status --json",
    "factory line show RUN --root PATH --json", "bun run mrl run facts.mrl --rel code", "bun run build:web"]) {
    expect(exampleProblem(root, command, scripts)).toBeUndefined();
  }
});

test("checks plain source paths and the package manager version in setup instructions", () => {
  const { root, write } = fixture();
  const check = () => inspectPages(root, ["README.md"], [], scripts, "bun@1.2.3");
  write("README.md", "Run Bun 1.2.3 with `backend/src/work.ts`.");
  expect(check()).toEqual([]);
  write("README.md", "Run Bun 1.2.0 with `backend/src/removed.ts`.");
  expect(check().join()).toContain("backend/src/removed.ts");
  expect(check().join()).toContain("Bun 版本与 package.json 不符");
});
