import type { A2ACard } from "../../shared/a2a";
import { fetchResearchUrl, type ForemanResearchOptions } from "./foreman-research";
import { safeHarnessText } from "./remote-harness";

export const cardPath = "/.well-known/agent-card.json";
export const foremanPath = "/api/v1/a2a/foreman";
export type Fields = Record<string, unknown>;
export function object(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function reject(code: string): never { throw new Error(code); }
export function https(value: unknown, originOnly = false): string {
  if (typeof value !== "string" || value.length > 1024 || !/^https:\/\//i.test(value)) reject("A2A_URL_INVALID");
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.port || url.search || url.hash || originOnly && url.pathname !== "/")
    reject("A2A_URL_INVALID");
  return originOnly ? url.origin : url.href;
}

export function foremanCard(origin: string) {
  return {
    name: "MAO Foreman", description: "Requests reviewed by the factory Foreman. New connections require administrator approval.",
    version: "1.0.0", supportedInterfaces: [{url: origin + foremanPath, protocolBinding: "JSONRPC", protocolVersion: "1.0"}],
    capabilities: {streaming: false, pushNotifications: false},
    defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain"],
    securitySchemes: {bearer: {httpAuthSecurityScheme: {scheme: "Bearer",
      description: "Use a dedicated random Bearer token of at least 32 characters. On first SendMessage include your public Agent Card in params.metadata.agentCard. Keep the token for GetTask and further requests."}}},
    securityRequirements: [{schemes: {bearer: {list: []}}}],
    skills: [{ id: "mao.foreman", name: "Foreman", description: "Discuss work and delegate authorized operations.", tags: ["coordination"] }],
  };
}

function label(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.length > limit || !safeHarnessText(value)) reject("A2A_CARD_INVALID");
  return value.trim();
}

// Discovery is descriptive only. Never fetch a logo, documentation URL, callback or a claimed issuer.
export function agentCard(value: unknown, projected = false): A2ACard {
  if (!object(value)) reject("A2A_CARD_INVALID");
  const interfaces = projected ? [value] : value.supportedInterfaces;
  const binding = Array.isArray(interfaces) && interfaces.find(item => object(item)
    && item.protocolBinding === "JSONRPC" && item.protocolVersion === "1.0");
  if (!binding || !Array.isArray(value.skills) || !value.skills.length) reject("A2A_CARD_INVALID");
  return {
    name: label(value.name, 100), description: label(value.description, 2048), version: label(value.version, 64),
    protocolVersion: "1.0", protocolBinding: "JSONRPC", endpoint: https(projected ? binding.endpoint : binding.url),
    ...(binding.tenant !== undefined && {tenant: label(binding.tenant, 128)}),
    skills: value.skills.slice(0, 20).map(skill => {
      if (!object(skill)) reject("A2A_CARD_INVALID");
      return {id: label(skill.id, 128), name: label(skill.name, 128), description: label(skill.description, 1024),
        tags: Array.isArray(skill.tags) ? skill.tags.slice(0, 12).map(tag => label(tag, 64)) : []};
    }),
  };
}

export async function previewCard(input: unknown, options: Pick<ForemanResearchOptions,"lookup"|"fetcher"> = {}) {
  const url = https(input);
  try {
    const result = await fetchResearchUrl({url, headers: {accept: "application/json"}},
      {...options, maxRedirects: 0, maxBytes: 128 * 1024, timeoutMs: 10000}, AbortSignal.timeout(10000));
    return agentCard(JSON.parse(new TextDecoder().decode(result.bytes)));
  } catch { return reject("A2A_CARD_INVALID"); }
}
