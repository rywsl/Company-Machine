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

export class MrlKernelError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "MrlKernelError"; }
}

type Type = { kind: "name"; name: string } | { kind: "app"; name: string; args: Type[] };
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
const typeName = (type: Type): string => type.kind === "name" ? type.name : `${type.name} ${type.args.map(typeName).join(" ")}`;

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
      this.checkTerm(definition.body, new Map([...definition.params.map(item => [item.name, item.type] as const), [definition.name, definition.result]]), definition.result);
      this.definitions.set(definition.name, definition);
    }
    for (const theorem of module.theorems) {
      this.checkTheorem(theorem); this.theorems.set(theorem.name, theorem);
    }
  }
  hasTheorem(name: string) { return this.theorems.has(name); }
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
    const proposition = this.normalize(substitute(theorem.proposition, new Map()));
    if (proposition.kind !== "app" || proposition.fn.kind !== "var" || proposition.fn.name !== "Eq" || proposition.args.length !== 2) {
      if (theorem.proof === "decide" && this.isClosedBool(proposition)) return;
      throw new MrlKernelError("MRL-KERNEL-PROOF", `theorem ${theorem.name} is not a supported proposition`);
    }
    if (theorem.proof === "rfl" && !this.equal(proposition.args[0], proposition.args[1])) throw new MrlKernelError("MRL-KERNEL-PROOF", `rfl failed for ${theorem.name}`);
    if (theorem.proof === "decide" && !this.isClosedBool(proposition)) throw new MrlKernelError("MRL-KERNEL-PROOF", `decide requires a closed boolean proposition`);
  }
  private isClosedBool(term: Term): boolean { const value = this.normalize(term); return value.kind === "bool" && value.value; }
  private checkStructuralRecursion(definition: Definition): void {
    const body = JSON.stringify(definition.body); if (!body.includes(definition.name)) return;
    if (!definition.params.length) throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} has no structural parameter`);
    if (definition.body.kind !== "match") throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} must match its first argument`);
    const first = definition.params[0].name;
    if (definition.body.scrutinee.kind !== "var" || definition.body.scrutinee.name !== first) throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive definition ${definition.name} must match ${first}`);
    for (const item of definition.body.cases) if (JSON.stringify(item.body).includes(`${definition.name} ${first}`)) throw new MrlKernelError("MRL-KERNEL-TERMINATION", `recursive call in ${definition.name} does not use a smaller pattern`);
  }
  private checkTerm(term: Term, scope: Map<string, Type>, expected: Type): void {
    if (term.kind === "var") { if (!scope.has(term.name) && !this.definitions.has(term.name)) throw new MrlKernelError("MRL-KERNEL-UNBOUND", `unbound name ${term.name}`); return; }
    if (term.kind === "nat" && expected.name !== "Nat") throw new MrlKernelError("MRL-KERNEL-TYPE", "natural literal requires Nat");
    if (term.kind === "bool" && expected.name !== "Bool") throw new MrlKernelError("MRL-KERNEL-TYPE", "boolean literal requires Bool");
    if (term.kind === "app") { this.checkTerm(term.fn, scope, expected); for (const arg of term.args) this.checkTerm(arg, scope, { kind: "name", name: "Type" }); return; }
    if (term.kind === "match") { this.checkTerm(term.scrutinee, scope, { kind: "name", name: "Type" }); for (const item of term.cases) this.checkTerm(item.body, scope, expected); }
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
