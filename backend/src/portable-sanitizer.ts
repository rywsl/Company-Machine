/**
 * Shared deterministic scrubbing rules for portable business documents.
 *
 * The control plane never attempts to infer arbitrary PII. It removes the
 * fields and host-bound values that are prohibited from a portable package,
 * and replaces configured secret values before serialization.
 */

export const REDACTED = "[REDACTED]";
export const LOCAL_PATH = "[LOCAL_PATH]";

const SENSITIVE_FIELD = /^(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|token|password|passwd|secret(?:s|[_-]?(?:value|ref|key))?|authorization|credentials?|cookie|vault[_-]?ref|local[_-]?folder|host[_-]?path|cwd|workspace(?:[_-]?(?:path|root))?|registry(?:[_-]?(?:path|root))?|factory(?:[_-]?(?:path|root))?|session[_-]?id)$/i;
const SECRET_FIELD_SUFFIX = /(?:[_-](?:api[_-]?key|password|secret|access[_-]?key|token)|[_-]secret[_-]?access[_-]?key)$/i;
const PRIVATE_TEXT = /\b(api[_-]?key|secret|token|password|authorization|cookie)(\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const ADDRESS = /\b[a-z][a-z\d+.-]*:\/\/[^\s<>"']+|(?<![\w:/])(?:[a-z]:[\\/]|\\\\|\/(?!\/))[^\s<>"']*/gi;

export function sensitiveKey(key: string): boolean {
  return SENSITIVE_FIELD.test(key) || SECRET_FIELD_SUFFIX.test(key);
}

export function portableUri(value: string): string {
  if (/^(?:file|vault|secret):\/\//i.test(value)) return value.startsWith("file:") ? LOCAL_PATH : REDACTED;
  if (/^(?:cas|artifact|material|intake|project|unit|source|record):\/\//i.test(value)) return value;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return value;
  try {
    const parsed = new URL(value);
    let changed = false;
    if (parsed.password || (/^https?:$/.test(parsed.protocol) && parsed.username)) {
      parsed.username = "";
      parsed.password = "";
      changed = true;
    }
    const sensitiveQuery: string[] = [];
    parsed.searchParams.forEach((_queryValue, key) => {
      if (sensitiveKey(key) || /^key$/i.test(key)) sensitiveQuery.push(key);
    });
    for (const key of sensitiveQuery) {
      parsed.searchParams.delete(key);
      changed = true;
    }
    return changed ? parsed.toString() : value;
  } catch {
    return REDACTED;
  }
}

export function sanitizePortableText(value: string, secrets: readonly string[] = []): string {
  const scrubbed = value
    .replace(PRIVATE_TEXT, "$1$2" + REDACTED)
    .replace(ADDRESS, (token) => /^[a-z][a-z\d+.-]*:\/\//i.test(token) ? portableUri(token) : LOCAL_PATH);
  return secrets.reduce((current, secret) => secret ? current.replaceAll(secret, REDACTED) : current, scrubbed);
}

export function sanitizePortableValue(value: unknown, secrets: readonly string[], key = ""): unknown {
  if (key === "graphReleaseId" || sensitiveKey(key)) return undefined;
  if (typeof value === "string") {
    if (/^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/])/.test(value)) return undefined;
    return sanitizePortableText(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const safe = sanitizePortableValue(item, secrets);
      return safe === undefined ? [] : [safe];
    });
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([name, item]) => {
      const safe = sanitizePortableValue(item, secrets, name);
      return safe === undefined ? [] : [[name, safe]];
    }));
  }
  return value;
}
