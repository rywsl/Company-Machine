/**
 * MRL Core Kernel, stage 1.
 *
 * This is a deliberately small, deterministic dependent-type-free core that
 * follows Lean's surface shape. It supports modules/imports, algebraic data,
 * typed definitions with structural Nat recursion, pattern matching, and
 * theorem declarations proved by definitional equality (`by rfl`) or closed
 * boolean decision (`by decide`). It is a kernel boundary for MAO policies,
 * not a claim of Lean4 language compatibility.
 */

import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { elaborateTheorem, parseProofTerm, type ElaboratedProof, type ProofTheorem } from "./proof-terms";
import { parseDependentTerm } from "./dependent";
import type { DependentContext, DependentGlobals } from "./dependent";
import { MrlKernelError } from "./errors";
export { MrlKernelError } from "./errors";

type Type = { kind: "name"; name: string } | { kind: "app"; name: string; args: Type[] } | { kind: "fn"; params: Type[]; result: Type };
type Pattern = { kind: "ctor"; name: string; args: string[] } | { kind: "wild"; name?: string };
type Term =
  | { kind: "var"; name: string }
  | { kind: "nat"; value: bigint }
  | { kind: "bool"; value: boolean }
  | { kind: "app"; fn: Term; args: Term[] }
  | { kind: "match"; scrutinee: Term; cases: Array<{ pattern: Pattern; body: Term }> };

type Constructor = { name: string; fields: Array<{ name: string; type: Type }> };
type Inductive = { name: string; constructors: Constructor[] };
type Definition = { name: string; params: Array<{ name: string; type: Type }>; result: Type; body: Term };
type Theorem = { name: string; params: Array<{ name: string; type: Type }>; proposition: Term; proof: "rfl" | "decide" };

export type KernelModule = {
  name: string;
  imports: string[];
  inductives: Inductive[];
  definitions: Definition[];
  theorems: Theorem[];
};

type Token = string;
const tokenise = (source: string): Token[] => source
  .replace(/--.*$/gm, "")
  .match(/=>|:=|[A-Za-z_][A-Za-z0-9_.]*|[0-9]+|[(){}:,|]/g) ?? [];

class TermParser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}
  peek() { return this.tokens[this.i]; }
  take(expected?: string) {
    const token = this.tokens[this.i++];
    if (!token || expected && token !== expected) throw new MrlKernelError("MRL-KERNEL-SYNTAX", `expected ${expected ?? "token"}`);
    return token;
  }
  parse(): Term { return this.parseMatch(); }
  private parseMatch(): Term {
    if (this.peek() !== "match") return this.parseApplication();
    this.take("match"); const scrutinee = this.parseApplication(); this.take("with");
    const cases: Array<{pattern: Pattern; body: Term}> = [];
    while (this.peek() === "|") {
      this.take("|"); const ctor = this.take();
      if (ctor === "_") cases.push({ pattern: { kind: "wild" }, body: this.parseMatch() });
      else {
        const args: string[] = [];
        while (this.peek() && this.peek() !== "=>" && this.peek() !== "|") args.push(this.take());
        this.take("=>"); cases.push({ pattern: { kind: "ctor", name: ctor, args }, body: this.parseMatch() });
      }
    }
    return { kind: "match", scrutinee, cases };
  }
  private parseApplication(): Term {
    let term = this.parseAtom(); const args: Term[] = [];
    while (this.peek() && !["|", ")", "=>", "with"].includes(this.peek())) args.push(this.parseAtom());
    return args.length ? { kind: "app", fn: term, args } : term;
  }
  private parseAtom(): Term {
    const token = this.take();
    if (token === "(") { const value = this.parseMatch(); this.take(")"); return value; }
    if (/^[0-9]+$/.test(token)) return { kind: "nat", value: BigInt(token) };
    if (token === "true" || token === "false") return { kind: "bool", value: token === "true" };
    return { kind: "var", name: token };
  }
}

const parseType = (text: string): Type => {
  const tokens = tokenise(text); if (!tokens.length) throw new MrlKernelError("MRL-KERNEL-TYPE", "empty type");
  return tokens.length === 1 ? { kind: "name", name: tokens[0] } : { kind: "app", name: tokens[0], args: tokens.slice(1).map(name => ({ kind: "name", name })) };
};
const parseTerm = (text: string): Term => new TermParser(tokenise(text)).parse();
const typeName = (type: Type): string => {
  if (type.kind === "name") return type.name;
  if (type.kind === "fn") return `(${type.params.map(typeName).join(",")}) -> ${typeName(type.result)}`;
  return `${type.name} ${type.args.map(typeName).join(" ")}`;
};

const typeEqual = (left: Type, right: Type): boolean => {
  if (left.kind !== right.kind) return false;
  if (left.kind === "name" && right.kind === "name") return left.name === right.name;
  if (left.kind === "app" && right.kind === "app") return left.name === right.name && left.args.length === right.args.length && left.args.every((item, index) => typeEqual(item, right.args[index]));
  return left.kind === "fn" && right.kind === "fn" && left.params.length === right.params.length && left.params.every((item, index) => typeEqual(item, right.params[index])) && typeEqual(left.result, right.result);
};

const callableType = (definition: Definition): Type => ({ kind: "fn", params: definition.params.map(item => item.type), result: definition.result });

function splitTopLevel(text: string, delimiter: string): [string, string] | undefined {
  let depth = 0;
  for (let i = 0; i <= text.length - delimiter.length; i++) {
    if (text[i] === "(") depth++; else if (text[i] === ")") depth--;
    if (depth === 0 && text.slice(i, i + delimiter.length) === delimiter) return [text.slice(0, i), text.slice(i + delimiter.length)];
  }
}

function parseParams(text: string): Array<{ name: string; type: Type }> {
  const params: Array<{ name: string; type: Type }> = [];
  const re = /\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^)]*)\)/g; let match: RegExpExecArray | null;
  while ((match = re.exec(text))) params.push({ name: match[1], type: parseType(match[2].trim()) });
  return params;
}

function substitute(term: Term, values: Map<string, Term>): Term {
  if (term.kind === "var") return values.get(term.name) ?? term;
  if (term.kind === "app") return { ...term, fn: substitute(term.fn, values), args: term.args.map(arg => substitute(arg, values)) };
  if (term.kind === "match") return { ...term, scrutinee: substitute(term.scrutinee, values), cases: term.cases.map(item => ({ ...item, body: substitute(item.body, values) })) };
  return term;
}

function isNatSucc(term: Term): { value: Term } | undefined {
  if (term.kind === "app" && term.fn.kind === "var" && term.fn.name.endsWith(".succ") && term.args.length === 1) return { value: term.args[0] };
}

function containsDefinitionReference(term: Term, definitionName: string): boolean {
  if (term.kind === "var") return term.name === definitionName;
  if (term.kind === "nat" || term.kind === "bool") return false;
  if (term.kind === "app") return containsDefinitionReference(term.fn, definitionName) || term.args.some(arg => containsDefinitionReference(arg, definitionName));
  return containsDefinitionReference(term.scrutinee, definitionName) || term.cases.some(item => containsDefinitionReference(item.body, definitionName));
}

function recursiveCalls(term: Term, definitionName: string): Term[][] {
  const calls: Term[][] = [];
  const visit = (current: Term): void => {
    if (current.kind === "app") {
      if (current.fn.kind === "var" && current.fn.name === definitionName) calls.push(current.args);
      visit(current.fn);
      current.args.forEach(visit);
      return;
    }
    if (current.kind === "match") {
      visit(current.scrutinee);
      current.cases.forEach(item => visit(item.body));
    }
  };
  visit(term);
  return calls;
}

function equalityParts(term: Term): { left: Term; right: Term } | undefined {
  if (term.kind !== "app" || term.fn.kind !== "var" || term.fn.name !== "Eq" || term.args.length !== 2) return undefined;
  return { left: term.args[0], right: term.args[1] };
}

export class MrlKernel {
  private readonly inductives = new Map<string, Inductive>();
  private readonly definitions = new Map<string, Definition>();
  private readonly theorems = new Map<string, Theorem>();
  constructor(modules: KernelModule[] = []) { for (const module of modules) this.add(module); }
  add(module: KernelModule): void {
    if (this.inductives.has(module.name)) throw new MrlKernelError("MRL-KERNEL-DUP", `duplicate module ${module.name}`);
    for (const inductive of module.inductives) {
      if (this.inductives.has(inductive.name)) throw new MrlKernelError("MRL-KERNEL-DUP", `duplicate inductive ${inductive.name}`);
      this.inductives.set(inductive.name, inductive);
    }
    for (const definition of module.definitions) {
      if (this.definitions.has(definition.name)) throw new MrlKernelError("MRL-KERNEL-DUP", `duplicate definition ${definition.name}`);
      this.checkStructuralRecursion(definition);
      this.checkTerm(definition.body, new Map([...definition.params.map(item => [item.name, item.type] as const), [definition.name, callableType(definition)]]), definition.result);
      this.definitions.set(definition.name, definition);
    }
    for (const theorem of module.theorems) {
      this.checkTheorem(theorem); this.theorems.set(theorem.name, theorem);
    }
  }
  hasTheorem(name: string) { return this.theorems.has(name); }
  /** Admit a theorem through the dependent proof-term slice via an opt-in API. */
  checkDependentTheorem(
    theorem: ProofTheorem,
    context?: DependentContext,
    globals?: DependentGlobals,
  ): ElaboratedProof {
    return elaborateTheorem(theorem, context, globals);
  }
  /** Check explicit proof-term text through the dependent proof slice. */
  checkDependentTheoremSource(
    name: string,
    propositionSource: string,
    proofSource: string,
    context?: DependentContext,
    globals?: DependentGlobals,
  ): ElaboratedProof {
    return this.checkDependentTheorem({ name, proposition: parseDependentTerm(propositionSource), proof: parseProofTerm(proofSource) }, context, globals);
  }
  normalize(term: Term, fuel = 1000): Term {
    if (fuel <= 0) throw new MrlKernelError("MRL-KERNEL-FUEL", "normalization fuel exhausted");
    if (term.kind === "app") {
      const fn = this.normalize(term.fn, fuel - 1); const args = term.args.map(arg => this.normalize(arg, fuel - 1));
      if (fn.kind === "var") {
        const definition = this.definitions.get(fn.name);
        if (definition && args.length >= definition.params.length) {
          const values = new Map(definition.params.map((param, i) => [param.name, args[i]]));
          const body = this.normalize(substitute(definition.body, values), fuel - 1);
          return args.length === definition.params.length ? body : { kind: "app", fn: body, args: args.slice(definition.params.length) };
        }
      }
      return { kind: "app", fn, args };
    }
    if (term.kind === "match") {
      const scrutinee = this.normalize(term.scrutinee, fuel - 1); const ctor = scrutinee.kind === "app" && scrutinee.fn.kind === "var" ? scrutinee.fn.name : undefined;
      const selected = term.cases.find(item => item.pattern.kind === "wild" || item.pattern.name === ctor);
      if (!selected) throw new MrlKernelError("MRL-KERNEL-MATCH", "non-exhaustive match");
      if (selected.pattern.kind === "ctor" && scrutinee.kind === "app") {
        const values = new Map<string, Term>(); selected.pattern.args.forEach((name, i) => values.set(name, scrutinee.args[i]));
        return this.normalize(substitute(selected.body, values), fuel - 1);
      }
      return this.normalize(selected.body, fuel - 1);
    }
    return term;
  }
  equal(a: Term, b: Term): boolean { return JSON.stringify(this.normalize(a)) === JSON.stringify(this.normalize(b)); }
  private checkTheorem(theorem: Theorem): void {
    const scope = new Map(theorem.params.map(item => [item.name, item.type] as const));
    const equality = equalityParts(theorem.proposition);
    if (equality) {
      const leftType = this.inferTerm(equality.left, scope);
      const rightType = this.inferTerm(equality.right, scope);
      if (!typeEqual(leftType, rightType)) throw new MrlKernelError("MRL-KERNEL-TYPE", `equality sides have types ${typeName(leftType)} and ${typeName(rightType)}`);
      if (theorem.proof === "rfl" && !this.equal(this.normalize(equality.left), this.normalize(equality.right))) throw new MrlKernelError("MRL-KERNEL-PROOF", `rfl failed for ${theorem.name}`);
      if (theorem.proof === "decide") throw new MrlKernelError("MRL-KERNEL-PROOF", "decide requires a closed boolean proposition");
      return;
    }
    const propositionType = this.inferTerm(theorem.proposition, scope);
    if (theorem.proof === "decide") {
      if (!typeEqual(propositionType, { kind: "name", name: "Bool" }) || !this.isClosedBool(this.normalize(theorem.proposition))) throw new MrlKernelError("MRL-KERNEL-PROOF", "decide requires a closed boolean proposition");
      return;
    }
    throw new MrlKernelError("MRL-KERNEL-PROOF", `theorem ${theorem.name} is not a supported proposition`);
  }
  private isClosedBool(term: Term): boolean { const value = this.normalize(term); return value.kind === "bool" && value.value; }
  private checkStructuralRecursion(definition: Definition): void {
    if (!containsDefinitionReference(definition.body, definition.name)) return;
    if (!definition.params.length) throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} has no structural parameter`);
    if (definition.body.kind !== "match") throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} must match its first argument`);
    const first = definition.params[0].name;
    if (definition.body.scrutinee.kind !== "var" || definition.body.scrutinee.name !== first) throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} must match ${first}`);
    for (const item of definition.body.cases) {
      const smallerNames = item.pattern.kind === "ctor" ? new Set(item.pattern.args) : new Set<string>();
      for (const args of recursiveCalls(item.body, definition.name)) {
        const recursiveArgument = args[0];
        if (!recursiveArgument || recursiveArgument.kind !== "var" || !smallerNames.has(recursiveArgument.name)) {
          throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive call in ${definition.name} does not use a smaller pattern`);
        }
      }
    }
  }
  private findConstructor(name: string): { owner: Inductive; fields: Array<{ name: string; type: Type }> } | undefined {
    const matches: Array<{ owner: Inductive; fields: Array<{ name: string; type: Type }> }> = [];
    for (const owner of this.inductives.values()) {
      for (const constructor of owner.constructors) {
        if (constructor.name === name || `${owner.name}.${constructor.name}` === name) matches.push({ owner, fields: constructor.fields });
      }
    }
    if (matches.length > 1) throw new MrlKernelError("MRL-KERNEL-DUP", `ambiguous constructor ${name}`);
    return matches[0];
  }

  private inferTerm(term: Term, scope: Map<string, Type>): Type {
    if (term.kind === "nat") return { kind: "name", name: "Nat" };
    if (term.kind === "bool") return { kind: "name", name: "Bool" };
    if (term.kind === "var") {
      const local = scope.get(term.name);
      if (local) return local;
      const definition = this.definitions.get(term.name);
      if (definition) return callableType(definition);
      if (term.name === "zero") return { kind: "name", name: "Nat" };
      if (term.name === "true" || term.name === "false") return { kind: "name", name: "Bool" };
      const constructor = this.findConstructor(term.name);
      if (constructor) return constructor.fields.length ? { kind: "fn", params: constructor.fields.map(item => item.type), result: { kind: "name", name: constructor.owner.name } } : { kind: "name", name: constructor.owner.name };
      throw new MrlKernelError("MRL-KERNEL-UNBOUND", `unbound name ${term.name}`);
    }
    if (term.kind === "app") {
      const target = this.inferTerm(term.fn, scope);
      if (target.kind !== "fn") throw new MrlKernelError("MRL-KERNEL-APPLY", `${typeName(target)} is not callable`);
      if (term.args.length > target.params.length) throw new MrlKernelError("MRL-KERNEL-ARITY", `call expects at most ${target.params.length} argument(s)`);
      for (let index = 0; index < term.args.length; index += 1) {
        const actual = this.inferTerm(term.args[index], scope);
        const expected = target.params[index];
        if (!typeEqual(actual, expected)) throw new MrlKernelError("MRL-KERNEL-TYPE", `argument ${index + 1} has type ${typeName(actual)}, expected ${typeName(expected)}`);
      }
      if (term.args.length < target.params.length) return { kind: "fn", params: target.params.slice(term.args.length), result: target.result };
      return target.result;
    }
    const scrutineeType = this.inferTerm(term.scrutinee, scope);
    let branchType: Type | undefined;
    for (const item of term.cases) {
      const caseScope = new Map(scope);
      if (item.pattern.kind === "ctor") {
        const constructor = this.findConstructor(item.pattern.name);
        if (!constructor || !typeEqual(scrutineeType, { kind: "name", name: constructor.owner.name })) throw new MrlKernelError("MRL-KERNEL-MATCH", `constructor ${item.pattern.name} does not match scrutinee type ${typeName(scrutineeType)}`);
        if (item.pattern.args.length !== constructor.fields.length) throw new MrlKernelError("MRL-KERNEL-ARITY", `pattern ${item.pattern.name} expects ${constructor.fields.length} binder(s)`);
        item.pattern.args.forEach((name, index) => caseScope.set(name, constructor.fields[index].type));
      } else if (item.pattern.name) caseScope.set(item.pattern.name, scrutineeType);
      const current = this.inferTerm(item.body, caseScope);
      if (!branchType) branchType = current;
      else if (!typeEqual(branchType, current)) throw new MrlKernelError("MRL-KERNEL-TYPE", "match branches have different types");
    }
    if (!branchType) throw new MrlKernelError("MRL-KERNEL-MATCH", "match has no branches");
    return branchType;
  }

  private checkTerm(term: Term, scope: Map<string, Type>, expected: Type): void {
    const actual = this.inferTerm(term, scope);
    if (!typeEqual(actual, expected)) throw new MrlKernelError("MRL-KERNEL-TYPE", `term has type ${typeName(actual)}, expected ${typeName(expected)}`);
  }
}

export function parseKernelModule(source: string): KernelModule {
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean); const name = lines.find(line => line.startsWith("module "))?.slice(7).replace(/\.$/, "").trim();
  if (!name) throw new MrlKernelError("MRL-KERNEL-SYNTAX", "module declaration is required");
  const module: KernelModule = { name, imports: [], inductives: [], definitions: [], theorems: [] };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; if (line.startsWith("import ")) { module.imports.push(line.slice(7).replace(/\.$/, "").trim()); continue; }
    const inductive = /^inductive\s+([A-Za-z_][\w.]*)\s+where$/.exec(line);
    if (inductive) { const constructors: Constructor[] = []; while (i + 1 < lines.length && lines[i + 1].startsWith("|")) { const item = lines[++i].slice(1).trim(); const match = /^([\w.]+)(.*)$/.exec(item)!; constructors.push({ name: match[1], fields: parseParams(match[2]) }); } module.inductives.push({ name: inductive[1], constructors }); continue; }
    const declaration = /^(def|theorem)\s+([A-Za-z_][\w.]*)\s*((?:\([^)]*\)\s*)*)\s*:\s*([^:=]+)\s*:=\s*(.*)$/.exec(line);
    if (!declaration) continue;
    const [, kind, itemName, paramsText, resultText, bodyText] = declaration; const params = parseParams(paramsText); const result = parseType(resultText.trim());
    if (kind === "def") module.definitions.push({ name: itemName, params, result, body: parseTerm(bodyText) });
    else { const proof = /by\s+(rfl|decide)/.exec(bodyText)?.[1] as "rfl" | "decide" | undefined; if (!proof) throw new MrlKernelError("MRL-KERNEL-PROOF", `theorem ${itemName} needs by rfl or by decide`); const proposition = parseTerm(resultText.trim()); module.theorems.push({ name: itemName, params, proposition, proof }); }
  }
  return module;
}

export type KernelModuleResolverOptions = {
  root: string;
  entries: string[];
};

function modulePath(root: string, name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) {
    throw new MrlKernelError("MRL-KERNEL-IMPORT", `invalid module name ${name}`);
  }
  const candidate = resolve(root, ...name.split(".")) + ".mrl";
  const rel = relative(root, candidate);
  if (rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new MrlKernelError("MRL-KERNEL-IMPORT", `module escapes resolver root: ${name}`);
  }
  return candidate;
}

async function fileExists(path: string): Promise<boolean> {
  try { await readFile(path, "utf8"); return true; } catch { return false; }
}

/** Resolve a closed kernel module graph from a directory. Imports are loaded
 * by module name, each module is read once, and cycles are rejected before the
 * kernel receives the declarations. */
export async function resolveKernelModules(options: KernelModuleResolverOptions): Promise<KernelModule[]> {
  const root = resolve(options.root);
  if (!Array.isArray(options.entries) || !options.entries.length) {
    throw new MrlKernelError("MRL-KERNEL-IMPORT", "at least one module entry is required");
  }
  const loaded = new Map<string, KernelModule>();
  const loadedFiles = new Map<string, string>();
  const visiting = new Set<string>();
  const visit = async (fileOrName: string): Promise<void> => {
    const file = isAbsolute(fileOrName) || fileOrName.includes(sep) || fileOrName.endsWith(".mrl")
      ? resolve(fileOrName)
      : modulePath(root, fileOrName);
    if (!file.startsWith(root + sep) && file !== root) {
      throw new MrlKernelError("MRL-KERNEL-IMPORT", `module path escapes resolver root: ${fileOrName}`);
    }
    const source = await readFile(file, "utf8").catch(() => {
      throw new MrlKernelError("MRL-KERNEL-IMPORT", `module file not found: ${fileOrName}`);
    });
    const module = parseKernelModule(source);
    const previousFile = loadedFiles.get(module.name);
    if (previousFile) {
      if (previousFile === file) return;
      throw new MrlKernelError("MRL-KERNEL-DUP", `duplicate module ${module.name}`);
    }
    if (visiting.has(module.name)) throw new MrlKernelError("MRL-KERNEL-IMPORT", `cyclic import: ${module.name}`);
    visiting.add(module.name);
    for (const imported of module.imports) {
      const importedFile = modulePath(root, imported);
      if (!await fileExists(importedFile)) throw new MrlKernelError("MRL-KERNEL-IMPORT", `module file not found: ${imported}`);
      await visit(importedFile);
    }
    visiting.delete(module.name);
    loadedFiles.set(module.name, file);
    loaded.set(module.name, module);
  };
  for (const entry of options.entries) await visit(entry);
  return [...loaded.values()];
}
