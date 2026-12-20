import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { type API, ts } from "../frontend/typescript-api";
import { listFiles } from "../backend/mrl/factory/paths";
import { factoryCommands } from "../backend/src/cli";
import { isStationFlag, isStationScope } from "../backend/src/station-cli";
import { mrlUsage } from "../backend/mrl/cli";
import { guideLocales } from "../shared/locales";

const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const local = (root: string, path: string) => relative(root, path).replaceAll("\\", "/");
const locales = Object.values(guideLocales);
const homepages = locales.map(lang => lang === "en" ? "README.md" : "docs/README_" + lang + ".md");
const pages = ["README", "getting-started", "runtime", "development", "concepts", "cli",
  "business-archives", "business-data-resources", "machine-web-gateway", "prompt-evaluation"];
export const chapters = [
  "目的与范围", "依赖", "接口", "数据格式", "行为", "错误",
  "验收测试", "错误示范与正确示范", "风险与注意事项",
];

export interface Binding {
  spec: string;
  file: string;
  name: string;
}

export function markdown(source: string) {
  const prose: string[] = [];
  const examples: string[] = [];
  let block: string | undefined;
  for (const line of source.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (block) {
      if (fence && fence[1].startsWith(block) && !line.slice(fence[0].length).trim()) block = undefined;
      else examples.push(line);
    } else if (fence) block = fence[1];
    else prose.push(line);
  }
  return { prose: prose.join("\n"), examples, unclosed: Boolean(block) };
}

// Use declarations and literal Bun tests. A comment, call site or string containing
// the same name must never satisfy a reference to removed code.
async function declarations(api: API, path: string, source: string) {
  await using lease = await api.createSourceFile(path, source);
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node)
      || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)
      || ts.isVariableDeclaration(node) || ts.isGetAccessorDeclaration(node)) {
      if (node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && ["test", "it"].includes(node.expression.text) && node.arguments.length >= 2
      && ts.isStringLiteralLikeNode(node.arguments[0])) names.add("#" + node.arguments[0].text);
    node.forEachChild(visit);
  };
  visit(lease.sourceFile);
  return names;
}

export async function inspectComponents(api: API, root: string, files: string[], mapped: Set<string>) {
  const problems: string[] = [];
  const cases: Binding[] = [];
  const implementations: Binding[] = [];
  const symbols = new Map<string, Set<string>>();
  for (const document of files) {
    const spec = "spec/system/" + document;
    const { prose } = markdown(read(root, spec));
    const headings = [...prose.matchAll(/^##[ \t]+(.+)$/gm)];
    if (headings.length !== chapters.length) problems.push(spec + ": 必须恰好有九章");
    for (const [index, title] of chapters.entries()) {
      const heading = headings[index];
      const number = index + 1;
      if (!heading || !new RegExp("^" + number + "[.、]?\\s+" + title).test(heading[1])) {
        problems.push(spec + ": 第 " + number + " 章应为「" + title + "」");
        continue;
      }
      const body = prose.slice(heading.index! + heading[0].length, headings[index + 1]?.index);
      if (!body.trim()) problems.push(spec + ": 空章节 " + title);
      let count = 0;
      for (const line of body.split("\n").filter(line => /^\s*-\s*(实现|验收)[：:]/.test(line))) {
        const parts = /^- (实现|验收)：`([^`#]+)#([^`]+)`\s*$/.exec(line);
        const test = parts?.[1] === "验收";
        if (!parts || number !== (test ? 7 : 2)) {
          problems.push(spec + ": 绑定格式或章节错误 " + line);
          continue;
        }
        const [, , file, name] = parts;
        const valid = test ? mapped.has(file)
          : (file === "backend/src/operator-machine-client.mjs" || file === "shared/locales.ts" || file === "shared/api-messages.ts"
            || /^(?:(?:backend\/(?:src|runtime|mrl)|frontend\/src|tools)\/[\w./-]+\.tsx?|deploy\/harness\/[\w-]+\.mjs)$/.test(file))
            && !/\.test\.tsx?$/.test(file) && /^[a-zA-Z_$][\w$]*$/.test(name);
        if (!valid || local(root, resolve(root, file)) !== file || !existsSync(join(root, file))) {
          problems.push(spec + ": 无效的" + parts[1] + "文件 " + file);
          continue;
        }
        if (!symbols.has(file)) symbols.set(file, await declarations(api, file, read(root, file)));
        if (!symbols.get(file)!.has((test ? "#" : "") + name)) {
          problems.push(spec + ": 找不到" + parts[1] + "声明 " + file + "#" + name);
          continue;
        }
        (test ? cases : implementations).push({ spec, file, name });
        count++;
      }
      if (!count && (number === 2 || number === 7)) problems.push(spec + ": 缺少有效的" + (number === 2 ? "实现" : "验收") + "绑定");
    }
  }
  return { problems, cases, implementations };
}

const flags = (command: string): string[] => command.match(/--[a-z][\w-]*/g) ?? [];
const mrlCommands = mrlUsage.split("\n").filter(line => /^  [a-z]/.test(line)).map(line => line.trim());

function factoryProblem(args: string[]) {
  const [scope, ...rest] = args;
  if (!scope || scope === "--help" || scope === "help") return;
  if (!Object.hasOwn(factoryCommands, scope)) return "不存在的 factory 命令";
  if (!rest.length || rest[0] === "--help" || rest[0] === "help") return;
  const options = factoryCommands[scope as keyof typeof factoryCommands];
  const candidates = options.filter(option => {
    const words = option.match(/^[a-z][\w-]*(?: [a-z][\w-]*)*/)?.[0].split(" ") ?? [];
    return words.length ? words.every((word, i) => rest[i] === word) : /^\[?--/.test(rest[0]);
  });
  if (!candidates.length) return "不存在的 factory 子命令";
  const used = flags(rest.join(" ")).filter(arg => !isStationScope(scope) || !isStationFlag(arg));
  if (!candidates.some(candidate => used.every(arg => flags(candidate).includes(arg)))) return "未声明的 factory 参数";
}

export function exampleProblem(root: string, line: string, scripts: Set<string>): string | undefined {
  const argv = line.trim().replace(/^\$ /, "").split(/\s+/);
  if (argv[0] === "factory") return factoryProblem(argv.slice(1));
  if (argv[0] !== "bun") return;
  const [, action, script, ...args] = argv;
  if (action === "test") {
    for (const file of [script, ...args]) {
      if (!file || file.startsWith("-")) continue;
      if (!file.startsWith("./")) return "测试路径须以 ./ 开头，避免匹配其他目录的副本";
      if (!existsSync(join(root, file))) return "测试路径不存在";
    }
  }
  if (action !== "run" || !script) return;
  if (script.endsWith(".ts") ? !existsSync(join(root, script)) : !scripts.has(script)) return "脚本不存在";
  if (["factory", "factory:bun", "backend/src/cli.ts"].includes(script)) return factoryProblem(args);
  if (["mrl", "mrl:bun", "backend/mrl/cli.ts"].includes(script) && args.length && !["help", "--help"].includes(args[0])) {
    const usage = mrlCommands.find(command => command.startsWith(args[0] + " "));
    if (!usage || flags(args.join(" ")).some(arg => !flags(usage).includes(arg))) return "无效的 MRL 命令或参数";
  }
}

export function inspectPages(root: string, documents: string[], components: string[], scripts: Set<string>, packageManager?: string) {
  const problems: string[] = [];
  const references = new Map<string, Set<string>>();
  const index = "spec/system/README.md";
  for (const path of documents) {
    const source = read(root, path);
    const { prose, examples, unclosed } = markdown(source);
    const links = new Set<string>();
    references.set(path, links);
    if (/^README[^/]*\.md$/i.test(path) && path !== "README.md") {
      problems.push(path + ": 根目录只保留 README.md，其他语言的首页放在 docs/ 下");
    }
    if (unclosed) problems.push(path + ": 代码块未关闭");
    const retired = source.match(/(?:\buv\s+(?:sync|run)\b|\bpytest\b|\b(?:tests\/acceptance|src\/mao|src\/mrl)\/|[\w/-]+\.py\b)/);
    if (retired) problems.push(path + ": 失效入口 " + retired[0]);
    for (const [, file] of prose.matchAll(/`((?:backend|frontend|tests|tools|spec|deploy|docs|skills)\/[\w/.\-]+\.(?:tsx?|mrl|md|yaml|json|sh|mjs))`/g)) {
      if (!existsSync(join(root, file))) problems.push(path + ": 引用文件不存在 " + file);
    }
    if (packageManager && (homepages.includes(path) || /^(?:deploy\/README|docs\/[^/]+\/getting-started)\.md$/.test(path))) {
      for (const [, version] of prose.matchAll(/\bBun (\d+\.\d+\.\d+)\b/g)) {
        if ("bun@" + version !== packageManager) problems.push(path + ": Bun 版本与 package.json 不符 " + version);
      }
    }
    const visible = prose.replace(/`[^`\n]+`/g, "");
    for (const match of visible.matchAll(/\]\(\s*<?([^)\s>]+)|<(?:img|a)\s+[^>]*?(?:src|href)=["']([^"']+)/gi)) {
      let target = (match[1] ?? match[2]).split(/[?#]/)[0];
      if (!target || /^(?:https?:|mailto:|\/\/)/i.test(target)) continue;
      try { target = decodeURIComponent(target); } catch { problems.push(path + ": 无效链接 " + target); continue; }
      const relativePath = local(root, resolve(root, dirname(path), target));
      if (relativePath.startsWith("..") || !existsSync(join(root, relativePath))) problems.push(path + ": 本地链接失效 " + target);
      else links.add(relativePath);
    }
    const commands = [...examples];
    for (const match of prose.matchAll(/`((?:bun |factory )[^`\n]+)`/g)) commands.push(match[1]);
    if (path.endsWith("/cli.md")) {
      for (const row of prose.matchAll(/^\|\s*(`[^|]+)\|/gm)) {
        for (const cell of row[1].matchAll(/`([^`]+)`/g)) commands.push("factory " + cell[1]);
      }
    }
    for (const command of new Set(commands)) {
      const problem = exampleProblem(root, command, scripts);
      if (problem) problems.push(path + ": " + problem + " " + command);
    }
  }
  for (const file of components) {
    if (!references.get(index)?.has("spec/system/" + file)) problems.push(index + ": 目录缺少 " + file);
  }
  const visited = new Set(["README.md"]);
  for (const file of visited) for (const link of references.get(file) ?? []) visited.add(link);
  for (const file of documents) {
    if (/^(?:docs\/|README)/.test(file) && !visited.has(file)) problems.push(file + ": 从首页无法到达");
  }
  return problems;
}

export function documentationProblems(root: string, components: string[]) {
  const expected = [...homepages, ...locales.flatMap(lang => pages.map(page => "docs/" + lang + "/" + page + ".md"))];
  const documents = [
    ...readdirSync(root).filter(file => /^README.*\.md$/i.test(file)),
    ...["docs", "spec", "skills", "tests/fixtures"].flatMap(dir => listFiles(join(root, dir)).filter(file => file.endsWith(".md")).map(file => local(root, file))),
    "backend/README.md", "deploy/README.md", "AGENTS.md",
  ];
  const manifest = JSON.parse(read(root, "package.json"));
  const scripts = new Set(Object.keys(manifest.scripts));
  return [...expected.filter(path => !documents.includes(path)).map(path => "缺少指南 " + path),
    ...inspectPages(root, documents, components, scripts, manifest.packageManager)];
}
