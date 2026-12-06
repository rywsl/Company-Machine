import { expect, test } from "bun:test";
import { join } from "node:path";
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { exportBusinessBundle, importBusinessBundle, readBusinessBundleDirectory, writeBusinessBundleDirectory, type BusinessBundleManifest } from "../src/business-bundle";
import { captureAuthoredProjectSource, readAuthoredProjectSourceArchive } from "../src/authored-project-source";
import { createAsyncBusinessPackage, exportAsyncBusinessSystem, readBusinessPackage } from "../src/async-portability";
import { createZip } from "../src/zip";
import { digestBytes } from "../src/legacy/foundation";
import { prepareProjectSources } from "../src/project-source-mounts";
import { authoredMachineForCaller } from "../src/authored-machine";
import { extractBusinessZip } from "../src/business-archive-files";
import { createAsyncApp } from "../src/async-server";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { loadBusinessKernel } from "../src/business-kernel-bridge";

const env = (root: string): NodeJS.ProcessEnv => ({ MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: `sqlite://${join(root, "state.db")}` });

test("Web archive downloads and resumes uploads above the former total-size limit", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-big-archive-"));
  const seller = createAsyncApp({ root: join(root, "seller"), dispatchers: {} });
  const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
  try {
    const source = await seller.store;
    const system = await source.createBusinessSystem({ name: "Media archive" });
    const project = await source.createProject({ businessSystemId: system.id, name: "Video" });
    const size = 67 * 1024 * 1024;
    const sourceFile = join(root, "sparse.mp4");
    const handle = await open(sourceFile, "w");
    await handle.truncate(size);
    await handle.close();
    const digest = await seller.storage.blob.putFile(sourceFile);
    await source.createArtifact({ projectId: project.id, recordType: "artifact", kind: "video", ref: "artifact://video", summary: "Archived video", status: "sealed", files: [{ ref: "cas://" + digest, digest, mediaType: "video/mp4" }], metadata: {} });
    const url = (path: string) => "http://localhost" + path;
    const exported = await seller.fetch(new Request(url("/api/v1/business-bundles/export"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ targets: [{ id: system.id }], includeSensitive: ["platform"] }),
    }));
    expect(exported.status).toBe(201);
    const link = await exported.json() as { download: string; size: number };
    const cookie = exported.headers.get("set-cookie")?.split(";", 1)[0];
    expect(cookie).toContain("mao-archive-");
    expect((await seller.fetch(new Request(url(link.download)))).status).toBe(404);
    expect(link.size).toBeGreaterThan(size);
    const uploads = "/api/v1/business-bundles/uploads";
    const session = await buyer.fetch(new Request(url(uploads), {
      method: "POST", body: JSON.stringify({ type: "zip", size: link.size }),
    }));
    expect(session.status).toBe(201);
    const upload = await session.json() as { id: string; token: string; chunkSize: number };
    const endpoint = url(uploads + "/" + upload.id);
    const token = { "x-mao-upload-token": upload.token };
    for (let offset = 0; offset < link.size;) {
      const end = Math.min(offset + upload.chunkSize, link.size);
      const chunk = await seller.fetch(new Request(url(link.download), { headers: { cookie: cookie!, range: "bytes=" + offset + "-" + (end - 1) } }));
      expect(chunk.status).toBe(206);
      expect(chunk.headers.get("content-range")).toBe("bytes " + offset + "-" + (end - 1) + "/" + link.size);
      const data = await chunk.arrayBuffer();
      const hash = createHash("sha256").update(new Uint8Array(data)).digest("hex");
      const sent = await buyer.fetch(new Request(endpoint, {
        method: "PUT",
        headers: { ...token, "x-mao-upload-offset": String(offset), "x-mao-chunk-size": String(end - offset), "x-mao-chunk-sha256": hash },
        body: data,
      }));
      expect(sent.status).toBe(200);
      offset = end;
      const resumed = await buyer.fetch(new Request(endpoint, { headers: token }));
      expect(await resumed.json()).toMatchObject({ offset });
    }
    const complete = () => buyer.fetch(new Request(endpoint + "/complete", { method: "POST", headers: token }));
    const installed = await complete();
    expect(installed.status).toBe(201);
    expect(await (await complete()).json()).toEqual(await installed.json());
    expect((await buyer.store).listBusinessSystems().then((items) => items.length)).resolves.toBe(1);
    expect(await buyer.storage.blob.head(digest)).toMatchObject({ size });
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("exports and imports multiple selected business systems as one ZIP bundle", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-bundle-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-bundle-target-"));
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  try {
    const alpha = await source.createBusinessSystem({ name: "Alpha" });
    const beta = await source.createBusinessSystem({ name: "Beta" });
    const unselected = await source.createBusinessSystem({ name: "Outside selection" });
    const selectedLink = { sourceSystemId: alpha.id, targetSystemId: beta.id };
    await source.mutateFactoryLink(selectedLink, true);
    await source.mutateFactoryLink({ sourceSystemId: beta.id, targetSystemId: unselected.id }, true);
    const alphaProject = await source.createProject({ businessSystemId: alpha.id, name: "Alpha project" });
    const betaProject = await source.createProject({ businessSystemId: beta.id, name: "Beta project" });
    const payload = new TextEncoder().encode("shared bundle payload");
    const digest = await sourceStorage.blob.put(payload);
    const raw = await source.createArtifact({ projectId: alphaProject.id, recordType: "artifact", kind: "output", ref: "artifact://shared", summary: "shared", status: "sealed", files: [{ ref: `cas://${digest}`, mediaType: "text/plain", digest }], metadata: {} });
    const rawRef = `artifact://${raw.id}`;
    const formatted = await source.createArtifact({ projectId: betaProject.id, recordType: "artifact", kind: "output", ref: "artifact://shared", summary: "shared", status: "sealed", lineage: [rawRef], files: [{ ref: `cas://${digest}`, mediaType: "text/plain", digest }], metadata: {} });
    await source.createBusinessConversion({ businessSystemId: beta.id, kind: "format", summary: "Render", status: "completed",
      inputs: [rawRef], outputs: [`artifact://${formatted.id}`], metadata: {} });
    const exported = await exportBusinessBundle({ store: source, root: sourceRoot, blob: sourceStorage.blob, secret: sourceStorage.secret }, [{ id: alpha.id }, { id: beta.id }]);
    expect(exported.manifest.systems).toHaveLength(2);
    expect(exported.manifest.links).toEqual([selectedLink]);
    expect(exported.manifest.blobs).toHaveLength(1);
    expect(exported.archive[0]).toBe(0x50);
    expect(exported.archive[1]).toBe(0x4b);
    const imported = await importBusinessBundle({ store: target, root: targetRoot, blob: targetStorage.blob, secret: targetStorage.secret }, exported.archive);
    expect(imported.systems).toHaveLength(2);
    expect(new Set(imported.systems.map(({ sourceId }) => sourceId))).toEqual(new Set([alpha.id, beta.id]));
    expect(new Set((await target.listBusinessSystems()).map(({ id }) => id))).not.toEqual(new Set([alpha.id, beta.id]));
    const [importedAlpha, importedBeta] = imported.systems;
    expect(await target.listFactoryLinks()).toEqual([{ sourceSystemId: importedAlpha.id, targetSystemId: importedBeta.id }]);
    const [importedRaw] = await target.listBusinessSystemArtifacts(importedAlpha.id);
    const [importedFormatted] = await target.listBusinessSystemArtifacts(importedBeta.id);
    expect(importedFormatted.lineage).toEqual([`artifact://${importedRaw.id}`]);
    expect(await target.listBusinessConversions(importedBeta.id)).toMatchObject([{
      inputs: [`artifact://${importedRaw.id}`], outputs: [`artifact://${importedFormatted.id}`],
    }]);
    expect(await targetStorage.blob.exists(digest)).toBe(true);

    const archiveDirectory = join(sourceRoot, "reviewed-bundle");
    await writeBusinessBundleDirectory({ store: source, root: sourceRoot, blob: sourceStorage.blob, secret: sourceStorage.secret,
      reviewArchive: async ({ inputDigest, resourceId, view }) => ({
        inputDigest, decision: resourceId.startsWith("platform/records/") && (view as { id?: string }).id === raw.id ? "omit" : "include",
      }),
    }, [{ id: beta.id }, { id: alpha.id }], archiveDirectory);
    const reviewedBundle = await readBusinessBundleDirectory(archiveDirectory);
    expect(reviewedBundle.manifest.links).toEqual([selectedLink]);
    expect(reviewedBundle.documents.map(document => document.records)).toEqual([[], []]);
    expect(reviewedBundle.documents[0].conversions).toEqual([]);
    expect(reviewedBundle.manifest.blobs).toEqual([]);
  } finally {
    await source.close();
    await target.close();
    await closeAsyncStorage(sourceStorage);
    await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("restores the selected Registry Line from the bundle with no access to its source directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-registry-line-"));
  const sourceRoot = join(root, "source");
  const targetRoot = join(root, "target");
  const registry = join(root, "registry");
  cpSync(join(import.meta.dir, "../../tests/fixtures/registry-m2"), registry, { recursive: true });
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  try {
    const lineRef = "Line:note-every@1";
    const system = await source.createBusinessSystem({ name: "Selected Line", metadata: {
      kernel: { registry_root: registry, line: lineRef },
    } });
    const sourceContext = { store: source, root: sourceRoot, blob: sourceStorage.blob, secret: sourceStorage.secret };
    const archive = await exportBusinessBundle(sourceContext, [{ id: lineRef, kind: "registry_line" }]);
    expect(archive.manifest.systems).toMatchObject([{ kind: "registry_line", sourceId: lineRef }]);
    expect(archive.manifest.blobs.length).toBeGreaterThan(0);
    renameSync(registry, registry + "-detached");
    const targetContext = { store: target, root: targetRoot, blob: targetStorage.blob, secret: targetStorage.secret };
    const installed = await importBusinessBundle(targetContext, archive.archive);
    const restored = await target.getBusinessSystem(installed.systems[0].id);
    expect(restored?.id).not.toBe(system.id);
    const kernel = await loadBusinessKernel(restored!);
    expect(kernel?.line).toBe(lineRef);
    expect(kernel?.stations.length).toBeGreaterThan(0);
    expect(kernel?.machines.length).toBeGreaterThan(0);
    expect(kernel?.registryRoot).toStartWith(join(targetRoot, "imported-registries"));
  } finally {
    await source.close();
    await target.close();
    await closeAsyncStorage(sourceStorage);
    await closeAsyncStorage(targetStorage);
    rmSync(root, { recursive: true, force: true });
  }
});

test("portable archives restore a project's current and historical authored files", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-authored-"));
  const sourceRoot = join(root, "source");
  const targetRoot = join(root, "target");
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  const sourceContext = { store: source, root: sourceRoot, blob: sourceStorage.blob, secret: sourceStorage.secret };
  const targetContext = { store: target, root: targetRoot, blob: targetStorage.blob, secret: targetStorage.secret };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  try {
    const workspace = join(root, "foreman-workspace");
    const directory = join(workspace, "board");
    mkdirSync(join(directory, "lib"), { recursive: true });
    await Bun.write(join(directory, "index.ts"), "export default () => 'first';\n");
    const first = await captureAuthoredProjectSource(sourceStorage.blob, workspace, "board", false);
    await Bun.write(join(directory, "index.ts"), "export { reply as default } from './lib/reply';\n");
    await Bun.write(join(directory, "lib", "reply.ts"), "export const reply = () => 'updated';\n");
    const upstream = "https://example.org/team/board.git";
    const current = await captureAuthoredProjectSource(sourceStorage.blob, workspace, "board", false, upstream);
    const system = await source.createBusinessSystem({ id: "system", name: "Board" });
    const project = await source.createIntake({ businessSystemId: system.id, name: "Board sources", authoredSource: first });
    const originalSourceId = project.sources[0].id;
    await source.publishAuthoredProjectSource({ projectId: project.id, sourceId: originalSourceId, expectedDigest: first.metadata.digest }, current);
    const board = await source.createBusinessUnit({ id: source.uuid(), businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Board", status: "ready",
      machineRef: current.ref, metadata: { authoredMachine: { sourceRef: current.ref, entrypoint: "index.ts", access: "system" } } });
    const development = await source.createBusinessSystem({ name: "Development" });
    const developer = await source.createBusinessUnit({ id: source.uuid(), businessSystemId: development.id, kind: "operator", name: "Board reviewer", status: "pending",
      harnessRuntime: "claude-code", model: "fixture-buyer", metadata: { operator_role: "developer", requirements: "Review the board" } });
    await source.updateBusinessSystemMetadata(development.id, { graph: { nodes: [{ id: developer.id, type: "operator" }], edges: [] } });

    const bundled = await exportBusinessBundle(sourceContext, [{ id: system.id }, { id: development.id }]);
    expect(new Set(bundled.manifest.blobs.map(({ digest }) => digest))).toEqual(new Set([first.metadata.digest, current.metadata.digest]));

    const file = join(root, "exported.zip");
    const extracted = join(root, "exported");
    mkdirSync(extracted);
    await Bun.write(file, bundled.archive);
    await extractBusinessZip(file, extracted);
    const entries = new Map<string, Uint8Array>();
    for (const name of ["manifest.json", ...bundled.manifest.files.map(({ path }) => path)]) {
      entries.set(name, new Uint8Array(await Bun.file(join(extracted, name)).arrayBuffer()));
    }
    const missingRevision = new Map(entries);
    const missingManifest = JSON.parse(decoder.decode(missingRevision.get("manifest.json"))) as BusinessBundleManifest;
    const revision = missingManifest.blobs.find(({ digest }) => digest === first.metadata.digest)!;
    missingRevision.delete(revision.path);
    missingManifest.blobs = missingManifest.blobs.filter(({ digest }) => digest !== revision.digest);
    missingManifest.files = missingManifest.files.filter(({ digest }) => digest !== revision.digest);
    missingRevision.set("manifest.json", encoder.encode(JSON.stringify(missingManifest)));
    await expect(importBusinessBundle(targetContext, await createZip(missingRevision))).rejects.toThrow("referenced CAS closure");

    const tampered = new Map(entries);
    tampered.set(revision.path, encoder.encode("wrong version"));
    await expect(importBusinessBundle(targetContext, await createZip(tampered))).rejects.toThrow("file checksum mismatch");

    // Recalculating outer checksums cannot make an invalid source tree portable.
    const invalidSource = await createZip(new Map([["lib", new Uint8Array()], ["lib/reply.ts", encoder.encode("export default 1")]]));
    const invalidDigest = digestBytes(invalidSource);
    const invalidArchive = new Map(entries);
    const invalidManifest = bundled.manifest;
    const invalidMember = invalidManifest.systems[0];
    const invalidDocument = decoder.decode(invalidArchive.get(invalidMember.path)).replaceAll(first.metadata.digest, invalidDigest);
    const invalidDocumentBytes = encoder.encode(invalidDocument);
    const invalidDocumentDigest = digestBytes(invalidDocumentBytes);
    const invalidPath = `blobs/${invalidDigest.slice(7)}`;
    invalidArchive.delete(revision.path);
    invalidArchive.set(invalidPath, invalidSource);
    invalidArchive.set(invalidMember.path, invalidDocumentBytes);
    invalidArchive.set("manifest.json", encoder.encode(JSON.stringify({
      ...invalidManifest,
      systems: [{ ...invalidMember, digest: invalidDocumentDigest, size: invalidDocumentBytes.length }, ...invalidManifest.systems.slice(1)],
      blobs: invalidManifest.blobs.map((blob) => blob.path === revision.path ? { digest: invalidDigest, path: invalidPath, size: invalidSource.length } : blob),
      files: invalidManifest.files.map((file) => file.path === revision.path ? { digest: invalidDigest, path: invalidPath, size: invalidSource.length }
        : file.path === invalidMember.path ? { ...file, digest: invalidDocumentDigest, size: invalidDocumentBytes.length } : file),
    })));
    await expect(importBusinessBundle(targetContext, await createZip(invalidArchive))).rejects.toThrow("项目源码包含冲突路径");
    expect(await targetStorage.blob.exists(first.metadata.digest)).toBe(false);
    expect(await target.listBusinessSystems()).toHaveLength(0);

    const installed = await importBusinessBundle(targetContext, bundled.archive);
    const developerSystemId = installed.systems[1].id;
    const [restoredDeveloper] = await target.listBusinessUnits(developerSystemId);
    expect(restoredDeveloper.id).not.toBe(developer.id);
    expect(restoredDeveloper.projectId).toBeUndefined();
    expect(restoredDeveloper).toMatchObject({ kind: "operator", harnessRuntime: "claude-code", model: "fixture-buyer", metadata: developer.metadata });
    expect(await target.listProjects(developerSystemId)).toEqual([]);
    expect((await target.getBusinessSystem(developerSystemId))?.metadata.graph).toEqual({ nodes: [{ id: restoredDeveloper.id, type: "operator" }], edges: [] });
    const [restoredBoard] = await target.listBusinessUnits(installed.systems[0].id);
    expect(restoredBoard.id).not.toBe(board.id);
    expect(authoredMachineForCaller(restoredBoard, installed.systems[0].id)).toMatchObject({ access: "system", sourceRef: current.ref, entrypoint: "index.ts" });
    expect(authoredMachineForCaller(restoredBoard, developerSystemId)).toBeUndefined();
    const restored = (await target.listProjects(installed.systems[0].id))[0];
    const sourceRows = await target.listProjectSources(restored.id);
    expect(sourceRows[0]).toMatchObject({ fileRef: current.ref, metadata: { ...current.metadata, revisions: [first.ref], upstream } });
    expect(sourceRows[0].id).not.toBe(originalSourceId);
    const restoredHistory = await readAuthoredProjectSourceArchive(await targetStorage.blob.get(first.metadata.digest));
    expect(decoder.decode(restoredHistory.get("index.ts"))).toContain("'first'");
    const prepared = await prepareProjectSources({ ...restored, sources: sourceRows }, async (digest) => {
      const bytes = await targetStorage.blob.get(digest);
      const path = join(root, digest.slice(7));
      await Bun.write(path, bytes);
      return { path, size: bytes.length };
    }, [], { strict: true, cloneRepositories: false });
    try {
      expect(await Bun.file(join(prepared.mounts[0].source, "lib", "reply.ts")).text()).toContain("'updated'");
    } finally { prepared.close(); }

    const document = await exportAsyncBusinessSystem(source, system.id, async () => undefined);
    const packageRoot = join(root, "package");
    await createAsyncBusinessPackage(packageRoot, document!, sourceRoot, [], sourceStorage.blob);
    const verifiedPackage = await readBusinessPackage(packageRoot);
    expect(new Set(verifiedPackage.blobs.map(({ digest }) => digest))).toEqual(new Set([first.metadata.digest, current.metadata.digest]));
  } finally {
    await source.close();
    await target.close();
    await closeAsyncStorage(sourceStorage);
    await closeAsyncStorage(targetStorage);
    rmSync(root, { recursive: true, force: true });
  }
});
