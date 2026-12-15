import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateExternalResources } from "./external-archive";
import { resourceObject, type ExternalResource, type ResourceFile, type ResourceObject } from "./external-resource-types";
import { consumeFileChunks } from "./file-chunks";
import { canonicalJson, digestBytes } from "./legacy/foundation";
import { managedMachinePostgresAdapter } from "./machine-postgres";
import type { BlobProvider } from "./providers";

type Replacement = { digest: string; size: number };
type ResourceFiles = ReadonlyMap<string, ResourceFile>;
type ResourceManifest = (manifest: ResourceObject, previous: ResourceFiles, current: ResourceFiles) => Promise<ResourceObject>;

function digest(file: ResourceFile): string {
  return file.ref.slice(6);
}

async function repairManifest(blob: BlobProvider, previous: ResourceFiles, current: Map<string, ResourceFile>,
  key: string, format: string, repair: ResourceManifest): Promise<void> {
  const file = current.get(key);
  if (!file) throw new Error("linked resource manifest is missing");
  const bytes = await blob.get(digest(file));
  if (bytes.byteLength !== file.size || digestBytes(bytes) !== digest(file)) throw new Error("linked resource manifest checksum differs");
  const manifest = resourceObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (manifest?.format !== format) throw new Error("invalid linked resource manifest");
  const repaired = await repair(manifest, previous, current);
  if (repaired === manifest) return;
  const output = new TextEncoder().encode(JSON.stringify(repaired, null, 2));
  const next = digestBytes(output);
  if (await blob.put(output, next) !== next) throw new Error("linked resource manifest storage checksum differs");
  current.set(key, { ...file, ref: "cas://" + next, size: output.byteLength });
}

function updateManifestRows(
  manifest: ResourceObject, field: string, rows: ResourceObject[], expected: number | undefined,
): ResourceObject {
  const original = manifest[field];
  if (!Array.isArray(original) || (expected !== undefined && rows.length !== expected)) throw new Error("invalid linked resource manifest entries");
  return rows.every((row, index) => row === original[index]) ? manifest : { ...manifest, [field]: rows };
}

async function repairFileManifest(manifest: ResourceObject, previous: ResourceFiles, current: ResourceFiles): Promise<ResourceObject> {
  if (!Array.isArray(manifest.files)) throw new Error("invalid linked file resource manifest");
  const seen = new Set<string>();
  const rows = manifest.files.map((value) => {
    const row = resourceObject(value);
    const key = row?.key;
    const before = typeof key === "string" && key !== "files.json" ? previous.get(key) : undefined;
    const after = typeof key === "string" ? current.get(key) : undefined;
    if (!row || typeof key !== "string" || !before || !after || seen.has(key)
      || row.digest !== digest(before) || row.size !== before.size) throw new Error("linked file resource manifest does not match its files");
    seen.add(key);
    return before === after ? row : { ...row, digest: digest(after), size: after.size };
  });
  return updateManifestRows(manifest, "files", rows, current.size - 1);
}

async function repairPostgresManifest(manifest: ResourceObject, previous: ResourceFiles, current: ResourceFiles): Promise<ResourceObject> {
  if (!Array.isArray(manifest.tables)) throw new Error("invalid linked PostgreSQL resource manifest");
  const seen = new Set<string>();
  const rows = manifest.tables.map((value) => {
    const row = resourceObject(value);
    const key = typeof row?.name === "string" ? row.name + ".ndjson" : undefined;
    const before = key && previous.get(key);
    const after = key && current.get(key);
    if (!row || !key || !before || !after || seen.has(key) || row.digest !== digest(before).slice(7)) {
      throw new Error("linked PostgreSQL resource manifest does not match its tables");
    }
    seen.add(key);
    return before === after ? row : { ...row, digest: digest(after).slice(7) };
  });
  return updateManifestRows(manifest, "tables", rows, current.size - 1);
}

async function sha1Of(blob: BlobProvider, file: ResourceFile): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "mao-linked-wikibase-"));
  try {
    const path = join(directory, "media");
    await blob.getFile(digest(file), path);
    const hash = createHash("sha1");
    await consumeFileChunks(path, chunk => { hash.update(chunk); });
    return hash.digest("hex");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function repairWikiManifest(blob: BlobProvider): ResourceManifest {
  return async (manifest, previous, current) => {
    if (!Array.isArray(manifest.media)) throw new Error("invalid linked Wikibase resource manifest");
    const rows: ResourceObject[] = [];
    for (const [index, value] of manifest.media.entries()) {
      const row = resourceObject(value);
      const key = "media-" + (index + 1);
      const before = previous.get(key);
      const after = current.get(key);
      if (!row || row.key !== key || !before || !after || typeof row.sha1 !== "string" || !/^[a-f0-9]{40}$/.test(row.sha1)) {
        throw new Error("linked Wikibase resource manifest does not match its media");
      }
      rows.push(before === after ? row : { ...row, sha1: await sha1Of(blob, after) });
    }
    return updateManifestRows(manifest, "media", rows, [...current.keys()].filter((key) => /^media-\d+$/.test(key)).length);
  };
}

/** The caller validates the source resources before editing descriptions or replacing their CAS content. */
export async function repairLinkedResources(resources: unknown, blob: BlobProvider, replacements: ReadonlyMap<string, Replacement>): Promise<ExternalResource[] | undefined> {
  if (resources === undefined) return undefined;
  if (!Array.isArray(resources)) throw new Error("invalid linked archive resources");
  const updated: ExternalResource[] = [];
  for (const resource of resources as ExternalResource[]) {
    const { review, ...content } = resource;
    if (!review) throw new Error("missing linked archive resource review");
    const previous = new Map(content.files.map((file) => [file.key, file]));
    const current = new Map(previous);
    for (const file of previous.values()) {
      const replacement = replacements.get(digest(file));
      if (replacement && (replacement.digest !== digest(file) || replacement.size !== file.size)) {
        current.set(file.key, { ...file, ref: "cas://" + replacement.digest, size: replacement.size });
      }
    }
    if ([...previous].some(([key, file]) => file !== current.get(key))) {
      switch (content.adapter) {
        case "files":
          await repairManifest(blob, previous, current, "files.json", "mao.files-resource/1", repairFileManifest);
          break;
        case "postgresql":
        case managedMachinePostgresAdapter:
          if (previous.has("postgresql.dump") || previous.has("postgresql-native.json")) {
            throw new Error("native PostgreSQL resource cannot be rewritten without rebuilding its dump and trust binding");
          }
          await repairManifest(blob, previous, current, "postgresql.json", "mao.postgresql-resource/1", repairPostgresManifest);
          break;
        case "wikibase":
          await repairManifest(blob, previous, current, "wikibase.json", "mao.wikibase-resource/1", repairWikiManifest(blob));
          break;
        default:
          throw new Error("unsupported linked archive resource adapter");
      }
      content.files = [...current.values()];
    }
    const { digest: original, ...decision } = review;
    const next = digestBytes(new TextEncoder().encode(canonicalJson({ content, decision })));
    updated.push(next === original ? resource : { ...content, review: { ...decision, digest: next } });
  }
  return validateExternalResources(updated);
}
