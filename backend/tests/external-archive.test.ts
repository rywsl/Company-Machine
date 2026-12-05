import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { captureExternalResources, restoreExternalResources, resumeExternalBindings, validateExternalResources } from "../src/external-archive";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { digestBytes } from "../src/legacy/foundation";
import type { ExternalResourceAdapter, ResourceObject } from "../src/external-resource-types";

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
    expect(await restoreExternalResources(reviewed, restoreOptions)).toEqual([{ id: "data", required: true, status: "restored", binding: "fixture://data" }]);
    await restoreExternalResources(reviewed, restoreOptions);
    expect(seen[0]).toBe(seen[1]);
    const omitted = document();
    await captureExternalResources(omitted, { ...api, reviewArchive: async ({ inputDigest }) => ({ decision: "omit", inputDigest }) });
    expect(await restoreExternalResources(omitted, restoreOptions)).toEqual([{ id: "data", required: true, status: "needs_binding" }]);
    await host({ adoptExisting: true });
    expect(await resumeExternalBindings(omitted, restoreOptions)).toEqual([{ id: "data", required: true, status: "restored", binding: "fixture://data" }]);
    expect(seen.at(-1)).toBe("bound");
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    if (root.startsWith(join(tmpdir(), "mao-external-archive-test-"))) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
