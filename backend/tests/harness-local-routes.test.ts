import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { officialHarnesses } from "../src/harness";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { createApp } from "../src/server";

const inspect = "/api/web/harnesses/local-status";
const install = "/api/v1/harnesses/codex/install-adapter";

function localFixture(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-local-status-"));
  const app = mode === "sync"
    ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
    : createAsyncApp({ root, env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
  const call = (path: string, method: string, body?: object, token?: string) => app.fetch(new Request("http://localhost" + path, {
    method, body: body && JSON.stringify(body), headers: {
      "content-type": "application/json", ...(token ? { authorization: "Bearer " + token, "x-mao-csrf": "fixture" } : {}),
    },
  }));
  return {
    root, call,
    async close() {
      await app.shutdown();
      setActivePlatformSettingsOverride({});
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

for (const mode of ["sync", "async"] as const) describe(mode, () => {
  test("detects local Harnesses and verifies adapter installation without exposing paths", async () => {
    const f = localFixture(mode);
    try {
      const executable = join(f.root, "cli.mjs");
      const acpExecutable = join(f.root, "adapter.mjs");
      const marker = join(f.root, "started");
      const source = `await Bun.write(${JSON.stringify(marker)}, "unexpected execution")`;
      writeFileSync(executable, source);
      const saved = await f.call("/api/v1/platform/settings", "PATCH", { acp: { enabled: { codex: false } } });
      expect(saved.status).toBe(200);
      // Windows short temp paths can contain "~", which is outside the public path grammar.
      setActivePlatformSettingsOverride({ acp: { enabled: { codex: false }, overrides: { codex: { executable, acpExecutable } } } });
      const read = async () => {
        const response = await f.call(inspect, "GET");
        expect(response.status).toBe(200);
        const value = await response.json() as { harnesses: Array<{ runtime: string; state: string }> };
        expect(value.harnesses.map(item => item.runtime)).toEqual(officialHarnesses().map(item => item.id));
        expect(JSON.stringify(value)).not.toContain("mao-local-status-");
        return value.harnesses.find(item => item.runtime === "codex");
      };
      expect(await read()).toMatchObject({ state: "blocked" });
      expect(existsSync(join(f.root, "harness", "releases"))).toBe(false);
      const failed = await f.call(install, "POST", {});
      expect(failed.status).toBe(502);
      const reason = await failed.json();
      expect(reason).toMatchObject({ code: "ACP_ADAPTER_INSTALL_FAILED" });
      expect(JSON.stringify(reason)).not.toContain("mao-local-status-");
      expect((await f.call(install.replace("/codex/", "/unknown/"), "POST", {})).status).toBe(404);
      writeFileSync(acpExecutable, source);
      const ready = await f.call(install, "POST", {});
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({ ok: true, runtime: "codex", status: { runtime: "codex", state: "ready", source: "host" } });
      expect(await read()).toMatchObject({ state: "ready", source: "host" });
      expect(existsSync(marker)).toBe(false);
    } finally {
      await f.close();
    }
  });

  test("restricts local Harness inspection and installation to administrators", async () => {
    const f = localFixture(mode);
    const prev = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
    try {
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ reader: { role: "viewer" }, foreman: { role: "foreman" }, admin: { role: "admin" } });
      process.env.MAO_CSRF_TOKEN = "fixture";
      expect((await f.call(inspect, "GET")).status).toBe(401);
      expect((await f.call(install, "POST", {})).status).toBe(401);
      for (const token of ["reader", "foreman"]) {
        expect((await f.call(inspect, "GET", undefined, token)).status).toBe(403);
        expect((await f.call(install, "POST", {}, token)).status).toBe(403);
      }
      expect((await f.call(inspect, "GET", undefined, "admin")).status).toBe(200);
    } finally {
      if (prev.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = prev.scopes;
      if (prev.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = prev.csrf;
      await f.close();
    }
  });
});
