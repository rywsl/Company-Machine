import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, digestBytes, randomUuid } from "./legacy/foundation";
import type { BlobHead, BlobProvider } from "./providers";
import { consumeFileChunks } from "./file-chunks";
import { portableAuthoredSourceDigests } from "./portable-authored-sources";
import { authoredProjectSourceFormat, readAuthoredProjectSourceArchive } from "./authored-project-source";
import { createZip } from "./zip";
import { repairLinkedResources } from "./archive-linked-resources";
import { rewriteLinkedGitBundle } from "./archive-linked-git";
import { validateExternalResources } from "./external-archive";
import { ArchiveJsonStrings, ArchiveObjectKeys } from "./archive-json-strings";

type Json = Record<string, unknown>;
type Requirement = { id: string; name: string; projectName?: string };
export type ArchiveCredentials = ReadonlyMap<string, { value: string; vaultRef: string; verificationDigest?: string }>;
type Slot = Requirement & { owners: number; used: boolean };
export type Substitution = { from: string; to: string; onMatch?: () => void };
export class ArchiveCredentialInputRequired extends Error {
  constructor(readonly credentials: Requirement[]) { super("archive requires credential input"); }
}
const marker = (id: string, kind: "value" | "ref") => "__MAO_" + kind + "_" + id + "__";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const rows = (value: unknown) => Array.isArray(value) ? value as Json[] : [];
const bindings = (document: Json) => [
  ...rows(document.projects).flatMap(project => rows(project.secretRequests)),
  ...rows(document.ingress), ...rows(document.deliveryWebhooks), ...rows(document.credentialBindings),
];

// A random identifier links equal values across members. Neither the value nor a deterministic
// verifier for guessing the value belongs in the archive.
export class CompositionCredentials {
  private readonly byRef = new Map<string, Slot>();
  private readonly byValue = new Map<string, Slot>();
  readonly substitutions: Substitution[] = [];

  register(ref: string, value: string | undefined, name: string, projectName?: string, owner = true) {
    if (typeof ref !== "string" || !ref) throw new Error("missing archive credential reference");
    let slot = this.byRef.get(ref) ?? (value ? this.byValue.get(value) : undefined);
    if (!slot) slot = { id: randomUuid(), name, projectName, owners: 0, used: false };
    if (owner) {
      if (!slot.owners) Object.assign(slot, { name, projectName });
      slot.owners++;
    }
    const onMatch = () => { slot.used = true; };
    if (value && !this.byValue.has(value)) {
      this.byValue.set(value, slot);
      this.substitutions.push({ from: value, to: marker(slot.id, "value"), onMatch });
    }
    if (!this.byRef.has(ref)) {
      this.byRef.set(ref, slot);
      this.substitutions.push({ from: ref, to: marker(slot.id, "ref"), onMatch });
    }
    return slot.id;
  }

  async detach(documents: Json[], blob: BlobProvider) {
    await transformDocuments(documents, blob, this.substitutions);
    const required = new Map<string, Requirement>();
    for (const slot of this.byRef.values()) {
      if (slot.used || slot.owners > 1) {
        const { id, name, projectName } = slot;
        const safe = (text: string) => !this.substitutions.some(rule => text.includes(rule.from));
        required.set(id, { id, name: safe(name) ? name : "CREDENTIAL_" + id.slice(0, 8),
          ...(projectName && safe(projectName) && { projectName }) });
      }
    }
    for (const doc of documents) {
      for (const request of bindings(doc)) if (!required.has(String(request.credentialId))) delete request.credentialId;
      doc.composition = { version: 1 };
    }
    if (required.size) documents[0].credentialLinks = [...required.values()];
  }
}

export function linkedCredentials(documents: Json[]): Requirement[] {
  const requirements = new Map<string, Requirement>();
  for (const document of documents) {
    if (document.credentialLinks === undefined) continue;
    if (record(document.composition)?.version !== 1 || !Array.isArray(document.credentialLinks)) throw new Error("invalid credential links");
    for (const item of document.credentialLinks) {
      if (!item || typeof item.id !== "string" || !uuid.test(item.id) || requirements.has(item.id)
        || typeof item.name !== "string" || !item.name || item.name.length > 192
        || (item.projectName !== undefined && typeof item.projectName !== "string")) throw new Error("invalid linked credential");
      requirements.set(item.id, { id: item.id, name: item.name, projectName: item.projectName });
    }
  }
  for (const document of documents) for (const item of bindings(document)) {
    if (item?.credentialId !== undefined && (typeof item.credentialId !== "string" || !requirements.has(item.credentialId))) {
      throw new Error("unbound archive credential");
    }
  }
  return [...requirements.values()];
}

export async function restoreLinkedCredentials(documents: Json[], blob: BlobProvider, credentials: ArchiveCredentials | undefined) {
  const required = linkedCredentials(documents);
  if (required.length && !credentials) throw new ArchiveCredentialInputRequired(required);
  if (required.length !== (credentials?.size ?? 0)) throw new Error("archive requires credential input");
  const substitutions: Substitution[] = [];
  const matches = new Set<string>();
  for (const { id } of required) {
    const credential = credentials?.get(id);
    if (!credential) throw new Error("missing linked credential");
    const onMatch = () => { matches.add(id); };
    substitutions.push({ from: marker(id, "value"), to: credential.value, onMatch }, { from: marker(id, "ref"), to: credential.vaultRef, onMatch });
  }
  const replacements = await transformDocuments(documents, blob, substitutions, matches);
  return { replacements, substitutions };
}

// A member may only contain a copy of another member's credential, or a value from a
// seller Harness. Give the copy an installation-local owner so exporting that member
// by itself can detach it again. This creates no grant to any Operator or Harness.
function retainContentDependencies(document: Json, matches: ReadonlySet<string>) {
  const owned = new Set(bindings(document).map(binding => binding.credentialId));
  const missing = [...matches].filter(id => !owned.has(id));
  if (!missing.length) return;
  const secretRequests = missing.map((id, index) => ({
    id: randomUuid(), name: "CONTENT_KEY_" + (index + 1), credentialId: id, status: "requested", metadata: {},
  }));
  document.projects = [...rows(document.projects), {
    id: randomUuid(), name: "导入凭据", metadata: { archiveCredentialRequirements: true }, sources: [], secretRequests,
  }];
}

// Scan the original bytes once, longest first at a shared offset. A replacement must never
// trigger a second replacement, even if a buyer value contains another marker.
class Replacer {
  private readonly rules;
  readonly overlap: number;
  constructor(substitutions: Substitution[]) {
    this.rules = substitutions.map(({ from, to, onMatch }) => ({ from: Buffer.from(from), to: Buffer.from(to), onMatch }))
      .sort((a, b) => b.from.length - a.from.length);
    this.overlap = Math.max(0, ...this.rules.map(rule => rule.from.length - 1));
  }

  chunk(bytes: Buffer, end: number) {
    const parts: Buffer[] = [];
    let offset = 0;
    const next = this.rules.map(rule => bytes.indexOf(rule.from));
    while (offset < end) {
      let index = -1;
      let start = end;
      for (let i = 0; i < this.rules.length; i++) {
        if (next[i] >= 0 && next[i] < offset) next[i] = bytes.indexOf(this.rules[i].from, offset);
        if (next[i] >= offset && next[i] < start) { index = i; start = next[i]; }
      }
      if (index < 0) break;
      const rule = this.rules[index];
      rule.onMatch?.();
      parts.push(bytes.subarray(offset, start), rule.to);
      offset = start + rule.from.length;
    }
    const consumed = Math.max(offset, end);
    const tail = bytes.subarray(offset, consumed);
    return { output: parts.length ? Buffer.concat([...parts, tail]) : tail, consumed, changed: parts.length > 0 };
  }

  bytes(input: Uint8Array) {
    const result = this.chunk(Buffer.from(input.buffer, input.byteOffset, input.byteLength), input.byteLength);
    return result.changed ? result.output : input;
  }

  text(input: string) {
    if (!this.rules.length) return input;
    const original = Buffer.from(input);
    const result = this.bytes(original);
    return original === result ? input : Buffer.from(result).toString();
  }
}

async function rewriteFile(blob: BlobProvider, digest: string, replace: Replacer, structured: boolean): Promise<BlobHead | undefined> {
  const root = await mkdtemp(join(tmpdir(), "mao-credential-file-"));
  try {
    const source = join(root, "source");
    const target = join(root, "target");
    await blob.getFile(digest, source);
    const file = await open(target, "wx", 0o600);
    let tail = Buffer.alloc(0);
    let changed = false;
    let size = 0;
    const json = structured ? new ArchiveJsonStrings(text => replace.text(text)) : undefined;
    const write = async (chunk: Uint8Array, final = false) => {
      let output: Uint8Array;
      if (json) {
        output = json.push(chunk, final);
        changed = json.changed;
      } else {
        const bytes = Buffer.concat([tail, chunk]);
        const result = replace.chunk(bytes, final ? bytes.length : Math.max(0, bytes.length - replace.overlap));
        changed ||= result.changed;
        tail = Buffer.from(bytes.subarray(result.consumed));
        output = result.output;
      }
      if (output.length) await file.writeFile(output);
      size += output.length;
    };
    try {
      await consumeFileChunks(source, write);
      await write(new Uint8Array(), true);
    } finally { await file.close(); }
    if (changed) return { digest: await blob.putFile(target), size };
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function transformDocuments(documents: Json[], blob: BlobProvider, substitutions: Substitution[], matches?: Set<string>) {
  const replacements = new Map<string, BlobHead>();
  if (!substitutions.length) return replacements;
  const replace = new Replacer(substitutions);
  const jsonBytes = (bytes: Uint8Array) => {
    const json = new ArchiveJsonStrings(text => replace.text(text));
    const output = json.push(bytes, true);
    return json.changed ? output : bytes;
  };
  const jsonPath = /\.(?:json|ndjson|jsonl)$/i;
  const files = new Set<string>();
  const authored = new Set(documents.flatMap(doc => [...portableAuthoredSourceDigests(doc)]));
  const structured = new Set<string>();
  const protectedFiles = new Set<string>();
  const matchesByFile = new Map<string, string[]>();
  const gitBundles = new Set<string>();
  const commits = new Map<string, string>();
  const collect = (input: unknown) => {
    if (typeof input === "string" && /^cas:\/\/sha256:[\da-f]{64}$/.test(input)) files.add(input.slice(6));
    if (input && typeof input === "object") for (const item of Object.values(input)) collect(item);
  };
  for (const doc of documents) {
    collect(doc);
    for (const resource of validateExternalResources(doc.externalResources)) for (const file of resource.files) {
      if (jsonPath.test(file.key)) structured.add(file.ref.slice(6));
      if (resource.adapter !== "files" && ["postgresql.dump", "postgresql-native.json"].includes(file.key)) protectedFiles.add(file.ref.slice(6));
      if (matches && file.key === "postgresql-native.json" && resource.adapter !== "files") {
        const manifest = JSON.parse(new TextDecoder().decode(await blob.get(file.ref.slice(6))));
        const markers = new Set(manifest.credentialPlaceholders ?? []);
        matches.clear();
        for (const rule of substitutions) if (markers.has(rule.from)) rule.onMatch?.();
        if (matches.size) matchesByFile.set(file.ref.slice(6), [...matches]);
      }
    }
    for (const machine of rows(record(doc.continuity)?.machineDevelopment)) {
      gitBundles.add(String(machine.gitBundleRef).slice(6));
      const restored = record(machine.restored);
      if (restored?.sourceRef) authored.add(String(restored.sourceRef).slice(6));
    }
    for (const [path, ref] of Object.entries(record(record(doc.registry)?.files) ?? {})) {
      if (jsonPath.test(path)) structured.add(String(ref).slice(6));
    }
    for (const project of rows(doc.projects)) for (const source of rows(project.sources)) {
      const meta = record(source.metadata);
      if (meta?.mediaType === "application/json" || jsonPath.test(String(meta?.fileName ?? meta?.path))) structured.add(String(source.ref).slice(6));
    }
    for (const row of rows(doc.records)) for (const file of rows(row.files)) {
      if (file.mediaType === "application/json" || jsonPath.test(String(file.path))) structured.add(String(file.ref).slice(6));
    }
  }
  for (const digest of files) {
    if (protectedFiles.has(digest)) continue;
    matches?.clear();
    if (gitBundles.has(digest)) {
      const result = await rewriteLinkedGitBundle(blob, digest, bytes => replace.bytes(bytes), jsonBytes);
      if (result) {
        replacements.set(digest, { digest: result.digest, size: result.size });
        for (const [old, next] of result.commits) commits.set(old, next);
      }
    } else if (authored.has(digest)) {
      const entries = await readAuthoredProjectSourceArchive(await blob.get(digest));
      const updated = new Map<string, Uint8Array>();
      let changed = false;
      for (const [name, bytes] of entries) {
        const path = replace.text(name);
        if (updated.has(path)) throw new Error("duplicate linked source path");
        const next = jsonPath.test(name) ? jsonBytes(bytes) : replace.bytes(bytes);
        changed ||= next !== bytes || path !== name;
        updated.set(path, next);
      }
      if (changed) {
        const bytes = await createZip(updated);
        await readAuthoredProjectSourceArchive(bytes);
        replacements.set(digest, { digest: await blob.put(bytes), size: bytes.length });
      }
    } else {
      const updated = await rewriteFile(blob, digest, replace, structured.has(digest));
      if (updated) replacements.set(digest, updated);
    }
    if (matches?.size) matchesByFile.set(digest, [...matches]);
  }
  // Schema labels, generated identities and integrity fields are not user content. In
  // particular a short credential must not rewrite the UUID that links it to its card.
  const protocolFields = new Set(["schema", "graphMode", "kind", "status", "authKind", "sourceKind", "recordType",
    "exportedAt", "createdAt", "updatedAt", "mediaType", "harnessRuntime"]);
  const dataObjects = new Set(["metadata", "payload", "inputs", "outputs", "facts", "parameters", "config", "files"]);
  function update(item: unknown, field = "", data = false): unknown {
    if (typeof item === "string") {
      if (commits.has(item)) return commits.get(item);
      if (item.startsWith("cas://") && files.has(item.slice(6))) {
        const digest = item.slice(6);
        for (const id of matchesByFile.get(digest) ?? []) matches?.add(id);
        return "cas://" + (replacements.get(digest)?.digest ?? digest);
      }
      if (files.has(item)) return replacements.get(item)?.digest ?? item;
      if (!data && (protocolFields.has(field) || uuid.test(item) && /^(?:id|.*Id|linkedSystems)$/.test(field))) return item;
      if (field === "format" && item === authoredProjectSourceFormat) return item;
      return replace.text(item);
    }
    if (Array.isArray(item)) return item.map(value => update(value, field, data));
    const obj = record(item);
    if (!obj) return item;
    const file = typeof obj.ref === "string" && obj.ref.startsWith("cas://") ? replacements.get(obj.ref.slice(6)) : undefined;
    const rewriteKeys = data || dataObjects.has(field);
    const keys = rewriteKeys ? new ArchiveObjectKeys("document") : undefined;
    const result: Json = Object.create(null);
    for (const [key, value] of Object.entries(obj)) {
      const name = rewriteKeys ? replace.text(key) : key;
      keys?.record(key, name);
      result[name] = update(value, key, rewriteKeys);
    }
    if (file && typeof obj.size === "number") result.size = file.size;
    return result;
  }
  for (const [index, doc] of documents.entries()) {
    matches?.clear();
    const { externalResources, credentialLinks, ...fields } = doc;
    const next = update(fields) as Json;
    const registry = record(next.registry);
    if (registry?.files) registry.treeDigest = digestBytes(canonicalBytes(Object.fromEntries(
      Object.entries(registry.files).map(([key, ref]) => [key, String(ref).slice(6)]))));
    if (externalResources) {
      for (const resource of rows(externalResources)) for (const file of rows(resource.files)) {
        for (const id of matchesByFile.get(String(file.ref).slice(6)) ?? []) matches?.add(id);
      }
      for (const row of rows(externalResources)) if (typeof row.description === "string") row.description = replace.text(row.description);
      next.externalResources = await repairLinkedResources(externalResources, blob, replacements);
    }
    if (credentialLinks) next.credentialLinks = credentialLinks;
    if (matches?.size) retainContentDependencies(next, matches);
    documents[index] = next;
  }
  return replacements;
}
