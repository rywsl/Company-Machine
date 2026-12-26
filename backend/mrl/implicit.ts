/**
 * MRL implicit-argument and type-class Stage 6 vertical slice.
 *
 * This elaborator keeps declaration parameters explicit in the checked term
 * while allowing callers to omit ordinary implicit and instance parameters.
 * It uses first-order unification over the Stage 3 DTerm language and a
 * deterministic priority-based instance table. This is a bounded slice and
 * does not claim complete Lean4 semantics.
 */

import { MrlKernelError } from "./kernel";
import {
  dependentEqual,
  dependentPrelude,
  inferDependentType,
  normalizeDependent,
  parseDependentTerm,
  substituteDependent,
  type DTerm,
  type DependentGlobals,
} from "./dependent";

export type ImplicitParameter = {
  name: string;
  type: DTerm;
  implicit?: boolean;
  instanceOf?: string;
};

export type ImplicitDeclaration = {
  name: string;
  params: ImplicitParameter[];
  result: DTerm;
};

export type TypeClassDeclaration = { name: string; parameter?: string };

export type TypeClassInstance = {
  name: string;
  className: string;
  target: DTerm;
  value: DTerm;
  priority?: number;
};

export type ElaborationEnvironment = {
  globals?: DependentGlobals;
  declarations?: ImplicitDeclaration[];
  classes?: TypeClassDeclaration[];
  instances?: TypeClassInstance[];
};

export type ElaboratedArgument = {
  parameter: string;
  term: DTerm;
  inferred: boolean;
  instance: boolean;
};

export type ElaboratedCall = {
  head: string;
  term: DTerm;
  type: DTerm;
  arguments: ElaboratedArgument[];
};

type BindingMap = Map<string, DTerm>;

const error = (code: string, message: string): never => {
  throw new MrlKernelError(code, message);
};
const variable = (name: string): DTerm => ({ kind: "var", name });

function apply(fn: DTerm, arg: DTerm): DTerm { return { kind: "app", fn, arg }; }

function flattenApplication(term: DTerm): { head: DTerm; args: DTerm[] } {
  const args: DTerm[] = [];
  let current = term;
  while (current.kind === "app") {
    args.unshift(current.arg);
    current = current.fn;
  }
  return { head: current, args };
}

function substituteBindings(term: DTerm, bindings: BindingMap): DTerm {
  let result = term;
  for (const [name, value] of bindings) result = substituteDependent(result, name, value);
  return result;
}

function occurs(name: string, term: DTerm, bindings: BindingMap): boolean {
  const resolved = substituteBindings(term, bindings);
  if (resolved.kind === "var") return resolved.name === name;
  if (resolved.kind === "app") return occurs(name, resolved.fn, bindings) || occurs(name, resolved.arg, bindings);
  if (resolved.kind === "ann") return occurs(name, resolved.term, bindings) || occurs(name, resolved.type, bindings);
  if (resolved.kind === "pi" || resolved.kind === "lam") {
    return occurs(name, resolved.paramType, bindings) || (resolved.param === name ? false : occurs(name, resolved.body, bindings));
  }
  return false;
}

function unify(pattern: DTerm, actual: DTerm, metavariables: ReadonlySet<string>, bindings: BindingMap): void {
  const left = normalizeDependent(substituteBindings(pattern, bindings));
  const right = normalizeDependent(substituteBindings(actual, bindings));
  if (dependentEqual(left, right)) return;
  if (left.kind === "var" && metavariables.has(left.name)) {
    if (occurs(left.name, right, bindings)) error("MRL-ELAB-UNIFY", `cyclic implicit parameter ${left.name}`);
    bindings.set(left.name, right);
    return;
  }
  if (left.kind === "sort" && right.kind === "sort") {
    if (left.level !== right.level) error("MRL-ELAB-TYPE", "implicit argument universe does not match");
    return;
  }
  if (left.kind === "app" && right.kind === "app") {
    unify(left.fn, right.fn, metavariables, bindings);
    unify(left.arg, right.arg, metavariables, bindings);
    return;
  }
  if ((left.kind === "pi" || left.kind === "lam") && left.kind === right.kind) {
    if (left.param !== right.param) error("MRL-ELAB-TYPE", "dependent binder names do not match");
    unify(left.paramType, right.paramType, metavariables, bindings);
    unify(left.body, right.body, metavariables, bindings);
    return;
  }
  error("MRL-ELAB-TYPE", "implicit argument type does not match");
}

function declarationType(declaration: ImplicitDeclaration): DTerm {
  let result = declaration.result;
  for (let index = declaration.params.length - 1; index >= 0; index -= 1) {
    const param = declaration.params[index];
    result = { kind: "pi", param: param.name, paramType: param.type, body: result };
  }
  return result;
}

function ensureName(name: string, what: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) error("MRL-ELAB-DECL", `invalid ${what} name ${name}`);
}

export class ImplicitElaborator {
  readonly globals: Map<string, DTerm>;
  private readonly declarations = new Map<string, ImplicitDeclaration>();
  private readonly classes = new Map<string, TypeClassDeclaration>();
  private readonly instances: TypeClassInstance[] = [];

  constructor(environment: ElaborationEnvironment = {}) {
    this.globals = new Map(environment.globals ?? dependentPrelude);
    for (const declaration of environment.declarations ?? []) this.registerDeclaration(declaration);
    for (const declaration of environment.classes ?? []) this.registerClass(declaration);
    for (const instance of environment.instances ?? []) this.registerInstance(instance);
  }

  registerDeclaration(declaration: ImplicitDeclaration): void {
    ensureName(declaration.name, "declaration");
    if (this.declarations.has(declaration.name) || this.globals.has(declaration.name)) error("MRL-ELAB-DUP", `duplicate declaration ${declaration.name}`);
    const names = new Set<string>();
    for (const param of declaration.params) {
      ensureName(param.name, "parameter");
      if (names.has(param.name)) error("MRL-ELAB-DUP", `duplicate parameter ${param.name}`);
      names.add(param.name);
      if (param.instanceOf && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(param.instanceOf)) error("MRL-ELAB-DECL", `invalid type class ${param.instanceOf}`);
    }
    const checked = declarationType(declaration);
    inferDependentType(checked, new Map(), this.globals);
    this.declarations.set(declaration.name, declaration);
    this.globals.set(declaration.name, checked);
  }

  registerClass(declaration: TypeClassDeclaration): void {
    ensureName(declaration.name, "type class");
    if (this.classes.has(declaration.name)) error("MRL-ELAB-DUP", `duplicate type class ${declaration.name}`);
    this.classes.set(declaration.name, declaration);
  }

  registerInstance(instance: TypeClassInstance): void {
    ensureName(instance.name, "instance");
    if (!this.classes.has(instance.className)) error("MRL-ELAB-CLASS", `unknown type class ${instance.className}`);
    if (this.instances.some(candidate => candidate.name === instance.name)) error("MRL-ELAB-DUP", `duplicate instance ${instance.name}`);
    const valueType = inferDependentType(instance.value, new Map(), this.globals);
    if (!dependentEqual(valueType, instance.target)) error("MRL-ELAB-TYPE", `instance ${instance.name} value type does not match its target`);
    this.instances.push({ ...instance, priority: instance.priority ?? 0 });
    this.instances.sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.name.localeCompare(right.name));
    this.globals.set(instance.name, instance.target);
  }

  declaration(name: string): ImplicitDeclaration | undefined { return this.declarations.get(name); }

  resolveInstance(className: string, target: DTerm): DTerm {
    if (!this.classes.has(className)) error("MRL-ELAB-CLASS", `unknown type class ${className}`);
    const candidates = this.instances.filter(instance => instance.className === className && dependentEqual(instance.target, target));
    if (!candidates.length) error("MRL-ELAB-MISSING-INSTANCE", `no instance of ${className} for ${JSON.stringify(target)}`);
    const highest = candidates[0].priority ?? 0;
    const selected = candidates.filter(candidate => (candidate.priority ?? 0) === highest);
    if (selected.length !== 1) error("MRL-ELAB-AMBIGUOUS-INSTANCE", `multiple instances of ${className} for ${JSON.stringify(target)}`);
    return selected[0].value;
  }

  elaborate(source: string, expected?: DTerm): ElaboratedCall {
    const parsed = parseDependentTerm(source);
    const { head, args } = flattenApplication(parsed);
    if (head.kind !== "var") return error("MRL-ELAB-HEAD", "elaboration call must have a named head");
    return this.elaborateCall(head.name, args, expected);
  }

  elaborateCall(name: string, explicitArgs: DTerm[], expected?: DTerm): ElaboratedCall {
    const declaration = this.declarations.get(name);
    if (!declaration) return error("MRL-ELAB-UNBOUND", `unknown declaration ${name}`);
    const metavariables = new Set(declaration.params.filter(param => param.implicit && !param.instanceOf).map(param => param.name));
    const bindings: BindingMap = new Map();
    const explicitArguments: ElaboratedArgument[] = [];
    let explicitIndex = 0;
    for (const param of declaration.params) {
      if (param.implicit || param.instanceOf) continue;
      if (explicitIndex >= explicitArgs.length) error("MRL-ELAB-ARITY", `missing explicit argument ${param.name}`);
      const argument = explicitArgs[explicitIndex++];
      const actualType = inferDependentType(argument, new Map(), this.globals);
      unify(substituteBindings(param.type, bindings), actualType, metavariables, bindings);
      explicitArguments.push({ parameter: param.name, term: argument, inferred: false, instance: false });
    }
    if (explicitIndex !== explicitArgs.length) error("MRL-ELAB-ARITY", `too many explicit arguments for ${name}`);

    let provisionalResult = declaration.result;
    for (const param of declaration.params) {
      const value = bindings.get(param.name) ?? explicitArguments.find(item => item.parameter === param.name)?.term;
      if (value) provisionalResult = substituteDependent(provisionalResult, param.name, value);
    }
    provisionalResult = normalizeDependent(substituteBindings(provisionalResult, bindings));
    if (expected) unify(provisionalResult, expected, metavariables, bindings);

    const complete: ElaboratedArgument[] = [];
    let explicitCursor = 0;
    for (const param of declaration.params) {
      if (param.instanceOf) {
        if (!this.classes.has(param.instanceOf)) error("MRL-ELAB-CLASS", `unknown type class ${param.instanceOf}`);
        const target = normalizeDependent(substituteBindings(param.type, bindings));
        if (target.kind === "var" && metavariables.has(target.name) && !bindings.has(target.name)) error("MRL-ELAB-UNSOLVED", `cannot infer type class target ${target.name}`);
        const instance = this.resolveInstance(param.instanceOf, target);
        if (!dependentEqual(inferDependentType(instance, new Map(), this.globals), substituteBindings(param.type, bindings))) error("MRL-ELAB-TYPE", `instance for ${param.name} has the wrong type`);
        complete.push({ parameter: param.name, term: instance, inferred: true, instance: true });
      } else if (param.implicit) {
        const value = bindings.get(param.name);
        if (!value) error("MRL-ELAB-UNSOLVED", `cannot infer implicit parameter ${param.name}`);
        complete.push({ parameter: param.name, term: value!, inferred: true, instance: false });
      } else {
        complete.push(explicitArguments[explicitCursor++]!);
      }
    }

    let resultType = declaration.result;
    const finalArguments = complete.map(argument => ({ ...argument, term: substituteBindings(argument.term, bindings) }));
    let term: DTerm = variable(name);
    for (const argument of finalArguments) {
      term = apply(term, argument.term);
      resultType = substituteDependent(resultType, argument.parameter, argument.term);
    }
    resultType = normalizeDependent(substituteBindings(resultType, bindings));
    return { head: name, term, type: resultType, arguments: finalArguments };
  }
}

export const buildImplicitDeclarationType = declarationType;
export const implicitPrelude: DependentGlobals = new Map(dependentPrelude);

export function elaborateImplicitCall(
  declaration: ImplicitDeclaration,
  explicitArgs: DTerm[],
  environment: Omit<ElaborationEnvironment, "declarations"> = {},
  expected?: DTerm,
): ElaboratedCall {
  const elaborator = new ImplicitElaborator({ ...environment, declarations: [declaration] });
  return elaborator.elaborateCall(declaration.name, explicitArgs, expected);
}
