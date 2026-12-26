/**
 * MRL universe arithmetic slice.
 *
 * This module keeps universe levels explicit so future elaboration can reason
 * about cumulativity without conflating Type0 and Type1. It is intentionally
 * independent from the Stage 3 dependent kernel and does not claim Lean4
 * universe polymorphism or constraint solving completeness.
 */
import { MrlKernelError } from "./kernel";

export type Universe =
  | { kind: "zero" }
  | { kind: "succ"; level: Universe }
  | { kind: "max"; levels: Universe[] }
  | { kind: "param"; name: string };

export type UniverseContext = ReadonlyMap<string, Universe>;

const error = (message: string): never => { throw new MrlKernelError("MRL-UNIVERSE-SYNTAX", message); };
const zero = (): Universe => ({ kind: "zero" });
const succ = (level: Universe): Universe => ({ kind: "succ", level });

function tokenize(source: string): string[] {
  return source.match(/max|[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[(),+]/g) ?? [];
}

class UniverseParser {
  private index = 0;
  constructor(private readonly tokens: string[]) {}
  private peek(): string | undefined { return this.tokens[this.index]; }
  private take(expected?: string): string {
    const token = this.tokens[this.index++];
    if (!token || (expected && token !== expected)) error(`expected ${expected ?? "token"}`);
    return token;
  }
  parse(): Universe {
    const value = this.parseMax();
    if (this.peek()) error(`unexpected token ${this.peek()}`);
    return value;
  }
  private parseMax(): Universe {
    if (this.peek() === "max") {
      this.take("max"); this.take("(");
      const levels: Universe[] = [this.parseMax()];
      while (this.peek() === ",") { this.take(","); levels.push(this.parseMax()); }
      this.take(")");
      return { kind: "max", levels };
    }
    let value = this.parseAtom();
    while (this.peek() === "+") {
      this.take("+");
      const amount = this.take();
      if (!/^\d+$/.test(amount)) error("universe successor requires a natural number");
      for (let i = 0; i < Number(amount); i += 1) value = succ(value);
    }
    return value;
  }
  private parseAtom(): Universe {
    const token = this.take();
    if (token === "(") { const value = this.parseMax(); this.take(")"); return value; }
    if (/^\d+$/.test(token)) {
      let value = zero();
      for (let i = 0; i < Number(token); i += 1) value = succ(value);
      return value;
    }
    if (/^[A-Za-z_]/.test(token)) return { kind: "param", name: token };
    return error(`invalid universe token ${token}`);
  }
}

export function parseUniverse(source: string): Universe {
  if (!source.trim()) error("empty universe");
  return new UniverseParser(tokenize(source)).parse();
}

function compareStructural(left: Universe, right: Universe): number {
  const rank = (value: Universe): number => value.kind === "zero" ? 0 : value.kind === "succ" ? 1 : value.kind === "param" ? 2 : 3;
  const byRank = rank(left) - rank(right);
  if (byRank) return byRank;
  if (left.kind === "zero" || right.kind === "zero") return 0;
  if (left.kind === "param" && right.kind === "param") return left.name.localeCompare(right.name);
  if (left.kind === "succ" && right.kind === "succ") return compareStructural(left.level, right.level);
  if (left.kind === "max" && right.kind === "max") {
    const a = left.levels.map(item => normalizeUniverse(item)).sort(compareStructural);
    const b = right.levels.map(item => normalizeUniverse(item)).sort(compareStructural);
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) { const comparison = compareStructural(a[i], b[i]); if (comparison) return comparison; }
    return a.length - b.length;
  }
  return 0;
}

export function normalizeUniverse(level: Universe, context: UniverseContext = new Map()): Universe {
  if (level.kind === "param") return context.has(level.name) ? normalizeUniverse(context.get(level.name)!, context) : level;
  if (level.kind === "zero") return level;
  if (level.kind === "succ") return { kind: "succ", level: normalizeUniverse(level.level, context) };
  const levels = level.levels.flatMap(item => { const normalized = normalizeUniverse(item, context); return normalized.kind === "max" ? normalized.levels : [normalized]; });
  const unique: Universe[] = [];
  for (const item of levels) if (!unique.some(existing => universeEqual(existing, item))) unique.push(item);
  if (unique.length === 0) return zero();
  unique.sort(compareStructural);
  if (unique.length === 1) return unique[0];
  return { kind: "max", levels: unique };
}

export function universeEqual(left: Universe, right: Universe, context: UniverseContext = new Map()): boolean {
  return compareStructural(normalizeUniverse(left, context), normalizeUniverse(right, context)) === 0;
}

export function universeLeq(left: Universe, right: Universe, context: UniverseContext = new Map()): boolean {
  const a = normalizeUniverse(left, context), b = normalizeUniverse(right, context);
  if (universeEqual(a, b)) return true;
  if (b.kind === "max") return b.levels.some(item => universeLeq(a, item, context));
  if (a.kind === "max") return a.levels.every(item => universeLeq(item, b, context));
  if (a.kind === "zero") return true;
  if (a.kind === "succ" && b.kind === "succ") return universeLeq(a.level, b.level, context);
  return false;
}

export function universeText(level: Universe): string {
  const normalized = normalizeUniverse(level);
  if (normalized.kind === "zero") return "0";
  if (normalized.kind === "param") return normalized.name;
  if (normalized.kind === "succ") { let count = 0; let current: Universe = normalized; while (current.kind === "succ") { count += 1; current = current.level; } return `${universeText(current)}+${count}`; }
  return `max(${normalized.levels.map(universeText).join(",")})`;
}
