import type { Substitution } from "./archive-linked-credentials";
import type { ResourceRestoreResult } from "./external-archive";
import { resourceObject, type ExternalResource } from "./external-resource-types";
import { digestBytes } from "./legacy/foundation";
import type { BlobProvider, SecretProvider } from "./providers";

const credentialId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const placeholder = /^__MAO_(value|ref)_([a-f0-9-]+)__$/;
const vaultReference = /^vault:\/\/secret\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

type NativeCredentialReference = { id: string; vaultRef: string };
export type NativeCredentialReferences = ReadonlyMap<string, readonly NativeCredentialReference[]>;
type StoredResult = ResourceRestoreResult & { nativeCredentialRefs?: NativeCredentialReference[] };

function markerId(value: unknown, type?: "value" | "ref") {
  const match = typeof value === "string" ? placeholder.exec(value) : null;
  if (match && (!type || match[1] === type) && credentialId.test(match[2])) return match[2];
}

export async function pendingNativeCredentialReferences(resources: readonly ExternalResource[], results: readonly ResourceRestoreResult[],
  blob: BlobProvider, substitutions: readonly Substitution[] = []): Promise<NativeCredentialReferences> {
  const available = new Map<string, string>();
  for (const { from, to } of substitutions) {
    const id = markerId(from, "ref");
    if (id && vaultReference.test(to)) available.set(id, to);
  }
  const references = new Map<string, NativeCredentialReference[]>();
  if (!available.size) return references;
  const pending = new Set(results.filter(result => result.status === "needs_binding").map(result => result.id));
  for (const resource of resources) {
    if (!pending.has(resource.id) || resource.status !== "included" || !["machine-postgresql", "postgresql"].includes(resource.adapter)) continue;
    if (resource.files.length !== 2 || !resource.files.some(file => file.key === "postgresql.dump")) continue;
    const manifest = resource.files.find(file => file.key === "postgresql-native.json");
    if (!manifest) continue;
    const digest = manifest.ref.slice(6);
    const bytes = await blob.get(digest);
    if (bytes.byteLength !== manifest.size || digestBytes(bytes) !== digest) throw new Error("PostgreSQL native archive manifest checksum differs");
    const raw = resourceObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (raw?.format !== "mao.postgresql-native/1" || !Array.isArray(raw.credentialPlaceholders)) continue;
    const ids = new Set(raw.credentialPlaceholders.map(value => markerId(value)).filter((id): id is string => id !== undefined));
    const selected = [...ids].flatMap(id => {
      const vaultRef = available.get(id);
      return vaultRef ? [{ id, vaultRef }] : [];
    });
    if (selected.length) references.set(resource.id, selected);
  }
  return references;
}

/** Keep the legacy result array and attach references only to a still-pending resource. */
export function storeNativeCredentialReferences(results: readonly ResourceRestoreResult[], references?: NativeCredentialReferences): StoredResult[] {
  return results.map(result => {
    const pending = result.status === "needs_binding" ? references?.get(result.id) : undefined;
    return pending?.length ? { ...result, nativeCredentialRefs: [...pending] } : result;
  });
}

export function readArchiveResourceResults(raw: string) {
  const references = new Map<string, NativeCredentialReference[]>();
  const results = (JSON.parse(raw) as StoredResult[]).map(({ nativeCredentialRefs, ...result }) => {
    if (result.status === "needs_binding" && Array.isArray(nativeCredentialRefs)) {
      const valid = nativeCredentialRefs.filter(ref => ref && credentialId.test(ref.id) && vaultReference.test(ref.vaultRef));
      if (valid.length) references.set(result.id, valid);
    }
    return result;
  });
  return { results, references };
}

export async function resumeNativeCredentialSubstitutions(references: NativeCredentialReferences, secret?: SecretProvider): Promise<Substitution[]> {
  if (!secret) return [];
  const credentials = new Map<string, string>();
  for (const refs of references.values()) for (const { id, vaultRef } of refs) {
    const previous = credentials.get(id);
    if (previous && previous !== vaultRef) throw new Error("conflicting PostgreSQL native archive credential references");
    credentials.set(id, vaultRef);
  }
  const rules: Substitution[] = [];
  for (const [id, vaultRef] of credentials) {
    const value = await secret.get(vaultRef);
    if (value !== undefined) rules.push({ from: "__MAO_value_" + id + "__", to: value }, { from: "__MAO_ref_" + id + "__", to: vaultRef });
  }
  return rules;
}
