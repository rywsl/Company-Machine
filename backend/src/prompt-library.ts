import type { PlatformLocale } from "./platform-settings";
import { baseLocale } from "../../shared/locales";
import { promptResources } from "./prompt-resources";

export type PromptRole = "foreman" | "operator";
type Scalar = boolean | string | number;
type Facts = Record<string, unknown>;
type Values = Record<string, string | number>;
export type PromptRule = { field: string; equals?: Scalar; exists?: boolean };
export type PromptRecord = {
  id: string; version: number;
  metadata: { name: string; role: PromptRole | "shared"; category: string };
  description: { scenario: string; purpose: string; expected_effect: string };
  behavior: { expected: string[]; prohibited: string[] };
  activation: { all: PromptRule[] };
  dependencies: { prompts: string[]; skills: string[]; context: string[]; capabilities: string[];
    code: { path: string; symbol: string; purpose: string }[] };
  content: Record<ReturnType<typeof baseLocale>, string> & Partial<Record<PlatformLocale, string>>;
};
export type PromptManifest = {
  schema_version: number;
  locales: { default: PlatformLocale; supported: PlatformLocale[]; native: string[] };
  roles: Record<PromptRole, { description: string; facts: string[]; task: string;
    contract: { id: string; when?: Record<string, Scalar | Scalar[]> }[] }>;
};
export const placeholder = /\{\{(>?)([a-zA-Z][a-zA-Z0-9_.-]*)\}\}/g;
export function promptField(facts: Facts, field: string): unknown {
  let value: unknown = facts;
  for (const key of field.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Facts)[key];
  }
  return value;
}

export class PromptLibrary {
  readonly records = new Map<string, PromptRecord>();
  readonly paths = new Map<string, string>();
  readonly manifest: PromptManifest;

  constructor(resources: Record<string, string>) {
    this.manifest = Bun.YAML.parse(resources["prompts/manifest.yaml"]) as PromptManifest;
    if (this.manifest.schema_version !== 1) throw Error("Unsupported MAO prompt manifest");
    for (const [file, raw] of Object.entries(resources)) {
      if (file === "prompts/manifest.yaml") continue;
      const item = Bun.YAML.parse(raw) as PromptRecord;
      if (!item?.id || this.records.has(item.id)) throw Error("Missing or duplicate prompt id in " + file);
      this.records.set(item.id, item);
      this.paths.set(item.id, file);
    }
  }

  get(id: string) {
    const record = this.records.get(id);
    if (!record) throw Error("Unknown MAO prompt " + id);
    return record;
  }

  matches(id: string, facts: Facts) {
    return this.get(id).activation.all.every(rule => {
      const value = promptField(facts, rule.field);
      return typeof rule.exists === "boolean"
        ? rule.exists === (value != null && value !== "")
        : Object.hasOwn(rule, "equals") && rule.equals === value;
    });
  }

  // Expand only tokens in trusted templates. Interpolated material remains opaque data.
  render(id: string, locale: PlatformLocale, values: Values = {}, chain: string[] = []): string {
    if (chain.includes(id)) throw Error("Cyclic MAO prompt " + [...chain, id].join(" -> "));
    const record = this.get(id);
    // Technical contracts share a base translation. A native entry must never
    // silently change language, including when it is nested in another prompt.
    const source = record.content[this.manifest.locales.native?.includes(id) ? locale : baseLocale(locale)];
    if (typeof source !== "string" || !source.trim()) throw Error("Missing MAO prompt translation " + id + "/" + locale);
    return source.replace(placeholder, (_, include: string, key: string) => {
      if (include) {
        if (!record.dependencies.prompts.includes(key)) throw Error("Undeclared prompt reference " + id + "/" + key);
        return this.matches(key, values) ? this.render(key, locale, values, [...chain, id]) : "";
      }
      if (!Object.hasOwn(values, key)) throw Error("Missing MAO prompt variable " + id + "/" + key);
      return String(values[key]);
    });
  }

  select(role: PromptRole, facts: Facts) {
    return this.manifest.roles[role].contract.filter(({ id, when }) =>
      Object.entries(when ?? {}).every(([key, expected]) => {
        const value = promptField(facts, key);
        return Array.isArray(expected) ? expected.some(x => x === value) : value === expected;
      }) && this.matches(id, facts)).map(rule => rule.id);
  }

  contract(role: PromptRole, locale: PlatformLocale, facts: Facts, values: Values = {}) {
    const ids = this.select(role, facts);
    if (!ids.length) throw Error("Missing MAO role contract for " + role);
    return ids.map(id => this.render(id, locale, values)).join(" ");
  }
}

export const prompts = new PromptLibrary(promptResources);
export const renderPrompt = (id: string, locale: PlatformLocale, values: Values = {}) => prompts.render(id, locale, values);
export const matchesPrompt = (id: string, facts: Facts) => prompts.matches(id, facts);
