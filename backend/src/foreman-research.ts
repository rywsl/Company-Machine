import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { digestBytes, randomUuid } from "./legacy/foundation";

export type ResearchAddress = { address: string; family: 4 | 6 };
export type ResearchLookup = (hostname: string, signal?: AbortSignal) => Promise<readonly ResearchAddress[]>;

export type ForemanResearchOptions = {
  fetcher?: typeof fetch;
  lookup?: ResearchLookup;
  maxBytes?: number;
  maxBodyBytes?: number;
  maxRedirects?: number;
  maxUrls?: number;
  timeoutMs?: number;
  adaptiveRetryTimeoutMs?: number;
  adaptiveRetryDelayMs?: number;
  userAgent?: string;
  searchProvider?: ResearchSearchProvider;
};

export type ResearchRequest = {
  url: string;
  method?: string;
  headers?: HeadersInit;
  body?: string | Uint8Array;
};

export type ResearchSearchHit = { url: string; title?: string; snippet?: string };
export type ResearchSearchRequest = { query: string; limit: number; signal?: AbortSignal };
export type ResearchSearchProvider = (request: ResearchSearchRequest) => Promise<readonly ResearchSearchHit[]>;

export type ResearchDocument = {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string;
  bytes: Uint8Array;
  digest: string;
};

export type ResearchEvidence = {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string;
  size: number;
  digest: string;
  title?: string;
  summary: string;
};

export type ResearchErrorCode =
  | "RESEARCH_URL_INVALID"
  | "RESEARCH_PRIVATE_ADDRESS"
  | "RESEARCH_REDIRECT_INVALID"
  | "RESEARCH_REDIRECT_LIMIT"
  | "RESEARCH_RESPONSE_TOO_LARGE"
  | "RESEARCH_REQUEST_TOO_LARGE"
  | "RESEARCH_TIMEOUT"
  | "RESEARCH_HTTP_ERROR"
  | "RESEARCH_URL_LIMIT"
  | "RESEARCH_REQUEST_INVALID"
  | "RESEARCH_SEARCH_UNAVAILABLE"
  | "RESEARCH_QUERY_INVALID"
  | "RESEARCH_WORKSPACE_PATH_INVALID";

export type ResearchFailureClass = "transient" | "source_unavailable" | "policy" | "invalid";

export type ResearchRecovery = {
  attempted: readonly ("direct-retry" | "browser")[];
  selected: "direct-retry" | "browser";
};

export function classifyResearchError(code: ResearchErrorCode): ResearchFailureClass {
  if (code === "RESEARCH_TIMEOUT") return "transient";
  if (code === "RESEARCH_HTTP_ERROR") return "source_unavailable";
  if (code === "RESEARCH_PRIVATE_ADDRESS") return "policy";
  return "invalid";
}

export class ForemanResearchError extends Error {
  constructor(readonly code: ResearchErrorCode, message: string, readonly url?: string, readonly detail?: Record<string, unknown>) {
    super(message);
    this.name = "ForemanResearchError";
  }
}

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_BODY_BYTES = 1 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 4;
const DEFAULT_MAX_URLS = 16;
const DEFAULT_ADAPTIVE_RETRY_TIMEOUT_MS = 8_000;
const DEFAULT_ADAPTIVE_RETRY_DELAY_MS = 200;
export const FOREMAN_RESEARCH_REQUEST_TIMEOUT_MS = 60_000;
export const FOREMAN_RESEARCH_SEARCH_PROVIDER_TIMEOUT_MS = 24_000;
const DEFAULT_USER_AGENT = "machine-agent-org-foreman-research/1";
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const localHostnames = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const forbiddenRequestHeaders = new Set(["connection", "content-length", "forwarded", "host", "keep-alive", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]);
const syntheticDnsRange = [0xc6120000, 0xc613ffff] as const;

function hostnameOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");
}

function error(code: ResearchErrorCode, message: string, url?: string): ForemanResearchError {
  return new ForemanResearchError(code, message, url);
}

function ipv4Number(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return undefined;
  return parts.reduce((value, part) => value * 256 + Number(part), 0);
}

function ipv6Number(address: string): bigint | undefined {
  const normalized = address.toLowerCase().split("%", 1)[0];
  if (!normalized.includes(":")) return undefined;
  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const expand = (parts: string[]) => {
    const output: number[] = [];
    for (const part of parts) {
      if (part.includes(".")) {
        const value = ipv4Number(part);
        if (value === undefined) return undefined;
        output.push(value >>> 16, value & 0xffff);
      } else if (/^[0-9a-f]{1,4}$/.test(part)) output.push(Number.parseInt(part, 16));
      else return undefined;
    }
    return output;
  };
  const leftValues = expand(left);
  const rightValues = expand(right);
  if (!leftValues || !rightValues) return undefined;
  const missing = 8 - leftValues.length - rightValues.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return undefined;
  const words = [...leftValues, ...Array.from({ length: missing }, () => 0), ...rightValues];
  return words.reduce((value, word) => (value << 16n) | BigInt(word), 0n);
}

function isSyntheticDnsAddress(address: string): boolean {
  const value = ipv4Number(address);
  return value !== undefined && value >= syntheticDnsRange[0] && value <= syntheticDnsRange[1];
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4Number(address);
    if (value === undefined) return false;
    return ![
      [0x00000000, 0x00ffffff],
      [0x0a000000, 0x0affffff],
      [0x64400000, 0x647fffff],
      [0x7f000000, 0x7fffffff],
      [0xa9fe0000, 0xa9feffff],
      [0xac100000, 0xac1fffff],
      [0xc0000000, 0xc00000ff],
      [0xc0000200, 0xc00002ff],
      [0xc0a80000, 0xc0a8ffff],
      [0xc6120000, 0xc613ffff],
      [0xc6336400, 0xc63364ff],
      [0xcb007100, 0xcb0071ff],
      [0xe0000000, 0xffffffff],
    ].some(([start, end]) => value >= start && value <= end);
  }
  if (family !== 6) return false;
  const value = ipv6Number(address);
  if (value === undefined) return false;
  const first = value >> 120n;
  const mappedPrefix = value >> 32n;
  if (mappedPrefix === 0xffffn) {
    const mapped = Number(value & 0xffffffffn);
    const mappedAddress = [mapped >>> 24, (mapped >>> 16) & 0xff, (mapped >>> 8) & 0xff, mapped & 0xff].join(".");
    return isPublicAddress(mappedAddress);
  }
  if (first === 0n || first === 0xffffn || value === 1n) return false;
  if ((value >> 96n) === 0x20010db8n) return false;
  if (first >= 0xfc && first <= 0xfd) return false;
  if (first === 0xfen) return false;
  if (first >= 0xff) return false;
  return true;
}

type DohAnswer = { type?: unknown; data?: unknown };
const dohEndpoints = ["https://dns.alidns.com/resolve", "https://doh.pub/dns-query", "https://cloudflare-dns.com/dns-query"] as const;

async function dohLookup(hostname: string, signal?: AbortSignal): Promise<ResearchAddress[]> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(), 2_500);
  try {
    const results = await Promise.allSettled(dohEndpoints.map(async base => {
      const answers = await Promise.all(["A", "AAAA"].map(async type => {
        const endpoint = `${base}?name=${encodeURIComponent(hostname)}&type=${type}`;
        const response = await fetch(endpoint, { headers: { accept: "application/dns-json" }, signal: controller.signal });
        if (!response.ok) return [];
        const payload = await response.json() as { Answer?: DohAnswer[] };
        return (payload.Answer ?? []).flatMap(answer => {
          const address = typeof answer.data === "string" ? answer.data : "";
          const family = answer.type === 1 ? 4 : answer.type === 28 ? 6 : undefined;
          return family && isIP(address) === family ? [{ address, family } satisfies ResearchAddress] : [];
        });
      }));
      return answers.flat();
    }));
    const resolved = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    return [...new Map(resolved.map(address => [`${address.family}:${address.address}`, address])).values()];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function defaultResearchLookup(hostname: string, signal?: AbortSignal): Promise<readonly ResearchAddress[]> {
  let addresses: ResearchAddress[] = [];
  try {
    addresses = (await dnsLookup(hostname, { all: true })).map(item => ({
      address: item.address, family: item.family as 4 | 6,
    }));
  } catch {
    // Fall through to the HTTPS resolver when the local resolver is unavailable.
  }
  if (addresses.length && !addresses.every(address => isSyntheticDnsAddress(address.address))) return addresses;
  try {
    const resolved = await dohLookup(hostname, signal);
    if (resolved.length) return resolved;
  } catch {
    // Return the local result so the caller reports the same private-address error.
  }
  return addresses;
}

function validateUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw error("RESEARCH_URL_INVALID", "研究地址必须是合法 HTTPS URL", value); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !url.hostname) {
    throw error("RESEARCH_URL_INVALID", "研究地址必须使用公开 HTTPS 且不能包含凭据或非标准端口", value);
  }
  const hostname = hostnameOf(url);
  if (localHostnames.has(hostname) || hostname.endsWith(".localhost") || hostname.endsWith(".local")
    || hostname.endsWith(".internal") || hostname.endsWith(".home.arpa") || hostname.endsWith(".test")
    || hostname.endsWith(".invalid")) {
    throw error("RESEARCH_PRIVATE_ADDRESS", "研究地址指向本地或内部主机", value);
  }
  if (isIP(hostname) && !isPublicAddress(hostname)) throw error("RESEARCH_PRIVATE_ADDRESS", "研究地址指向非公开 IP", value);
  return url;
}

export function normalizeResearchUrl(value: string): string {
  const trimmed = value.trim();
  const markdown = trimmed.match(/^\[[^\]]*\]\(\s*(https?:\/\/[^)\s]+)\s*\)$/iu);
  return markdown?.[1] ?? trimmed;
}

export async function resolvePublicResearchUrl(value: string, lookup: ResearchLookup, signal?: AbortSignal): Promise<URL> {
  const url = validateUrl(normalizeResearchUrl(value));
  const hostname = hostnameOf(url);
  if (!isIP(hostname)) {
    let addresses: readonly ResearchAddress[];
    try { addresses = await lookup(hostname, signal); } catch (cause) {
      if (signal?.aborted) throw error("RESEARCH_TIMEOUT", "研究地址解析超时", value);
      throw error("RESEARCH_PRIVATE_ADDRESS", "研究地址无法完成公开地址解析", value);
    }
    if (!addresses.length || addresses.some(address => !isPublicAddress(address.address))) {
      throw error("RESEARCH_PRIVATE_ADDRESS", "研究地址解析到了非公开 IP", value);
    }
  }
  return url;
}

function timeoutSignal(timeoutMs: number, signal?: AbortSignal): { signal: AbortSignal; close: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  return { signal: controller.signal, close: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); } };
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("research retry aborted"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason ?? new Error("research retry aborted"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function requestMethod(value: string | undefined): string {
  const method = (value ?? "GET").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9!#$%&'*+.^_`|~-]{0,19}$/.test(method) || method === "CONNECT" || method === "TRACE") {
    throw error("RESEARCH_REQUEST_INVALID", "研究请求方法无效");
  }
  return method;
}

function requestHeaders(input: HeadersInit | undefined, userAgent: string): Headers {
  const headers = new Headers(input);
  for (const name of forbiddenRequestHeaders) headers.delete(name);
  if (!headers.has("accept")) headers.set("accept", "text/html,application/json,text/plain;q=0.9,*/*;q=0.1");
  if (!headers.has("user-agent")) headers.set("user-agent", userAgent);
  return headers;
}

function redirectHeaders(headers: Headers, sameOrigin: boolean): Headers {
  const next = new Headers(headers);
  if (!sameOrigin) {
    next.delete("authorization");
    next.delete("cookie");
  }
  return next;
}

async function readBody(response: Response, maxBytes: number, url: string, signal: AbortSignal): Promise<Uint8Array> {
  const advertised = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(advertised) && advertised > maxBytes) throw error("RESEARCH_RESPONSE_TOO_LARGE", "研究响应超过大小上限", url);
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const next = await readChunk(reader, signal, url);
    if (next.done) break;
    size += next.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw error("RESEARCH_RESPONSE_TOO_LARGE", "研究响应超过大小上限", url);
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal, url: string): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(error("RESEARCH_TIMEOUT", "研究请求超时", url));
  return new Promise((resolve, reject) => {
    const abort = () => {
      void reader.cancel().catch(() => undefined);
      reject(error("RESEARCH_TIMEOUT", "研究请求超时", url));
    };
    signal.addEventListener("abort", abort, { once: true });
    reader.read().then(value => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    }, cause => {
      signal.removeEventListener("abort", abort);
      reject(cause);
    });
  });
}

function cleanText(value: string): string {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ").trim();
}

export function summarizeResearch(document: ResearchDocument, maxChars = 2_000): ResearchEvidence {
  const textual = !document.contentType || /^(?:text\/|application\/(?:json|javascript|xml|xhtml\+xml))/i.test(document.contentType);
  const text = textual ? new TextDecoder().decode(document.bytes) : "";
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1];
  const summary = cleanText(text).slice(0, Math.max(0, maxChars));
  return {
    requestedUrl: document.requestedUrl, finalUrl: document.finalUrl, status: document.status,
    contentType: document.contentType, size: document.bytes.byteLength, digest: document.digest,
    ...(title && cleanText(title) ? { title: cleanText(title).slice(0, 300) } : {}), summary,
  };
}

export async function fetchResearchUrl(input: string | ResearchRequest, options: ForemanResearchOptions = {}, signal?: AbortSignal): Promise<ResearchDocument> {
  const request = typeof input === "string" ? { url: input } : input;
  const fetcher = options.fetcher ?? fetch;
  const lookup = options.lookup ?? defaultResearchLookup;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxBodyBytes = options.maxBodyBytes ?? Math.min(DEFAULT_MAX_BODY_BYTES, maxBytes);
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? FOREMAN_RESEARCH_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0
    || !Number.isSafeInteger(maxRedirects) || maxRedirects < 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw error("RESEARCH_REQUEST_INVALID", "研究请求参数无效", request.url);
  }
  const method = requestMethod(request.method);
  const body = request.body === undefined ? undefined : typeof request.body === "string" ? new TextEncoder().encode(request.body) : request.body;
  if (body && body.byteLength > maxBodyBytes) throw error("RESEARCH_REQUEST_TOO_LARGE", "研究请求体超过大小上限", request.url);
  if (body && (method === "GET" || method === "HEAD")) throw error("RESEARCH_REQUEST_INVALID", "GET 和 HEAD 研究请求不能携带请求体", request.url);
  let url = await resolvePublicResearchUrl(request.url, lookup, signal);
  const requestedUrl = url.href;
  let currentMethod = method;
  let currentBody = body;
  let headers = requestHeaders(request.headers, options.userAgent ?? DEFAULT_USER_AGENT);
  let redirects = 0;
  while (true) {
    const timeout = timeoutSignal(timeoutMs, signal);
    let response: Response;
    try {
      response = await fetcher(url, { method: currentMethod, redirect: "manual", signal: timeout.signal, headers, ...(currentBody ? { body: currentBody as unknown as BodyInit } : {}) });
    } catch (cause) {
      const timedOut = timeout.signal.aborted;
      timeout.close();
      if (timedOut) throw error("RESEARCH_TIMEOUT", "研究请求超时", url.href);
      throw cause;
    }
    if (redirectStatuses.has(response.status)) {
      timeout.close();
      if (redirects >= maxRedirects) throw error("RESEARCH_REDIRECT_LIMIT", "研究请求重定向次数超过上限", url.href);
      const location = response.headers.get("location");
      if (!location) throw error("RESEARCH_REDIRECT_INVALID", "研究响应缺少有效重定向地址", url.href);
      const previousUrl = url;
      try { url = await resolvePublicResearchUrl(new URL(location, url).href, lookup, timeout.signal); }
      catch (cause) { if (cause instanceof ForemanResearchError) throw error("RESEARCH_REDIRECT_INVALID", cause.message, url.href); throw cause; }
      if (response.status === 303 && currentMethod !== "HEAD" || (response.status === 301 || response.status === 302) && currentMethod === "POST") {
        currentMethod = "GET";
        currentBody = undefined;
      }
      headers = redirectHeaders(headers, previousUrl.origin === url.origin);
      redirects++;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      timeout.close();
      throw error("RESEARCH_HTTP_ERROR", `研究请求返回 HTTP ${response.status}`, url.href);
    }
    try {
      const bytes = await readBody(response, maxBytes, url.href, timeout.signal);
      return { requestedUrl, finalUrl: url.href, status: response.status, contentType: response.headers.get("content-type")?.split(";", 1)[0].trim() ?? "", bytes, digest: digestBytes(bytes) };
    } catch (cause) {
      if (timeout.signal.aborted && !(cause instanceof ForemanResearchError && cause.code === "RESEARCH_RESPONSE_TOO_LARGE")) {
        throw error("RESEARCH_TIMEOUT", "研究请求超时", url.href);
      }
      throw cause;
    } finally {
      timeout.close();
    }
  }
}

export async function retrieveResearchUrls(urls: readonly string[], options: ForemanResearchOptions = {}, signal?: AbortSignal): Promise<ResearchDocument[]> {
  const maxUrls = options.maxUrls ?? DEFAULT_MAX_URLS;
  if (!Number.isSafeInteger(maxUrls) || maxUrls <= 0 || urls.length > maxUrls) throw error("RESEARCH_URL_LIMIT", "研究地址数量超过上限");
  return Promise.all(urls.map(url => fetchResearchUrl(url, options, signal)));
}

export async function searchResearch(query: string, options: ForemanResearchOptions = {}, signal?: AbortSignal): Promise<ResearchSearchHit[]> {
  const normalized = query.trim();
  const limit = options.maxUrls ?? DEFAULT_MAX_URLS;
  if (!normalized || normalized.length > 1_000) throw error("RESEARCH_QUERY_INVALID", "研究查询不能为空且长度不能超过 1000 个字符");
  if (!options.searchProvider) throw error("RESEARCH_SEARCH_UNAVAILABLE", "当前未配置外部研究搜索提供方");
  if (!Number.isSafeInteger(limit) || limit <= 0) throw error("RESEARCH_URL_LIMIT", "研究结果数量上限无效");
  const timeout = timeoutSignal(options.timeoutMs ?? FOREMAN_RESEARCH_REQUEST_TIMEOUT_MS, signal);
  let hits: readonly ResearchSearchHit[];
  try {
    hits = await Promise.race([
      options.searchProvider({ query: normalized, limit, signal: timeout.signal }),
      new Promise<never>((_, reject) => {
        const abort = () => reject(error("RESEARCH_TIMEOUT", "研究搜索超时"));
        if (timeout.signal.aborted) abort();
        else timeout.signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    timeout.close();
  }
  const lookup = options.lookup ?? defaultResearchLookup;
  const checked: ResearchSearchHit[] = [];
  for (const hit of hits.slice(0, limit)) {
    if (!hit || typeof hit.url !== "string") throw error("RESEARCH_QUERY_INVALID", "搜索提供方返回了无效结果");
    let url: URL;
    try { url = await resolvePublicResearchUrl(hit.url, lookup, timeout.signal); }
    catch (cause) {
      if (cause instanceof ForemanResearchError && cause.code === "RESEARCH_PRIVATE_ADDRESS") throw cause;
      throw error("RESEARCH_QUERY_INVALID", cause instanceof ForemanResearchError ? cause.message : "搜索结果地址无效", hit.url);
    }
    checked.push({ url: url.href, ...(typeof hit.title === "string" ? { title: hit.title.slice(0, 300) } : {}), ...(typeof hit.snippet === "string" ? { snippet: hit.snippet.slice(0, 2_000) } : {}) });
  }
  return checked;
}

function decodeHtml(value: string): string {
  return value.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
}

function searchResultUrl(value: string, base: string): string {
  const resolved = new URL(value, base);
  const encoded = resolved.searchParams.get("u");
  if (resolved.hostname.endsWith(".bing.com") && encoded?.startsWith("a1")) {
    try {
      const target = Buffer.from(encoded.slice(2), "base64url").toString("utf8");
      if (target) return target;
    } catch {
      // Keep the provider URL so the normal HTTPS validation reports it.
    }
  }
  const uddg = resolved.searchParams.get("uddg");
  return uddg ?? resolved.href;
}

export function bingSearchProvider(fetcher: typeof fetch = fetch, lookup: ResearchLookup = defaultResearchLookup): ResearchSearchProvider {
  return async ({ query, limit, signal }) => {
    const encoded = encodeURIComponent(query);
    const document = await fetchResearchUrl(`https://www.bing.com/search?q=${encoded}&setlang=zh-Hans`, { fetcher, lookup, maxUrls: limit }, signal);
    const html = new TextDecoder().decode(document.bytes);
    const hits: ResearchSearchHit[] = [];
    const pattern = /<li[^>]+class=["'][^"']*\bb_algo\b[^"']*["'][\s\S]*?<h2[^>]*>\s*<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while (hits.length < limit && (match = pattern.exec(html))) {
      const rawUrl = decodeHtml(match[1]);
      const title = cleanText(decodeHtml(match[2]));
      if (!title) continue;
      try {
        const url = searchResultUrl(rawUrl, "https://www.bing.com");
        if (new URL(url).protocol !== "https:") continue;
        hits.push({ url, title });
      } catch {
        throw error("RESEARCH_QUERY_INVALID", "搜索提供方返回了无效结果", rawUrl);
      }
    }
    return hits;
  };
}

export function baiduSearchProvider(fetcher: typeof fetch = fetch, lookup: ResearchLookup = defaultResearchLookup): ResearchSearchProvider {
  return async ({ query, limit, signal }) => {
    const encoded = encodeURIComponent(query);
    const document = await fetchResearchUrl(`https://m.baidu.com/s?word=${encoded}`, {
      fetcher, lookup, maxUrls: limit, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
    }, signal);
    const html = new TextDecoder().decode(document.bytes);
    const hits: ResearchSearchHit[] = [];
    const pattern = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while (hits.length < limit && (match = pattern.exec(html))) {
      const title = cleanText(decodeHtml(match[2]));
      if (!title || title.length < 2) continue;
      try {
        const url = searchResultUrl(decodeHtml(match[1]), "https://m.baidu.com");
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" || parsed.hostname.endsWith(".baidu.com")) continue;
        hits.push({ url, title });
      } catch {
        continue;
      }
    }
    return hits;
  };
}

function providerSignal(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; close: () => void } {
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, close: () => { clearTimeout(timer); parent?.removeEventListener("abort", abort); } };
}

export function chinaSearchProvider(fetcher: typeof fetch = fetch, lookup: ResearchLookup = defaultResearchLookup, providerTimeoutMs = FOREMAN_RESEARCH_SEARCH_PROVIDER_TIMEOUT_MS): ResearchSearchProvider {
  const bing = bingSearchProvider(fetcher, lookup);
  const baidu = baiduSearchProvider(fetcher, lookup);
  return async request => {
    const run = async (provider: ResearchSearchProvider) => {
      const timeout = providerSignal(request.signal, providerTimeoutMs);
      try { return await provider({ ...request, signal: timeout.signal }); }
      finally { timeout.close(); }
    };
    const results = await Promise.allSettled([run(bing), run(baidu)]);
    const successful = results.filter((result): result is PromiseFulfilledResult<readonly ResearchSearchHit[]> => result.status === "fulfilled");
    const hits = successful.find(result => result.value.length)?.value;
    if (hits) return hits;
    if (successful.length) return successful[0].value;
    const firstError = results.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
    throw firstError ?? error("RESEARCH_SEARCH_UNAVAILABLE", "当前搜索提供方不可用");
  };
}

export function duckDuckGoSearchProvider(fetcher: typeof fetch = fetch, lookup: ResearchLookup = defaultResearchLookup): ResearchSearchProvider {
  return async ({ query, limit, signal }) => {
    const encoded = encodeURIComponent(query);
    const document = await fetchResearchUrl(`https://html.duckduckgo.com/html/?q=${encoded}`, { fetcher, lookup, maxUrls: limit }, signal);
    const html = new TextDecoder().decode(document.bytes);
    const hits: ResearchSearchHit[] = [];
    const pattern = /<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while (hits.length < limit && (match = pattern.exec(html))) {
      const rawUrl = decodeHtml(match[1]);
      let url: string;
      try {
        url = searchResultUrl(rawUrl, "https://duckduckgo.com");
        if (new URL(url).protocol !== "https:") continue;
      } catch {
        throw error("RESEARCH_QUERY_INVALID", "搜索提供方返回了无效结果", rawUrl);
      }
      const title = cleanText(decodeHtml(match[2]));
      if (title) hits.push({ url, title });
    }
    return hits;
  };
}

export type ForemanResearchGateway = {
  execute: (op: "research.fetch" | "research.search" | "research.browser.open" | "research.browser.observe" | "research.browser.step" | "research.browser.close", args: Record<string, unknown>, context: { inboxId: string; projectId?: string }) => Promise<unknown>;
};

export type ResearchBrowserGateway = {
  open: (owner: string, url: string, accountId?: string) => Promise<unknown>;
  observe: (owner: string, sessionId: string) => Promise<unknown>;
  step: (owner: string, sessionId: string, action: unknown) => Promise<unknown>;
  close: (owner: string, sessionId?: string) => Promise<unknown>;
};

type ResearchBrowserPage = {
  id: string;
  url: string;
  title?: string;
  text?: string;
};

function researchBrowserPage(value: unknown): ResearchBrowserPage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const page = value as Record<string, unknown>;
  if (typeof page.id !== "string" || typeof page.url !== "string") return;
  return {
    id: page.id,
    url: page.url,
    ...(typeof page.title === "string" ? { title: page.title } : {}),
    ...(typeof page.text === "string" ? { text: page.text } : {}),
  };
}

function browserResearchResult(requestedUrl: string, page: ResearchBrowserPage, maxBytes: number) {
  const sourceText = page.text ?? "";
  const bytes = new TextEncoder().encode(sourceText);
  const output = bytes.byteLength > maxBytes ? bytes.slice(0, maxBytes) : bytes;
  const text = new TextDecoder().decode(output);
  const evidence: ResearchEvidence = {
    requestedUrl,
    finalUrl: page.url,
    status: 200,
    contentType: "text/html",
    size: bytes.byteLength,
    digest: digestBytes(bytes),
    ...(page.title && cleanText(page.title) ? { title: cleanText(page.title).slice(0, 300) } : {}),
    summary: cleanText(sourceText).slice(0, 2_000),
  };
  return { evidence, text: text.slice(0, 20_000) };
}

function browserFallbackEligible(errorValue: unknown): boolean {
  if (!(errorValue instanceof ForemanResearchError)) return true;
  return errorValue.code === "RESEARCH_HTTP_ERROR" || errorValue.code === "RESEARCH_TIMEOUT";
}

function directRetryEligible(errorValue: unknown): boolean {
  if (!(errorValue instanceof ForemanResearchError)) return true;
  return errorValue.code === "RESEARCH_TIMEOUT";
}

function recoveryFailure(errorValue: unknown, recovery: { attempted: readonly ("direct-retry" | "browser")[]; failures: Record<string, string> }): unknown {
  if (!(errorValue instanceof ForemanResearchError)) {
    if (errorValue && typeof errorValue === "object") Object.defineProperty(errorValue, "researchDetail", { value: { recovery }, enumerable: false, configurable: true });
    return errorValue;
  }
  return new ForemanResearchError(errorValue.code, errorValue.message, errorValue.url, { recovery });
}

type BrowserFallbackResult = { evidence: ResearchEvidence; text: string };
type RecoveryCandidate = Promise<{ evidence: ResearchEvidence; text: string; strategy: "direct-retry" | "browser" }>;

async function browserFallback(
  browser: ResearchBrowserGateway,
  owner: string,
  url: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<BrowserFallbackResult> {
  let page: ResearchBrowserPage | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const opened = browser.open(owner, url).then(value => {
    page = researchBrowserPage(value);
    if (timedOut && page) void browser.close(owner, page.id).catch(() => undefined);
    return page;
  });
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => {
    timedOut = true;
    reject(new Error("研究浏览器恢复探测超时"));
  }, timeoutMs); });
  try {
    const result = await Promise.race([opened, timeout]);
    if (!result) throw new Error("研究浏览器未返回页面内容");
    return browserResearchResult(url, result, maxBytes);
  } finally {
    if (timer) clearTimeout(timer);
    if (page && !timedOut) await browser.close(owner, page.id).catch(() => undefined);
  }
}

async function recoverResearchFetch(
  input: ResearchRequest,
  requestOptions: ForemanResearchOptions,
  browserGateway: ResearchBrowserGateway | undefined,
  context: { inboxId: string },
  firstError: unknown,
): Promise<{ result: { evidence: ResearchEvidence; text: string }; recovery: ResearchRecovery }> {
  const timeoutMs = Math.max(1, Math.min(
    requestOptions.adaptiveRetryTimeoutMs ?? DEFAULT_ADAPTIVE_RETRY_TIMEOUT_MS,
    requestOptions.timeoutMs ?? FOREMAN_RESEARCH_REQUEST_TIMEOUT_MS,
  ));
  const delayMs = Math.max(0, requestOptions.adaptiveRetryDelayMs ?? DEFAULT_ADAPTIVE_RETRY_DELAY_MS);
  const attempted: Array<"direct-retry" | "browser"> = [];
  const failures: Record<string, string> = {};
  const retryInput = { ...input };
  const retryOptions = { ...requestOptions, timeoutMs };
  // Start both eligible probes in one turn. With separate timers a fast retry
  // can finish before the browser probe has even started.
  await waitForRetry(delayMs);
  const direct: RecoveryCandidate | undefined = directRetryEligible(firstError)
    ? (async () => {
        attempted.push("direct-retry");
        try {
          const document = await fetchResearchUrl(retryInput, retryOptions);
          return { evidence: summarizeResearch(document), text: new TextDecoder().decode(document.bytes).slice(0, 20_000), strategy: "direct-retry" as const };
        } catch (errorValue) {
          failures["direct-retry"] = errorValue instanceof Error ? errorValue.message : String(errorValue);
          throw errorValue;
        }
      })()
    : undefined;
  const browser: RecoveryCandidate | undefined = browserGateway
    ? (async () => {
        attempted.push("browser");
        try {
          const maxBytes = typeof requestOptions.maxBytes === "number" && Number.isSafeInteger(requestOptions.maxBytes) && requestOptions.maxBytes > 0
            ? requestOptions.maxBytes : DEFAULT_MAX_BYTES;
          const owner = "foreman:fetch-recovery:" + context.inboxId + ":" + randomUuid();
          return { ...(await browserFallback(browserGateway, owner, input.url, maxBytes, timeoutMs)), strategy: "browser" as const };
        } catch (errorValue) {
          failures["browser"] = errorValue instanceof Error ? errorValue.message : String(errorValue);
          throw errorValue;
        }
      })()
    : undefined;
  const candidates: RecoveryCandidate[] = [direct, browser].filter((candidate): candidate is RecoveryCandidate => candidate !== undefined);
  if (!candidates.length) throw recoveryFailure(firstError, { attempted, failures });
  try {
    const result = await Promise.any(candidates);
    const { strategy, ...value } = result;
    return { result: value, recovery: { attempted: [...attempted], selected: strategy } };
  } catch {
    throw recoveryFailure(firstError, { attempted: [...attempted], failures });
  }
}

export function createForemanResearchGateway(options: ForemanResearchOptions & { browser?: ResearchBrowserGateway } = {}): ForemanResearchGateway {
  const searchProvider = options.searchProvider ?? chinaSearchProvider(options.fetcher ?? fetch, options.lookup);
  return {
    execute: async (op, args, context) => {
      if (op === "research.browser.open") {
        if (!options.browser || typeof args.url !== "string") throw error("RESEARCH_REQUEST_INVALID", "研究浏览器需要公开 HTTPS URL");
        if (args.accountId !== undefined && args.accountId !== null && typeof args.accountId !== "string") throw error("RESEARCH_REQUEST_INVALID", "研究浏览器账号标识无效");
        const accountId = typeof args.accountId === "string" && args.accountId.trim() ? args.accountId.trim() : undefined;
        return options.browser.open("foreman:" + context.inboxId, normalizeResearchUrl(args.url), accountId);
      }
      if (op === "research.browser.observe") {
        if (!options.browser || typeof args.sessionId !== "string") throw error("RESEARCH_REQUEST_INVALID", "研究浏览器会话标识无效");
        return options.browser.observe("foreman:" + context.inboxId, args.sessionId);
      }
      if (op === "research.browser.step") {
        if (!options.browser || typeof args.sessionId !== "string") throw error("RESEARCH_REQUEST_INVALID", "研究浏览器会话标识无效");
        return options.browser.step("foreman:" + context.inboxId, args.sessionId, args.action);
      }
      if (op === "research.browser.close") {
        if (!options.browser || (args.sessionId !== undefined && typeof args.sessionId !== "string")) throw error("RESEARCH_REQUEST_INVALID", "研究浏览器会话标识无效");
        return options.browser.close("foreman:" + context.inboxId, args.sessionId as string | undefined);
      }
      if (op === "research.search") {
        const query = typeof args.query === "string" ? args.query : "";
        const maxResults = args.maxResults === undefined ? undefined : Number(args.maxResults);
        return { items: await searchResearch(query, { ...options, ...(maxResults === undefined ? {} : { maxUrls: maxResults }), searchProvider }) };
      }
      const url = typeof args.url === "string" ? normalizeResearchUrl(args.url) : "";
      const method = args.method === undefined ? undefined : typeof args.method === "string" ? args.method : "";
      const headers = args.headers === undefined ? undefined : args.headers as HeadersInit;
      const body = args.body === undefined ? undefined : typeof args.body === "string" ? args.body : undefined;
      if (args.body !== undefined && body === undefined) throw error("RESEARCH_REQUEST_INVALID", "研究请求体必须是字符串", url);
      const requestOptions = args.maxBytes === undefined ? options : { ...options, maxBytes: Number(args.maxBytes) };
      try {
        const document = await fetchResearchUrl({ url, method, headers, body }, requestOptions);
        const evidence = summarizeResearch(document);
        return { evidence, text: new TextDecoder().decode(document.bytes).slice(0, 20_000) };
      } catch (cause) {
        const browserMethod = method === undefined || method.trim().toUpperCase() === "GET";
        if (!browserMethod || !browserFallbackEligible(cause) || (!options.browser && !directRetryEligible(cause))) throw cause;
        const recovered = await recoverResearchFetch({ url, method, headers, body }, requestOptions, options.browser, context, cause);
        return { ...recovered.result, recovery: recovered.recovery };
      }
    },
  };
}

export type ResearchWorkspace = { root: string; write: (relativePath: string, bytes: Uint8Array | string) => string; close: () => void };

export function createResearchWorkspace(parent = tmpdir(), prefix = "mao-foreman-research-"): ResearchWorkspace {
  const root = mkdtempSync(join(resolve(parent), prefix));
  const safePath = (relativePath: string): string => {
    if (!relativePath || relativePath.includes("\0") || relativePath.split(/[\\/]/).some(part => part === "..") || relativePath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(relativePath)) {
      throw error("RESEARCH_WORKSPACE_PATH_INVALID", "研究工作区路径无效");
    }
    const target = resolve(root, relativePath);
    const entry = relative(root, target);
    if (!entry || entry === ".." || entry.startsWith(".." + sep) || !basename(target)) throw error("RESEARCH_WORKSPACE_PATH_INVALID", "研究工作区路径越界");
    return target;
  };
  return {
    root,
    write: (relativePath, bytes) => {
      const target = safePath(relativePath);
      const parentDirectory = dirname(target);
      mkdirSync(parentDirectory, { recursive: true });
      const parent = realpathSync(parentDirectory);
      const parentEntry = relative(root, parent);
      if (parentEntry === ".." || parentEntry.startsWith(".." + sep) || !insideWorkspace(root, parent)) throw error("RESEARCH_WORKSPACE_PATH_INVALID", "研究工作区路径越界");
      if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw error("RESEARCH_WORKSPACE_PATH_INVALID", "研究工作区不允许符号链接");
      writeFileSync(target, bytes);
      return target;
    },
    close: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  };
}

function insideWorkspace(root: string, path: string): boolean {
  const entry = relative(root, path);
  return entry === "" || (entry !== ".." && !entry.startsWith(".." + sep) && !entry.startsWith(sep));
}
