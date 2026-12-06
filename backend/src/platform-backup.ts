import { archiveIdentity, importedArchive, installArchiveOnce } from "./archive-import-receipt";
import { assertIndependentConstitutionAuthority } from "./constitution-authority";
import { prepareArchiveDocument, installWithArchiveResources, validateArchivePayload, withArchiveCuts, type ArchiveCaptureCut } from "./archive-workflow";
import type { ArchiveDocumentOptions } from "./archive-review";
import type { SecretProvider } from "./providers";
import { createArchiveInventory, verifyArchiveInventory, type ArchiveInventory } from "./archive-inventory";
import { restoreArchiveLinks, scopeArchiveLinks } from "./archive-continuity";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { randomUuid, canonicalJson } from "./legacy/foundation";
import { ProviderError } from "./provider-errors";
import type { BlobProvider } from "./providers";
import { AsyncBusinessStore } from "./async-db";
import { exportAsyncBusinessSystem, exportPortableRegistry, importAsyncBusinessSystem, installPortableRegistry, validatePortableBusinessDocument } from "./async-portability";
import { inspectPortableFile, installPortableBlob } from "./business-package";
import { portableAuthoredSourceDigests, verifyPortableAuthoredSourceFile } from "./portable-authored-sources";

export const PLATFORM_BACKUP_FORMAT = "mao-platform-backup/1" as const;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const casPattern = /^cas:\/\/(sha256:[0-9a-f]{64})$/;
const relativePathPattern = /^(?!\/)(?![A-Za-z]:[\\/])(?:[^\\/]+\/)*[^\\/]+$/;

export type PlatformBackupFile = { path: string; digest: string; size: number };
export type PlatformBackupManifest = {
  format: typeof PLATFORM_BACKUP_FORMAT;
  inventory?: ArchiveInventory;
  createdAt: string;
  protection: { mode: "plaintext"; envelope: "portable" };
  isolation: { scope: "platform"; identities: "remapped"; secrets: "references-only"; runtime: "reset"; host: "omitted" };
  source: { stateProvider?: string; blobProvider: string; systemCount: number };
  systems: Array<{ sourceId: string; path: string; digest: string; size: number }>;
  blobs: Array<{ digest: string; path: string; size: number }>;
  files: PlatformBackupFile[];
};

export type PlatformBackupContext = {
  env?: NodeJS.ProcessEnv;
  store: AsyncBusinessStore;
  blob: BlobProvider;
  secret?: SecretProvider;
  archiveOptions?: ArchiveDocumentOptions;
  installationId?: string;
  readSecret?: (ref: string) => Promise<string | undefined>;
  stateProvider?: string;
  blobProvider?: string;
  fallbackGraph?: unknown;
  root?: string;
  validateGraph?: (graph: unknown) => string | undefined;
};

export type PlatformBackupVerification = { ok: boolean; problems: Array<{ kind: string; path: string }>; manifest?: PlatformBackupManifest };

function fail(message: string, detail?: Record<string, unknown>): never {
  throw new ProviderError("PROVIDER_CONFIG_INVALID", message, detail);
}
function ensureDigest(value: unknown): string {
  if (typeof value !== "string" || !digestPattern.test(value)) fail("platform backup digest is invalid");
  return value;
}

async function pathKind(path: string): Promise<"missing" | "file" | "directory"> {
  try { const info = lstatSync(path); return info.isFile() ? "file" : info.isDirectory() ? "directory" : "missing"; }
  catch (error) { if ((error as { code?: string }).code === "ENOENT") return "missing"; throw error; }
}

async function digestFile(path: string): Promise<{ digest: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of Bun.file(path).stream() as AsyncIterable<Uint8Array>) { hash.update(chunk); size += chunk.byteLength; }
  return { digest: `sha256:${hash.digest("hex")}`, size };
}

function casReferences(value: unknown, result = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    const match = casPattern.exec(value);
    if (match) result.add(match[1]);
    return result;
  }
  if (Array.isArray(value)) for (const item of value) casReferences(item, result);
  else if (value && typeof value === "object") for (const item of Object.values(value)) casReferences(item, result);
  return result;
}

async function publishStage(stage: string, destination: string): Promise<void> {
  if (await pathKind(destination) !== "missing") throw new ProviderError("PROVIDER_CONFIG_INVALID", "platform backup destination must be a new directory", { path: destination });
  await rename(stage, destination);
}

async function loadManifest(root: string): Promise<PlatformBackupManifest> {
  const path = join(root, "manifest.json");
  if (await pathKind(path) !== "file") fail("platform backup manifest must be a regular file");
  const raw = JSON.parse(await readFile(path, "utf8")) as Partial<PlatformBackupManifest>;
  if (raw.format !== PLATFORM_BACKUP_FORMAT || !Array.isArray(raw.systems) || !Array.isArray(raw.blobs) || !Array.isArray(raw.files)) {
    fail("platform backup manifest is invalid");
  }
  if (!raw.protection || raw.protection.mode !== "plaintext" || raw.protection.envelope !== "portable") fail("platform backup protection is invalid");
  if (!raw.isolation || raw.isolation.scope !== "platform" || raw.isolation.identities !== "remapped" || raw.isolation.secrets !== "references-only" || raw.isolation.runtime !== "reset" || raw.isolation.host !== "omitted") fail("platform backup isolation is invalid");
  if (raw.source?.systemCount !== raw.systems.length) fail("platform backup source count is invalid");
  const paths = [...raw.files.map((item) => item.path), ...raw.systems.map((item) => item.path), ...raw.blobs.map((item) => item.path)];
  if (paths.some((path) => typeof path !== "string" || !relativePathPattern.test(path) || path.split("/").some((part) => part === "." || part === ".." || /[:\0]/.test(part)))) fail("platform backup path is invalid");
  const files = new Map(raw.files.map((file) => [file.path.toLowerCase(), file]));
  const entries = [...raw.systems, ...raw.blobs];
  if (files.size !== raw.files.length || entries.length !== files.size
    || new Set(entries.map(({ path }) => path.toLowerCase())).size !== entries.length
    || new Set(raw.systems.map(({ sourceId }) => sourceId)).size !== raw.systems.length) fail("platform backup files are not a closed set");
  for (const system of raw.systems) {
    if (typeof system.sourceId !== "string" || !system.sourceId || !/^systems\/\d+\.json$/.test(system.path)) fail("platform backup system entry is invalid");
  }
  for (const entry of entries) {
    ensureDigest(entry.digest);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) fail("platform backup file size is invalid");
    const file = files.get(entry.path.toLowerCase());
    if (!file || file.path !== entry.path || file.digest !== entry.digest || file.size !== entry.size) fail("platform backup file entry does not match its manifest");
  }
  return raw as PlatformBackupManifest;
}

export async function verifyPlatformBackup(destination: string): Promise<PlatformBackupVerification> {
  const root = resolve(destination);
  if (await pathKind(root) !== "directory") return { ok: false, problems: [{ kind: "missing", path: "manifest.json" }] };
  let manifest: PlatformBackupManifest;
  try { manifest = await loadManifest(root); }
  catch { return { ok: false, problems: [{ kind: "manifest", path: "manifest.json" }] }; }
  const problems: Array<{ kind: string; path: string }> = [];
  const listed = new Set<string>(["manifest.json", ...manifest.files.map(({ path }) => path)]);
  const regularFiles = new Set<string>();
  async function walk(directory: string, relative = ""): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory() && (path === "systems" || path === "blobs")) await walk(join(directory, entry.name), path);
      else if (entry.isFile() && listed.has(path)) regularFiles.add(path);
      else problems.push({ kind: "extra", path });
    }
  }
  await walk(root);
  for (const file of manifest.files) {
    if (!regularFiles.has(file.path)) { problems.push({ kind: "missing", path: file.path }); continue; }
    const actual = await digestFile(join(root, file.path));
    if (actual.digest !== file.digest || actual.size !== file.size) problems.push({ kind: "mismatch", path: file.path });
  }
  const references = new Set<string>();
  const documents: Record<string, unknown>[] = [];
  const authoredSources = new Set<string>();
  for (const system of manifest.systems) {
    if (!regularFiles.has(system.path)) continue;
    try {
      const document = JSON.parse(await readFile(join(root, system.path), "utf8"));
      validatePortableBusinessDocument(document);
      validateArchivePayload(document);
      documents.push(document);
      casReferences(document, references);
      for (const digest of portableAuthoredSourceDigests(document)) authoredSources.add(digest);
    }
    catch { problems.push({ kind: "document", path: system.path }); }
  }
  try { verifyArchiveInventory(manifest.inventory, documents); } catch { problems.push({ kind: "inventory", path: "manifest.json" }); }
  const listedBlobs = new Map(manifest.blobs.map((blob) => [blob.digest, blob]));
  for (const blob of manifest.blobs) {
    if (!references.has(blob.digest) || blob.path !== "blobs/" + blob.digest.slice(7)) {
      problems.push({ kind: "blob", path: blob.path });
    } else if (authoredSources.has(blob.digest) && regularFiles.has(blob.path)) {
      try { await verifyPortableAuthoredSourceFile(join(root, blob.path)); }
      catch { problems.push({ kind: "authored-source", path: blob.path }); }
    }
  }
  for (const digest of references) if (!listedBlobs.has(digest)) problems.push({ kind: "blob", path: digest });
  return { ok: problems.length === 0, problems: problems.sort((a, b) => `${a.kind}:${a.path}`.localeCompare(`${b.kind}:${b.path}`)), manifest };
}

export async function createPlatformBackup(destination: string, context: PlatformBackupContext): Promise<PlatformBackupManifest> {
  assertIndependentConstitutionAuthority(destination, ...(context.root ? [context.root] : []));
  const members = await context.store.listBusinessSystems();
  const ids = members.map(system => system.id);
  if (!context.root || !context.secret) return createBackupAtCut(destination, context, ids, new Map());
  return withArchiveCuts(ids, { ...context, root: context.root }, context.archiveOptions ?? {}, cuts => createBackupAtCut(destination, context, ids, cuts));
}

async function createBackupAtCut(destination: string, context: PlatformBackupContext, memberIds: string[],
  cuts: ReadonlyMap<string, ArchiveCaptureCut>): Promise<PlatformBackupManifest> {
  const target = resolve(destination);
  if (await pathKind(target) !== "missing") throw new ProviderError("PROVIDER_CONFIG_INVALID", "platform backup destination must be a new directory", { path: target });
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const stage = join(parent, `.${basename(target)}-${randomUuid()}`);
  await mkdir(stage);
  try {
    const secrets = new Set<string>();
    const exported = await context.store.transaction(async (transaction) => {
      const snapshotStore = new AsyncBusinessStore(transaction, { clock: context.store.clock, uuid: context.store.uuid });
      const systems = await snapshotStore.listBusinessSystems();
      const expected = new Set(memberIds);
      if (systems.length !== expected.size || systems.some(system => !expected.has(system.id))) throw new Error("platform membership changed while taking archive snapshot");
      const documents: Array<{ id: string; document: Record<string, unknown> }> = [];
      for (const system of systems) {
        const document = await exportAsyncBusinessSystem(snapshotStore, system.id, context.readSecret ?? (async () => undefined), context.fallbackGraph, (value) => secrets.add(value), true);
        if (document) documents.push({ id: system.id, document: JSON.parse(JSON.stringify(document)) as Record<string, unknown> });
      }
      return documents;
    });
    scopeArchiveLinks(exported.map(item => item.document));
    const systemFiles: PlatformBackupManifest["systems"] = [];
    const blobMap = new Map<string, { digest: string; path: string; size: number }>();
    const authoredSources = new Set(exported.flatMap(({ document }) => [...portableAuthoredSourceDigests(document)]));
    await mkdir(join(stage, "systems"));
    await mkdir(join(stage, "blobs"));
    for (let index = 0; index < exported.length; index += 1) {
      const system = exported[index];
      let document = system.document;
      const registry = context.root && await exportPortableRegistry(context.store, system.id, context.root, context.blob);
      if (registry) document.registry = registry;
      if (context.secret && context.root) {
        document = await prepareArchiveDocument(document, { env: context.env, store: context.store, blob: context.blob, root: context.root, secret: context.secret, knownSecrets: [...secrets] }, { ...context.archiveOptions, ...cuts.get(system.id) });
        system.document = document;
      }
      const path = `systems/${String(index + 1).padStart(6, "0")}.json`;
      const portableDocument = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
      const bytes = new TextEncoder().encode(`${canonicalJson(portableDocument)}\n`);
      await writeFile(join(stage, path), bytes, { flag: "wx" });
      const description = await inspectPortableFile(join(stage, path), [...secrets]);
      systemFiles.push({ sourceId: system.id, path, digest: description.digest, size: description.size });
      for (const digest of casReferences(document)) {
        ensureDigest(digest);
        if (blobMap.has(digest)) continue;
        const blobPath = `blobs/${digest.slice(7)}`;
        await context.blob.getFile(digest, join(stage, blobPath));
        const actual = await inspectPortableFile(join(stage, blobPath), [...secrets]);
        if (actual.digest !== digest) fail("platform backup blob digest mismatch", { digest });
        if (authoredSources.has(digest)) await verifyPortableAuthoredSourceFile(join(stage, blobPath));
        blobMap.set(digest, { digest, path: blobPath, size: actual.size });
      }
    }
    const files: PlatformBackupFile[] = [];
    for (const item of [...systemFiles, ...blobMap.values()]) files.push({ path: item.path, digest: item.digest, size: item.size });
    files.sort((a, b) => a.path.localeCompare(b.path));
    const manifest: PlatformBackupManifest = {
      format: PLATFORM_BACKUP_FORMAT,
      inventory: createArchiveInventory(exported.map(item => item.document)),
      createdAt: context.store.timestamp(),
      protection: { mode: "plaintext", envelope: "portable" },
      isolation: { scope: "platform", identities: "remapped", secrets: "references-only", runtime: "reset", host: "omitted" },
      source: { ...(context.stateProvider ? { stateProvider: context.stateProvider } : {}), blobProvider: context.blobProvider ?? context.blob.kind, systemCount: systemFiles.length },
      systems: systemFiles,
      blobs: [...blobMap.values()].sort((a, b) => a.digest.localeCompare(b.digest)),
      files,
    };
    await writeFile(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await publishStage(stage, target);
    return manifest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function restorePlatformBackup(destination: string, context: PlatformBackupContext): Promise<{ imported: Array<{ id: string; name: string }>; blobs: number }> {
  assertIndependentConstitutionAuthority(destination, ...(context.root ? [context.root] : []));
  const verification = await verifyPlatformBackup(destination);
  if (!verification.ok || !verification.manifest) throw new ProviderError("PROVIDER_CONFIG_INVALID", "platform backup verification failed", { problems: verification.problems });
  const manifest = verification.manifest;
  const root = resolve(destination);
  const manifestDigest = archiveIdentity(manifest);
  const installationId = context.installationId ?? manifestDigest;
  const previous = await importedArchive<Array<{id: string; name: string}>>(context.store.db, installationId, manifestDigest);
  if (previous) return { imported: previous, blobs: manifest.blobs.length };
  const documents = await Promise.all(manifest.systems.map(async ({ path }) => {
    const document = JSON.parse(await readFile(join(root, path), "utf8")) as Record<string, unknown>;
    validatePortableBusinessDocument(document, context.validateGraph);
    return document;
  }));
  // CAS objects can be shared by restores using independent state databases.
  // Only a collector with that full reference scope can safely delete an object.
  for (const blob of manifest.blobs) {
    await installPortableBlob(context.blob, join(root, blob.path), blob);
  }
  const registries = await Promise.all(documents.map((document) => installPortableRegistry(document, context.root, context.blob)));
  const blobSizes = new Map(manifest.blobs.map((blob) => [blob.digest, blob.size]));
  const imported = await installWithArchiveResources(documents, { ...context, root: context.root ?? root }, installationId, installs =>
    context.store.transaction(transaction => installArchiveOnce(transaction, installationId, manifestDigest, async () => {
      const results: Array<{ id: string; name: string }> = [];
      for (const [index, document] of documents.entries()) {
        const imported = await importAsyncBusinessSystem(context.store, document, {
          blobSizes, transaction, appendEvent: false, registryRoot: registries[index], requireAcceptance: true, archiveInstallation: installs[index],
        });
        await context.store.appendEventInTransaction(transaction, "business.system.imported", { businessSystemId: imported.id, sourceSchema: PLATFORM_BACKUP_FORMAT });
        results.push(imported);
      }
      await restoreArchiveLinks(transaction, documents, results.map(result => result.id));
      return results;
    })));
  return { imported, blobs: manifest.blobs.length };
}
