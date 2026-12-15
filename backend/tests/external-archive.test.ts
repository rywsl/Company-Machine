import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { captureExternalResources, restoreExternalResources, resumeExternalBindings, validateExternalResources } from "../src/external-archive";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { digestBytes } from "../src/legacy/foundation";
import type { ExternalResourceAdapter, ResourceObject } from "../src/external-resource-types";
import { wikibaseResource } from "../src/wikibase-resource";
import { importBusinessBundleDirectory, readBusinessBundleFile, writeBusinessBundleDirectory } from "../src/business-bundle";
import { createAsyncApp } from "../src/async-server";

test("Web bundle replaces Vault values in an external file restored through the target binding", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-external-archive-"));
  const sourceConfig = join(root, "source-resources.json");
  const targetConfig = join(root, "target-resources.json");
  const seller = createAsyncApp({ root: join(root, "source"), env: { MAO_BUSINESS_RESOURCE_CONFIG: sourceConfig }, dispatchers: {} });
  const buyer = createAsyncApp({ root: join(root, "target"), env: { MAO_BUSINESS_RESOURCE_CONFIG: targetConfig }, dispatchers: {} });
  const base = "http://localhost/api/v1/business-bundles";
  try {
    const source = await seller.store;
    const system = await source.createBusinessSystem({
      name: "External file production",
      metadata: { businessResources: [{ id: "data", adapter: "files" }] },
    });
    const project = await source.createProject({ name: "External data", businessSystemId: system.id });
    const vaultRef = "vault://secret/external-file-fixture";
    const vaultValue = "external-file-seller-credential";
    const secret = await source.createSecretRequest({ projectId: project.id, name: "REGISTER_KEY", vaultRef });
    await seller.storage.secret.put(vaultRef, vaultValue);
    await source.markSecretAvailable(secret.id);
    const key = "register.txt";
    const localFile = join(root, "seller-register.txt");
    const target = join(root, "target-files");
    const contents = (value: string) => "Customer name: Example Person\r\nDemo URL: https://example.invalid/?token=column-label\r\nLicense: " + value + "\r\n";
    const original = contents(vaultValue);
    await Bun.write(localFile, original);
    await Bun.write(sourceConfig, JSON.stringify({
      format: "mao.business-resource-config/1",
      bindings: { [system.id]: { data: { adapter: "files", source: { files: [{ key, path: localFile, text: true }] } } } },
    }));
    await Bun.write(targetConfig, JSON.stringify({
      format: "mao.business-resource-config/1",
      bindings: { [system.id]: { data: { adapter: "files", target: { directory: target, files: [key], textFiles: [key] } } } },
    }));
    const exported = await seller.fetch(new Request(base + "/export", {
      method: "POST", body: JSON.stringify({ targets: [{ id: system.id }] }),
    }));
    expect(exported.status).toBe(200);
    const archive = await exported.arrayBuffer();
    expect(new TextDecoder().decode(archive)).not.toContain(vaultValue);
    expect(new TextDecoder().decode(archive)).not.toContain(vaultRef);
    const archivePath = join(root, "external.zip");
    await Bun.write(archivePath, archive);
    const verified = await readBusinessBundleFile(archivePath);
    expect(verified.manifest.blobs.map(({ digest }) => digest)).not.toContain(digestBytes(new TextEncoder().encode(original)));
    expect(validateExternalResources(verified.documents[0].externalResources)).toMatchObject([{ id: "data", status: "included" }]);
    const imported = await buyer.fetch(new Request(base + "/import", {
      method: "POST", headers: { "content-type": "application/zip" }, body: archive,
    }));
    expect(imported.status).toBe(202);
    const pending = await imported.json() as { pendingCredentials: boolean; installationId: string; credentials: Array<{ id: string; name: string }> };
    expect(pending.pendingCredentials).toBe(true);
    expect(pending.credentials).toHaveLength(1);
    const [credential] = pending.credentials;
    expect(credential.name).toBe(secret.name);
    expect(existsSync(join(target, key))).toBe(false);
    const targetValue = "buyer-register-key";
    const installed = await buyer.fetch(new Request(base + "/" + pending.installationId + "/credentials", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: credential.id, value: targetValue }),
    }));
    expect(installed.status).toBe(201);
    expect(await Bun.file(join(target, key)).text()).toBe(contents(targetValue));
    const bytes = new TextEncoder().encode(contents(targetValue));
    expect(await buyer.storage.blob.get(digestBytes(bytes))).toEqual(bytes);
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    if (root.startsWith(join(tmpdir(), "mao-web-external-archive-"))) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("external archive uses pinned Registry declarations, binds AI review to CAS bytes, and can rebind missing resources", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-external-archive-test-"));
  const storage = createAsyncStorageProviders({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://" + join(root, "factory.db") } });
  const store = await openAsyncBusinessStore(storage);
  try {
    const system = await store.createBusinessSystem({ name: "Archive fixture" });
    const config = join(root, "resource-config.json");
    const env = { MAO_BUSINESS_RESOURCE_CONFIG: config };
    const seen: string[] = [];
    const adapter: ExternalResourceAdapter = {
      version: "test.1",
      async capture(_config, stage, review) {
        const value = await review({ id: "stable", title: "internal sample" }, (path, old, action) => action === "replace" && path[0] === "title" && typeof old === "string");
        if (value === undefined) return;
        const path = join(stage, "record.json");
        await Bun.write(path, JSON.stringify(value));
        return [{ key: "record.json", path }];
      },
      async restore(_config, files, key) {
        seen.push(key);
        const value = await Bun.file(files.get("record.json")!).text();
        expect(value).toContain("stable");
        expect(value).not.toContain("internal sample");
      },
      async verifyBinding() { seen.push("bound"); },
    };
    const adapters = new Map([["fixture", adapter]]);
    const api = { root, blob: storage.blob, secret: storage.secret, store, env, adapters };
    const registry = JSON.stringify({ format: "mao.business-resource-registry/1", lines: { sample: [{ id: "data", adapter: "fixture" }] } });
    const ref = "cas://" + await storage.blob.put(new TextEncoder().encode(registry));
    const document = (): ResourceObject => ({ system: { id: system.id, metadata: { kernel: { line: "Line:sample" } } }, registry: { files: { "business-resources.json": ref } } });
    const host = (target: ResourceObject | undefined) => Bun.write(config, JSON.stringify({
      format: "mao.business-resource-config/1", bindings: { [system.id]: { data: { adapter: "fixture", source: {}, target } } },
    }));
    await host({});
    const reviewed = document();
    await captureExternalResources(reviewed, {
      ...api, reviewArchive: async ({ inputDigest, phase }) => phase === "verify"
        ? { decision: "include", inputDigest }
        : { decision: "redact", inputDigest, redactions: [{ operation: "replace", path: ["title"] }] },
    });
    const [resource] = validateExternalResources(reviewed.externalResources);
    expect(resource.status).toBe("included");
    expect(resource.review?.redacted).toBe(1);
    expect(resource.sensitivity).toBe("non-sensitive");
    const bytes = await storage.blob.get(resource.files[0].ref.slice(6));
    expect(digestBytes(bytes)).toBe(resource.files[0].ref.slice(6));
    expect(() => validateExternalResources([{ ...resource, files: resource.files.map(file => ({ ...file, size: file.size + 1 })) }])).toThrow(/digest/);
    const restoreOptions = { ...api, installationId: "same-installation" };
    expect(await restoreExternalResources(reviewed, restoreOptions)).toMatchObject([{ id: "data", required: true, status: "restored", binding: "fixture://data" }]);
    await restoreExternalResources(reviewed, restoreOptions);
    expect(seen[0]).toBe(seen[1]);
    const omitted = document();
    await captureExternalResources(omitted, { ...api, reviewArchive: async ({ inputDigest }) => ({ decision: "omit", inputDigest }) });
    expect(await restoreExternalResources(omitted, restoreOptions)).toEqual([{ id: "data", required: true, status: "needs_binding" }]);
    await host({ adoptExisting: true });
    expect(await resumeExternalBindings(omitted, restoreOptions)).toMatchObject([{ id: "data", required: true, status: "restored", binding: "fixture://data" }]);
    expect(seen.at(-1)).toBe("bound");
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    if (root.startsWith(join(tmpdir(), "mao-external-archive-test-"))) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("re-export migrates the current installed resource through a second business ID remap", {timeout: 30_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-second-hop-"));
  const states: Awaited<ReturnType<typeof open>>[] = [];
  async function open(name: string) {
    const factoryRoot = join(root, name);
    const config = join(factoryRoot, "resources.json");
    const storage = createAsyncStorageProviders({ root: factoryRoot, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: factoryRoot } });
    const store = await openAsyncBusinessStore(storage);
    const env = { MAO_BUSINESS_RESOURCE_CONFIG: config };
    const context = { store, root: factoryRoot, blob: storage.blob, secret: storage.secret, env };
    const bindings = (systemId: string, value: ResourceObject) => Bun.write(config, JSON.stringify({
      format: "mao.business-resource-config/1", bindings: { [systemId]: { state: { adapter: "files", ...value } } },
    }));
    return { storage, context, bindings };
  }
  try {
    const source = await open("source"); states.push(source);
    const receiver = await open("receiver"); states.push(receiver);
    const destination = await open("destination"); states.push(destination);
    const original = await source.context.store.createBusinessSystem({ name: "Continuity", metadata: { businessResources: [{ id: "state", adapter: "files" }] } });
    const file = "cursor.txt";
    const sourceFiles = join(root, "source-files");
    const receiverFiles = join(root, "receiver-files");
    const destinationFiles = join(root, "destination-files");
    mkdirSync(sourceFiles);
    await Bun.write(join(sourceFiles, file), "seller original");
    await source.bindings(original.id, { source: { files: [{ key: file, path: join(sourceFiles, file), text: true }] } });
    const originalArchive = join(root, "first");
    await writeBusinessBundleDirectory(source.context, [{ id: original.id }], originalArchive, { includeSensitive: ["*"] });

    await receiver.bindings(original.id, {
      source: { files: [{ key: file, path: join(sourceFiles, file), text: true }] },
      target: { directory: receiverFiles, files: [file], textFiles: [file] },
    });
    const first = await importBusinessBundleDirectory(receiver.context, originalArchive);
    const localId = first.systems[0].id;
    expect(localId).not.toBe(original.id);
    expect(await Bun.file(join(receiverFiles, file)).text()).toBe("seller original");
    await Bun.write(join(receiverFiles, file), "receiver progress");

    const secondArchive = join(root, "second");
    await writeBusinessBundleDirectory(receiver.context, [{ id: localId }], secondArchive, { includeSensitive: ["*"] });
    await destination.bindings(localId, { target: { directory: destinationFiles, files: [file] } });
    const second = await importBusinessBundleDirectory(destination.context, secondArchive);
    expect(second.systems[0].id).not.toBe(localId);
    expect(await Bun.file(join(destinationFiles, file)).text()).toBe("receiver progress");
    expect(await Bun.file(join(sourceFiles, file)).text()).toBe("seller original");

    await receiver.bindings(original.id, { target: { directory: sourceFiles, files: [file], textFiles: [file] } });
    await expect(writeBusinessBundleDirectory(receiver.context, [{ id: localId }], join(root, "drift"), { includeSensitive: ["*"] }))
      .rejects.toThrow(/required business data resource capture unavailable/);
  } finally {
    for (const state of states.reverse()) {
      await state.context.store.close();
      await closeAsyncStorage(state.storage);
    }
    if (root.startsWith(join(tmpdir(), "mao-archive-second-hop-"))) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("Wikibase archive preserves entity revisions with local reference closure and replays imports safely", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-wikibase-archive-test-"));
  const stamp = "2026-04-15T10:00:00Z";
  const property = { id: "P1", type: "property", datatype: "string", labels: { en: { language: "en", value: "claim" } } };
  const entity = (text: string) => ({
    id: "Q1", type: "item", labels: { en: { language: "en", value: text } },
    claims: { P1: [{ mainsnak: { property: "P1", snaktype: "value", datavalue: { type: "string", value: "fixture" } } }] },
  });
  const source: Record<string, ResourceObject[]> = { "Property:P1": [property], Q1: [entity("first"), entity("latest")] };
  const target: Record<string, ResourceObject[]> = {};
  const imports: string[] = [];
  let marker: string | undefined;
  const wiki = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const form = await request.formData();
      const action = form.get("action");
      const title = String(form.get("titles"));
      const where = new URL(request.url).pathname === "/source" ? source : target;
      if (action === "query" && form.get("meta") === "tokens") return Response.json({ query: { tokens: { csrftoken: "fixture-csrf" } } });
      if (action === "query") {
        if (title === "Project:MAO_Archive_Restore") {
          return Response.json({ query: { pages: [marker ? { revisions: [{ slots: { main: { content: marker } } }] } : { missing: true }] } });
        }
        const revisions = where[title]?.map((content, index) => ({
          revid: index + 1, timestamp: new Date(Date.parse(stamp) + index * 1000).toISOString(), slots: { main: { content } },
        }));
        if (revisions && form.get("rvdir") !== "newer") revisions.reverse();
        return Response.json({ query: { pages: [revisions ? { revisions: form.get("rvlimit") === "1" ? revisions.slice(0, 1) : revisions } : { missing: true }] } });
      }
      if (action === "edit") {
        marker = String(form.get("text"));
        return Response.json({ edit: { result: "Success" } });
      }
      if (action === "import" && form.get("interwikiprefix") === "mao-archive") {
        const attachment: unknown = form.get("xml");
        if (!(attachment instanceof Blob)) return Response.json({ error: {} });
        const xml = await attachment.text();
        const page = /<title>([^<]+)<\/title>/.exec(xml)?.[1];
        const contents = [...xml.matchAll(/<text xml:space="preserve">([^<]+)<\/text>/g)].map((match) => match[1]);
        if (!page || !contents.length) return Response.json({ error: {} });
        imports.push(page);
        for (const content of contents) (target[page] ??= []).push(JSON.parse(content.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")));
        return Response.json({ import: [{ title: page, revisions: contents.length }] });
      }
      return Response.json({ error: {} });
    },
  });
  try {
    const config = { apiUrl: new URL("/source", wiki.url).href, entities: ["Q1", "P1"] };
    const parts = await wikibaseResource.capture(config, root, async (record) => record, false);
    expect(parts?.map(({ key }) => key)).toEqual(["wikibase.json", "Q1.json", "P1.json"]);
    const targetConfig = { ...config, apiUrl: new URL("/target", wiki.url).href };
    const files = new Map(parts?.map(({ key, path }) => [key, path]));
    await wikibaseResource.restore(targetConfig, files, "wiki-retry-fixture");
    await wikibaseResource.restore(targetConfig, files, "wiki-retry-fixture");
    expect(imports).toEqual(["Property:P1", "Q1"]);
    expect(target).toEqual(source);
    await wikibaseResource.verifyBinding?.(targetConfig);
  } finally {
    wiki.stop();
    if (root.startsWith(join(tmpdir(), "mao-wikibase-archive-test-"))) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
