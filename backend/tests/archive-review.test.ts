import { expect, test } from "bun:test";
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

const fixtureContext = (reviewArchive: ArchiveReviewRunner) => ({ reviewArchive } as ArchiveReviewContext);
const request = { systemId: "factory", resourceId: "resource" };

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
    expect(records).toHaveLength(1);
    expect(records[0].id).toBe("asset-0");
    expect(new TextDecoder().decode(await blob.get(records[0].files[0].digest))).toBe("public\n[REDACTED]\n");
    expect(JSON.stringify(records)).not.toContain(text);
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
