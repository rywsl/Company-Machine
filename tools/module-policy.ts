import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { type API, type Checker, ModuleKind, ModuleResolutionKind, ScriptTarget, ts, TypeFlags } from "../frontend/typescript-api";

const stdoutEntrypoints = new Set([
  "backend/src/cli.ts", "backend/src/connector-cli.ts", "backend/src/changeset-cli.ts",
  "backend/src/epoch-cli.ts", "backend/src/station-cli.ts", "backend/src/index.ts",
  "backend/src/legacy/factoryctl.ts", "backend/mrl/cli.ts",
]);
const consoleOutput = new Set([
  "log", "info", "debug", "dir", "dirxml", "table", "count", "timeLog", "timeEnd", "group", "groupCollapsed",
]);
const objectMutators = new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf", "freeze", "seal", "preventExtensions"]);
const reflectMutators = new Set(["defineProperty", "deleteProperty", "preventExtensions", "set", "setPrototypeOf"]);
const reflectiveKeys = new Set(["get", "set", "has", "defineProperty", "deleteProperty", "getOwnPropertyDescriptor"]);
const nativeTime = new Set(["backend/src/legacy/foundation.ts", "backend/src/legacy/factoryctl.ts"]);
const secretEntropy = new Set(["backend/src/vault.ts", "backend/src/legacy/egress-forwarder.ts", "backend/src/providers.ts"]);
const randomFunctions = new Set(["randomUUID", "randomBytes", "randomInt", "randomFill", "randomFillSync", "getRandomValues"]);
const cwdEntrypoints = new Set(["backend/src/cli.ts", "backend/src/index.ts"]);
const fileReads = new Set(["readFile", "readFileSync"]);
const fileWrites = new Set(["writeFile", "writeFileSync", "appendFile", "appendFileSync"]);
const sqliteMethods = new Set(["exec", "run", "query", "prepare"]);

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
    ts.isTypeAssertion(expression) || ts.isNonNullExpression(expression) || ts.isSatisfiesExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function member(expression: ts.Node): { receiver: ts.Expression; name?: string } | undefined {
  if (ts.isPropertyAccessExpression(expression)) return { receiver: expression.expression, name: expression.name.text };
  if (ts.isElementAccessExpression(expression)) {
    const key = unwrap(expression.argumentExpression);
    return { receiver: expression.expression, name: ts.isStringLiteralLikeNode(key) ? key.text : undefined };
  }
}

type Bindings = ReadonlyMap<ts.Identifier, ts.Declaration[]>;

// The native checker runs out of process. Resolve relevant names in one batch
// per file while preserving a distinct symbol for every shadowed reference.
async function fileBindings(source: ts.SourceFile, checker: Checker): Promise<Bindings> {
  const names = new Set(["globalThis", "Bun", "Date", "Math", "Object", "Reflect", "performance", "console", "process", "crypto", "fs"]);
  const identifiers: ts.Identifier[] = [];
  function collect(node: ts.Node) {
    if (ts.isIdentifier(node)) identifiers.push(node);
    if (ts.isImportClause(node) && node.name) names.add(node.name.text);
    if (ts.isNamespaceImport(node) || ts.isImportSpecifier(node)) names.add(node.name.text);
    node.forEachChild(collect);
  }
  collect(source);
  const references = identifiers.filter(id => names.has(id.text));
  const symbols = await checker.getSymbolAtLocation(references);
  const bindings = new Map<ts.Identifier, ts.Declaration[]>();
  await Promise.all(symbols.map(async (symbol, index) => {
    if (!symbol) return;
    const declarations = await Promise.all(symbol.declarations.map(handle => handle.resolve()));
    bindings.set(references[index], declarations.filter(declaration => declaration !== undefined));
  }));
  return bindings;
}

function importedFrom(identifier: ts.Identifier, bindings: Bindings): string | undefined {
  for (const part of bindings.get(identifier) ?? []) {
    const statement = ts.isImportClause(part) ? part.parent : ts.isNamespaceImport(part) ? part.parent.parent
      : ts.isImportSpecifier(part) ? part.parent.parent.parent : undefined;
    if (statement && ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      return statement.moduleSpecifier.text;
    }
  }
}

function globalBinding(expression: ts.Expression, name: string, bindings: Bindings): boolean {
  expression = unwrap(expression);
  if (ts.isIdentifier(expression) && expression.text === name) {
    return (bindings.get(expression) ?? []).every((declaration) => declaration.getSourceFile().isDeclarationFile);
  }
  const access = member(expression);
  return name !== "globalThis" && access?.name === name && globalBinding(access.receiver, "globalThis", bindings);
}

function importedObject(expression: ts.Expression, bindings: Bindings): boolean {
  expression = unwrap(expression);
  for (let access = member(expression); access; access = member(expression)) expression = unwrap(access.receiver);
  return ts.isIdentifier(expression) && importedFrom(expression, bindings) !== undefined;
}

async function privateAccess(receiver: ts.Expression, name: string, use: ts.Node, checker: Checker): Promise<boolean> {
  const type = await checker.getTypeAtLocation(unwrap(receiver));
  const property = await checker.getPropertyOfType(type, name);
  const declarations = await Promise.all(property?.declarations.map(handle => handle.resolve()) ?? []);
  return declarations.some((declaration) => {
    if (!declaration || !ts.canHaveModifiers(declaration) || !declaration.getModifiers()?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword)) return false;
    for (let ancestor: ts.Node | undefined = use.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor === declaration.parent) return false;
    }
    return true;
  });
}

function standardModule(expression: ts.Expression, name: string, bindings: Bindings): boolean {
  const target = unwrap(expression);
  return globalBinding(target, name, bindings) || (ts.isIdentifier(target) && importedFrom(target, bindings) === `node:${name}`);
}

function nodeBuiltinMember(target: ts.Expression, module: string, bindings: Bindings): string | undefined {
  const access = member(target);
  if (access && standardModule(access.receiver, module, bindings)) return access.name;
  if (!ts.isIdentifier(target) || importedFrom(target, bindings) !== `node:${module}`) return;
  const binding = bindings.get(target)?.find(ts.isImportSpecifier);
  return binding && (binding.propertyName ?? binding.name).text;
}

async function fileEncoding(options: ts.Expression | undefined, checker: Checker): Promise<string | undefined> {
  if (!options) return undefined;
  const value = unwrap(options);
  if (ts.isStringLiteralLikeNode(value)) return value.text;
  if (ts.isObjectLiteralExpression(value)) {
    const property = value.properties.find((entry) => ts.isPropertyAssignment(entry) &&
      (ts.isIdentifier(entry.name) || ts.isStringLiteralLikeNode(entry.name)) && entry.name.text === "encoding");
    if (property && ts.isPropertyAssignment(property)) return fileEncoding(property.initializer, checker);
  }
  const type = await checker.getTypeAtLocation(value);
  const property = await checker.getPropertyOfType(type, "encoding");
  const encoding = property ? await checker.getTypeOfSymbolAtLocation(property, value) : type;
  if (encoding.isStringLiteralType()) return encoding.value;
}

async function invalidEncoding(node: ts.CallExpression, reading: boolean, checker: Checker) {
  const encoding = await fileEncoding(node.arguments[reading ? 1 : 2], checker);
  const type = reading ? await checker.getContextualType(node) : await checker.getTypeAtLocation(unwrap(node.arguments[1]));
  return (encoding !== undefined || ((type?.flags ?? 0) & TypeFlags.StringLike) !== 0) && !/^utf-?8$/i.test(encoding ?? "");
}

export async function modulePolicyProblems(api: API, root: string, files: string[]): Promise<string[]> {
  if (!files.length) return [];
  const shim = join(root, "backend/bun-shim.d.ts");
  await using program = await api.createProgram(existsSync(shim) ? [...files, shim] : files, {
    target: ScriptTarget.ES2022, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
    skipLibCheck: true, strict: true, types: [],
  });
  const checker = program.getProject().checker;
  const problems: string[] = [];
  for (const file of files) {
    const source = (await program.getSourceFile(file))!;
    const bindings = await fileBindings(source, checker);
    const checks: Promise<string | undefined>[] = [];
    const path = relative(root, file).replaceAll("\\", "/");
    const allowStdout = stdoutEntrypoints.has(path);
    const report = (node: ts.Node, message: string, violation?: Promise<boolean>) => {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const problem = `${path}:${line + 1}:${character + 1} ${message}`;
      checks.push(violation ? violation.then(issue => issue ? problem : undefined) : Promise.resolve(problem));
    };
    const mutation = (target: ts.Expression) => {
      const access = member(unwrap(target));
      if (access && importedObject(access.receiver, bindings)) report(target, "控制面禁止修改导入对象");
    };
    const stdout = (receiver: ts.Expression, name: string) => (
      (name === "stdout" && (standardModule(receiver, "process", bindings) || globalBinding(receiver, "Bun", bindings))) ||
      (consoleOutput.has(name) && standardModule(receiver, "console", bindings))
    );
    const checkDeterminism = (node: ts.CallExpression | ts.NewExpression) => {
      const target = unwrap(node.expression);
      const processMember = nodeBuiltinMember(target, "process", bindings);
      if (!cwdEntrypoints.has(path) && (processMember === "cwd" || processMember === "chdir")) {
        report(node, "控制面工作目录来自配置或调用方参数");
      }
      if (nativeTime.has(path)) return;
      const access = member(target);
      if ((globalBinding(target, "Date", bindings) && (!ts.isNewExpression(node) || !node.arguments?.length)) ||
        (access?.name === "now" && (globalBinding(access.receiver, "Date", bindings) || globalBinding(access.receiver, "performance", bindings))) ||
        (access?.name === "nanoseconds" && globalBinding(access.receiver, "Bun", bindings)) || processMember === "hrtime") {
        report(node, "控制面时间来自注入的 Clock");
      }
      const random = nodeBuiltinMember(target, "crypto", bindings);
      if ((random && randomFunctions.has(random) && (random !== "randomBytes" || !secretEntropy.has(path))) ||
        (access?.name === "random" && globalBinding(access.receiver, "Math", bindings))) {
        report(node, "控制面 ID 来自 IdSource 或 foundation 中的 UUID 生成器");
      }
    };
    const checkFileEncoding = (node: ts.CallExpression) => {
      const target = unwrap(node.expression);
      const method = nodeBuiltinMember(target, "fs", bindings) ?? nodeBuiltinMember(target, "fs/promises", bindings);
      if (!method) return;
      if (fileReads.has(method)) {
        report(node, "控制面文件文本须使用 UTF-8 编码", invalidEncoding(node, true, checker));
      } else if (fileWrites.has(method) && node.arguments[1]) {
        report(node, "控制面文件文本须显式使用 UTF-8 编码", invalidEncoding(node, false, checker));
      }
    };
    const inspect = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) checkDeterminism(node);
      if (ts.isCallExpression(node)) {
        checkFileEncoding(node);
        const method = member(unwrap(node.expression))?.name;
        const statement = node.arguments[0];
        if (method && sqliteMethods.has(method) && statement && ts.isStringLiteralLikeNode(statement) &&
          /\bPRAGMA\s+(?:[\w]+\.)?user_version\s*(?:=|\()/i.test(statement.text)) {
          report(node, "Bun 数据表初始化保留历史 SQLite user_version");
        }
      }
      if (ts.isCatchClause(node) && node.block.statements.every(ts.isEmptyStatement) &&
        !/\/\/[ \t]*[^\s/]|\/\*\s*[^\s*/]/.test(source.text.slice(node.block.getStart(source) + 1, node.block.end - 1))) {
        report(node, "空 catch 必须说明可忽略该错误的原因");
      }
      const access = member(node);
      if (access?.name) {
        const { receiver, name } = access;
        if (ts.isElementAccessExpression(node) || unwrap(receiver) !== receiver) {
          report(node, `控制面禁止绕过私有成员 ${name} 的访问边界`, privateAccess(receiver, name, node, checker));
        }
        if (!allowStdout && stdout(receiver, name)) report(node, "控制面标准输出仅用于命令行和进程入口");
      }
      if (!allowStdout && ts.isImportSpecifier(node)) {
        const name = (node.propertyName ?? node.name).text;
        const module = importedFrom(node.name, bindings);
        if ((module === "node:console" && consoleOutput.has(name)) || (module === "node:process" && name === "stdout")) {
          report(node, "控制面标准输出仅用于命令行和进程入口");
        }
      }
      if (!allowStdout && ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
        for (const item of node.name.elements) {
          const key = item.propertyName ?? item.name;
          if (key && (ts.isIdentifier(key) || ts.isStringLiteralLikeNode(key)) && stdout(node.initializer, key.text)) {
            report(item, "控制面标准输出仅用于命令行和进程入口");
          }
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        mutation(node.left);
      } else if (ts.isDeleteExpression(node)) {
        mutation(node.expression);
      } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        mutation(node.operand);
      } else if (ts.isCallExpression(node) && node.arguments.length) {
        const method = member(unwrap(node.expression));
        if (method?.name) {
          const { receiver, name } = method;
          const reflect = globalBinding(receiver, "Reflect", bindings);
          const object = globalBinding(receiver, "Object", bindings);
          const target = node.arguments[0];
          if (((reflect && reflectMutators.has(name)) || (object && objectMutators.has(name))) && importedObject(target, bindings)) {
            report(node, "控制面禁止修改导入对象");
          }
          const key = node.arguments[1];
          if (key && ts.isStringLiteralLikeNode(key) && reflectiveKeys.has(name) &&
            (reflect || (object && (name === "defineProperty" || name === "getOwnPropertyDescriptor")))) {
            report(node, `控制面禁止绕过私有成员 ${key.text} 的访问边界`, privateAccess(target, key.text, node, checker));
          }
        }
      }
      node.forEachChild(inspect);
    };
    inspect(source);
    for (const problem of await Promise.all(checks)) if (problem) problems.push(problem);
  }
  return problems;
}
