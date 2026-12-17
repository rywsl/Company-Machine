import { canonicalJson } from "./legacy/foundation";
import { registerBundleInstallation } from "./business-bundle-installation";
import { mkdtempSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectPortableFile, installPortableBlob } from "./business-package";
import { extractBusinessZip, writeBusinessZip } from "./business-archive-files";
import { createArchiveInventory, verifyArchiveInventory, type ArchiveInventory } from "./archive-inventory";
import { archiveMemberLinks, restoreArchiveLinks, scopeArchiveLinks } from "./archive-continuity";
import type { FactoryLink } from "./factory-links";
import { archiveIdentity, importedArchive, installArchiveOnce } from "./archive-import-receipt";
import { prepareArchiveDocument, installWithArchiveResources, validateArchivePayload, withArchiveCuts, type ArchiveCaptureCut } from "./archive-workflow";
import { assertArchiveDefinitions, closeReviewedBundleLineage, type ArchiveReviewContext, type ArchiveDocumentOptions } from "./archive-review";
import type { AsyncBusinessStore } from "./async-db";
import type { BlobProvider, SecretProvider } from "./providers";
import { exportAsyncBusinessSystem, exportPortableRegistry, importAsyncBusinessSystem, installPortableRegistry, validatePortableBusinessDocument } from "./async-portability";
import { portableAuthoredSourceDigests, verifyPortableAuthoredSourceFile } from "./portable-authored-sources";
import { ArchiveCredentialInputRequired, CompositionCredentials, linkedCredentials, restoreLinkedCredentials, type ArchiveCredentials } from "./archive-linked-credentials";

export const BUSINESS_BUNDLE_FORMAT = "mao.business-bundle/1" as const;
const digestPattern = /^sha256:[a-f0-9]{64}$/;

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
  links?: FactoryLink[];
  inventory?: ArchiveInventory;
};

type Json = Record<string, unknown>;
export type BundleContext = ArchiveReviewContext & { blob: BlobProvider };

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

function parseManifest(value: unknown): Omit<BusinessBundleManifest, "links"> & { links?: unknown } {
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
    ...(manifest.links === undefined ? {} : { links: manifest.links }),
    ...(manifest.inventory === undefined ? {} : { inventory: manifest.inventory as ArchiveInventory }),
  };
}

async function bundleFiles(root: string, directory = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = directory ? directory + "/" + entry.name : entry.name;
    if (entry.isDirectory() && !directory && ["systems", "blobs"].includes(path)) files.push(...await bundleFiles(root, path));
    else if (entry.isFile()) files.push(path);
    else throw new Error("business bundle contains an invalid file");
  }
  return files;
}

async function verifyEntries(root: string, manifest: BusinessBundleManifest): Promise<void> {
  const listed = new Set(["manifest.json", ...manifest.files.map(({ path }) => path)]);
  const entries = await bundleFiles(root);
  if (listed.size !== entries.length || entries.some((name) => !listed.has(name))) throw new Error("business bundle file set is not closed");
  const files = new Map(manifest.files.map((file) => [file.path, file]));
  const expected = [...manifest.systems, ...manifest.blobs];
  if (expected.length !== manifest.files.length) throw new Error("business bundle manifest files do not match entries");
  for (const item of expected) {
    const file = files.get(item.path);
    if (!file || file.digest !== item.digest || file.size !== item.size) throw new Error("business bundle file manifest mismatch");
    const verified = await inspectPortableFile(join(root, item.path));
    if (verified.size !== item.size || verified.digest !== item.digest) throw new Error("business bundle file checksum mismatch");
  }
}

export async function writeBusinessBundleDirectory(context: BundleContext, targets: readonly BusinessBundleTarget[], directory: string, options: ArchiveDocumentOptions = {}): Promise<BusinessBundleManifest> {
  return buildBusinessBundleDirectory(context, targets, directory, options);
}

async function buildBusinessBundleDirectory(context: BundleContext, targets: readonly BusinessBundleTarget[], directory: string, options?: ArchiveDocumentOptions): Promise<BusinessBundleManifest> {
  const unique = [...new Map(targets.map((target) => [target.id, { id: target.id, kind: target.kind ?? "business_system" }])).values()];
  if (!unique.length || unique.some(({ id }) => !id || id.length > 255)) throw new Error("business bundle targets are invalid");
  const documents: Array<{ target: BusinessBundleTarget; document: Json }> = [];
  let links: FactoryLink[] = [];
  const secretValues: string[] = [];
  const composition = options?.mode === "composition" ? new CompositionCredentials() : undefined;
  const sourceSystems = await context.store.listBusinessSystems();
  const members = unique.map((target) => {
    const source = target.kind === "registry_line"
      ? sourceSystems.find((candidate) => {
          const kernel = object(candidate.metadata.kernel);
          const line = typeof kernel?.line === "string" ? kernel.line : undefined;
          return line === target.id || line?.replace(/^Line:/i, "") === target.id.replace(/^Line:/i, "");
        })
      : sourceSystems.find((candidate) => candidate.id === target.id);
    if (!source) throw new Error(target.kind === "registry_line" ? "Registry line has no business system binding" : "business system was not found");
    return { target, sourceId: source.id };
  });
  if (new Set(members.map(({ sourceId }) => sourceId)).size !== members.length) throw new Error("business bundle contains duplicate systems");
  const memberIds = new Set(members.map(({ sourceId }) => sourceId));
  const capture = async (cuts: ReadonlyMap<string, ArchiveCaptureCut>) => {
    await context.store.transaction(async (transaction) => {
      const snapshot = new (context.store.constructor as typeof AsyncBusinessStore)(transaction, { clock: context.store.clock, uuid: context.store.uuid });
      links = (await snapshot.listFactoryLinks()).filter(({ sourceSystemId, targetSystemId }) =>
        memberIds.has(sourceSystemId) && memberIds.has(targetSystemId));
      for (const { target, sourceId } of members) {
        const document = await exportAsyncBusinessSystem(snapshot, sourceId, (ref) => context.secret.get(ref), undefined, (value) => secretValues.push(value), Boolean(options), context, composition);
        if (!document) throw new Error("business system was not found");
        documents.push({ target, document });
      }
    });
    for (const [index, { sourceId }] of members.entries()) {
      const document = documents[index].document;
      const registry = await exportPortableRegistry(context.store, sourceId, context.root, context.blob);
      if (registry) document.registry = registry;
    }
    scopeArchiveLinks(documents.map(({ document }) => document));
    if (options) {
      const original = documents.map(({ document }) => document);
      for (const [index, member] of documents.entries()) {
        const sourceId = members[index].sourceId;
        member.document = await prepareArchiveDocument(member.document, { ...context, knownSecrets: secretValues, substitutions: composition?.substitutions },
          { ...options, ...cuts.get(sourceId) });
      }
      const prepared = documents.map(({ document }) => document);
      if (composition) {
        await composition.detach(prepared, context.blob);
        for (const [index, document] of prepared.entries()) documents[index].document = document;
      } else closeReviewedBundleLineage(original, prepared, links);
    }
  };
  if (options) await withArchiveCuts(members.map(({ sourceId }) => sourceId), context, options, capture);
  else await capture(new Map());
  await mkdir(join(directory, "systems"), { recursive: true });
  const systems: BusinessBundleEntry[] = [];
  const blobMap = new Map<string, { digest: string; path: string; size: number }>();
  const authoredSources = new Set<string>();
  for (const [index, { target, document }] of documents.entries()) {
    for (const digest of portableAuthoredSourceDigests(document)) authoredSources.add(digest);
    const path = `systems/${String(index + 1).padStart(6, "0")}.json`;
    const output = join(directory, path);
    await writeFile(output, canonicalJson(jsonValue(document)) + "\n", { flag: "wx", encoding: "utf8", mode: 0o600 });
    systems.push({ sourceId: target.id, kind: target.kind ?? "business_system", path, ...await inspectPortableFile(output, secretValues) });
    for (const blobDigest of refs(document)) blobMap.set(blobDigest, { digest: blobDigest, path: `blobs/${blobDigest.slice(7)}`, size: 0 });
  }
  if (blobMap.size) await mkdir(join(directory, "blobs"));
  for (const item of blobMap.values()) {
    const output = join(directory, item.path);
    await context.blob.getFile(item.digest, output);
    const verified = await inspectPortableFile(output, secretValues);
    if (verified.digest !== item.digest) throw new Error("CAS blob checksum mismatch");
    if (authoredSources.has(item.digest)) await verifyPortableAuthoredSourceFile(output);
    item.size = verified.size;
  }
  const files: BusinessBundleFile[] = [...systems, ...[...blobMap.values()].map(({ digest, path, size }) => ({ digest, path, size }))]
    .sort((left, right) => left.path.localeCompare(right.path));
  const manifest: BusinessBundleManifest = {
    format: BUSINESS_BUNDLE_FORMAT, createdAt: context.store.timestamp(),
    protection: { mode: "plaintext", envelope: "portable" }, isolation,
    systems, blobs: [...blobMap.values()].sort((left, right) => left.digest.localeCompare(right.digest)), files, links,
    inventory: createArchiveInventory(documents.map(({ document }) => document)),
  };
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", encoding: "utf8", mode: 0o600 });
  return manifest;
}

export function writeBusinessBundleFile(file: string, directory: string, manifest: BusinessBundleManifest): Promise<void> {
  return writeBusinessZip(file, new Map(["manifest.json", ...manifest.files.map(({ path }) => path)].map((path) => [path, join(directory, path)])));
}

export async function readBusinessBundleDirectory(
  directory: string,
  validateGraph?: (graph: unknown) => string | undefined,
): Promise<{ manifest: BusinessBundleManifest; documents: Json[] }> {
  const manifestEntry = (await readdir(directory, { withFileTypes: true })).find((entry) => entry.name === "manifest.json");
  if (!manifestEntry?.isFile()) throw new Error("business bundle manifest is missing");
  const { links, ...header } = parseManifest(await Bun.file(join(directory, "manifest.json")).json());
  await verifyEntries(directory, header);
  const documents = await Promise.all(header.systems.map(async (member) => {
    const document = await Bun.file(join(directory, member.path)).json() as Json;
    validatePortableBusinessDocument(document, validateGraph);
    validateArchivePayload(document);
    return document;
  }));
  const topology = archiveMemberLinks(documents, links);
  const manifest: BusinessBundleManifest = { ...header, ...(links === undefined ? {} : { links: topology }) };
  const blobDigests = new Set(manifest.blobs.map(({ digest }) => digest));
  const referenced = new Set(documents.flatMap((document) => [...refs(document)]));
  if (referenced.size !== blobDigests.size || [...referenced].some((digest) => !blobDigests.has(digest))) {
    throw new Error("business bundle referenced CAS closure does not match");
  }
  const authoredSources = new Set(documents.flatMap((document) => [...portableAuthoredSourceDigests(document)]));
  for (const { digest, path } of manifest.blobs) {
    if (authoredSources.has(digest)) await verifyPortableAuthoredSourceFile(join(directory, path));
  }
  verifyArchiveInventory(manifest.inventory, documents);
  return { manifest, documents };
}

async function withBundleDirectory<T>(file: string, action: (directory: string) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "mao-bundle-unpack-"));
  try {
    await extractBusinessZip(file, directory);
    return await action(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export const readBusinessBundleFile = (file: string, validateGraph?: (graph: unknown) => string | undefined) =>
  withBundleDirectory(file, (directory) => readBusinessBundleDirectory(directory, validateGraph));

export const importBusinessBundleFile = (context: BundleContext, file: string, validateGraph?: (graph: unknown) => string | undefined, installationId?: string, credentials?: ArchiveCredentials) =>
  withBundleDirectory(file, (directory) => importBusinessBundleDirectory(context, directory, validateGraph, installationId, credentials));

export async function importBusinessBundleDirectory(context: BundleContext, directory: string, validateGraph?: (graph: unknown) => string | undefined, installationId = context.store.uuid(), credentials?: ArchiveCredentials) {
  const { manifest, documents } = await readBusinessBundleDirectory(directory, validateGraph);
  const digest = archiveIdentity(manifest);
  type Member = { id: string; name: string; sourceId: string; kind: string };
  const prior = await importedArchive<Member[]>(context.store.db, installationId, digest);
  if (prior) return { installationId, systems: prior, manifest };
  for (const document of documents) assertArchiveDefinitions(document);
  const required = linkedCredentials(documents);
  if (required.length && !credentials) throw new ArchiveCredentialInputRequired(required);
  const blobSizes = new Map(manifest.blobs.map(({ digest, size }) => [digest, size]));
  for (const blob of manifest.blobs) await installPortableBlob(context.blob, join(directory, blob.path), blob);
  const { replacements, substitutions } = await restoreLinkedCredentials(documents, context.blob, credentials);
  for (const { digest, size } of replacements.values()) blobSizes.set(digest, size);
  for (const document of documents) validatePortableBusinessDocument(document, validateGraph);
  const registries = await Promise.all(documents.map((document) => installPortableRegistry(document, context.root, context.blob)));
  const imported = await installWithArchiveResources(documents, { ...context, substitutions }, installationId, installations =>
    context.store.transaction(transaction => installArchiveOnce(transaction, installationId, digest, async () => {
      const snapshot = new (context.store.constructor as typeof AsyncBusinessStore)(transaction, { clock: context.store.clock, uuid: context.store.uuid });
      const results: Array<{ id: string; name: string; sourceId: string; kind: string }> = [];
      const links = archiveMemberLinks(documents, manifest.links);
      const recordsByMember = new Map<string, Map<string, string>>();
      if (links.length) for (const document of documents) {
        const records = new Map<string, string>();
        for (const row of Array.isArray(document.records) ? document.records : []) {
          const id = object(row)?.id;
          if (typeof id === "string") records.set(id, snapshot.uuid());
        }
        recordsByMember.set(String(object(document.system)?.id), records);
      }
      for (const [index, original] of documents.entries()) {
        const document = JSON.parse(JSON.stringify(original)) as Json;
        const source = object(document.system);
        const sourceId = String(source?.id);
        const upstreamRecordIds = new Map<string, string>();
        for (const link of links) {
          if (link.targetSystemId !== sourceId) continue;
          for (const [oldId, newId] of recordsByMember.get(link.sourceSystemId) ?? []) {
            if (upstreamRecordIds.has(oldId)) throw new Error("duplicate upstream archive record ID");
            upstreamRecordIds.set(oldId, newId);
          }
        }
        const system = await importAsyncBusinessSystem(snapshot, document, {
          installation: { bundleInstallationId: installationId, bundleMemberKind: manifest.systems[index].kind, bundleSourceId: manifest.systems[index].sourceId },
          blobSizes, validateGraph, registryRoot: registries[index], requireAcceptance: true,
          transaction, appendEvent: false, archiveInstallation: installations[index], credentials,
          reservedRecordIds: recordsByMember.get(sourceId), upstreamRecordIds,
        });
        const member = manifest.systems[index];
        await snapshot.appendEventInTransaction(transaction, "business.bundle.member.imported", { installationId, businessSystemId: system.id, sourceId: member.sourceId, kind: member.kind });
        results.push({ ...system, sourceId: member.sourceId, kind: member.kind });
      }
      await restoreArchiveLinks(transaction, documents, results.map(({ id }) => id), links);
      await registerBundleInstallation(transaction, installationId, results, context.store.timestamp());
      return results;
    })));
  return { installationId, systems: imported, manifest };
}

// Existing callers using byte arrays can use the same verifier and file format.
export async function exportBusinessBundle(context: BundleContext, targets: readonly BusinessBundleTarget[]) {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-export-"));
  try {
    const directory = join(root, "bundle");
    const manifest = await buildBusinessBundleDirectory(context, targets, directory);
    const path = join(root, "bundle.zip");
    await writeBusinessBundleFile(path, directory, manifest);
    return { manifest, archive: new Uint8Array(await Bun.file(path).arrayBuffer()) };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function importBusinessBundle(context: BundleContext, archive: Uint8Array, validateGraph?: (graph: unknown) => string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-import-"));
  try {
    const path = join(root, "bundle.zip");
    await writeFile(path, archive);
    return await importBusinessBundleFile(context, path, validateGraph);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
