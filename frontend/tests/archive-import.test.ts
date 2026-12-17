import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../../backend/src/async-server";
import { businessPackageBlob, createBusinessPackage } from "../../backend/src/business-package";
import { writeBusinessTar } from "../../backend/src/business-archive-files";
import { CompositionCredentials } from "../../backend/src/archive-linked-credentials";
import { LocalBlobProvider } from "../../backend/src/providers";
import { acceptanceSnapshot, acceptBusinessPackage, importBusinessArchive, submitArchiveCredential } from "../src/api";
import { createHash } from "node:crypto";
import { archiveSha256 } from "../src/archive-sha256";

test("Web package checks replay the started key and parameters even after the form changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-acceptance-"));
  const app = createAsyncApp({ root, dispatchers: {} });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (path, init) => app.fetch(new Request("http://localhost" + path, init))) as typeof fetch;
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Parameterized", metadata: { portability: { state: "needs_acceptance" },
      graph: { nodes: [{ id: "formatter" }], edges: [], inputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } } },
    } });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    await store.createBusinessUnit({ id: "formatter", businessSystemId: system.id, projectId: project.id, kind: "operator",
      name: "Formatter", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture" });
    await store.updateOperatorBinding(system.id, "formatter", { harnessRuntime: "claude-code", model: "fixture" });
    const started = acceptanceSnapshot(true, undefined, () => ({ parameters: { count: 3 } }));
    expect(started.run_key).toBeTruthy();
    const pending = await acceptBusinessPackage(system.id, started);
    if (pending.state !== "needs_acceptance" || !pending.runId) throw new Error("expected a queued Run");
    const [unit] = await store.listUnitRuns(pending.runId);
    expect(unit.inputs).toContain("count=3");
    await store.completeUnitRun(unit.id, "completed");
    const check = acceptanceSnapshot(false, started, () => { throw new Error("edited form must not be read"); });
    expect(check).toEqual(started);
    expect(await acceptBusinessPackage(system.id, check)).toMatchObject({ state: "accepted", acceptanceRunId: pending.runId });
    expect(acceptanceSnapshot(false, undefined, () => ({ parameters: { count: 3 } }))).toEqual({ parameters: { count: 3 } });
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
  } finally {
    globalThis.fetch = previousFetch;
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Web fingerprints cover every byte and the incremental digest handles SHA-256 padding across slices", async () => {
  const bytes = new Uint8Array(8 * 1024 * 1024 + 64);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13) & 255;
  for (const cut of [0, 1, 8, 9]) {
    const data = bytes.subarray(0, bytes.length - cut);
    const file = new Blob([data]);
    file.arrayBuffer = () => { throw new Error("multipart archives must be read in slices"); };
    expect(await archiveSha256(file)).toBe(createHash("sha256").update(data).digest("hex"));
  }
  expect(await archiveSha256(new Blob(["abc"]))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("different TAR contents with identical size, timestamps, headers and tails cannot share a pending installation", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-resume-"));
  const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const local = new Map<string, string>();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  } } });
  let uploads = 0;
  globalThis.fetch = (async (path, init) => {
    if (init?.method === "PUT") uploads++;
    return buyer.fetch(new Request("http://localhost" + path, init));
  }) as typeof fetch;
  try {
    const blob = new LocalBlobProvider(join(root, "cas"));
    const digest = await blob.put(new Uint8Array(128 * 1024));
    const links = new CompositionCredentials();
    const sourceValue = "fixture-seller-value";
    const credentialId = links.register("vault://secret/fixture", sourceValue, "ACCESS_KEY");
    const docs = [{
      schema: "mao.business-system/1", system: { id: "system", name: "Archive", metadata: { example: sourceValue, revision: "" } },
      projects: [{ id: "project", name: "Project", secretRequests: [{ id: "request", name: "ACCESS_KEY", credentialId }] }],
      records: Array.from({ length: 350 }, (_, index) => ({
        id: "record-" + index, projectId: "project", kind: "note", summary: "Ordinary record",
        files: index ? [] : [{ ref: "cas://" + digest, digest, path: "source.bin" }],
      })),
    }];
    await links.detach(docs, blob);
    const build = async (revision: string) => {
      const path = join(root, revision);
      docs[0].system.metadata.revision = revision;
      await createBusinessPackage(path, docs[0], root, [], blob);
      await writeBusinessTar(path + ".tar", new Map([
        ["manifest.json", join(path, "manifest.json")], ["business.json", join(path, "business.json")],
        ["blobs/" + digest.slice(7), businessPackageBlob(path, digest)],
      ]));
      return new File([await Bun.file(path + ".tar").arrayBuffer()], "business.tar", { lastModified: 123 });
    };
    const a = await build("FROM_A");
    const b = await build("FROM_B");
    expect(a.size).toBe(b.size);
    expect(await a.slice(0, 65536).arrayBuffer()).toEqual(await b.slice(0, 65536).arrayBuffer());
    expect(await a.slice(-65536).arrayBuffer()).toEqual(await b.slice(-65536).arrayBuffer());
    const first = await importBusinessArchive(a);
    const resumed = await importBusinessArchive(new File([a], "renamed.tar", { lastModified: 999 }));
    expect(resumed).toEqual(first);
    expect(uploads).toBe(1);
    const second = await importBusinessArchive(b);
    if (!("pendingCredentials" in first && "pendingCredentials" in second)) throw new Error("Expected two pending credentials");
    expect(second.installationId).not.toBe(first.installationId);
    expect(uploads).toBe(2);
    await submitArchiveCredential(b, second.installationId, second.credentials[0].id, "fixture-buyer-value");
    const store = await buyer.store;
    expect(await store.listBusinessSystems()).toMatchObject([{ metadata: { revision: "FROM_B", example: "fixture-buyer-value" } }]);
    expect(await importBusinessArchive(a)).toEqual(first);
    expect(uploads).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    await buyer.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
