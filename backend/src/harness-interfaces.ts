import { officialHarness } from "./harness";

export type HarnessInterfaceType = "openai" | "anthropic" | "gemini";

export type ModelHarnessCandidate = {
  runtime: string;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type ModelCatalogEntry = {
  id: string;
  displayName: string;
  releasedAt?: string;
  interfaceType: HarnessInterfaceType;
  candidates: ModelHarnessCandidate[];
};

export type ModelCatalog = {
  interfaceType: HarnessInterfaceType;
  source: string;
  fetchedAt: string;
  models: ModelCatalogEntry[];
};

export function normalizeHarnessInterface(value: unknown): HarnessInterfaceType | undefined {
  if (value === "openai" || value === "openai-compatible") return "openai";
  if (value === "anthropic" || value === "anthropic-compatible") return "anthropic";
  if (value === "gemini" || value === "gemini-compatible") return "gemini";
  return undefined;
}

export function harnessInterfaceForRuntime(runtime: string): HarnessInterfaceType {
  const normalized = runtime.trim().toLowerCase();
  if (normalized === "claude-code" || normalized.includes("claude")) return "anthropic";
  if (normalized === "antigravity-cli" || normalized.includes("gemini")) return "gemini";
  return "openai";
}

function candidate(runtime: string, confidence: ModelHarnessCandidate["confidence"], reason: string): ModelHarnessCandidate | undefined {
  return officialHarness(runtime) ? { runtime, confidence, reason } : undefined;
}

export function modelHarnessCandidates(modelId: string, interfaceType: HarnessInterfaceType): ModelHarnessCandidate[] {
  const id = modelId.trim().toLowerCase();
  const result: ModelHarnessCandidate[] = [];
  const add = (runtime: string, confidence: ModelHarnessCandidate["confidence"], reason: string) => {
    const item = candidate(runtime, confidence, reason);
    if (item && !result.some((existing) => existing.runtime === item.runtime)) result.push(item);
  };

  if (interfaceType === "anthropic") {
    add("claude-code", "high", "Anthropic 接口类型与 Claude Code 官方 Harness 配对");
    return result;
  }
  if (interfaceType === "gemini") {
    add("antigravity-cli", "high", "Gemini 接口类型与 Antigravity CLI 官方 Harness 配对");
    return result;
  }

  if (id.startsWith("claude-") || id.includes("/claude")) add("claude-code", "high", "模型 ID 命中 Claude 规则");
  if (id.startsWith("gemini-") || id.includes("/gemini")) add("antigravity-cli", "high", "模型 ID 命中 Gemini 规则");
  if (id.startsWith("deepseek-") || id.includes("deepseek")) add("deepseek-harness", "high", "模型 ID 命中 DeepSeek 规则");
  if (id.startsWith("kimi-") || id.includes("kimi")) add("kimi-code", "high", "模型 ID 命中 Kimi 规则");
  if (id.startsWith("qwen-") || id.includes("qwen")) add("qwen-code", "high", "模型 ID 命中 Qwen 规则");
  if (id.startsWith("gpt-") || id.startsWith("o1") || id.startsWith("o3") || id.startsWith("o4") || id.includes("codex")) {
    add("codex", "high", "模型 ID 命中 OpenAI/Codex 规则");
  }
  if (!result.length) add("codex", "low", "OpenAI 兼容接口的通用回退");
  return result;
}

export type ModelDiscoveryInput = {
  interfaceType: HarnessInterfaceType;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
  now?: () => string;
};

function normalizeBaseUrl(value: string): URL {
  const parsed = new URL(value.trim());
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || parsed.hash) {
    throw new Error("Base URL 必须是没有凭据和片段的 HTTP(S) 地址");
  }
  parsed.search = "";
  return parsed;
}

function endpoint(base: URL, suffix: string): string {
  const path = base.pathname.replace(/\/+$/, "");
  if (path.endsWith("/models")) return new URL(path, base).toString();
  if (path.endsWith(suffix.replace(/\/models$/, ""))) return new URL(path.endsWith("/models") ? path : `${path}/models`, base).toString();
  return new URL(`${path}${suffix}`, base).toString();
}

function discoveryEndpoints(base: URL, interfaceType: HarnessInterfaceType): string[] {
  const suffix = interfaceType === "gemini" ? "/v1beta/models" : "/v1/models";
  const primary = endpoint(base, suffix);
  const fallback = endpoint(base, "/models");
  return [...new Set([primary, fallback])];
}

async function responseBytes(response: Response): Promise<Uint8Array> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 2 * 1024 * 1024) throw new Error("模型目录响应超过 2 MiB");
  return bytes;
}

function releasedAt(item: Record<string, unknown>, interfaceType: HarnessInterfaceType): string | undefined {
  let timestamp: number;
  if (interfaceType === "openai") {
    const created = item.created;
    if (typeof created !== "number" || !Number.isSafeInteger(created) || created <= 0) return;
    timestamp = created * 1000;
  } else if (interfaceType === "anthropic") {
    const created = item.created_at;
    if (typeof created !== "string") return;
    const match = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(created);
    if (!match) return;
    const day = new Date(match[1] + "T00:00:00.000Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) return;
    timestamp = Date.parse(created);
  } else {
    return;
  }
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function parseModels(value: unknown, interfaceType: HarnessInterfaceType): Array<Pick<ModelCatalogEntry, "id" | "displayName" | "releasedAt">> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const root = value as Record<string, unknown>;
  const rows = interfaceType === "gemini" ? root.models : root.data;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    const rawId = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : undefined;
    if (!rawId?.trim()) return [];
    const id = rawId.trim().replace(/^models\//, "");
    const displayName = typeof item.display_name === "string" ? item.display_name : typeof item.displayName === "string" ? item.displayName : id;
    const date = releasedAt(item, interfaceType);
    return [{ id, displayName: displayName.trim() || id, ...(date && { releasedAt: date }) }];
  });
}

export async function discoverModelCatalog(input: ModelDiscoveryInput): Promise<ModelCatalog> {
  if (!input.apiKey.trim()) throw new Error("API Key 不能为空");
  const base = normalizeBaseUrl(input.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  const abort = () => controller.abort();
  input.signal?.addEventListener("abort", abort, { once: true });
  let lastError = "模型目录不可用";
  try {
    for (const url of discoveryEndpoints(base, input.interfaceType)) {
      const headers = new Headers({ accept: "application/json" });
      if (input.interfaceType === "anthropic") {
        headers.set("x-api-key", input.apiKey);
        headers.set("anthropic-version", "2023-06-01");
      } else {
        headers.set("authorization", `Bearer ${input.apiKey}`);
        if (input.interfaceType === "gemini") headers.set("x-goog-api-key", input.apiKey);
      }
      try {
        const response = await fetch(url, { headers, signal: controller.signal });
        if (!response.ok) {
          lastError = `模型目录返回 HTTP ${response.status}`;
          continue;
        }
        const body = JSON.parse(new TextDecoder().decode(await responseBytes(response))) as unknown;
        const seen = new Set<string>();
        const models = parseModels(body, input.interfaceType).filter((model) => {
          if (seen.has(model.id)) return false;
          seen.add(model.id);
          return true;
        }).map((model) => ({ ...model, interfaceType: input.interfaceType, candidates: modelHarnessCandidates(model.id, input.interfaceType) }));
        if (!models.length) {
          lastError = "模型目录没有可用模型";
          continue;
        }
        return { interfaceType: input.interfaceType, source: url, fetchedAt: input.now?.() ?? "", models };
      } catch (error) {
        lastError = error instanceof Error ? error.message : "模型目录请求失败";
      }
    }
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", abort);
  }
  throw new Error(lastError);
}
