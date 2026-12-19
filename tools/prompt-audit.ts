import { readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "../frontend/node_modules/typescript/lib/typescript.js";
import { browserCapabilityOperations, machineBrowserActions, sessionBrowserActions } from "../backend/src/browser-capabilities";
import { factoryCommands } from "../backend/src/cli";
import { machineDevelopmentOperations } from "../backend/src/machine-development";
import { managementCapabilities } from "../backend/src/management-capabilities";
import { operatorLoginOperation } from "../backend/src/operator-browser-login";
import { operatorSkillOperations } from "../backend/src/operator-skills";
import { platformAuthorityId, platformPromptIds } from "../backend/src/platform-contract";
import { placeholder, prompts, type PromptLibrary, type PromptRecord, type PromptRole } from "../backend/src/prompt-library";
import { promptIndex, skillMirrors } from "./prompt-index";
import { locales, type Locale } from "../shared/locales";

const roles = ["foreman", "operator"] as const;
const baseLanguages = ["zh-CN", "en-US"] as const;
function validProse(locale: Locale, prose: string) {
  switch (locale) {
    case "zh-CN": return /\p{Script=Han}/u.test(prose);
    case "ja-JP": return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(prose);
    case "ko-KR": return /\p{Script=Hangul}/u.test(prose);
    case "ru-RU": return /\p{Script=Cyrillic}/u.test(prose);
    default: return !/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Cyrillic}]/u.test(prose);
  }
}
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const scalar = (v: unknown) => typeof v === "boolean" || typeof v === "string" || typeof v === "number" && Number.isFinite(v);
const same = (a: Iterable<string>, b: Iterable<string>) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const safeSource = /^backend\/(?:[\w.-]+\/)*[\w.-]+\.(?:ts|mjs)$/;

function inspectCode(root: string, library: PromptLibrary) {
  const declarations = new Map<string, Set<string>>();
  const roots = new Set<string>();
  const calls: { path: string; id: string; fields?: string[] }[] = [];
  const domains = { foreman: new Map<string, unknown[]>(), operator: new Map<string, unknown[]>() };
  const taskFields = { foreman: new Set<string>(), operator: new Set<string>() };
  const contractFields = { foreman: new Set<string>(), operator: new Set<string>() };
  const foreman = new Set([...managementCapabilities.values()].filter(c => c.execution.identities.includes("foreman")).map(c => c.op));
  const operator = new Set([...operatorSkillOperations, ...machineDevelopmentOperations, operatorLoginOperation,
    ...browserCapabilityOperations, ...sessionBrowserActions, ...machineBrowserActions]);
  const auxiliary = new Set<string>();
  for (const [command, syntax] of Object.entries(factoryCommands)) for (const usage of syntax) {
    const subcommand = usage.split(" ").filter(Boolean);
    const words = ["factory", command];
    for (const word of subcommand) {
      if (!/^[a-z][a-z-]*$/.test(word)) break;
      words.push(word);
    }
    auxiliary.add(words.join(" "));
  }
  const files = new Set(["platform-contract", "prompt-composition", "prompt-catalog", "operator-program", "foreman", "operator",
    "async-coordinators", "legacy/factoryctl", "objective-worker-mcp", "legacy/change-review", "acp", "harness"]
    .map(file => "backend/src/" + file + ".ts"));
  for (const record of library.records.values()) {
    if (Array.isArray(record?.dependencies?.code)) for (const entry of record.dependencies.code) {
      if (text(entry?.path) && safeSource.test(entry.path) && !entry.path.includes("..")) files.add(entry.path);
    }
  }
  for (const path of files) {
    let source: ts.SourceFile;
    try {
      const local = relative(realpathSync(root), realpathSync(resolve(root, path))).replaceAll("\\", "/");
      if (!local.startsWith("backend/")) continue;
      source = ts.createSourceFile(path, read(root, path), ts.ScriptTarget.Latest, true);
    } catch { continue; } // An unresolved file cannot satisfy any code dependency.
    const names = new Set<string>();
    declarations.set(path, names);
    const composition = path === "backend/src/prompt-composition.ts";
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node)
        || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isTypeAliasDeclaration(node)
        || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) {
        if (node.name && ts.isIdentifier(node.name)) names.add(node.name.text);
      }
      if (ts.isStringLiteralLike(node) && library.records.has(node.text) && !ts.isLiteralTypeNode(node.parent)) roots.add(node.text);
      if (composition && ts.isFunctionDeclaration(node)) {
        const role = roles.find(role => node.name?.text === role + "Contract");
        const type = node.parameters[1]?.type;
        if (role && type && ts.isTypeLiteralNode(type)) for (const field of type.members) {
          if (!ts.isPropertySignature(field) || !ts.isIdentifier(field.name) || !field.type) continue;
          if (field.type.kind === ts.SyntaxKind.BooleanKeyword) domains[role].set(field.name.text, [true, false]);
          if (ts.isUnionTypeNode(field.type)) domains[role].set(field.name.text, field.type.types.flatMap(t =>
            ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? [t.literal.text] : []));
        }
      }
      if (path.endsWith("/operator-program.ts") && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && node.name.text === "nextAction" && node.initializer) {
        const values = (v: ts.Expression): string[] => ts.isConditionalExpression(v)
          ? [...values(v.whenTrue), ...values(v.whenFalse)] : ts.isStringLiteral(v) ? [v.text] : [];
        domains.operator.set("execution.nextAction", values(node.initializer));
      }
      if (ts.isCallExpression(node)) {
        const fn = node.expression;
        const first = node.arguments[0];
        const name = ts.isIdentifier(fn) ? fn.text : composition && fn.getText(source) === "library.render" ? "renderPrompt" : "";
        if (["renderPrompt", "promptText", "operatorFeedback"].includes(name)) {
          const key = node.arguments[name === "promptText" ? 1 : 0];
          const input = node.arguments[name === "operatorFeedback" ? 1 : 2];
          const fields = !input ? [] : ts.isObjectLiteralExpression(input) && !input.properties.some(ts.isSpreadAssignment)
            ? input.properties.flatMap(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? [p.name.text] : []) : undefined;
          const capture = (v: ts.Expression) => {
            if (ts.isConditionalExpression(v)) { capture(v.whenTrue); capture(v.whenFalse); }
            if (!ts.isStringLiteralLike(v)) return;
            const id = (name === "operatorFeedback" ? "operator." : "") + v.text;
            roots.add(id);
            calls.push({ path, id, fields });
          };
          if (key) capture(key);
        }
        if (ts.isPropertyAccessExpression(fn) && first) {
          // Only literal dispatch tables checked against the received op count as registrations.
          if (path.endsWith("/platform-contract.ts") && fn.name.text === "includes" && ts.isArrayLiteralExpression(fn.expression)
            && ts.isIdentifier(first) && first.text === "op") {
            for (const item of fn.expression.elements) if (ts.isStringLiteral(item)) operator.add(item.text);
          }
          if (composition && ["contract", "render"].includes(fn.name.text)) {
            const task = fn.name.text === "render";
            const role = roles.find(key => task ? first.getText(source) === "library.manifest.roles." + key + ".task"
              : ts.isStringLiteral(first) && first.text === key);
            const inputs = node.arguments[task ? 2 : 3];
            if (role && inputs && ts.isObjectLiteralExpression(inputs)) for (const property of inputs.properties) {
              if (property.name && ts.isIdentifier(property.name)) (task ? taskFields : contractFields)[role].add(property.name.text);
            }
          }
        }
      }
      if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && ts.isStringLiteral(node.right)
        && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) {
        const key = node.left.text, value = node.right.text;
        if (path.endsWith("/platform-contract.ts") && key === "op") operator.add(value);
        if (path.endsWith("/legacy/factoryctl.ts") && key === "command") operator.add("factoryctl " + value);
        // These auxiliary protocols have separate MCP tools and event/mailbox handlers.
        if (path.endsWith("/objective-worker-mcp.ts") && key === "tool" && value.startsWith("run_")
          || path.endsWith("/legacy/change-review.ts") && ["op", "type"].includes(key)
          || path.endsWith("/acp.ts") && key === "method" && value.startsWith("mao.")) auxiliary.add(value);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const role of roles) {
    roots.add(platformAuthorityId(role));
    for (const id of Object.values(platformPromptIds(role))) roots.add(id);
  }
  return { roots, calls, declarations, domains, taskFields, contractFields, foreman, operator, auxiliary };
}

export function auditPrompts(library: PromptLibrary = prompts, root = process.cwd()): { problems: string[]; warnings: string[]; count: number } {
  const problems: string[] = [], warnings: string[] = [];
  const report = (where: string, issue: string) => { problems.push(where + ": " + issue); };
  const shape = (where: string, value: unknown, keys: readonly string[]) => {
    if (!object(value) || !same(Object.keys(value), keys)) {
      report(where, "expected fields " + keys.join(", "));
      return false;
    }
    return true;
  };
  const strings = (where: string, value: unknown, nonempty = false): string[] => {
    if (!Array.isArray(value) || !value.every(text) || nonempty && !value.length || new Set(value).size !== value.length) {
      report(where, "expected unique nonblank strings" + (nonempty ? " in a nonempty list" : ""));
      return [];
    }
    return value;
  };
  try {
    if (promptIndex(root) !== read(root, "backend/src/prompt-resources.ts")) report("prompt index", "stale, run bun run prompt:index");
  } catch { report("prompt index", "missing or invalid files"); }
  const code = inspectCode(root, library);
  for (const mirror of skillMirrors) {
    code.roots.add(mirror.id);
    const record = library.records.get(mirror.id);
    const output = "skills/" + mirror.name + "/SKILL.md";
    let onDisk: string | undefined;
    try { onDisk = read(root, output); } catch { /* reported below */ }
    if (!record || library.paths.get(mirror.id) !== mirror.source || !text(record.content?.[mirror.locale])
      || record.content[mirror.locale].trimEnd() + "\n" !== onDisk) report(output, "stale skill mirror, run bun run prompt:index");
    for (const locale of baseLanguages) {
      const content = record?.content?.[locale];
      if (!text(content) || !content.startsWith("---\nname: " + mirror.name + "\n") || content.includes("{{")) {
        report(mirror.id, "invalid standalone skill for " + locale);
      }
    }
  }
  const valid = new Map<string, PromptRecord>();
  const native = new Set(strings("native prompts", library.manifest.locales?.native, true));
  for (const id of native) if (!library.records.has(id)) report(id, "missing native prompt");
  for (const id of ["shared.harness", "foreman.identity", "foreman.contract", "foreman.planContract",
    "foreman.readOnlyContract", "operator.contract", "operator.developerContract"]) {
    if (!native.has(id)) report(id, "role instructions must support all languages");
  }
  const includes = new Map<string, Set<string>>();
  const direct = new Map<string, Set<string>>();
  const skillNames = new Map<string, boolean>();
  for (const [id, p] of library.records) {
    const languages = native.has(id) ? locales : baseLanguages;
    if (!shape(id, p, ["id", "version", "metadata", "description", "behavior", "activation", "dependencies", "content"])) continue;
    if (!text(p.id) || !/^[a-z][\w.-]*$/.test(p.id) || id !== p.id || !Number.isSafeInteger(p.version) || p.version < 1) report(id, "invalid id or version");
    if (!shape(id + ".metadata", p.metadata, ["role", "name", "category"])
      || !shape(id + ".description", p.description, ["scenario", "purpose", "expected_effect"])
      || !shape(id + ".behavior", p.behavior, ["expected", "prohibited"])
      || !shape(id + ".activation", p.activation, ["all"])
      || !shape(id + ".dependencies", p.dependencies, ["prompts", "skills", "context", "capabilities", "code"])
      || !shape(id + ".content", p.content, languages)) continue;
    const role = p.metadata.role;
    if (![...roles, "shared"].includes(role) || !text(p.metadata.name) || !text(p.metadata.category)) report(id, "invalid metadata or role");
    if (!Object.values(p.description).every(text)) report(id, "missing natural language description");
    strings(id + ".behavior.expected", p.behavior.expected, true);
    strings(id + ".behavior.prohibited", p.behavior.prohibited, true);
    const deps = p.dependencies;
    const context = strings(id + ".context", deps.context);
    const refs = strings(id + ".prompts", deps.prompts);
    if (!Array.isArray(deps.code) || !deps.code.length) report(id, "missing code dependencies");
    else for (const c of deps.code) {
      if (!shape(id + ".code", c, ["path", "symbol", "purpose"])) continue;
      if (!text(c.purpose) || !text(c.path) || !text(c.symbol) || !code.declarations.get(c.path)?.has(c.symbol)) {
        report(id, "missing declaration or purpose " + c.path + "#" + c.symbol);
      }
    }
    for (const name of strings(id + ".skills", deps.skills)) {
      if (!skillNames.has(name)) {
        let declared = false;
        if (/^[a-z][a-z0-9-]+$/.test(name)) try {
          const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(read(root, "skills/" + name + "/SKILL.md"));
          const metadata = header && Bun.YAML.parse(header[1]);
          declared = object(metadata) && metadata.name === name;
        } catch { /* a missing or malformed SKILL.md is unavailable */ }
        skillNames.set(name, declared);
      }
      if (!skillNames.get(name) || roles.some(other => role !== "shared" && role !== other && name === "mao-" + other)) {
        report(id, "unavailable skill " + name);
      }
    }
    for (const capability of strings(id + ".capabilities", deps.capabilities)) {
      const available = role === "shared" ? code.foreman.has(capability) || code.operator.has(capability) || code.auxiliary.has(capability)
        : role === "foreman" ? code.foreman.has(capability) : code.operator.has(capability);
      if (!available) report(id, "unregistered capability for " + role + " " + capability);
    }
    if (!Array.isArray(p.activation.all) || !p.activation.all.every(rule => object(rule) && text(rule.field)
      && (typeof rule.exists === "boolean" ? same(Object.keys(rule), ["field", "exists"])
        : scalar(rule.equals) && same(Object.keys(rule), ["field", "equals"])))) {
      report(id, "invalid activation.all rule");
      continue;
    }
    const clauses = new Set<string>();
    for (const rule of p.activation.all) {
      if (clauses.has(rule.field)) report(id, "duplicate or conflicting activation " + rule.field);
      clauses.add(rule.field);
    }
    if (!Array.isArray(deps.context) || !Array.isArray(deps.prompts)) continue;
    const fragments = new Set<string>(), variables = new Set<string>();
    let previous: string[] | undefined;
    for (const locale of languages) {
      const body = p.content[locale];
      if (!text(body)) { report(id, "missing translation " + locale); continue; }
      const tokens: string[] = [];
      const prose = body.replace(placeholder, (_, include: string, key: string) => {
        tokens.push(include + key);
        (include ? fragments : variables).add(key);
        return "";
      });
      if (prose.includes("{{")) report(id, "malformed placeholder in " + locale);
      if (prose.trim() && !validProse(locale, prose)) report(id, "unexpected language in " + locale);
      if (locale !== "en-US" && prose.trim() && body.trim() === p.content["en-US"]?.trim()) {
        report(id, "English copy in " + locale);
      }
      if (previous && !same(previous, tokens)) report(id, "locale placeholder mismatch");
      previous = tokens;
    }
    for (const child of fragments) if (!refs.includes(child)) report(id, "undeclared prompt include " + child);
    for (const key of variables) if (!context.includes(key)) report(id, "undeclared context field " + key);
    valid.set(id, p);
    includes.set(id, fragments);
    direct.set(id, variables);
  }

  // Logical dependencies (e.g. a layout composed in code) participate in cycle checks.
  // Only inline includes inherit the enclosing template's context.
  const done = new Set<string>();
  const walk = (id: string, chain: string[]) => {
    if (done.has(id)) return;
    if (chain.includes(id)) { report(id, "cyclic prompt dependency " + [...chain, id].join(" -> ")); return; }
    const record = valid.get(id);
    if (!record) return;
    for (const childId of record.dependencies.prompts) {
      const child = valid.get(childId);
      if (!child) { report(id, "missing prompt dependency " + childId); continue; }
      if (child.metadata.role !== "shared" && child.metadata.role !== record.metadata.role) report(id, "role conflict with " + childId);
      walk(childId, [...chain, id]);
      if (includes.get(id)?.has(childId)) {
        for (const field of child.dependencies.context) direct.get(id)?.add(field);
        for (const rule of child.activation.all) direct.get(id)?.add(rule.field);
      }
    }
    if (!same(direct.get(id)!, record.dependencies.context)) report(id, "context must match template inputs " + [...direct.get(id)!].join(", "));
    done.add(id);
  };
  for (const id of valid.keys()) walk(id, []);
  for (const { path, id, fields } of code.calls) {
    const record = valid.get(id);
    if (!record) report(path, "missing prompt " + id);
    else if (fields) for (const field of record.dependencies.context) {
      if (!fields.includes(field)) report(path, "missing context field " + id + "." + field);
    }
  }

  const manifest = library.manifest;
  if (!shape("manifest", manifest, ["schema_version", "locales", "roles"]) || manifest.schema_version !== 1
    || !shape("locales", manifest.locales, ["default", "supported", "native"]) || !locales.includes(manifest.locales.default)
    || !same(strings("supported locales", manifest.locales.supported), locales)) report("manifest", "invalid schema or locales");
  if (shape("roles", manifest?.roles, roles)) for (const role of roles) {
    const plan = manifest.roles[role];
    if (!shape(role, plan, ["description", "facts", "task", "contract"])) continue;
    const facts = strings(role + ".facts", plan.facts, true);
    const domain = code.domains[role];
    if (!same(facts, domain.keys())) report(role, "facts do not match coordinator " + [...domain.keys()].join(", "));
    if (!text(plan.description)) report(role, "missing role description");
    const task = valid.get(plan.task);
    if (!task || task.metadata.role !== role || task.metadata.category !== "layout") report(role, "missing or incompatible task " + plan.task);
    else if (!same(task.dependencies.context, code.taskFields[role])) report(role, "task context must match supplied fields " + [...code.taskFields[role]].join(", "));
    code.roots.add(plan.task);
    if (!Array.isArray(plan.contract) || !plan.contract.length) { report(role, "empty role contract"); continue; }
    const seen = new Set<string>();
    const modes = new Set(domain.get("mode"));
    for (const entry of plan.contract) {
      if (!entry || !text(entry.id) || !shape(role + ".contract", entry, "when" in entry ? ["id", "when"] : ["id"])
        || "when" in entry && !object(entry.when)) { report(role, "invalid contract entry"); continue; }
      const { id, when = {} } = entry;
      const record = valid.get(id);
      if (!record) { report(role, "missing contract prompt " + id); continue; }
      if (record.metadata.role !== role && record.metadata.role !== "shared") report(role, "role conflict with " + id);
      if (seen.has(id)) report(role, "duplicate contract prompt " + id);
      seen.add(id);
      code.roots.add(id);
      for (const field of record.dependencies.context) if (!code.contractFields[role].has(field)) report(id, "unavailable contract field " + field);
      const conditions = new Map<string, unknown[]>();
      for (const [field, value] of Object.entries(when)) {
        const options = Array.isArray(value) ? value : [value];
        if (!facts.includes(field) || !options.length || !options.every(v => scalar(v) && domain.get(field)?.includes(v))) {
          report(id, "invalid when field or value " + field);
        }
        conditions.set(field, options);
      }
      for (const rule of record.activation.all) {
        const field = rule.field;
        const options = conditions.get(field) ?? domain.get(field) ?? [];
        const allowed = options.filter(value => rule.exists !== undefined ? rule.exists === (value != null && value !== "") : value === rule.equals);
        if (!facts.includes(field) || !allowed.length && !(rule.exists === false && !conditions.has(field) && field === "execution.nextAction")) {
          report(id, "unknown or contradictory activation " + field);
        }
        conditions.set(field, allowed);
      }
      if ([...conditions.keys()].every(k => k === "mode")) for (const mode of conditions.get("mode") ?? domain.get("mode") ?? []) modes.delete(mode);
    }
    if (modes.size) report(role, "no default contract for modes " + [...modes].join(", "));
  }
  const reachable = new Set<string>();
  const mark = (id: string) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const child of valid.get(id)?.dependencies.prompts ?? []) mark(child);
  };
  for (const id of code.roots) mark(id);
  for (const id of valid.keys()) if (!reachable.has(id)) warnings.push(id + ": no static entry point found");
  return { problems, warnings, count: library.records.size };
}

if (import.meta.main) {
  const result = auditPrompts();
  console.log(JSON.stringify(result, null, 2));
  if (result.problems.length) process.exitCode = 1;
}
