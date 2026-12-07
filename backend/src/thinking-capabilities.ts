import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { randomUuid } from "./legacy/foundation";
import { join } from "node:path";

type Target = { runtime?: unknown; model?: unknown; base_url?: unknown; execution_mode?: unknown; image?: unknown; transport?: unknown };

// Verified 2026-12-05. Source and endpoint notes are in spec/thinking-capabilities.md.
const providers = [
  { runtime: "codex", hosts: ["api.openai.com"], groups: [
    ["gpt-6.2-astra gpt-6.2-sol gpt-6.1-terra gpt-6.1-sol gpt-6-astra gpt-6-sol", "low medium high xhigh max ultra"],
    ["gpt-6-luna", "low medium high xhigh max"], ["gpt-5.5", "none low medium high xhigh"],
  ] },
  { runtime: "claude-code", hosts: ["api.anthropic.com"], groups: [
    ["claude-fable-5-1 claude-fable-5-2 claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5 claude-opus-5 claude-sonnet-5 claude-opus-4-8 claude-opus-4-7", "low medium high xhigh max"],
    ["claude-opus-4-6 claude-sonnet-4-6", "low medium high max"],
  ] },
  { runtime: "deepseek-harness", hosts: ["api.deepseek.com"], groups: [["deepseek-flash deepseek-v4-flash deepseek-v4-pro", "off low high max"]] },
  { runtime: "kimi-code", hosts: ["api.moonshot.ai", "api.moonshot.cn"], groups: [["kimi-k3 kimi-k3.1-pro", "low high max"]] },
  { runtime: "antigravity-cli", hosts: ["generativelanguage.googleapis.com"], groups: [
    ["gemini-4-neon gemini-4-hydrogen", "low medium high xhigh"],
    ["gemini-4-carbon gemini-4-argon gemini-3.8-flash gemini-3.1-pro-preview", "low medium high"],
    ["gemini-3.6-flash gemini-3.5-flash-lite gemini-3.1-flash-lite gemini-3-flash-preview", "minimal low medium high"],
    ["gemini-3-pro-preview", "low high"], ["gemini-3.1-flash-lite-image", "minimal high"],
  ] },
  { runtime: "zcode", hosts: ["api.z.ai", "open.bigmodel.cn"], groups: [
    ["glm-5.4 glm-5.3 glm-5.3-flash", "low high max"], ["glm-5.2", "off high max"],
  ] },
  { runtime: "qwen-code", hosts: ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"], groups: [
    ["qwen3.8-omni-flash", "off low medium xhigh"], ["qwen4-max qwen3.8-max qwen3.8-flash", "off on"],
    ["MiniMax/MiniMax-M4 MiniMax/MiniMax-M3.1-Flash", "low medium high xhigh max"],
  ] },
];

// Specific variants precede the general family. Each rule inherits an exact
// model row so future catalog edits also update its compatibility defaults.
const families: Array<[RegExp, string]> = [
  [/^gpt-\d+(?:\.\d+)*-luna(?:-|$)/i, "gpt-6-luna"],
  [/^gpt-\d+(?:\.\d+)*(?:-|$)/i, "gpt-6.2-sol"],
  [/^claude-(?:opus|sonnet|haiku|fable)-\d/i, "claude-opus-5-5"],
  [/^deepseek-(?:v\d|flash(?:-|$))/i, "deepseek-flash"],
  [/^kimi-k\d/i, "kimi-k3.1-pro"],
  [/^gemini-\d+(?:\.\d+)*-(?:neon|hydrogen)(?:-|$)/i, "gemini-4-neon"],
  [/^gemini-\d+(?:\.\d+)*(?:-|$)/i, "gemini-4-carbon"],
  [/^glm-\d/i, "glm-5.4"],
  [/^qwen\d+(?:\.\d+)*-omni(?:-|$)/i, "qwen3.8-omni-flash"],
  [/^qwen\d+(?:\.\d+)*(?:-|$)/i, "qwen4-max"],
  [/^MiniMax\/MiniMax-M\d/i, "MiniMax/MiniMax-M4"],
];

function connection(target: Target) {
  return String(target.base_url ?? "").trim().replace(/\/+$/, "");
}

function targetKey(t: Target) {
  return JSON.stringify([t.runtime, t.model, connection(t), t.execution_mode ?? "native_host", t.image || "", t.transport ?? "acp"]);
}

const observed = new Map<string, string[]>();

function metadataPath(key: string) {
  const directory = join(process.env.FACTORY_ROOT || ".factory", "harness-capabilities");
  return { directory, file: join(directory, createHash("sha256").update(key).digest("hex") + ".json") };
}

export function rememberThinkingOptions(target: Target, options: string[]) {
  const key = targetKey(target);
  const values = [...new Set(options)];
  observed.set(key, values);
  const { directory, file } = metadataPath(key);
  try {
    mkdirSync(directory, { recursive: true });
    const temporary = file + "." + randomUuid();
    writeFileSync(temporary, JSON.stringify(values), "utf8");
    renameSync(temporary, file);
  } catch { /* Read-only workers can still use the in-process metadata. */ }
}

function advertisedOptions(target: Target): string[] | undefined {
  const key = targetKey(target);
  try {
    const values = JSON.parse(readFileSync(metadataPath(key).file, "utf8"));
    if (Array.isArray(values) && values.every(v => typeof v === "string")) return values;
  } catch { /* The installed adapter has not advertised a model-specific option. */ }
  return observed.get(key);
}

let cache: { path: string; stamp: number; models: Map<string, string[]> } | undefined;
function localCodexOptions(model: unknown) {
  const path = join(process.env.CODEX_HOME || join(process.env.USERPROFILE || process.env.HOME || "", ".codex"), "models_cache.json");
  try {
    const stamp = statSync(path).mtimeMs;
    if (cache?.path !== path || cache.stamp !== stamp) {
      const models = new Map<string, string[]>();
      for (const item of JSON.parse(readFileSync(path, "utf8")).models) {
        if (typeof item.slug === "string" && Array.isArray(item.supported_reasoning_levels)) {
          models.set(item.slug, item.supported_reasoning_levels.flatMap((level: { effort?: unknown }) =>
            typeof level?.effort === "string" ? [level.effort] : []));
        }
      }
      cache = { path, stamp, models };
    }
    return cache.models.get(String(model));
  } catch { return undefined; }
}

export function thinkingCapabilities(target: Target) {
  const endpoint = connection(target);
  let host = "";
  try { host = endpoint ? new URL(endpoint).host : ""; } catch { return { options: [] }; }
  const providerByHost = providers.find(p => host && p.hosts.includes(host));
  if (endpoint && target.runtime === "claude-code" && providerByHost?.runtime !== target.runtime) return { options: [] };
  const provider = providerByHost ?? providers.find(p => p.runtime === target.runtime);
  const group = provider?.groups.find(([models]) => models.split(" ").includes(String(target.model)));
  const native = group?.[1].split(" ");
  const live = advertisedOptions(target);
  // An adapter may advertise an empty list while it is still starting or when
  // it does not expose model metadata. Treat that as no advertisement so the
  // verified static family mapping below remains available. An empty array is
  // otherwise truthy and used to make the effort selector disappear.
  if (live?.length) {
    const advertised = native ? live.filter(value => native.includes(value)) : live;
    if (advertised.length) return { options: advertised };
  }
  if (provider && provider.runtime === target.runtime) {
    if (target.runtime === "codex") {
      const local = !endpoint && target.execution_mode === "native_host" ? localCodexOptions(target.model) : undefined;
      if (local) return { options: local };
    }
    if (native && (target.runtime === "codex" || target.runtime === "claude-code")) return { options: native };
    if (!group) {
      const reference = families.find(([pattern]) => pattern.test(String(target.model)))?.[1];
      const baseline = provider.groups.find(([models]) => reference && models.split(" ").includes(reference));
      if (baseline) return { options: baseline[1].split(" ") };
    }
  }
  // Other ACP bridges advertise their own options once a model is selected.
  return { options: [] };
}

export function savedThinkingEffort(target: Target, value: unknown) {
  return typeof value === "string" && thinkingCapabilities(target).options.includes(value) ? value : undefined;
}
