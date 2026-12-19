import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { SqliteStore } from "../src/db";
import { FakeClock } from "../src/legacy/foundation";
import { VaultStore } from "../src/vault";

async function jsonResponse(response: Response) {
  return response.json() as Promise<Record<string, any>>;
}

describe("Bun business backend", () => {
  test("asset type filters precede SQL counts and pagination across visible projects", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock: new FakeClock(), dispatchWork: false });
    try {
      const { store } = app;
      const system = store.createBusinessSystem({ name: "Assets" });
      const project = store.createIntake({ name: "A", business_system_id: system.id });
      const other = store.createIntake({ name: "B", business_system_id: system.id });
      const add = (id: string, recordType: "material" | "artifact", projectId = project.id) =>
        store.addArtifact({ projectId, recordType, kind: "report", ref: "mao://" + id, metadata: {} }, id);
      add("m1", "material");
      add("m2", "material");
      add("m3", "material", other.id);
      for (let index = 0; index < 50; index++) add("z" + index, "artifact");
      const read = (query: string) => app.fetch(new Request("http://localhost/api/web/assets/page?project_id=" + project.id + query));
      const get = async (query: string) => jsonResponse(await read(query));
      const all = await get("");
      expect(all.total).toBe(52);
      expect(all.items).toHaveLength(50);
      expect(all.items.every((item: any) => item.record_type === "artifact")).toBe(true);
      expect(await get("&record_type=all")).toEqual(all);
      expect(await get("&record_type=artifact")).toEqual({ items: all.items, total: 50, olderCursor: null });
      const query = "&record_type=material&limit=1";
      const first = await get(query);
      expect(first).toMatchObject({ items: [{ id: "m2", record_type: "material" }], total: 2 });
      expect(typeof first.olderCursor).toBe("string");
      add("m4", "material");
      expect(await get(query + "&cursor=" + first.olderCursor)).toMatchObject({ items: [{ id: "m1" }], total: 3, olderCursor: null });
      expect(await get(query)).toMatchObject({ items: [{ id: "m4" }], total: 3 });
      expect((await read("&record_type=unknown")).status).toBe(400);
    } finally { await app.shutdown(); }
  });

  test("scoped assets and recent runs page in SQL and retain visible pinned details", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock: new FakeClock(), dispatchWork: false });
    try {
      const { store } = app;
      const system = store.createBusinessSystem({ name: "Visible" });
      const other = store.createBusinessSystem({ name: "Elsewhere" });
      const project = store.createIntake({ name: "A", business_system_id: system.id });
      const another = store.createIntake({ name: "B", business_system_id: system.id });
      const outside = store.createIntake({ name: "Private", business_system_id: other.id });
      for (const [id, projectId] of [["a", project.id], ["b", another.id], ["c", project.id], ["d", outside.id]]) {
        store.addArtifact({ projectId, kind: "report", ref: "mao://" + id, metadata: {} }, id);
      }
      const get = async (path: string) => jsonResponse(await app.fetch(new Request("http://localhost" + path)));
      const assetScope = "business_system_id=" + system.id;
      const runs = "/api/v1/business-systems/" + system.id + "/runs";
      const ids = ["r1", "r2", "r3", "r4", "r5"];
      const unit = store.listBusinessUnits(system.id).find(unit => unit.projectId === project.id)!;
      for (const id of ids) {
        store.db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES(?,?,?,'manual','t','t')")
          .run(id, id === "r5" ? other.id : system.id, id === "r4" ? "failed" : "completed");
        if (id <= "r3") store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,created_at,updated_at) VALUES(?,?,?,'completed','t','t')")
          .run("unit-" + id, id, unit.id);
      }
      const statements: string[] = [];
      const query = store.db.query.bind(store.db);
      store.db.query = sql => { statements.push(sql); return query(sql); };
      const first = await get("/api/web/assets/page?limit=2&" + assetScope);
      expect(first.items.map((item: any) => item.id)).toEqual(["c", "b"]);
      expect(first.total).toBe(3);
      expect(statements.some(sql => /FROM artifacts a JOIN projects/.test(sql) && sql.includes("LIMIT ?"))).toBe(true);
      expect(statements.filter(sql => /SELECT \* FROM projects WHERE id=\?/.test(sql))).toHaveLength(0);
      const next = await get("/api/web/assets/page?limit=2&" + assetScope + "&cursor=" + first.olderCursor);
      expect(next).toMatchObject({ items: [{ id: "a" }], total: 3, olderCursor: null });
      expect((await get("/api/web/assets/page?project_id=" + project.id)).total).toBe(2);
      const bootstrap = await get("/api/web/bootstrap?assetLimit=2&" + assetScope);
      expect(bootstrap.assets).toEqual(first.items);
      expect(bootstrap.assetTotal).toBe(3);
      expect(bootstrap.status.runs).toEqual({ completed: 3, failed: 1 });
      expect(statements.some(sql => sql.includes("GROUP BY r.status"))).toBe(true);
      statements.length = 0;
      const recent = await get(runs + "?limit=2&pinned=r1");
      expect(recent).toMatchObject({ total: 4, items: [{ id: "r3" }, { id: "r4" }], pinned: { id: "r1", units: [{ id: "unit-r1" }] } });
      expect(statements.some(sql => /ORDER BY r.created_at DESC,r.id DESC LIMIT \?/.test(sql))).toBe(true);
      expect(statements.filter(sql => /FROM unit_runs ur/.test(sql))).toHaveLength(1);
      expect((await get(runs + "?limit=2&pinned=r4")).pinned).toBeUndefined();
      expect((await get(runs + "?limit=2&pinned=r5")).pinned).toBeUndefined();
      const projected = await get(runs + "?limit=1&pinned=r4&project_id=" + project.id);
      expect(projected).toMatchObject({ total: 3, items: [{ id: "r3" }] });
      expect(projected.pinned).toBeUndefined();
      expect((await get(runs)).map((item: any) => item.id)).toEqual(ids.slice(0, 4));
      expect((await app.fetch(new Request("http://localhost" + runs + "?limit=0"))).status).toBe(400);
      const prior = process.env.MAO_AUTH_SCOPES_JSON;
      try {
        process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", projects: [project.id] } });
        statements.length = 0;
        const visible = await jsonResponse(await app.fetch(new Request("http://remote.example/api/web/assets/page?" + assetScope,
          { headers: { authorization: "Bearer viewer" } })));
        expect(visible.items.map((item: any) => item.id)).toEqual(["c", "a"]);
        expect(visible.total).toBe(2);
        expect(statements.filter(sql => /SELECT \* FROM projects WHERE id=\?/.test(sql))).toHaveLength(0);
      } finally {
        if (prior === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
        else process.env.MAO_AUTH_SCOPES_JSON = prior;
      }
    } finally { await app.shutdown(); }
  });

  test("scopes effort to the selected model, endpoint and Harness and clears an explicit override", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const query = async (model: string, extra = "") => (await app.fetch(new Request(
      "http://localhost/api/web/harnesses/thinking?runtime=claude-code&model=" + model + extra))).json() as Promise<{ options: string[] }>;
    const configure = async (fields: object) => app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "claude-opus-4-7", ...fields }),
    }));
    try {
      const codex = async (model: string) => (await app.fetch(new Request(
        "http://localhost/api/web/harnesses/thinking?runtime=codex&model=" + model))).json() as Promise<{ options: string[] }>;
      expect((await codex("gpt-6.3-xxx")).options).toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
      expect((await codex("gpt-6.3-luna")).options).toEqual(["low", "medium", "high", "xhigh", "max"]);
      expect((await codex("custom-gpt-6.3")).options).toEqual([]);
      expect((await query("claude-sonnet-6-1")).options).toContain("xhigh");
      expect((await query("claude-opus-4-7")).options).toContain("xhigh");
      expect((await query("claude-opus-4-6")).options).not.toContain("xhigh");
      expect((await query("claude-opus-4-7", "&base_url=https://unknown.example")).options).toEqual([]);
      expect((await configure({ thinking_effort: "xhigh" })).status).toBe(200);
      expect((await jsonResponse(await configure({}))).profile.thinking_effort).toBe("xhigh");
      expect((await configure({ model: "claude-opus-4-6", thinking_effort: "xhigh" })).status).toBe(400);
      expect((await jsonResponse(await configure({ thinking_effort: null }))).profile.thinking_effort).toBeNull();
    } finally { app.stop(); }
  });

  test("does not persist host timeout or retry controls in Harness profiles", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-harness-timeout-"));
    const dbPath = join(root, "factory.db");
    const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false });
    const configure = (fields: object) => app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "claude-opus-4-7", ...fields }),
    }));
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "gpt-6.2-sol", mode: "session", thinkingEffort: "low", contextTokens: 64000 });
      const advanced = await configure({ session_timeout_s: 45, thinking_effort: "max", context: 256000, session_budget_usd: 2, daily_budget_usd: 12, max_turns: 30, max_attempts: 3, backoff_s: 15 });
      const advancedProfile = (await jsonResponse(advanced)).profile;
      expect(advancedProfile).toMatchObject({ thinking_effort: "max", context: 256000, max_turns: 30 });
      expect(advancedProfile).not.toHaveProperty("session_budget_usd");
      expect(advancedProfile).not.toHaveProperty("daily_budget_usd");
      expect(advancedProfile).not.toHaveProperty("session_timeout_s");
      expect(advancedProfile).not.toHaveProperty("max_attempts");
      expect(advancedProfile).not.toHaveProperty("backoff_s");
      const reopened = new SqliteStore(dbPath, dbPath);
      try {
        expect(reopened.listHarnessProfiles().find((item) => item.role === "foreman")).toMatchObject({ thinkingEffort: "max", contextTokens: 256000, maxTurns: 30 });
        expect(reopened.listHarnessProfiles().find((item) => item.role === "operator")).toMatchObject({ thinkingEffort: "low", contextTokens: 64000 });
      }
      finally { reopened.close(); }
    } finally { app.stop(); await rm(root, { recursive: true, force: true }); }
  });

  test("uses the injected clock and UUID generator for business records and events", () => {
    const clock = new FakeClock(new Date("2026-01-02T03:04:05Z"));
    const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock, uuid: () => ids.shift()! });
    try {
      const system = app.store.createBusinessSystem({ name: "Timed system" });
      expect(system).toMatchObject({ id: "00000000-0000-4000-8000-000000000001", createdAt: "2026-01-02T03:04:05.000Z" });
      clock.advance(8);
      expect(app.events.publish("business-system.created", system)).toMatchObject({ id: "00000000-0000-4000-8000-000000000002", createdAt: "2026-01-02T03:04:13.000Z" });
    } finally { app.stop(); }
  });

  test("pauses and resumes a business run through the same control API", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "Pause control" });
      app.store.createBusinessUnit({ id: "pause-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
      const run = app.store.createBusinessRun(system.id);
      expect(run?.status).toBe("queued");
      const paused = await app.fetch(new Request(`http://localhost/api/v1/runs/${run!.id}/pause`, { method: "POST" }));
      expect(await jsonResponse(paused)).toMatchObject({ status: "paused" });
      expect(app.store.listUnitRuns(run!.id)[0]?.status).toBe("paused");
      const resumed = await app.fetch(new Request(`http://localhost/api/v1/runs/${run!.id}/resume`, { method: "POST" }));
      expect(await jsonResponse(resumed)).toMatchObject({ status: "queued" });
      expect(app.store.listUnitRuns(run!.id)[0]?.status).toBe("queued");
    } finally { app.stop(); }
  });

  test("pauses and resumes a Foreman turn without cancelling its queue entry", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const queued = app.store.enqueueForemanTalk({ role: "user", body: "pause me", metadata: {} });
      const paused = await app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${queued.envelope.id}/pause`, { method: "POST" }));
      expect(await jsonResponse(paused)).toMatchObject({ foremanTurn: { status: "paused" } });
      const resumed = await app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${queued.envelope.id}/resume`, { method: "POST" }));
      expect(await jsonResponse(resumed)).toMatchObject({ foremanTurn: { status: "queued" } });
    } finally { app.stop(); }
  });

  test("stores a sync Foreman cursor when pausing a claimed turn", () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const queued = app.store.enqueueForemanTalk({ role: "user", body: "pause cursor", metadata: {} });
      expect(app.store.claimForemanMessage(queued.envelope.id, "claim-token")).toBeTruthy();
      const paused = app.store.pauseForemanTurn(queued.envelope.id, "claimed", "claim-token", { profileId: "foreman-profile", sessionId: "official-session" });
      expect(paused?.foremanTurn.status).toBe("paused");
      expect(app.store.foremanSession("foreman-profile")).toBe("official-session");
    } finally { app.stop(); }
  });

  test("rolls back project intake when it cannot record the Foreman request", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
    const notifications: string[] = [];
    app.events.subscribe(({ type }) => notifications.push(type));
    const intake = (business_system_id?: string) => app.fetch(new Request("http://localhost/api/v1/projects/intake", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Atomic intake", repo_url: "https://example.invalid/repo", business_system_id }),
    }));
    try {
      expect((await intake("unknown-system")).status).toBe(404);
      app.store.db.exec("CREATE TRIGGER reject_intake BEFORE INSERT ON foreman_outbox BEGIN SELECT RAISE(ABORT, 'cannot queue intake'); END;");
      await expect(Promise.resolve(intake())).rejects.toThrow("cannot queue intake");
      expect(app.store.listBusinessSystems()).toHaveLength(0);
      expect(app.store.listProjects()).toHaveLength(0);
      expect(app.store.listTalkMessages()).toHaveLength(0);
      expect(app.events.after()).toHaveLength(0);

      app.store.db.exec(`
        DROP TRIGGER reject_intake;
        CREATE TRIGGER reject_intake_event BEFORE INSERT ON business_events WHEN NEW.type='foreman.message.queued'
        BEGIN SELECT RAISE(ABORT, 'cannot record intake event'); END;
      `);
      await expect(Promise.resolve(intake())).rejects.toThrow("cannot record intake event");
      expect(app.store.listBusinessSystems()).toEqual([]);
      expect(app.store.listProjects()).toEqual([]);
      expect(app.store.listTalkMessages()).toEqual([]);
      expect(app.store.listForemanInbox()).toEqual([]);
      expect(app.events.after()).toEqual([]);
      expect(notifications).toEqual([]);

      app.store.db.exec("DROP TRIGGER reject_intake_event");
      expect((await intake()).status).toBe(201);
      expect(notifications).toEqual(["business-system.created", "project.intake.created", "talk.message.created", "foreman.message.queued"]);
    } finally { app.stop(); }
  });

  test("keeps repository credentials out of project intake and public project views", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const intake = (repo_url: string) => app.fetch(new Request("http://localhost/api/v1/projects/intake", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Repository", repo_url }),
    }));
    const repository = "https://example.test/team/repo.git";
    const historic = "https://legacy-user:legacy-value@example.test/team/repo.git?signature=legacy-query#legacy-fragment";
    try {
      for (const url of [historic, repository + "?token=value", "ssh://git:password@example.test/team/repo.git"]) {
        expect((await intake(url)).status).toBe(400);
      }
      expect(app.store.listProjects()).toEqual([]);
      expect(app.events.after()).toEqual([]);

      app.store.createIntake({ name: "Historical repository", repo_url: historic });
      const ssh = "git@example.test:team/repo.git";
      expect((await intake(ssh)).status).toBe(201);
      const visible = await app.fetch(new Request("http://localhost/api/v1/projects"));
      const projects = await visible.json() as Array<{ sources: Array<{ repoUrl: string }> }>;
      expect(projects.map(({ sources }) => sources[0].repoUrl).sort()).toEqual([repository, ssh].sort());
    } finally { app.stop(); }
  });

  test("persists chat and its Foreman queue events together before notifying subscribers", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-atomic-talk-"));
    const dbPath = join(root, "business.db");
    const app = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false });
    const reader = new SqliteStore(dbPath, dbPath);
    const observed: Array<{ type: string; messages: number; queued: number }> = [];
    app.events.subscribe(({ type }) => observed.push({
      type, messages: reader.listTalkMessages().length, queued: reader.listForemanInbox().length,
    }));
    const paths = ["/api/v1/talk", "/api/web/talk"];
    const send = (path: string) => app.fetch(new Request("http://localhost" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Build the system" }),
    }));
    try {
      app.store.db.exec(`
        CREATE TRIGGER reject_talk_event BEFORE INSERT ON business_events WHEN NEW.type='foreman.message.queued'
        BEGIN SELECT RAISE(ABORT, 'cannot persist queue event'); END;
      `);
      for (const path of paths) await expect(Promise.resolve(send(path))).rejects.toThrow("cannot persist queue event");
      expect(reader.listTalkMessages()).toEqual([]);
      expect(reader.listForemanInbox()).toEqual([]);
      expect(reader.eventsAfter()).toEqual([]);
      expect(observed).toEqual([]);

      app.store.db.exec("DROP TRIGGER reject_talk_event");
      for (const path of paths) expect((await send(path)).status).toBe(201);
      expect(observed).toEqual([
        { type: "talk.message.created", messages: 1, queued: 1 },
        { type: "foreman.message.queued", messages: 1, queued: 1 },
        { type: "talk.message.created", messages: 2, queued: 2 },
        { type: "foreman.message.queued", messages: 2, queued: 2 },
      ]);
    } finally {
      reader.close();
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("bounds recent conversation reads and fills unused slots from archived messages", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
    try {
      app.store.db.exec(`CREATE TABLE talk_messages (id TEXT, role TEXT, body TEXT, card TEXT, created_at TEXT);
        INSERT INTO talk_messages VALUES ('a', 'user', 'earlier', '{}', '2025-01-01'), ('b', 'foreman', 'later archived', '{}', '2026-03-01');
        INSERT INTO business_talk_messages VALUES ('c', 'user', 'active', '{}', '2026-01-01'), ('d', 'foreman', 'latest active', '{}', '2026-04-01');`);
      const fetchIds = async (path: string) => (await (await app.fetch(new Request(`http://localhost${path}`))).json() as Array<{ id: string }>).map(({ id }) => id);
      expect(await fetchIds("/api/web/talk?limit=3")).toEqual(["c", "b", "d"]);
      expect(await fetchIds("/api/web/talk?limit=1")).toEqual(["d"]);
      expect(await fetchIds("/api/v1/talk")).toEqual(["a", "c", "b", "d"]);
    } finally { app.stop(); }
  });

  test("marks project intake messages without a Foreman outbox as historical orphans", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-orphan-intake-"));
    const dbPath = join(root, "factory.db");
    const first = new SqliteStore(dbPath, dbPath);
    const message = first.addTalkMessage({ role: "user", body: "旧项目接入", metadata: { source: "project-intake", project_id: "missing-project" } });
    first.close();
    const reopened = new SqliteStore(dbPath, dbPath);
    try {
      expect(reopened.talkMessageMetadata(message.id)).toMatchObject({ historical_orphan: 1, historical_reason: "missing_foreman_outbox" });
    } finally {
      reopened.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("paginates active and archived assets together from newest to oldest", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-recent-assets-"));
    const legacyPath = join(root, "archived assets.db");
    const archive = new SqliteStore(legacyPath, legacyPath);
    try {
      archive.db.exec(`
        CREATE TABLE asset_records (id TEXT PRIMARY KEY, document TEXT NOT NULL, by_actor TEXT NOT NULL, created_at TEXT NOT NULL);
        INSERT INTO asset_records (id,document,by_actor,created_at) VALUES
          ('legacy-z','{"title":"Earlier archive","record_type":"material"}','fixture','2026-01-02'),
          ('legacy-a','{"title":"Later archive"}','fixture','2026-01-02');
      `);
    } finally { archive.close(); }
    const clock = new FakeClock(new Date("2026-01-01T00:00:00Z"));
    const app = createApp({
      dbPath: join(root, "business.db"), legacyPath, storageRoot: root, dispatchWork: false,
      clock,
      runtime: { health: async () => ({ available: false, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Assets" });
      const project = app.store.createIntake({ name: "Project", business_system_id: system.id });
      const digest = "sha256:" + "a".repeat(64);
      const file = { digest, ref: "cas://" + digest, path: "output/report.md" };
      const record = { projectId: project.id, kind: "report", ref: "mao://report", metadata: {}, files: [file] };
      app.store.addArtifact(record, "active-z");
      app.store.addArtifact({ ...record, recordType: "material" }, "active-a");
      app.store.registerArtifactFiles("active-z", [{ position: 0, digest, size: 42 }]);
      const request = (path: string) => app.fetch(new Request("http://localhost" + path));
      const full = (await (await request("/api/web/bootstrap")).json() as { assets: Array<{ id: string; files: Array<{ download?: string }> }> }).assets;
      expect(full.map(({ id }) => id)).toEqual(["legacy-z", "legacy-a", "active-a", "active-z"]);
      expect(full.at(-1)?.files[0].download).toBe(`/api/v1/projects/${project.id}/artifacts/active-z/files/${digest}`);
      expect(full.at(-2)?.files[0].download).toBeUndefined();
      for (const limit of [1, 2, 3, 5, 2.9, 0]) {
        const response = await request("/api/web/assets?limit=" + limit);
        expect(await response.json()).toEqual(full.slice(-Math.max(1, limit)));
      }
      const window = await jsonResponse(await request("/api/web/bootstrap?assetLimit=1"));
      expect(window.assets.map(({ id }: { id: string }) => id)).toEqual(["legacy-a"]);
      expect(window.assetTotal).toBe(4);
      expect(typeof window.assetOlderCursor).toBe("string");
      expect((await jsonResponse(await request("/api/web/assets/page?limit=1")))).toEqual({
        items: window.assets, total: window.assetTotal, olderCursor: window.assetOlderCursor,
      });
      const materials = "/api/web/assets/page?limit=1&record_type=material";
      const latestMaterial = await jsonResponse(await request(materials));
      expect(latestMaterial).toMatchObject({ items: [{ id: "legacy-z" }], total: 2 });
      expect(await jsonResponse(await request(materials + "&cursor=" + latestMaterial.olderCursor)))
        .toMatchObject({ items: [{ id: "active-a" }], total: 2, olderCursor: null });
      expect(await jsonResponse(await request("/api/web/assets/page?record_type=artifact")))
        .toMatchObject({ items: [{ id: "legacy-a" }, { id: "active-z" }], total: 2, olderCursor: null });

      clock.advance(3 * 24 * 60 * 60);
      app.store.addArtifact(record, "active-zz");
      const middle = await jsonResponse(await request("/api/web/assets/page?limit=2&older=" + window.assetOlderCursor));
      expect(middle.items.map(({ id }: { id: string }) => id)).toEqual(["legacy-z", "active-z"]);
      expect(middle.total).toBe(5);
      expect(typeof middle.olderCursor).toBe("string");
      const oldest = await jsonResponse(await request("/api/web/assets/page?limit=2&older=" + middle.olderCursor));
      expect(oldest).toEqual({ items: full.slice(2, 3), total: 5, olderCursor: null });
      const refreshed = await jsonResponse(await request("/api/web/assets/page?limit=1"));
      expect(refreshed.items[0].id).toBe("active-zz");
      expect(refreshed.total).toBe(5);
      expect((await request("/api/web/assets/page?limit=101")).status).toBe(400);
      expect((await request("/api/web/assets/page?older=malformed")).status).toBe(400);
      expect((await request("/api/web/bootstrap?assetLimit=0")).status).toBe(400);
    } finally {
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("stores uploaded project bytes under a digest and fetches them through their project", async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "mao-project-upload-"));
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot });
    try {
      const files = new FormData();
      const bytes = new Uint8Array([0x50, 0, 0xff, 0x42]);
      files.set("name", "文件项目");
      files.append("files", new Blob([bytes]), "项目数据.bin");
      const intake = await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", body: files }));
      expect(intake.status).toBe(201);
      const created = await jsonResponse(intake);
      const source = created.sources[0];
      expect(source.metadata.name).toBe("项目数据.bin");
      expect(source.fileRef).toBe(`cas://${source.metadata.digest}`);
      const fileRoute = `/api/v1/projects/${created.id}/files/${source.metadata.digest}`;
      const download = await app.fetch(new Request(`http://localhost${fileRoute}`));
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toBe("application/octet-stream");
      expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
      expect((await app.fetch(new Request(`http://localhost${fileRoute.replace(created.id, "missing-project")}`))).status).toBe(404);
    } finally {
      app.stop();
      await rm(storageRoot, { recursive: true, force: true });
    }
  });

  test("artifact downloads infer PDF and HTML names when records omit file metadata", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-artifact-download-names-"));
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
    try {
      const project = app.store.createIntake({ name: "Download names", skip_default_units: true });
      const pdfBytes = new TextEncoder().encode("%PDF-1.7\nfixture PDF\n");
      const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>fixture</body></html>");
      const pdfDigest = await app.storage.blob.put(pdfBytes);
      const htmlDigest = await app.storage.blob.put(htmlBytes);
      const pdf = app.store.addArtifact({ projectId: project.id, kind: "report", ref: "artifact://pdf", summary: "PDF", files: [{ ref: `cas://${pdfDigest}`, digest: pdfDigest }], metadata: {} });
      const html = app.store.addArtifact({ projectId: project.id, kind: "report", ref: "artifact://html", summary: "HTML", files: [{ ref: `cas://${htmlDigest}`, digest: htmlDigest }], metadata: {} });
      app.store.registerArtifactFiles(pdf.id, [{ position: 0, digest: pdfDigest, size: pdfBytes.length }]);
      app.store.registerArtifactFiles(html.id, [{ position: 0, digest: htmlDigest, size: htmlBytes.length }]);
      const fetchFile = (artifactId: string, digest: string) => app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts/${artifactId}/files/${digest}`));

      const pdfResponse = await fetchFile(pdf.id, pdfDigest);
      expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
      expect(pdfResponse.headers.get("content-disposition")).toContain(".pdf");
      expect(new Uint8Array(await pdfResponse.arrayBuffer())).toEqual(pdfBytes);

      const htmlResponse = await fetchFile(html.id, htmlDigest);
      expect(htmlResponse.headers.get("content-type")).toBe("text/html");
      expect(htmlResponse.headers.get("content-disposition")).toContain(".html");
      expect(new Uint8Array(await htmlResponse.arrayBuffer())).toEqual(htmlBytes);
    } finally {
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("projects factory graph summaries while preserving the authored DAG on the full business API", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, clock: new FakeClock() });
    try {
      const authored = app.store.createBusinessSystem({ name: "Authored DAG", description: "Factory summary" });
      const empty = app.store.createBusinessSystem({ name: "Empty system" });
      app.store.createIntake({ business_system_id: authored.id, name: "Project one" });
      app.store.createIntake({ business_system_id: authored.id, name: "Project two" });
      const graph = { nodes: [{ id: "operator" }, { id: "machine" }], edges: [{ source: "operator", target: "machine" }] };
      const graphResponse = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + authored.id + "/graph", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ graph }),
      }));
      expect(graphResponse.status).toBe(200);

      const queries: string[] = [];
      const query = app.store.db.query.bind(app.store.db);
      app.store.db.query = <T,>(sql: string) => {
        queries.push(sql);
        return query<T>(sql);
      };
      const projected = await app.fetch(new Request("http://localhost/api/web/graph?scope=factory"));
      expect(projected.status).toBe(200);
      expect(await projected.json()).toEqual({
        scope: "factory", id: "factory", title: "工厂",
        nodes: [
          { id: authored.id, type: "workarea", group: "factory", label: "Authored DAG", position: { x: 180, y: 160 }, status: "ready", metadata: { description: "Factory summary", project_count: 2, active: 0, can_delete: true } },
          { id: empty.id, type: "workarea", group: "factory", label: "Empty system", position: { x: 480, y: 160 }, status: "ready", metadata: { project_count: 0, active: 0, can_delete: true } },
        ],
        edges: [],
      });
      expect(queries.filter((sql) => /FROM business_systems/i.test(sql))).toEqual([
        `SELECT id, name, description, status, metadata FROM business_systems WHERE NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id) ORDER BY created_at`,
      ]);
      const full = await app.fetch(new Request("http://localhost/api/v1/business-systems"));
      expect(full.status).toBe(200);
      const systems = await full.json() as Array<{ id: string; metadata: object }>;
      expect(systems.find(({ id }) => id === authored.id)?.metadata).toMatchObject({ graph });
    } finally { app.stop(); }
  });

  test("creates a business system, intakes a project, and persists a talk event", async () => {
    const dbPath = `.factory/test-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath });
    try {
      const systemResponse = await app.fetch(new Request("http://localhost/api/v1/business-systems", {
        method: "POST",
        body: JSON.stringify({ name: "视频生产系统" }),
        headers: { "content-type": "application/json" },
      }));
      expect(systemResponse.status).toBe(201);
      const system = await jsonResponse(systemResponse);

      const intakeResponse = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
        method: "POST",
        body: JSON.stringify({ business_system_id: system.id, repo_url: "https://example.com/project.git", name: "项目" }),
        headers: { "content-type": "application/json" },
      }));
      expect(intakeResponse.status).toBe(201);
      const project = await jsonResponse(intakeResponse);
      expect(project.sources[0].kind).toBe("repo_url");
      expect(typeof project.foreman_inbox_id).toBe("string");

      const graphResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, {
        method: "POST",
        body: JSON.stringify({ graph: { nodes: [{ id: "operator" }, { id: "machine" }], edges: [{ source: "operator", target: "machine" }] } }),
        headers: { "content-type": "application/json" },
      }));
      expect(graphResponse.status).toBe(200);
      const artifactResponse = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts`, {
        method: "POST",
        body: JSON.stringify({ kind: "video", ref: "cas://video-1", summary: "视频成片", purpose: "交付", files: [{ ref: "cas://file-1", path: "output.mp4" }] }),
        headers: { "content-type": "application/json" },
      }));
      expect(artifactResponse.status).toBe(400);
      expect(await jsonResponse(artifactResponse)).toMatchObject({ code: "MACHINE_PRODUCER_REQUIRED" });
      const details = await jsonResponse(await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}`)));
      expect(details.artifacts).toHaveLength(0);

      const talkResponse = await app.fetch(new Request("http://localhost/api/v1/talk", {
        method: "POST",
        body: JSON.stringify({ text: "搭建视频生产业务系统" }),
        headers: { "content-type": "application/json" },
      }));
      expect(talkResponse.status).toBe(201);
      const inboxResponse = await app.fetch(new Request("http://localhost/api/v1/foreman/inbox"));
      const inbox = await inboxResponse.json() as Array<Record<string, any>>;
      expect(inbox).toHaveLength(2);
      const talkEnvelope = inbox.find((item) => item.text.includes("搭建视频生产业务系统"));
      expect(talkEnvelope?.text).toContain("搭建视频生产业务系统");
      expect(talkEnvelope?.text).not.toContain("secret-value");
      const claimed = await app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${talkEnvelope?.id}/claim`, { method: "POST" }));
      expect(claimed.status).toBe(200);
      const completed = await app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${talkEnvelope?.id}/done`, { method: "POST" }));
      expect(completed.status).toBe(200);
      expect(app.events.after().map((event) => event.type)).toEqual([
        "business-system.created",
        "project.intake.created",
        "talk.message.created",
        "foreman.message.queued",
        "business-system.graph.updated",
        "talk.message.created",
        "foreman.message.queued",
        "foreman.message.claim",
        "foreman.message.done",
      ]);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("stores secret values through the vault boundary and exposes only status", async () => {
    const dbPath = `.factory/test-${randomUUID()}.db`;
    const vaultPath = `.factory/test-${randomUUID()}.vault.json`;
    const keyPath = `.factory/test-${randomUUID()}.vault.key`;
    const previousVault = process.env.MAO_VAULT_PATH;
    const previousKey = process.env.MAO_VAULT_KEY_PATH;
    process.env.MAO_VAULT_PATH = vaultPath;
    process.env.MAO_VAULT_KEY_PATH = keyPath;
    const app = createApp({ dbPath, legacyPath: dbPath, runtime: {
      health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }),
    } });
    try {
      const projectResponse = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
        method: "POST",
        body: JSON.stringify({ local_folder: "C:/projects/video", name: "视频项目" }),
        headers: { "content-type": "application/json" },
      }));
      const project = await jsonResponse(projectResponse);
      const requestResponse = await app.fetch(new Request("http://localhost/api/v1/secrets/requests", {
        method: "POST",
        body: JSON.stringify({ project_id: project.id, name: "VIDEO_API_KEY", purpose: "视频生成服务" }),
        headers: { "content-type": "application/json" },
      }));
      const request = await jsonResponse(requestResponse);
      const checkedRequest = app.store.createSecretRequest({
        projectId: project.id, name: "CHECKED_API_KEY", vaultRef: "vault://secret/checked",
        metadata: { checks: ["确认项目权限", "匹配 Machine 环境"] },
      });
      const bootstrap = await jsonResponse(await app.fetch(new Request("http://localhost/api/web/bootstrap")));
      expect(bootstrap.secrets.find((secret: { key: string }) => secret.key === "VIDEO_API_KEY")).toMatchObject({
        key: "VIDEO_API_KEY", configured: false,
        request: { project_id: project.id, project_name: "视频项目" },
      });
      expect(bootstrap.secrets.find((secret: { key: string }) => secret.key === "CHECKED_API_KEY")).toMatchObject({
        id: checkedRequest.id, agent_generated_checks: ["确认项目权限", "匹配 Machine 环境"],
      });
      const valueResponse = await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${request.request_id}/value`, {
        method: "POST",
        body: JSON.stringify({ value: "secret-value" }),
        headers: { "content-type": "application/json" },
      }));
      expect(valueResponse.status).toBe(200);
      expect((await jsonResponse(valueResponse)).state).toBe("available");
      expect(JSON.stringify(app.events.after())).not.toContain("secret-value");
    } finally {
      app.stop();
      if (previousVault === undefined) delete process.env.MAO_VAULT_PATH;
      else process.env.MAO_VAULT_PATH = previousVault;
      if (previousKey === undefined) delete process.env.MAO_VAULT_KEY_PATH;
      else process.env.MAO_VAULT_KEY_PATH = previousKey;
      await rm(dbPath, { force: true });
      await rm(vaultPath, { force: true });
      await rm(keyPath, { force: true });
    }
  });

  test("commits resource availability, event and work resumption together after the vault write", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-secret-resolution-"));
    const dbPath = join(root, "factory.db");
    const vault = new VaultStore(join(root, "vault.json"), join(root, "vault.key"));
    const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false, vault });
    const reader = new SqliteStore(dbPath, dbPath);
    try {
      const system = app.store.createBusinessSystem({ name: "Secret transaction" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Fixture project" });
      const run = app.store.createBusinessRun(system.id, "test", {}, [], true)!;
      const unit = app.store.claimUnitRun(run.id, `${project.id}:operator`, "waiting")!;
      const resource = app.store.createSecretRequest({ projectId: project.id, name: "PROJECT_API_KEY", vaultRef: "vault://fixture/project" });
      app.store.linkUnitSecret(unit.id, resource.id);
      app.store.completeUnitRun(unit.id, "waiting_resources", ["material://retained"]);
      const activityEvents = reader.eventsAfter();
      expect(activityEvents.map(({ type }) => type)).toEqual(["run.started", "business-unit.activity.changed", "business-unit.activity.changed"]);
      expect(activityEvents[0].data).toMatchObject({ runId: run.id, businessSystemId: system.id, status: "running" });
      const beforeSubmit = activityEvents[2].seq;
      const submit = (value: string) => app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${resource.id}/value`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
      }));
      const notifications: Array<{ status?: string; unitStatus?: string }> = [];
      app.events.subscribe(({ type }) => {
        if (type === "secret.available") notifications.push({
          status: reader.getSecretRequest(resource.id)?.status,
          unitStatus: reader.getUnitRun(run.id, unit.id)?.status,
        });
      });
      app.store.db.exec(`
        CREATE TRIGGER reject_available_event BEFORE INSERT ON business_events WHEN NEW.type='secret.available'
        BEGIN SELECT RAISE(ABORT, 'cannot persist resource event'); END;
      `);
      await expect(submit("before-retry")).rejects.toThrow("cannot persist resource event");
      expect(vault.get(resource.vaultRef)).toBe("before-retry");
      expect(reader.getSecretRequest(resource.id)?.status).toBe("requested");
      expect(reader.getUnitRun(run.id, unit.id)).toMatchObject({ status: "waiting_resources", sessionId: "waiting" });
      expect(reader.eventsAfter(beforeSubmit)).toEqual([]);
      expect(notifications).toEqual([]);

      app.store.db.exec("DROP TRIGGER reject_available_event");
      expect((await submit("after-retry")).status).toBe(200);
      expect(reader.getUnitRun(run.id, unit.id)).toMatchObject({ status: "queued", outputs: ["material://retained"] });
      expect(reader.getUnitRun(run.id, unit.id)?.sessionId).toBeUndefined();
      expect(notifications).toEqual([{ status: "available", unitStatus: "queued" }]);
      expect(reader.eventsAfter(beforeSubmit)[0]).toMatchObject({
        type: "secret.available", data: { id: resource.id, projectId: project.id, name: resource.name, status: "available" },
      });
      expect(JSON.stringify(reader.eventsAfter())).not.toContain(resource.vaultRef);
      expect(JSON.stringify(reader.eventsAfter())).not.toContain("after-retry");
      expect((await submit("rotated-value")).status).toBe(409);
      const rotated = await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${resource.id}/rotate`, { method: "POST" }));
      expect(rotated.status).toBe(201);
      const rotatedBody = await rotated.json() as { request_id: string };
      expect((await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${rotatedBody.request_id}/value`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "rotated-value" }),
      }))).status).toBe(200);
      expect(vault.get(resource.vaultRef)).toBeUndefined();
      expect(vault.get(reader.getSecretRequest(rotatedBody.request_id)!.vaultRef)).toBe("rotated-value");
      expect(reader.eventsAfter(beforeSubmit)).toHaveLength(3);
    } finally {
      reader.close();
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("updates an available secret atomically and retains the linked Operator's claim until it stops", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-available-secret-update-"));
    const dbPath = join(root, "factory.db");
    const vault = new VaultStore(join(root, "vault.json"), join(root, "vault.key"));
    const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false, vault });
    const otherWorker = new SqliteStore(dbPath, dbPath);
    try {
      const { store } = app;
      const system = store.createBusinessSystem({ name: "Running project resources" });
      const project = store.createIntake({ business_system_id: system.id, name: "Credential project" });
      const unrelated = store.createIntake({ business_system_id: system.id, name: "Other project" });
      const run = store.createBusinessRun(system.id, "test", {}, [], true)!;
      const owner = { token: "active-worker", pid: process.pid, scope: null };
      const target = store.claimUnitRun(run.id, `${project.id}:operator`, "old-container", owner)!;
      const other = store.claimUnitRun(run.id, `${unrelated.id}:operator`, "other-container")!;
      const request = store.createSecretRequest({ projectId: project.id, name: "PROJECT_API_KEY", vaultRef: `vault://secret/${store.uuid()}` });
      vault.put(request.vaultRef, "initial-fixture-value");
      store.markSecretAvailable(request.id);
      store.linkUnitSecret(target.id, request.id);
      const update = (value: string) => app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${request.id}/value`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
      }));

      store.db.exec(`CREATE TRIGGER reject_update_event BEFORE INSERT ON business_events WHEN NEW.type='secret.updated'
        BEGIN SELECT RAISE(ABORT, 'cannot persist secret update'); END;`);
      expect((await update("uncommitted-fixture-value")).status).toBe(503);
      expect(vault.refs()).toEqual([request.vaultRef]);
      expect(vault.get(request.vaultRef)).toBe("initial-fixture-value");
      expect(store.getUnitRun(run.id, target.id)?.status).toBe("running");
      store.db.exec("DROP TRIGGER reject_update_event");

      const changes = await Promise.all([update("first-fixture-value"), update("second-fixture-value")]);
      expect(changes.map(({ status }) => status).sort()).toEqual([200, 409]);
      const saved = changes.find(({ ok }) => ok)!;
      expect(await saved.json()).toEqual({ request_id: request.id, state: "available", restarted_units: 1 });
      const ref = store.getSecretRequest(request.id)!.vaultRef;
      expect(vault.refs()).toEqual([ref]);
      expect(vault.get(ref)).toBe(changes[0].ok ? "first-fixture-value" : "second-fixture-value");
      expect(otherWorker.getUnitRun(run.id, target.id)).toMatchObject({ status: "running", sessionId: "old-container" });
      expect(otherWorker.claimUnitRun(run.id, target.unitId, "premature-replacement")).toBeUndefined();
      expect(store.completeUnitRun(target.id, "completed", [], undefined, owner.token)).toBeUndefined();
      expect(otherWorker.requeueUnitRun(target.id, "wrong-owner")).toBeUndefined();
      expect(store.requeueUnitRun(target.id, owner.token)?.status).toBe("queued");
      expect(otherWorker.claimUnitRun(run.id, target.unitId, "replacement")?.sessionId).toBe("replacement");
      expect(store.getUnitRun(run.id, other.id)).toMatchObject({ status: "running", sessionId: "other-container" });
      expect(JSON.stringify(app.events.after())).not.toContain("fixture-value");
    } finally {
      otherWorker.close();
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("marks a source tool resource ready and resumes its waiting Operator", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "Source tool resource" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Private source", repo_url: "https://git.example/private/repo" });
      const run = app.store.createBusinessRun(system.id, "test", {}, [], true)!;
      const unit = app.store.claimUnitRun(run.id, `${project.id}:operator`, "source-wait")!;
      const request = app.store.createSourceToolRequest({ unitRunId: unit.id, projectId: project.id, tool: "git", source: "https://git.example/private/repo" });
      app.store.completeUnitRun(unit.id, "waiting_resources", [], undefined);
      const bootstrapBefore = await jsonResponse(await app.fetch(new Request("http://localhost/api/web/bootstrap")));
      expect(bootstrapBefore.secrets.find((item: any) => item.id === request.id)).toMatchObject({ kind: "source-tool", source_tool: "git", configured: false });
      const ready = await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${request.id}/ready`, { method: "POST" }));
      expect(ready.status).toBe(200);
      expect(app.store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "queued" });
      expect(app.store.getUnitRun(run.id, unit.id)?.sessionId).toBeUndefined();
      expect(app.events.after().some(({ type, data }) => type === "source.tool.available" && (data as any).id === request.id)).toBe(true);
    } finally { app.stop(); }
  });

  test("preserves committed vault values when publication fails or the vault is damaged", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-vault-publication-"));
    const path = join(root, "vault.json");
    const previous = join(root, "previous.json");
    const key = join(root, "vault.key");
    const first = "vault://fixture/first";
    const second = "vault://fixture/second";
    const clock = new FakeClock();
    try {
      const vault = new VaultStore(path, key, clock);
      expect(vault.get(first)).toBeUndefined();
      expect(vault.has(first)).toBe(false);
      vault.put(first, "first-value");
      vault.put(second, "second-value");
      const committed = readFileSync(path, "utf8");
      expect(committed).not.toContain("first-value");
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      const incomplete = path + ".unrelated.part";
      writeFileSync(incomplete, "incomplete", "utf8");
      expect(new VaultStore(path, key).get(first)).toBe("first-value");
      expect(new VaultStore(path, key).get(second)).toBe("second-value");

      const failedPublication = new VaultStore(path, key, {
        now() {
          renameSync(path, previous);
          mkdirSync(path);
          return clock.now();
        },
        monotonic: () => clock.monotonic(),
        sleep: (seconds) => clock.sleep(seconds),
      });
      expect(() => failedPublication.put(first, "must-not-replace")).toThrow();
      expect(readFileSync(previous, "utf8")).toBe(committed);
      expect(readdirSync(root).sort()).toEqual(["previous.json", "vault.json", "vault.json.unrelated.part", "vault.key"]);
      expect(() => vault.has(first)).toThrow();
      rmdirSync(path);
      renameSync(previous, path);
      expect(vault.get(first)).toBe("first-value");

      for (const damaged of ["{", "[]", JSON.stringify({ [first]: { ref: first } })]) {
        writeFileSync(path, damaged, "utf8");
        expect(() => vault.get(second)).toThrow(/vault (file|record) is invalid/);
        expect(() => vault.has(second)).toThrow(/vault (file|record) is invalid/);
        expect(() => vault.put(second, "must-not-overwrite")).toThrow(/vault (file|record) is invalid/);
        expect(readFileSync(path, "utf8")).toBe(damaged);
      }
      writeFileSync(path, committed, "utf8");
      vault.put(first, "rotated");
      const restored = new VaultStore(path, key);
      expect(restored.get(first)).toBe("rotated");
      expect(restored.get(second)).toBe("second-value");
      expect(readFileSync(incomplete, "utf8")).toBe("incomplete");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("replays events through the shared SSE event name", async () => {
    const dbPath = `.factory/test-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath });
    try {
      app.events.publish("project.intake.created", { projectId: "p-1" });
      const response = await app.fetch(new Request("http://localhost/api/v1/events?cursor=0"));
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
      const chunk = await reader.read();
      const text = new TextDecoder().decode(chunk?.value);
      expect(text).toContain("event: mao.event");
      expect(text).toContain('"type":"project.intake.created"');
      await reader?.cancel();
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("replays multiple event pages and streams writes from a separate SQLite connection", async () => {
    const dbPath = `.factory/test-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath });
    const external = new SqliteStore(dbPath, dbPath);
    const abort = new AbortController();
    try {
      for (let i = 1; i <= 141; i++) external.appendEvent("business-system.graph.updated", { i });
      const response = await app.fetch(new Request("http://localhost/api/v1/events?cursor=0", {
        headers: { "Last-Event-ID": "11" }, signal: abort.signal,
      }));
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
      const ids: number[] = [];
      for (let i = 12; i <= 141; i++) {
        const { value } = await reader.read();
        ids.push(Number(decoder.decode(value).match(/^id: (\d+)/)?.[1]));
      }
      expect(ids).toEqual(Array.from({ length: 130 }, (_, index) => index + 12));
      const next = reader.read();
      await new Promise((resolve) => setTimeout(resolve, 20));
      external.appendEvent("business-system.graph.updated", { i: 142 });
      expect(decoder.decode((await next).value)).toContain("id: 142\n");
      const pending = reader.read();
      abort.abort();
      expect(await pending).toEqual({ done: true, value: undefined });
    } finally {
      abort.abort();
      external.close();
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("keeps loopback single-user access and protects token deployments", async () => {
    const previousToken = process.env.MAO_AUTH_TOKEN;
    const previousCsrf = process.env.MAO_CSRF_TOKEN;
    process.env.MAO_AUTH_TOKEN = "test-auth-token";
    process.env.MAO_CSRF_TOKEN = "test-csrf-token";
    const root = mkdtempSync(join(tmpdir(), "mao-auth-"));
    const app = createApp({ dbPath: join(root, "factory.db"), legacyPath: join(root, "factory.db"), storageRoot: root, dispatchWork: false });
    try {
      expect((await app.fetch(new Request("http://localhost/api/v1/business-systems"))).status).toBe(401);
      const headers = { authorization: "Bearer test-auth-token", "content-type": "application/json" };
      expect((await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers, body: JSON.stringify({ name: "blocked" }) }))).status).toBe(401);
      expect((await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers: { ...headers, "x-mao-csrf": "test-csrf-token" }, body: JSON.stringify({ name: "allowed" }) }))).status).toBe(201);
    } finally {
      app.stop();
      await rm(root, { recursive: true, force: true });
      if (previousToken === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = previousToken;
      if (previousCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previousCsrf;
    }
  });
});
