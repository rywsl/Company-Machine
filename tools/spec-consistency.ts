import type { API } from "../frontend/typescript-api";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { listFiles } from "../backend/mrl/factory/paths";
import { standardFunctions } from "../backend/mrl/evaluator";
import { modulePolicyProblems } from "./module-policy";
import { registryFixtureNames, registryLiteralProblems } from "./registry-policy";
import { documentationProblems, inspectComponents, markdown } from "./documentation-policy";
import { sqlPolicyProblems } from "./sql-policy";
import { expected as harnessMatrix } from "../backend/tests/harness-matrix/catalog";

export const acceptanceRoots = ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes"];
const testingSpec = "spec/system/testing.md";

export interface AcceptanceCase {
  file: string;
  name: string;
  passed: boolean;
}

function optionalAcceptanceCases(root: string, files: Set<string>): Set<string> {
  const result = new Set<string>();
  for (const file of files) {
    const source = read(root, file);
    if (/^\/\/\s*@external-acceptance-file\b/m.test(source)) {
      result.add(file + "::@external-file");
      for (const match of source.matchAll(/\btest\(\s*["']([^"']+)["']/g)) result.add(file + "::" + match[1]);
    }
    for (const match of source.matchAll(/\/\/\s*@optional-acceptance\b[^\r\n]*\r?\n\s*test\(\s*["']([^"']+)["']/g)) {
      result.add(file + "::" + match[1]);
    }
  }
  return result;
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function relativePath(root: string, path: string): string {
  return (isAbsolute(path) ? relative(root, path) : path).replaceAll("\\", "/");
}

function codeWords(source: string, pattern: RegExp): Set<string> {
  return new Set([...source.matchAll(pattern)].map((match) => match[1]));
}

export async function inspectSpecifications(api: API, root: string) {
  const problems: string[] = [];
  const files = readdirSync(join(root, "spec/system"))
    .filter((file) => file.endsWith(".md") && file !== "README.md").sort();
  if (files.length === 0) problems.push("spec/system 缺少组件规范");

  const normative = read(root, "spec/mrl/mrl-1.0.md");
  const profile = read(root, "spec/mrl/factory-profile.md");
  const mrlErrors = new Set<string>();
  for (const file of listFiles(join(root, "backend/mrl")).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))) {
    for (const code of codeWords(readFileSync(file, "utf8"), /["'](MRL-[A-Z_-]+)["']/g)) mrlErrors.add(code);
  }
  for (const code of mrlErrors) {
    if (!normative.includes(code)) problems.push(`mrl-1.0.md 缺少诊断码 ${code}`);
  }
  for (const name of Object.keys(standardFunctions)) {
    if (!new RegExp(`\`${name}\\b|\\b${name}\\(`).test(normative)) {
      problems.push(`mrl-1.0.md 缺少标准库函数 ${name}`);
    }
  }

  const kernelCodes = new Set<string>();
  const diagnosticRules: Array<{ file: string; line: number }> = [];
  for (const file of listFiles(join(root, "spec/mrl/kernel")).filter((file) => file.endsWith(".mrl"))) {
    const source = readFileSync(file, "utf8");
    for (const code of codeWords(source, /^code\("([^"]+)"/gm)) kernelCodes.add(code);
    for (const relation of codeWords(source, /^@input\s+rel\s+(\w+)\(/gm)) {
      if (!profile.includes(`\`${relation}(`) && !profile.includes(`\`${relation}\``)) {
        problems.push(`factory-profile.md 缺少输入关系 ${relation}`);
      }
    }
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (/^diag\s*\(/.test(line)) diagnosticRules.push({ file: relativePath(root, file), line: index + 1 });
    }
  }
  if (kernelCodes.size === 0 || diagnosticRules.length === 0) problems.push("factory profile 缺少内核诊断码或诊断规则");
  for (const code of kernelCodes) {
    if (!profile.includes(`\`${code}\``)) problems.push(`factory-profile.md 缺少诊断码 ${code}`);
  }

  const expectedFiles = new Set(acceptanceRoots.flatMap((path) => listFiles(join(root, path)))
    .filter((path) => path.endsWith(".test.ts")).map((path) => relativePath(root, path)));
  const testing = markdown(read(root, testingSpec)).prose;
  const activeSection = testing.match(/^### 7\.1\s+活动 Bun 验收\s*\n([\s\S]*?)^### 7\.2\b/m)?.[1] ?? "";
  const mappedFiles = new Set<string>();
  for (const [, file] of activeSection.matchAll(/^\|\s*`([^\s`]+\.test\.ts)`\s*\|/gm)) {
    if (mappedFiles.has(file)) problems.push(`${testingSpec}: 活动验收重复映射 ${file}`);
    mappedFiles.add(file);
  }
  for (const file of mappedFiles) {
    if (!expectedFiles.has(file)) problems.push(`${testingSpec}: 活动验收文件不存在或不在验收目录 ${file}`);
  }
  for (const file of expectedFiles) {
    if (!mappedFiles.has(file)) problems.push(`${testingSpec}: 缺少活动验收映射 ${file}`);
    const source = read(root, file);
    if (/\b(?:test|it|describe)\s*\.\s*only\b/.test(source)) {
      problems.push(`${file}: 验收测试必须运行完整文件，不能使用 .only`);
    }
  }

  const bindings = await inspectComponents(api, root, files, mappedFiles);
  problems.push(...bindings.problems, ...documentationProblems(root, files));
  return {
    problems,
    bindings,
    optionalCases: optionalAcceptanceCases(root, mappedFiles),
    mappedFiles,
    kernelCodes,
    diagnosticRules,
    componentSpecs: files.length,
  };
}

export async function activePolicyProblems(api: API, root: string): Promise<string[]> {
  const problems: string[] = [];
  const sources = ["backend/src", "backend/runtime", "backend/mrl"];
  const transpiler = new Bun.Transpiler({ loader: "ts", trimUnusedImports: false });
  const fixtureRoots = ["tests/", "spec/examples/"];
  const builtIn = /^(?:node:|bun:sqlite$)/;
  const fixtureNames = registryFixtureNames(root);
  const productionFiles: string[] = [];
  for (const path of sources) {
    for (const file of listFiles(join(root, path)).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))) {
      productionFiles.push(file);
      const source = readFileSync(file, "utf8");
      problems.push(...await registryLiteralProblems(api, relativePath(root, file), source, fixtureNames));
      for (const entry of transpiler.scanImports(source)) {
        if (entry.path.startsWith(".")) {
          const target = relativePath(root, resolve(file, "..", entry.path));
          if (fixtureRoots.some((prefix) => target.startsWith(prefix))) {
            problems.push(`${relativePath(root, file)}: 控制面禁止引入 ${entry.path}`);
          }
        } else if (!builtIn.test(entry.path) || entry.path === "node:child_process") {
          problems.push(`${relativePath(root, file)}: 控制面不允许依赖 ${entry.path}`);
        }
      }
      if (/\bshell\s*:\s*true\b|(?:^|[^\w.])(?:eval|Function)\s*\(/m.test(source)) {
        problems.push(`${relativePath(root, file)}: 控制面必须使用 argv 进程调用和 MRL 表达式求值`);
      }
    }
  }
  problems.push(...await modulePolicyProblems(api, root, productionFiles));
  problems.push(...sqlPolicyProblems(root, productionFiles));
  for (const path of ["backend", "tools", "tests"]) {
    for (const file of listFiles(join(root, path)).filter((file) => file.endsWith(".py"))) {
      const location = relativePath(root, file);
      problems.push(`${location}: 活动源码及测试入口使用 Bun TypeScript`);
    }
  }
  return problems;
}

function xmlText(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_entity, key: string) => {
    if (key.startsWith("#x")) return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
    if (key.startsWith("#")) return String.fromCodePoint(Number(key.slice(1)));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[key] ?? _entity;
  });
}

export function parseAcceptanceReport(root: string, source: string): AcceptanceCase[] {
  const cases: AcceptanceCase[] = [];
  for (const testcase of source.matchAll(/<testcase\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/testcase>)/g)) {
    const fields = Object.fromEntries([...testcase[1].matchAll(/\b(name|file)="([^"]*)"/g)]
      .map((match) => [match[1], xmlText(match[2])]));
    if (!fields.file || !fields.name) throw new Error("Bun JUnit 验收结果缺少 file 或 name");
    cases.push({
      file: relativePath(root, fields.file),
      name: fields.name,
      passed: !/<(?:error|failure|skipped)\b/.test(testcase[2] ?? ""),
    });
  }
  if (cases.length === 0) throw new Error("Bun JUnit 未记录任何验收用例");
  return cases;
}

export function acceptanceProblems(spec: { mappedFiles: Set<string>; bindings: Pick<Awaited<ReturnType<typeof inspectComponents>>, "cases">; optionalCases?: Set<string> }, cases: AcceptanceCase[]): string[] {
  const failures = cases.filter((item) => !item.passed).map(({ file, name }) => `${file}::${name} 失败或跳过`);
  const results = new Map<string, Map<string, number>>();
  for (const { file, name, passed } of cases) {
    let fileResults = results.get(file);
    if (!fileResults) {
      fileResults = new Map();
      results.set(file, fileResults);
    }
    if (passed) fileResults.set(name, (fileResults.get(name) ?? 0) + 1);
  }
  for (const { spec: document, file, name } of spec.bindings.cases) {
    const optional = spec.optionalCases?.has(file + "::@external-file") || spec.optionalCases?.has(file + "::" + name);
    if (!results.get(file)?.has(name) && !optional) {
      failures.push(document + ": 绑定用例未通过或未执行 " + file + "#" + name);
    }
  }
  for (const file of spec.mappedFiles) {
    const bindings = spec.bindings.cases.filter(item => item.file === file);
    const externalFile = spec.optionalCases?.has(file + "::@external-file") ?? false;
    const requiresResult = !externalFile && (bindings.length === 0
      || bindings.some(item => !spec.optionalCases?.has(file + "::" + item.name)));
    if (requiresResult && !results.has(file)) failures.push(`${file} 没有执行任何验收用例`);
  }
  for (const file of results.keys()) {
    if (!spec.mappedFiles.has(file)) failures.push(`${file} 缺少活动验收映射`);
  }
  // The spec binds a literal suite check. Also require the full set of generated
  // runtime/role/scenario names in JUnit, not just a non-empty test file.
  const matrixFile = "backend/tests/harness-matrix.test.ts";
  if (spec.mappedFiles.has(matrixFile)) {
    const counts = results.get(matrixFile);
    for (const name of harnessMatrix) {
      if (counts?.get(name) !== 1) failures.push(matrixFile + " 缺少唯一成功结果 " + name);
    }
  }
  return failures;
}
