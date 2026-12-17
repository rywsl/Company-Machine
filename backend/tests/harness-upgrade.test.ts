import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PodmanProvider } from "../runtime/podman";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { upgradedImageKey, type HarnessImageBuilder } from "../src/harness-upgrade";
import { replay } from "./harness-matrix/replay";
import type { AcpSpawn } from "../src/acp";

const repository = "localhost/mao-managed/foreman-codex";
const old = repository + "@sha256:" + "1".repeat(64);
const image = repository + ":upgrade-fixture@sha256:" + "2".repeat(64);
const custom = "private.invalid/foreman-codex@sha256:" + "3".repeat(64);
const versions = { "codex-acp": "1.2.3", "@openai/codex": "4.5.6" };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(mode: "sync" | "async", buildHarnessImage: HarnessImageBuilder, acpSpawn?: AcpSpawn) {
  const root = mkdtempSync(join(tmpdir(), "mao-harness-upgrade-test-"));
  const db = join(root, "factory.db");
  const health = async () => ({ available: true, executable: "test", platform: "linux", machine: null, rootless: true });
  const runtime = Object.assign(new PodmanProvider({ runner: async () => { throw new Error("unexpected container command"); } }),
    { ensureReady: health, health, async findLocalImageWithExecutable(candidate: string) { return candidate; } });
  const open = () => mode === "sync"
    ? createApp({ dbPath: db, legacyPath: db, storageRoot: root, dispatchWork: false, runtime, buildHarnessImage, operator: { acpSpawn } })
    : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://" + db },
        runtime, buildHarnessImage, acpSpawn, dispatchers: {} });
  let app = open();
  const call = (path: string, body: object, method = "POST", headers: Record<string, string> = {}) =>
    app.fetch(new Request("http://localhost" + path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }));
  return {
    get store() { return app.store; },
    verify: () => call("/api/web/harnesses/verify", { profile_id: "operator:codex" }),
    scope: (codex: "container" | "local") => call("/api/v1/platform/settings", { runtime: { provider: "podman" }, acp: { scope: { codex } } }, "PATCH"),
    configure: async (role: string, fields: Record<string, unknown>) => {
      const result = await call("/api/web/harnesses/configure", { runtime: "codex", role, model: "fixture", execution_mode: "trusted_container", ...fields });
      expect(result.status).toBe(200);
      return (await result.json() as { profile: Record<string, unknown> }).profile;
    },
    upgrade: (runtime = "codex", headers?: Record<string, string>) => call("/api/web/harnesses/upgrade", { runtime }, "POST", headers),
    async restart() { await app.shutdown(); app = open(); },
    async close() {
      await app.shutdown();
      setActivePlatformSettingsOverride({});
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

for (const mode of ["sync", "async"] as const) describe(mode, () => {
  test("upgrades only managed container profiles and coalesces concurrent requests", async () => {
    let calls = 0;
    const started = deferred();
    const release = deferred();
    const f = fixture(mode, async (provider, runtime) => {
      calls++;
      started.resolve();
      await release.promise;
      expect(provider.name).toBe("podman");
      expect(runtime).toBe("codex");
      return { image, versions };
    });
    try {
      expect((await f.scope("container")).status).toBe(200);
      await f.configure("foreman", { image: old });
      await f.configure("operator", { image: old, harness_access: "standard" });
      await f.configure("operator", { profile_id: "operator:codex:custom", image: custom });
      await f.configure("operator", { profile_id: "operator:codex:local", execution_mode: "native_host" });
      await f.configure("operator", { profile_id: "operator:codex:other", image: old.replace("codex", "pi") });
      const store = await f.store;
      const before = await store.listHarnessProfiles();
      const original = before.find(row => row.id === "foreman:codex")!;
      expect(original).toMatchObject({ image: old, [mode === "sync" ? "imageOrigin" : "image_origin"]: "pinned" });
      await store.markHarnessVerification(original.id, "verified");
      let inbox: string | undefined;
      if ("claimForemanExecution" in store) {
        const profile = (await store.listHarnessProfiles()).find(row => row.id === original.id)!;
        inbox = (await store.enqueueForemanTalk({ body: "offline fixture", metadata: {} })).envelope.id;
        expect(await store.claimForemanExecution(inbox, "owner", {}, profile)).toBeDefined();
      }
      const both = Promise.all([f.upgrade(), f.upgrade()]);
      await started.promise;
      expect((await store.listHarnessProfiles()).find(row => row.id === original.id)?.image).toBe(old);
      release.resolve();
      for (const result of await both) {
        expect(result.status).toBe(200);
        expect(await result.json()).toEqual({ ok: true, runtime: "codex", image, versions, updated: 2 });
      }
      expect(calls).toBe(1);
      const after = await store.listHarnessProfiles();
      for (const prior of before) {
        const next = after.find(row => row.id === prior.id)!;
        if (prior.image !== old) expect(next).toEqual(prior);
        else {
          expect(next).toMatchObject({ image, model: "fixture", [mode === "sync" ? "imageOrigin" : "image_origin"]: "managed" });
          expect((next.verification as { state?: string } | undefined)?.state).toBeUndefined();
        }
      }
      if (inbox && "getForemanExecution" in store) expect((await store.getForemanExecution(inbox))?.profile.image).toBe(old);
      expect(await f.configure("operator", { profile_id: "operator:codex:custom", model: "changed" })).toMatchObject({ image: custom });
      expect(await f.configure("operator", { model: "changed", harness_access: "full_container" })).toMatchObject({ image, harness_access: "full_container" });
      expect(await f.configure("operator", { model: "next" })).toMatchObject({ image, harness_access: "full_container" });
    } finally {
      release.resolve();
      await f.close();
    }
  });

  test("cancels obsolete verification probes only after a successful upgrade", async () => {
    const start = deferred();
    const killed = deferred();
    const probe = replay("codex", (rpc, ctx) => {
      if (rpc.method !== "session/prompt") return;
      expect(ctx.options.containerImage).toBe(old);
      start.resolve();
      return true;
    });
    let attempts = 0;
    const f = fixture(mode, async () => {
      if (!attempts++) throw new Error("simulated build failure");
      return { image, versions };
    }, async (...args) => {
      const child = await probe.acpSpawn(...args);
      return { ...child, async kill() { await child.kill(); killed.resolve(); } };
    });
    try {
      await f.scope("container");
      await f.configure("operator", { image: old });
      expect((await f.verify()).status).toBe(202);
      await start.promise;
      const store = await f.store;
      const prior = (await store.listHarnessProfiles())[0];
      expect(prior.verification).toMatchObject({ state: "requested" });
      expect((await f.upgrade()).status).toBe(502);
      expect(probe.launches[0].killed).toBe(false);
      expect((await f.upgrade()).status).toBe(200);
      await killed.promise;
      probe.check(true);
      if ("claimForemanExecution" in store) {
        const requestedAt = (prior.verification as { checkedAt: string }).checkedAt;
        expect(await store.markHarnessVerification(prior.id, "verified", "late result", undefined, { requestedAt })).toBeUndefined();
      }
      const latest = (await store.listHarnessProfiles())[0];
      expect(latest.image).toBe(image);
      expect((latest.verification as { state?: string } | undefined)?.state).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  test("preserves the previous deployment on failure and refuses unsafe upgrades", async () => {
    let calls = 0;
    const f = fixture(mode, async () => {
      calls++;
      throw new Error("private-build-output");
    });
    const prev = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
    try {
      expect((await f.upgrade("not-a-harness")).status).toBe(400);
      await f.scope("local");
      expect((await f.upgrade()).status).toBe(409);
      await f.scope("container");
      await f.configure("foreman", { image: custom });
      expect((await f.upgrade()).status).toBe(409);
      await f.configure("foreman", { image: old });
      const store = await f.store;
      const before = await store.listHarnessProfiles();
      expect(calls).toBe(0);
      const failed = await f.upgrade();
      expect(failed.status).toBe(502);
      expect(await failed.text()).not.toContain("private-build-output");
      expect(await store.listHarnessProfiles()).toEqual(before);
      expect(await store.getPlatformRecord(upgradedImageKey("codex"))).toBeUndefined();
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ reader: { role: "viewer" }, foreman: { role: "foreman" } });
      process.env.MAO_CSRF_TOKEN = "offline-test";
      expect((await f.upgrade()).status).toBe(401);
      for (const token of ["reader", "foreman"]) {
        expect((await f.upgrade("codex", { authorization: "Bearer " + token, "x-mao-csrf": "offline-test" })).status).toBe(403);
      }
      expect(calls).toBe(1);
    } finally {
      if (prev.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = prev.scopes;
      if (prev.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = prev.csrf;
      await f.close();
    }
  });

  test("persists a preinstalled Harness digest across restart", async () => {
    let calls = 0;
    const f = fixture(mode, async () => ({ image: calls++ ? old : image, versions }));
    try {
      await f.scope("container");
      expect(await (await f.upgrade()).json()).toMatchObject({ ok: true, image, versions, updated: 0 });
      await f.restart();
      expect(await f.configure("foreman", {})).toMatchObject({ image });
      expect(await f.configure("operator", {})).toMatchObject({ image, harness_access: "standard" });
      const store = await f.store;
      const before = await store.listHarnessProfiles();
      const table = mode === "sync" ? "harness_profiles" : "async_harness_profiles";
      await store.db.exec(`CREATE TRIGGER fail_upgrade BEFORE UPDATE OF image ON ${table}
        WHEN NEW.role='operator' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
      expect((await f.upgrade()).status).toBe(502);
      expect(await store.listHarnessProfiles()).toEqual(before);
      expect((await store.getPlatformRecord(upgradedImageKey("codex")))?.value.image).toBe(image);
      await store.db.exec("DROP TRIGGER fail_upgrade");
      expect(await f.configure("operator", { image: custom })).toMatchObject({ image: custom });
    } finally {
      await f.close();
    }
  });
});
