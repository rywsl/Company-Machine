import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { prompts, type PromptLibrary, type PromptRole } from "../backend/src/prompt-library";
import { setActivePlatformSettingsOverride, type PlatformLocale } from "../backend/src/platform-settings";
import { baselines, locales, prepare, scenarios, type Scenario } from "../evals/scenarios";
import { assertIndex, changes, dependencies, digest, hash, impacted, readRevision } from "../evals/revisions";
import { compareResults, summarize, type Sample } from "../evals/report";
import { redact, runStep } from "../evals/runners/harness";

const options = {
  role: { type: "string" }, id: { type: "string" }, prompt: { type: "string" }, scenario: { type: "string", multiple: true },
  level: { type: "string" }, locale: { type: "string" }, "all-locales": { type: "boolean" },
  repeat: { type: "string" }, jobs: { type: "string" }, timeout: { type: "string" }, compare: { type: "string" },
  changed: { type: "boolean" }, live: { type: "boolean" }, help: { type: "boolean" },
} as const;
const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));
const num = (value: string | undefined, fallback: number, max: number) => {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || Number(value) > max) throw Error("Expected a number in 1.." + max);
  return Number(value);
};

export async function main(args: string[]) {
  const [command, ...argv] = args;
  const { values: flags } = parseArgs({ args: argv, options, strict: true });
  if (flags.help) {
    console.log("prompt:inspect [--role foreman|operator] [--id ID]\nprompt:dependencies --id ID\nprompt:render --scenario ID [--locale " + locales.join("|") + "]\neval:prompt [--role ROLE] [--scenario ID ...] [--level L1..L5] [--prompt ID] [--changed] [--compare REF] [--all-locales] [--repeat N] [--jobs N] [--timeout seconds] [--live]");
    return 0;
  }
  if (!["inspect","dependencies","render","eval"].includes(command)) throw Error("Unknown prompt command");
  if (flags.live && command !== "eval") throw Error("--live is for eval:prompt only");
  assertIndex();
  const role = flags.role as PromptRole | undefined;
  if (role && !["foreman", "operator"].includes(role)) throw Error("Unknown role");
  if (flags.locale && flags["all-locales"]) throw Error("Select either --locale or --all-locales");
  const languages = flags["all-locales"] ? locales : [flags.locale as PlatformLocale ?? prompts.manifest.locales.default];
  if (languages.some(l => !locales.includes(l))) throw Error("Unsupported locale");
  const all = scenarios();
  const id = flags.id ?? flags.prompt;
  if (id) prompts.get(id);
  if (command === "inspect") {
    print([...prompts.records.values()].filter(p => (!id || p.id === id) && (!role || ["shared", role].includes(p.metadata.role)))
      .map(p => ({ path: prompts.paths.get(p.id), ...p, scenarios: all.filter(item => item.targets.includes(p.id)).map(s => s.id) })));
    return 0;
  }
  if (command === "dependencies") {
    if (!id) throw Error("Provide --id");
    print({ id, path: prompts.paths.get(id), ...prompts.get(id).dependencies,
      parents: [...prompts.records.values()].filter(r => r.dependencies.prompts.includes(id)).map(r => r.id),
      scenarios: all.filter(s => dependencies(s).explicit.includes(id)).map(s => s.id),
      impacted: impacted(all, [id]).map(s => s.id) });
    return 0;
  }
  const base = flags.compare || flags.changed ? readRevision(flags.compare ?? "HEAD") : undefined;
  const changed = base && changes(base.library);
  let selected = flags.changed ? impacted(all, changed!.map(row => row.id), base?.library) : all;
  for (const key of flags.scenario ?? []) if (!all.some(s => s.id === key)) throw Error("Unknown scenario " + key);
  selected = selected.filter(item => (!role || item.steps.some(s => s.role === role)) &&
    (!flags.scenario || flags.scenario.includes(item.id)) && (!flags.level || flags.level === item.level));
  if (id) {
    const targeted = selected.filter(s => dependencies(s).explicit.includes(id));
    selected = targeted.length ? targeted : impacted(selected, [id]);
  }
  if (!selected.length) {
    if (flags.changed && !flags.scenario && !id) { print({ scenarios: [], changed, evaluated: false }); return 0; }
    throw Error("No matching scenarios");
  }
  if (command === "render") {
    if (!flags.scenario) throw Error("Provide --scenario");
    for (const s of selected) for (const locale of languages) for (const step of s.steps) {
      const input = prepare(step, locale);
      print({ id: s.id, locale, role: step.role, mode: step.mode, ids: input.ids, mounted: input.mounted,
        text: input.text, handoff: s.steps.length === 1 ? "none" : "prior receipts only during live runs" });
    }
    return 0;
  }

  const profiles = baselines();
  const repeat = num(flags.repeat, 1, 50);
  const jobs = num(flags.jobs, 1, 8);
  const timeout = num(flags.timeout, 240, 1200);
  type Variant = { name: Sample["variant"]; library: PromptLibrary; digest: string };
  const variants: Variant[] = [{ name: "current", library: prompts, digest: digest(prompts) }];
  if (base && flags.compare) variants.unshift({ name: "base", library: base.library, digest: digest(base.library) });
  const queue = selected.flatMap(scenario => languages.flatMap(locale =>
    Array.from({ length: repeat }, (_, i) => ({ scenario, locale, iteration: i + 1 }))));
  // Preflight both resources before launching either version. Partial or incompatible bases can't be compared.
  for (const { scenario, locale } of queue) for (const step of scenario.steps) for (const v of variants) prepare(step, locale, v.library);
  const plan = { schema: "mao.prompt-eval/1", live: !!flags.live, transport: "MAO ACP", profiles, languages, repeat, jobs, timeout,
    scenarios: selected.map(s => s.id), samples: queue.length * variants.length, revision: base?.revision, changed,
    versions: Object.fromEntries(variants.map(v => [v.name, v.digest])) };
  if (!flags.live) { print({ ...plan, evaluated: false }); return 0; }
  const dir = join("output", "prompt-evals", new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid);
  mkdirSync(dir, { recursive: true });
  const save = (file: string, data: unknown) => writeFileSync(join(dir, file + ".json"), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  save("plan", plan);
  console.log(dir, plan.samples + " samples");
  setActivePlatformSettingsOverride({ acp: { enabled: { codex: true, "deepseek-harness": true } } });
  const rows: Sample[] = [];
  async function observe(s: Scenario, locale: PlatformLocale, iteration: number, version: Variant) {
    const sample: Sample = { id: s.id, level: s.level, targets: s.targets, locale, iteration, variant: version.name,
      digest: version.digest, fixture: hash(s), steps: [], status: "pass" };
    try {
      let handoff;
      for (const step of s.steps) {
        const result = await runStep(step, profiles[step.role], locale, version.library, handoff, timeout * 1000);
        sample.steps.push(result);
        if (!result.passed) { sample.status = result.error || result.execution?.unavailable ? "unavailable" : "fail"; break; }
        handoff = result.next;
        if (!handoff && step !== s.steps.at(-1)) { sample.status = "fail"; sample.message = "Missing handoff"; break; }
      }
    } catch (error) {
      sample.status = "unavailable";
      sample.message = redact((error as Error).message, [process.env.OPENAI_API_KEY ?? "", process.env.DEEPSEEK_API_KEY ?? ""]);
    }
    rows.push(sample);
    const name = [s.id, locale, iteration, version.name].join(".");
    save(name, sample);
    console.log(sample.status, name, sample.message ?? sample.steps.at(-1)?.error ?? "");
    for (const step of sample.steps) if (step.cleanupWarning) console.warn(step.cleanupWarning);
  }
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (;;) {
      const work = queue.shift();
      if (!work) return;
      const { scenario, locale, iteration } = work;
      for (const v of iteration % 2 ? variants : [...variants].reverse()) await observe(scenario, locale, iteration, v);
    }
  }));
  const report = { ...plan, results: Object.fromEntries(variants.map(v =>
    [v.name, summarize(rows.filter(row => row.variant === v.name))])), comparison: flags.compare ? compareResults(rows) : undefined };
  save("summary", report);
  print(report.results);
  return rows.some(row => row.status === "unavailable" || row.steps.some(s => s.cleanupWarning)) ? 2 : rows.some(row => row.variant === "current" && row.status === "fail") ? 1 : 0;
}
if (import.meta.main) {
  main(Bun.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
