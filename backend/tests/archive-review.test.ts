import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  reviewArchiveValue, reviewDocumentDigest, reviewPortableArchiveDocument, validateArchiveReviewDocument,
  type ArchiveReviewContext, type ArchiveReviewRunner,
} from "../src/archive-review";
import { createAsyncApp } from "../src/async-server";
import { LocalBlobProvider } from "../src/providers";
import { openAsyncBusinessStore } from "../src/async-db";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { authoredProjectSourceFormat } from "../src/authored-project-source";
import { createZip } from "../src/zip";
import { repairLinkedResources } from "../src/archive-linked-resources";
import { validateExternalResources } from "../src/external-archive";
import type { ExternalResource } from "../src/external-resource-types";
import { fileResource } from "../src/file-resource";
import { canonicalJson, digestBytes } from "../src/legacy/foundation";

const fixtureContext = (reviewArchive: ArchiveReviewRunner) => ({ reviewArchive } as ArchiveReviewContext);
const request = { systemId: "factory", resourceId: "resource" };

test("linked resources repair the internal file and row digests after credentials are replaced", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-linked-test-"));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const bytes = (value: string) => new TextEncoder().encode(value);
  const json = (value: unknown) => bytes(JSON.stringify(value));
  const store = async (key: string, body: Uint8Array) => ({
    key, sensitivity: "sensitive" as const, size: body.byteLength, ref: "cas://" + await blob.put(body),
  });
  const resource = (adapter: string, files: ExternalResource["files"]): ExternalResource => {
    const content = { id: adapter, adapter, required: true, dependsOn: [], version: "1", snapshotAt: "2026-01-01T00:00:00.000Z",
      status: "included" as const, sensitivity: "sensitive" as const, files };
    const decision = { policyVersion: "mao.composition/1", records: 1, redacted: 0, decisionDigest: digestBytes(bytes(adapter)) };
    return { ...content, review: { ...decision, digest: digestBytes(bytes(canonicalJson({ content, decision }))) } };
  };
  try {
    const before = await store("note.txt", bytes("source value"));
    const after = await store("note.txt", bytes("replacement value"));
    const same = await store("same.txt", bytes("unchanged"));
    const files = await store("files.json", json({
      format: "mao.files-resource/1", files: [before, same].map(({ key, ref, size }) => ({ key, size, digest: ref.slice(6) })),
    }));
    const oldRows = await store("records.ndjson", bytes(JSON.stringify({ value: "source value" }) + "\n"));
    const newRows = await store("records.ndjson", bytes(JSON.stringify({ value: 'replacement "value"' }) + "\n"));
    const postgres = await store("postgresql.json", json({
      format: "mao.postgresql-resource/1", sequences: [],
      tables: [{ name: "records", rows: 1, digest: oldRows.ref.slice(13), columns: [{ name: "value", type: "text" }] }],
    }));
    const sha1 = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest("hex");
    const mediaBefore = Uint8Array.of(0, 1, 2);
    const mediaAfter = Uint8Array.of(0, 3, 6, 12);
    const oldMedia = await store("media-1", mediaBefore);
    const newMedia = await store("media-1", mediaAfter);
    const wikibase = await store("wikibase.json", json({
      format: "mao.wikibase-resource/1", entities: ["Q1"],
      media: [{ key: "media-1", name: "fixture.bin", sha1: sha1(mediaBefore) }],
    }));
    const entity = await store("Q1.json", json({ id: "Q1", revisions: [] }));
    const input = validateExternalResources([resource("files", [files, before, same]),
      resource("postgresql", [postgres, oldRows]), resource("wikibase", [wikibase, entity, oldMedia])]);
    const replacements = new Map([[before, after], [oldRows, newRows], [oldMedia, newMedia]].map(([from, to]) =>
      [from.ref.slice(6), { digest: to.ref.slice(6), size: to.size }]));
    const [repairedFiles, repairedPostgres, repairedWiki] = (await repairLinkedResources(input, blob, replacements))!;
    expect(validateExternalResources([repairedFiles, repairedPostgres, repairedWiki])).toHaveLength(3);
    expect(repairedFiles.files[1]).toEqual(after);
    expect(repairedFiles.files[2]).toEqual(same);
    expect(repairedFiles.review?.digest).not.toBe(input[0].review?.digest);
    const paths = new Map<string, string>();
    for (const { key, ref } of repairedFiles.files) {
      const path = join(root, key);
      await blob.getFile(ref.slice(6), path);
      paths.set(key, path);
    }
    const destination = join(root, "restored");
    await fileResource.restore({ directory: destination, files: ["note.txt", "same.txt"] }, paths, "test-installation");
    expect(await Bun.file(join(destination, "note.txt")).text()).toBe("replacement value");
    expect(await Bun.file(join(destination, "same.txt")).text()).toBe("unchanged");
    const readManifest = async (resource: ExternalResource) => JSON.parse(new TextDecoder().decode(await blob.get(resource.files[0].ref.slice(6))));
    expect(await readManifest(repairedPostgres)).toMatchObject({ tables: [{ rows: 1, digest: newRows.ref.slice(13) }] });
    expect(await readManifest(repairedWiki)).toMatchObject({ media: [{ key: "media-1", sha1: sha1(mediaAfter) }] });
    expect(repairedWiki.files[1]).toEqual(entity);
    expect(await repairLinkedResources(input, blob, new Map())).toEqual(input);
    expect(await repairLinkedResources(undefined, blob, replacements)).toBeUndefined();

    const dump = await store("postgresql.dump", bytes("postgres custom dump"));
    const native = await store("postgresql-native.json", json({ format: "mao.postgresql-native/1" }));
    const nativeResource = validateExternalResources([resource("postgresql", [native, dump])]);
    await expect(repairLinkedResources(nativeResource, blob,
      new Map([[dump.ref.slice(6), { digest: newRows.ref.slice(6), size: newRows.size }]]))).rejects.toThrow("trust binding");
    expect(await repairLinkedResources(nativeResource, blob, new Map())).toEqual(nativeResource);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("archive review accepts only digest-bound typed edits and verifies the copy", async () => {
  const phases: unknown[] = [];
  const review = fixtureContext(async ({ phase, inputDigest, view }) => {
    phases.push({ phase, view });
    return phase === "review"
      ? { inputDigest, decision: "redact", redactions: [{ path: ["owner"], operation: "replace" }] }
      : { inputDigest, decision: "include" };
  });
  const result = await reviewArchiveValue(review, { ...request, value: { title: "Story", owner: "Private person" } });
  expect(result.value).toEqual({ title: "Story", owner: "[REDACTED]" });
  expect(result.receipt).toMatchObject({ decision: "redact", sensitivity: "non-sensitive" });
  expect(result.receipt.inputDigest).not.toBe(result.receipt.outputDigest);
  expect(phases).toEqual([
    { phase: "review", view: { title: "Story", owner: "Private person" } },
    { phase: "verify", view: { title: "Story", owner: "[REDACTED]" } },
  ]);
  const wrongDigest = await reviewArchiveValue(fixtureContext(async () => ({ inputDigest: "incorrect", decision: "include" })), { ...request, value: "private" });
  expect(wrongDigest).toMatchObject({ receipt: { decision: "omit", reason: "invalid_decision" } });
  const noSecrets = { ...review, knownSecrets: ["configured-value"] };
  expect(await reviewArchiveValue(noSecrets, { ...request, value: "configured-value", includeSensitive: true }))
    .toMatchObject({ receipt: { decision: "omit", reason: "sensitive" } });
  expect(phases).toHaveLength(2);
});

test("archive review publishes only approved byte closures and catches changed data", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-review-test-"));
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const text = await blob.put(new TextEncoder().encode("public\nprivate person\n"));
    const opaque = await blob.put(Uint8Array.of(0, 255, 5));
    const document = {
      schema: "mao.business-system/1", system: { id: "factory", name: "Story", metadata: {} },
      projects: [{ id: "project", name: "News", metadata: {} }],
      records: [text, opaque].map((digest, index) => ({
        id: "asset-" + index, projectId: "project", kind: "material", files: [{ ref: "cas://" + digest, digest }],
      })),
    };
    const review = fixtureContext(async ({ resourceId, inputDigest, phase }) =>
      resourceId.startsWith("platform/files/") && phase === "review"
        ? { decision: "redact", inputDigest, redactions: [{ path: ["1"], operation: "replace" }] }
        : { decision: "include", inputDigest });
    const result = await reviewPortableArchiveDocument(document, { ...review, root, blob });
    expect(validateArchiveReviewDocument(result)).toBe(true);
    const records = result.records as Array<{ id: string; files: Array<{ ref: string; digest: string }> }>;
    expect(records).toHaveLength(2);
    expect(records[0].id).toBe("asset-0");
    expect(new TextDecoder().decode(await blob.get(records[0].files[0].digest))).toBe("public\n[REDACTED]\n");
    expect(JSON.stringify(records)).not.toContain(text);
    expect(records[1]).toMatchObject({ id: "asset-1", status: "partial", files: [],
      metadata: { archiveOmittedFiles: [{ position: 1, reason: "uninspectable" }] } });
    const changed = structuredClone(result);
    (changed.system as Record<string, unknown>).name = "Changed";
    (changed.archiveReview as Record<string, unknown>).documentDigest = reviewDocumentDigest(changed);
    expect(validateArchiveReviewDocument(changed)).toBe(false);
    const full = await reviewPortableArchiveDocument(document, { ...review, root, blob }, { includeSensitive: ["platform"] });
    expect(validateArchiveReviewDocument(full)).toBe(true);
    expect(full.records).toHaveLength(2);
    const available = await reviewPortableArchiveDocument(document, { ...review, root, blob, reviewArchive: async () => { throw new Error("provider down"); } });
    expect(validateArchiveReviewDocument(available)).toBe(true);
    expect(available.records).toEqual([]);
    expect(available.system).toEqual({ id: "factory", name: "Business system", status: "disabled", metadata: {} });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("archive review settings dispatch to the selected official Operator transport", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-review-operator-test-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const first = await store.createBusinessSystem({ name: "First" });
    const second = await store.createBusinessSystem({ name: "Second" });
    await store.createBusinessUnit({ id: "review-first", businessSystemId: first.id, kind: "operator", name: "Reviewer", status: "ready",
      harnessRuntime: "claude-code", model: "chosen-model", metadata: {} });
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "profile-model", execution_mode: "native_host" });
    const setting = (systemId: string, body?: unknown) => app.fetch(new Request(
      `http://localhost/api/v1/business-systems/${systemId}/archive-review`,
      body === undefined ? {} : { method: "PATCH", body: JSON.stringify(body) },
    ));
    expect((await setting(second.id, { operatorUnitId: "review-first" })).status).toBe(400);
    expect(await (await setting(first.id, { operatorUnitId: "review-first" })).json()).toEqual({ operatorUnitId: "review-first" });
    expect(await (await setting(first.id)).json()).toEqual({ operatorUnitId: "review-first" });
    let promptSeen = false;
    const context: ArchiveReviewContext = {
      store, root, secret: app.storage.secret,
      spawn: async (argv, options) => {
        const task = argv.at(-1)!;
        const input = JSON.parse(task.slice(task.lastIndexOf("\n\n") + 2));
        expect(input.view).toBe("archive sample");
        expect(argv).toContain("chosen-model");
        expect(options.cwd).not.toBe(root);
        promptSeen = true;
        const body = JSON.stringify({ result: JSON.stringify({ inputDigest: input.inputDigest, decision: "include" }), type: "result" });
        return { stdout: new Response(body + "\n").body!, exited: Promise.resolve(0), kill() {} };
      },
    };
    const reviewed = await reviewArchiveValue(context, { ...request, systemId: first.id, value: "archive sample" });
    expect(promptSeen).toBe(true);
    expect(reviewed.receipt.decision).toBe("include");
    expect((await setting(first.id, { operatorUnitId: null })).status).toBe(200);
    expect((await reviewArchiveValue(context, { ...request, systemId: first.id, value: "archive sample" })).receipt.reason).toBe("unconfigured");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("archive review checks every file of a registered authored source and preserves its exact revision", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-review-source-"));
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const bytes = (text: string) => new TextEncoder().encode(text);
    const allowed = await blob.put(await createZip(new Map([
      ["index.ts", bytes("export default function main() {}")],
      ["README.md", bytes("Reusable stationery tool")],
    ])));
    const refused = await blob.put(await createZip(new Map([["README.md", bytes("Private person's identifying details")]])));
    const fakePdf = await blob.put(bytes("%PDF-1.4\nPretended PDF"));
    const seen: string[] = [];
    const reviewer = fixtureContext(async ({ view, inputDigest }) => {
      const file = view as { path?: string; content?: string };
      if (file?.path && file.content) seen.push(file.path);
      return { inputDigest, decision: file?.content?.includes("identifying details") ? "omit" : "include" };
    });
    const source = (id: string, digest: string) => ({ id, kind: "uploaded_file", ref: "cas://" + digest,
      metadata: { format: authoredProjectSourceFormat, digest } });
    const document = {
      schema: "mao.business-system/1", system: { id: "factory", name: "Stationery", metadata: {} },
      projects: [{ id: "retained", sources: [source("good", allowed)] }, { id: "omitted", sources: [source("private", refused)] }],
      records: [{ id: "opaque", projectId: "retained", kind: "pdf", files: [{ ref: "cas://" + fakePdf, mediaType: "application/pdf" }] }],
    };
    const reviewed = await reviewPortableArchiveDocument(document, { ...reviewer, root, blob });
    expect(validateArchiveReviewDocument(reviewed)).toBe(true);
    expect(reviewed.projects).toEqual([document.projects[0]]);
    expect(reviewed.records).toMatchObject([{ id: "opaque", status: "partial", files: [],
      metadata: { archiveOmittedFiles: [{ position: 1, reason: "uninspectable" }] } }]);
    expect(seen.sort()).toEqual(["index.ts", "README.md", "README.md"].sort());
    const report = reviewed.archiveReview as { receipts: Array<{ resourceId: string; reason?: string; decision: string }> };
    expect(report.receipts.find(receipt => receipt.resourceId.endsWith(allowed.slice(7)))?.decision).toBe("include");
    expect(report.receipts.find(receipt => receipt.resourceId.endsWith(refused.slice(7)))?.reason).toBe("sensitive");
    expect(report.receipts.find(receipt => receipt.resourceId.endsWith(fakePdf.slice(7)))?.reason).toBe("uninspectable");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("archive review retains an independently reviewed sibling of an old PDF and omits derived records", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-review-partial-"));
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const encoder = new TextEncoder();
    const html = await blob.put(encoder.encode("<h1>Portable sample</h1>"));
    const oldPdf = await blob.put(encoder.encode("%PDF-1.4\nLegacy document without a printing receipt"));
    const file = (digest: string, path: string) => ({ ref: "cas://" + digest, digest, path });
    const source = { id: "source-record", projectId: "project", ref: "artifact://record", kind: "document", status: "sealed",
      outputs: ["cas://" + oldPdf], metadata: { summary: "Greeting", ignoredPDF: oldPdf },
      files: [file(html, "main.html"), file(oldPdf, "old.pdf")] };
    const document = {
      schema: "mao.business-system/1", system: { id: "factory", name: "Stationery", metadata: {} },
      projects: [{ id: "project", name: "Example" }],
      records: [
        source,
        { id: "separate-pdf", projectId: "project", ref: "artifact://separate", kind: "document", status: "sealed",
          metadata: { summary: "Historical print" }, files: [file(oldPdf, "separate.pdf")] },
        { id: "derived", projectId: "project", ref: "artifact://derived", kind: "document", inputs: [source.ref], files: [file(html, "derived.html")] },
      ],
      conversions: [{ id: "transform", kind: "format", inputs: [source.ref], outputs: ["artifact://derived"] }],
    };
    const review = fixtureContext(async ({ inputDigest }) => ({ inputDigest, decision: "include" }));
    const reviewed = await reviewPortableArchiveDocument(document, { ...review, blob, root });
    expect(validateArchiveReviewDocument(reviewed)).toBe(true);
    expect(reviewed.records).toEqual([
      { ...source, status: "partial", files: [file(html, "main.html")], outputs: [],
        metadata: { summary: "Greeting", archiveOmittedFiles: [{ position: 2, reason: "uninspectable", path: "old.pdf" }] } },
      { ...document.records[1], status: "partial", files: [],
        metadata: { summary: "Historical print", archiveOmittedFiles: [{ position: 1, reason: "uninspectable", path: "separate.pdf" }] } },
    ]);
    expect(reviewed.conversions).toEqual([]);
    expect(JSON.stringify(reviewed.records)).not.toContain(oldPdf);
    const report = reviewed.archiveReview as { receipts: Array<{ resourceId: string; inputDigest: string; reason?: string }> };
    expect(report.receipts.filter(receipt => /\/files\/[12]$/.test(receipt.resourceId))
      .map(({ inputDigest, reason }) => ({ inputDigest, reason }))).toEqual([
      { inputDigest: oldPdf, reason: "uninspectable" }, { inputDigest: oldPdf, reason: "uninspectable" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("archive CLI shares by default and round trips a selected private scope through an offline inspection", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-cli-test-"));
  const sellerRoot = join(root, "seller");
  const buyerRoot = join(root, "buyer");
  const cli = async (...args: string[]) => {
    const env = { ...process.env };
    for (const key of ["MAO_SQLITE_DSN", "BUSINESS_DB_PATH", "FACTORY_DB_PATH", "MAO_VAULT_PATH", "MAO_VAULT_KEY_PATH"]) delete env[key];
    Object.assign(env, { MAO_STORAGE_MODE: "local", FACTORY_ROOT: sellerRoot, MAO_STATE_PROVIDER: "sqlite", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local" });
    const child = Bun.spawnSync([Bun.argv[0], "run", resolve("backend/src/cli.ts"), "archive", ...args], {
      env, stdout: "pipe", stderr: "pipe",
    });
    const decoder = new TextDecoder();
    if (child.exitCode !== 0) throw new Error(`archive CLI failed with ${child.exitCode}: ${decoder.decode(child.stderr)}`);
    return JSON.parse(decoder.decode(child.stdout));
  };
  try {
    const storage = createAsyncStorageProviders({ root: sellerRoot, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: sellerRoot } });
    const store = await openAsyncBusinessStore(storage);
    let systemId: string;
    try {
      const system = await store.createBusinessSystem({ name: "Private headline" });
      systemId = system.id;
    } finally { await store.close(); await closeAsyncStorage(storage); }
    const share = join(root, "shared");
    await cli("export", share, systemId, "--root", sellerRoot);
    expect(JSON.stringify(await cli("inspect", share))).not.toContain("Private headline");
    const privateArchive = join(root, "private.mao.zip");
    await cli("export", privateArchive, systemId, "--root", sellerRoot, "--include-sensitive", "system/" + systemId + "/platform");
    expect(await cli("verify", privateArchive)).toEqual({ ok: true, format: "mao.business-bundle/1" });
    expect(JSON.stringify(await cli("inspect", privateArchive))).toContain("Private headline");
    const restored = await cli("import", privateArchive, "--root", buyerRoot);
    expect(restored.systems).toMatchObject([{ name: "Private headline", sourceId: systemId }]);
    expect(restored.systems[0].id).not.toBe(systemId);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
