import type { Artifact } from "./models";
import { LOCAL_PATH, portableUri, REDACTED, sensitiveKey } from "./portable-sanitizer";

// Sync records store the envelope alongside business fields. Async records use a nested metadata object.
const envelope = new Set([
  "id", "kind", "ref", "schema", "recordtype", "title", "description", "summary", "purpose", "status",
  "createdat", "updatedat", "producer", "files", "inputs", "outputs", "lineage", "phasekey", "version",
  "supersedes", "supersededby", "validationepoch", "epoch", "contentdigest", "machineoutput", "portid",
  "businesssystemid", "projectid", "sourceid", "unitid", "productionunitid", "runid", "unitrunid", "attempt",
  "callid", "revisionid", "ownershipdigest", "graphreleaseid", "sourcefacts", "activation", "bindings", "resourcebindings",
]);

function privateField(name: string) {
  return sensitiveKey(name)
    || /secret|token|password|credential|authorization|cookie|(?:api|access|private)[_-]?key|session[_-]?id|vault[_-]?ref|host[_-]?path|local[_-]?folder/i.test(name)
    || /^(?:__proto__|prototype|constructor|headers|env|environment|internal|private|auth|session|storageState|reasoning|thinking|binary|base64|(?:browser[_-]?)?account[_-]?id|tab[_-]?id|authorization[_-]?id)$/i.test(name);
}

function businessField(name: string) {
  return !envelope.has(name.replace(/[_-]/g, "").toLowerCase()) && !privateField(name);
}

export function hasAssetContent(record: Artifact): boolean {
  return record.recordType !== "material" && record.kind !== "project.source" && record.kind !== "source.activation"
    && !!record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
    && Object.keys(record.metadata).some(businessField);
}

function displayAddress(address: string) {
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(address)) return LOCAL_PATH;
  const uri = portableUri(address);
  if (!/^https?:/i.test(uri) || !/[?#]/.test(uri)) return uri;
  const url = new URL(uri);
  for (const key of [...url.searchParams.keys()]) {
    if (privateField(key) || /^(?:jwt|sig|.*signature)$/i.test(key)) url.searchParams.delete(key);
  }
  if (/secret|token|password|session|authorization|cookie|signature|(?:auth|jwt|sig)=/i.test(url.hash)) url.hash = "";
  return url.href;
}

function displayText(value: string) {
  // A slash in a measurement (e.g. 元/人) is not a host path. Keep ordinary Unicode text intact.
  return value
    .replace(/\b[a-z][a-z\d+.-]{0,31}:\/\/[^\s<>"']+|(?:[a-z]:[\\/]|\\\\|(?<![\p{L}\p{N}_:/])~?\/(?!\/))[^\s<>"']*/giu, displayAddress)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED)
    .replace(/\b(?:bearer|basic)\s+[\w.+/=~-]+/gi, REDACTED)
    .replace(/((?:会话(?:标识|编号|ID)?|\bsession(?:[_ -]?id)?)\s*[:=：]?\s*)(?:web-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gi, "$1" + REDACTED)
    .replace(/(?:(?:api|access)[_-]?key|secret|token|password|passwd|authorization|cookie|session[_-]?id)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, REDACTED)
    .replace(/\b(?:sk-(?:proj-)?[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|github_pat_[a-zA-Z0-9_]{16,}|AKIA[A-Z0-9]{16})\b/g, REDACTED);
}

/** Only the detail request walks the document. Keep partial objects valid JSON and signal omitted content. */
export function webAssetContent(record: Artifact) {
  let truncated = false;
  let bytes = 1024 * 1024 - Buffer.byteLength(JSON.stringify({ id: record.id, content: {}, truncated: false }));
  let nodes = 32_768;
  function project(value: unknown, depth: number): unknown {
    if (--nodes < 0 || depth > 18 || bytes < 2) {
      truncated = true;
      return undefined;
    }
    if (value === null || typeof value !== "object") {
      if (typeof value === "string") {
        if (value.length > 65_536) truncated = true;
        value = displayText(value.slice(0, 65_536));
      }
      bytes -= Buffer.byteLength(JSON.stringify(value));
      if (bytes >= 0) return value;
      truncated = true;
      return undefined;
    }
    bytes -= 2;
    const result: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : Object.create(null);
    for (const key of Object.keys(value)) {
      if (bytes < 2 || nodes <= 0) { truncated = true; break; }
      if (!Array.isArray(result)) {
        if (depth === 0 ? !businessField(key) : privateField(key)) continue;
        if (key.length > 512) { truncated = true; continue; }
        if (displayText(key) !== key) continue;
        bytes -= Buffer.byteLength(JSON.stringify(key)) + 1;
      }
      bytes--; // Reserve the separator even for the first entry.
      const child = project((value as Record<string, unknown>)[key], depth + 1);
      if (child === undefined) continue;
      if (Array.isArray(result)) result.push(child);
      else result[key] = child;
    }
    return result;
  }
  const content = hasAssetContent(record) ? project(record.metadata, 0) : {};
  return { id: record.id, content, truncated };
}
