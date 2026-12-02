import { canonicalJson, digestBytes } from "./legacy/foundation";
import type { AsyncBusinessStore } from "./async-db";
import type { BlobProvider, SecretProvider } from "./providers";
import { exportAsyncBusinessSystem, exportPortableRegistry, importAsyncBusinessSystem, installPortableRegistry, validatePortableBusinessDocument } from "./async-portability";
import { readAuthoredProjectSourceArchive } from "./authored-project-source";
import { portableAuthoredSourceDigests } from "./portable-authored-sources";
import { createZip, readZip } from "./zip";

export const BUSINESS_BUNDLE_FORMAT = "mao.business-bundle/1" as const;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const maxBundleSize = 64 * 1024 * 1024;

export type BusinessBundleTarget = { id: string; kind?: "business_system" | "registry_line" };
export type BusinessBundleEntry = {
  sourceId: string;
  kind: "business_system" | "registry_line";
  path: string;
  digest: string;
  size: number;
};
export type BusinessBundleFile = { path: string; digest: string; size: number };
export type BusinessBundleManifest = {
  format: typeof BUSINESS_BUNDLE_FORMAT;
  createdAt: string;
  protection: { mode: "plaintext"; envelope: "portable" };
  isolation: { scope: "business-set"; identities: "remapped"; secrets: "references-only"; runtime: "reset"; host: "omitted" };
  systems: BusinessBundleEntry[];
  blobs: Array<{ digest: string; path: string; size: number }>;
  files: BusinessBundleFile[];
};

type Json = Record<string, unknown>;
type BundleContext = { store: AsyncBusinessStore; root: string; blob: BlobProvider; secret: SecretProvider };

const isolation: BusinessBundleManifest["isolation"] = {
  scope: "business-set", identities: "remapped", secrets: "references-only", runtime: "reset", host: "omitted",
};

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
}

function refs(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string" && value.startsWith("cas://")) {
    const digest = value.slice(6);
    if (!digestPattern.test(digest)) throw new Error("invalid CAS reference");
    found.add(digest);
  } else if (Array.isArray(value)) for (const item of value) refs(item, found);
  else {
    const record = object(value);
    if (record) for (const item of Object.values(record)) refs(item, found);
  }
  return found;
}

function jsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonValue);
  const record = object(value);
  if (record) return Object.fromEntries(Object.entries(record).flatMap(([key, item]) => item === undefined ? [] : [[key, jsonValue(item)]]));
  return value;
}

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${canonicalJson(jsonValue(value))}\n`);
}

function parseManifest(value: unknown): BusinessBundleManifest {
  const manifest = object(value);
  if (!manifest || manifest.format !== BUSINESS_BUNDLE_FORMAT || !Array.isArray(manifest.systems)
    || !Array.isArray(manifest.blobs) || !Array.isArray(manifest.files)) throw new Error("invalid business bundle manifest");
  const protection = object(manifest.protection);
  const bundleIsolation = object(manifest.isolation);
  if (protection?.mode !== "plaintext" || protection.envelope !== "portable"
    || bundleIsolation?.scope !== "business-set" || bundleIsolation.identities !== "remapped"
    || bundleIsolation.secrets !== "references-only" || bundleIsolation.runtime !== "reset" || bundleIsolation.host !== "omitted") {
    throw new Error("unsupported business bundle protection or isolation");
  }
  const entries = manifest.systems as unknown[];
  const systems = entries.map((item) => {
    const row = object(item);
    if (!row || typeof row.sourceId !== "string" || (row.kind !== "business_system" && row.kind !== "registry_line")
      || typeof row.path !== "string" || !/^systems\/\d{6}\.json$/.test(row.path) || !digestPattern.test(String(row.digest))
      || !Number.isSafeInteger(row.size) || Number(row.size) < 0) throw new Error("invalid business bundle member");
    return { sourceId: row.sourceId, kind: row.kind, path: row.path, digest: row.digest as string, size: row.size as number };
  });
  const blobs = (manifest.blobs as unknown[]).map((item) => {
    const row = object(item);
    if (!row || !digestPattern.test(String(row.digest)) || row.path !== `blobs/${String(row.digest).slice(7)}`
      || !Number.isSafeInteger(row.size) || Number(row.size) < 0) throw new Error("invalid business bundle blob");
    return { digest: row.digest as string, path: row.path as string, size: row.size as number };
  });
  const files = (manifest.files as unknown[]).map((item) => {
    const row = object(item);
    if (!row || typeof row.path !== "string" || !digestPattern.test(String(row.digest))
      || !Number.isSafeInteger(row.size) || Number(row.size) < 0) throw new Error("invalid business bundle file");
    return { path: row.path as string, digest: row.digest as string, size: row.size as number };
  });
  if (new Set(systems.map(({ path }) => path)).size !== systems.length || new Set(blobs.map(({ path }) => path)).size !== blobs.length
    || new Set(files.map(({ path }) => path)).size !== files.length) throw new Error("business bundle contains duplicate paths");
  return {
    format: BUSINESS_BUNDLE_FORMAT,
    createdAt: String(manifest.createdAt ?? ""),
    protection: { mode: "plaintext", envelope: "portable" },
    isolation,
    systems: systems.map((system) => ({ ...system, kind: system.kind as BusinessBundleEntry["kind"] })),
    blobs,
    files,
  };
}

function verifyEntries(entries: Map<string, Uint8Array>, manifest: BusinessBundleManifest): Array<{ path: string; bytes: Uint8Array }> {
  const listed = new Set(["manifest.json", ...manifest.files.map(({ path }) => path)]);
  if ([...entries.keys()].some((name) => !listed.has(name)) || [...listed].some((name) => !entries.has(name))) throw new Error("business bundle file set is not closed");
  const files = new Map(manifest.files.map((file) => [file.path, file]));
  const expected = [...manifest.systems, ...manifest.blobs];
  if (expected.length !== manifest.files.length) throw new Error("business bundle manifest files do not match entries");
  for (const item of expected) {
    const file = files.get(item.path);
    if (!file || file.digest !== item.digest || file.size !== item.size) throw new Error("business bundle file manifest mismatch");
    const bytes = entries.get(item.path)!;
    if (bytes.byteLength !== item.size || digestBytes(bytes) !== item.digest) throw new Error("business bundle file checksum mismatch");
  }
  return expected.map((item) => ({ path: item.path, bytes: entries.get(item.path)! }));
}

export async function exportBusinessBundle(context: BundleContext, targets: readonly BusinessBundleTarget[]): Promise<{ manifest: BusinessBundleManifest; archive: Uint8Array }> {
  const unique = [...new Map(targets.map((target) => [target.id, { id: target.id, kind: target.kind ?? "business_system" }])).values()];
  if (!unique.length || unique.some(({ id }) => !id || id.length > 255)) throw new Error("business bundle targets are invalid");
  const documents: Array<{ target: BusinessBundleTarget; document: Json }> = [];
  const secretValues: string[] = [];
  const sourceSystems = await context.store.listBusinessSystems();
  for (const target of unique) {
    const source = target.kind === "registry_line"
      ? sourceSystems.find((candidate) => {
          const kernel = object(candidate.metadata.kernel);
          const line = typeof kernel?.line === "string" ? kernel.line : undefined;
          return line === target.id || line?.replace(/^Line:/i, "") === target.id.replace(/^Line:/i, "");
        })
      : sourceSystems.find((candidate) => candidate.id === target.id);
    if (!source) throw new Error(target.kind === "registry_line" ? "Registry line has no business system binding" : "business system was not found");
    const document = await exportAsyncBusinessSystem(context.store, source.id, (ref) => context.secret.get(ref), undefined, (value) => secretValues.push(value));
    if (!document) throw new Error("business system was not found");
    const registry = await exportPortableRegistry(context.store, source.id, context.root, context.blob);
    if (registry) document.registry = registry;
    documents.push({ target, document });
  }
  const entries = new Map<string, Uint8Array>();
  const systems: BusinessBundleEntry[] = [];
  const blobMap = new Map<string, { digest: string; path: string; size: number }>();
  const authoredSources = new Set<string>();
  documents.forEach(({ target, document }, index) => {
    for (const digest of portableAuthoredSourceDigests(document)) authoredSources.add(digest);
    const path = `systems/${String(index + 1).padStart(6, "0")}.json`;
    const bytes = jsonBytes(document);
    if (secretValues.some((secret) => secret && Buffer.from(bytes).includes(Buffer.from(secret, "utf8")))) {
      throw new Error("business bundle contains a configured secret");
    }
    const digest = digestBytes(bytes);
    entries.set(path, bytes);
    systems.push({ sourceId: target.id, kind: target.kind ?? "business_system", path, digest, size: bytes.byteLength });
    for (const blobDigest of refs(document)) blobMap.set(blobDigest, { digest: blobDigest, path: `blobs/${blobDigest.slice(7)}`, size: 0 });
  });
  for (const item of blobMap.values()) {
    const bytes = await context.blob.get(item.digest);
    if (digestBytes(bytes) !== item.digest) throw new Error("CAS blob checksum mismatch");
    if (authoredSources.has(item.digest)) await readAuthoredProjectSourceArchive(bytes);
    for (const secret of secretValues) {
      if (secret && Buffer.from(bytes).includes(Buffer.from(secret, "utf8"))) throw new Error("business bundle contains a configured secret");
    }
    entries.set(item.path, bytes);
    item.size = bytes.byteLength;
  }
  const files: BusinessBundleFile[] = [...systems, ...[...blobMap.values()].map(({ digest, path, size }) => ({ digest, path, size }))]
    .sort((left, right) => left.path.localeCompare(right.path));
  const manifest: BusinessBundleManifest = {
    format: BUSINESS_BUNDLE_FORMAT, createdAt: context.store.timestamp(),
    protection: { mode: "plaintext", envelope: "portable" }, isolation,
    systems, blobs: [...blobMap.values()].sort((left, right) => left.digest.localeCompare(right.digest)), files,
  };
  entries.set("manifest.json", jsonBytes(manifest));
  const archive = await createZip(entries);
  if (archive.byteLength > maxBundleSize) throw new Error("business bundle is too large");
  return { manifest, archive };
}

export async function importBusinessBundle(
  context: BundleContext,
  archive: Uint8Array,
  validateGraph?: (graph: unknown) => string | undefined,
): Promise<{ installationId: string; systems: Array<{ id: string; name: string; sourceId: string; kind: string }>; manifest: BusinessBundleManifest }> {
  if (archive.byteLength > maxBundleSize) throw new Error("business bundle is too large");
  const entries = await readZip(archive, maxBundleSize);
  const rawManifest = entries.get("manifest.json");
  if (!rawManifest) throw new Error("business bundle manifest is missing");
  const manifest = parseManifest(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawManifest)));
  verifyEntries(entries, manifest);
  const documents = manifest.systems.map((member) => {
    const bytes = entries.get(member.path);
    if (!bytes) throw new Error("business bundle system document is missing");
    const document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as Json;
    validatePortableBusinessDocument(document, validateGraph);
    return document;
  });
  const blobSizes = new Map(manifest.blobs.map(({ digest, size }) => [digest, size]));
  const referenced = new Set(documents.flatMap((document) => [...refs(document)]));
  if (referenced.size !== blobSizes.size || [...referenced].some((digest) => !blobSizes.has(digest))) {
    throw new Error("business bundle referenced CAS closure does not match");
  }
  const authoredSources = new Set(documents.flatMap((document) => [...portableAuthoredSourceDigests(document)]));
  for (const { digest, path } of manifest.blobs) {
    if (authoredSources.has(digest)) await readAuthoredProjectSourceArchive(entries.get(path)!);
  }
  for (const blob of manifest.blobs) {
    const bytes = entries.get(blob.path);
    if (!bytes) throw new Error("business bundle blob is missing");
    if (await context.blob.put(bytes, blob.digest) !== blob.digest) throw new Error("installed CAS blob checksum mismatch");
  }
  const registries = await Promise.all(documents.map((document) => installPortableRegistry(document, context.root, context.blob)));
  const installationId = context.store.uuid();
  const imported = await context.store.transaction(async (transaction) => {
    const snapshot = new (context.store.constructor as typeof AsyncBusinessStore)(transaction, { clock: context.store.clock, uuid: context.store.uuid });
    const results: Array<{ id: string; name: string; sourceId: string; kind: string }> = [];
    for (const [index, original] of documents.entries()) {
      const document = JSON.parse(JSON.stringify(original)) as Json;
      const source = object(document.system);
      if (source) source.metadata = { ...object(source.metadata), bundleInstallationId: installationId, bundleMemberKind: manifest.systems[index].kind };
      const system = await importAsyncBusinessSystem(snapshot, document, {
        blobSizes, validateGraph, registryRoot: registries[index], requireAcceptance: true,
        transaction, appendEvent: false,
      });
      const member = manifest.systems[index];
      await snapshot.appendEventInTransaction(transaction, "business.bundle.member.imported", { installationId, businessSystemId: system.id, sourceId: member.sourceId, kind: member.kind });
      results.push({ ...system, sourceId: member.sourceId, kind: member.kind });
    }
    return results;
  });
  return { installationId, systems: imported, manifest };
}

export { maxBundleSize };
