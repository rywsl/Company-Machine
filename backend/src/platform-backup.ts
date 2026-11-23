import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { randomUuid, canonicalJson } from "./legacy/foundation";
import { ProviderError } from "./provider-errors";
import type { BlobProvider } from "./providers";
import { AsyncBusinessStore } from "./async-db";
import { exportAsyncBusinessSystem, importAsyncBusinessSystem } from "./async-portability";

export const PLATFORM_BACKUP_FORMAT = "mao-platform-backup/1" as const;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const casPattern = /^cas:\/\/(sha256:[0-9a-f]{64})$/;
const relativePathPattern = /^(?!\/)(?![A-Za-z]:[\\/])(?:[^\\/]+\/)*[^\\/]+$/;

export type PlatformBackupFile = { path: string; digest: string; size: number };
export type PlatformBackupManifest = {
  format: typeof PLATFORM_BACKUP_FORMAT;
  createdAt: string;
  protection: { mode: "plaintext"; envelope: "portable" };
  isolation: { scope: "platform"; identities: "remapped"; secrets: "references-only"; runtime: "reset"; host: "omitted" };
  source: { stateProvider?: string; blobProvider: string; systemCount: number };
  systems: Array<{ sourceId: string; path: string; digest: string; size: number }>;
  blobs: Array<{ digest: string; path: string; size: number }>;
  files: PlatformBackupFile[];
};

export type PlatformBackupContext = {
  store: AsyncBusinessStore;
  blob: BlobProvider;
  readSecret?: (ref: string) => Promise<string | undefined>;
  stateProvider?: string;
  blobProvider?: string;
  fallbackGraph?: unknown;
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
  try { const info = await stat(path); return info.isFile() ? "file" : info.isDirectory() ? "directory" : "missing"; }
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
  const raw = JSON.parse(await readFile(join(root, "manifest.json"), "utf8")) as Partial<PlatformBackupManifest>;
  if (raw.format !== PLATFORM_BACKUP_FORMAT || !Array.isArray(raw.systems) || !Array.isArray(raw.blobs) || !Array.isArray(raw.files)) {
    fail("platform backup manifest is invalid");
  }
  if (!raw.protection || raw.protection.mode !== "plaintext" || raw.protection.envelope !== "portable") fail("platform backup protection is invalid");
  if (!raw.isolation || raw.isolation.scope !== "platform" || raw.isolation.identities !== "remapped" || raw.isolation.secrets !== "references-only" || raw.isolation.runtime !== "reset" || raw.isolation.host !== "omitted") fail("platform backup isolation is invalid");
  const paths = [...raw.files.map((item) => item.path), ...raw.systems.map((item) => item.path), ...raw.blobs.map((item) => item.path)];
  if (paths.some((path) => typeof path !== "string" || !relativePathPattern.test(path) || path.split("/").some((part) => part === "." || part === ".." || !part))) fail("platform backup path is invalid");
  return raw as PlatformBackupManifest;
}

export async function verifyPlatformBackup(destination: string): Promise<PlatformBackupVerification> {
  const root = resolve(destination);
  if (await pathKind(root) !== "directory") return { ok: false, problems: [{ kind: "missing", path: "manifest.json" }] };
  let manifest: PlatformBackupManifest;
  try { manifest = await loadManifest(root); }
  catch { return { ok: false, problems: [{ kind: "manifest", path: "manifest.json" }] }; }
  const problems: Array<{ kind: string; path: string }> = [];
  const listed = new Set<string>(["manifest.json"]);
  for (const file of manifest.files) {
    listed.add(file.path);
    const actualPath = join(root, file.path);
    if (await pathKind(actualPath) !== "file") { problems.push({ kind: "missing", path: file.path }); continue; }
    const actual = await digestFile(actualPath);
    if (actual.digest !== file.digest || actual.size !== file.size) problems.push({ kind: "mismatch", path: file.path });
  }
  async function walk(directory: string, relative = ""): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(directory, entry.name), path);
      else if (entry.isFile() && !listed.has(path)) problems.push({ kind: "extra", path });
    }
  }
  await walk(root);
  for (const system of manifest.systems) {
    try { JSON.parse(await readFile(join(root, system.path), "utf8")); }
    catch { problems.push({ kind: "document", path: system.path }); }
  }
  return { ok: problems.length === 0, problems: problems.sort((a, b) => `${a.kind}:${a.path}`.localeCompare(`${b.kind}:${b.path}`)), manifest };
}

export async function createPlatformBackup(destination: string, context: PlatformBackupContext): Promise<PlatformBackupManifest> {
  const target = resolve(destination);
  if (await pathKind(target) !== "missing") throw new ProviderError("PROVIDER_CONFIG_INVALID", "platform backup destination must be a new directory", { path: target });
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const stage = join(parent, `.${basename(target)}-${randomUuid()}`);
  await mkdir(stage);
  try {
    const exported = await context.store.transaction(async (transaction) => {
      const snapshotStore = new AsyncBusinessStore(transaction, { clock: context.store.clock, uuid: context.store.uuid });
      const systems = await snapshotStore.listBusinessSystems();
      const documents: Array<{ id: string; document: Record<string, unknown> }> = [];
      for (const system of systems) {
        const document = await exportAsyncBusinessSystem(snapshotStore, system.id, context.readSecret ?? (async () => undefined), context.fallbackGraph);
        if (document) documents.push({ id: system.id, document: JSON.parse(JSON.stringify(document)) as Record<string, unknown> });
      }
      return documents;
    });
    const systemFiles: PlatformBackupManifest["systems"] = [];
    const blobMap = new Map<string, { digest: string; path: string; size: number }>();
    await mkdir(join(stage, "systems"));
    await mkdir(join(stage, "blobs"));
    for (let index = 0; index < exported.length; index += 1) {
      const system = exported[index];
      const document = system.document;
      const path = `systems/${String(index + 1).padStart(6, "0")}.json`;
      const portableDocument = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
      const bytes = new TextEncoder().encode(`${canonicalJson(portableDocument)}\n`);
      await writeFile(join(stage, path), bytes, { flag: "wx" });
      const description = await digestFile(join(stage, path));
      systemFiles.push({ sourceId: system.id, path, digest: description.digest, size: description.size });
      for (const digest of casReferences(document)) {
        ensureDigest(digest);
        if (blobMap.has(digest)) continue;
        const blobPath = `blobs/${digest.slice(7)}`;
        await context.blob.getFile(digest, join(stage, blobPath));
        const actual = await digestFile(join(stage, blobPath));
        if (actual.digest !== digest) fail("platform backup blob digest mismatch", { digest });
        blobMap.set(digest, { digest, path: blobPath, size: actual.size });
      }
    }
    const files: PlatformBackupFile[] = [];
    for (const item of [...systemFiles, ...blobMap.values()]) files.push({ path: item.path, digest: item.digest, size: item.size });
    files.sort((a, b) => a.path.localeCompare(b.path));
    const manifest: PlatformBackupManifest = {
      format: PLATFORM_BACKUP_FORMAT,
      createdAt: context.store.timestamp(),
      protection: { mode: "plaintext", envelope: "portable" },
      isolation: { scope: "platform", identities: "remapped", secrets: "references-only", runtime: "reset", host: "omitted" },
      source: { ...(context.stateProvider ? { stateProvider: context.stateProvider } : {}), blobProvider: context.blobProvider ?? context.blob.kind, systemCount: systemFiles.length },
      systems: systemFiles,
      blobs: [...blobMap.values()].sort((a, b) => a.digest.localeCompare(b.digest)),
      files,
    };
    await writeFile(join(stage, "manifest.json"), `${canonicalJson(manifest)}\n`, { encoding: "utf8", flag: "wx" });
    await publishStage(stage, target);
    return manifest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function restorePlatformBackup(destination: string, context: PlatformBackupContext): Promise<{ imported: Array<{ id: string; name: string }>; blobs: number }> {
  const verification = await verifyPlatformBackup(destination);
  if (!verification.ok || !verification.manifest) throw new ProviderError("PROVIDER_CONFIG_INVALID", "platform backup verification failed", { problems: verification.problems });
  const manifest = verification.manifest;
  const createdBlobs: string[] = [];
  try {
    for (const blob of manifest.blobs) {
      const before = await context.blob.head(blob.digest);
      if (!before) {
        const actual = await context.blob.putFile(join(resolve(destination), blob.path));
        if (actual !== blob.digest) throw new ProviderError("CAS_CONFLICT", "platform backup blob digest mismatch", { digest: blob.digest });
        createdBlobs.push(blob.digest);
      } else if (before.size !== blob.size) throw new ProviderError("CAS_CONFLICT", "existing blob size does not match platform backup", { digest: blob.digest });
    }
    const blobProblems = await context.blob.verify(manifest.blobs.map((blob) => blob.digest));
    if (blobProblems.length) throw new ProviderError("CAS_INTEGRITY_FAILED", "platform backup blob verification failed", { problems: blobProblems });
    const imported = await context.store.transaction(async (transaction) => {
      const results: Array<{ id: string; name: string }> = [];
      for (const system of manifest.systems) {
        const document = JSON.parse(await readFile(join(resolve(destination), system.path), "utf8")) as Record<string, unknown>;
        const imported = await importAsyncBusinessSystem(context.store, document, { blobSizes: new Map(manifest.blobs.map((blob) => [blob.digest, blob.size])), transaction, appendEvent: false });
        await context.store.appendEventInTransaction(transaction, "business.system.imported", { businessSystemId: imported.id, sourceSchema: PLATFORM_BACKUP_FORMAT });
        results.push(imported);
      }
      return results;
    });
    return { imported, blobs: manifest.blobs.length };
  } catch (error) {
    for (const digest of createdBlobs) { try { await context.blob.remove?.(digest); } catch { /* preserve original failure */ } }
    throw error;
  }
}

