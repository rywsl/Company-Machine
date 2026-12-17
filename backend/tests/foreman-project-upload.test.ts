import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { readAuthoredProjectSourceArchive } from "../src/authored-project-source";
import { createApp } from "../src/server";

function upload(token: string, files: Array<[string, string]>) {
  const form = new FormData();
  form.set("claim_token", token);
  for (const [path, text] of files) {
    form.append("files", new Blob([text]), path.split("/").at(-1)!);
    form.append("paths", path);
  }
  return form;
}

test("sync and async local project cards archive only uploaded sources and resume the same inbox once", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-project-card-"));
    const resumed: string[] = [];
    const app = mode === "sync"
      ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, dispatchers: { retryForeman: id => { resumed.push(id); } } });
    const savedScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const savedCsrf = process.env.MAO_CSRF_TOKEN;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "原生产单元" });
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "foreman", business_systems: [system.id] },
        viewer: { role: "viewer", business_systems: [system.id] },
        other: { role: "foreman", business_systems: ["another-system"] },
        admin: { role: "admin" },
      });
      process.env.MAO_CSRF_TOKEN = "upload-test";
      const ask = async (businessSystemId?: string) => {
        const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "请参考我的本地项目拟订计划",
          metadata: { foreman_mode: "plan", business_system_id: businessSystemId } });
        await store.claimForemanMessage(envelope.id, "turn");
        await store.pauseForForemanQuestion(envelope.id, "turn", { summary: "请提供本地项目", input: "project_upload", options: [] }, businessSystemId);
        const card = (await store.listHumanActionCards()).find(item => item.sourceRef === envelope.id)!;
        expect(card.payload.input).toBe("project_upload");
        const send = (action: string, body: FormData | string, actor = "owner") => app.fetch(new Request(
          `http://localhost/api/${mode === "sync" ? "v1" : "async"}/human-actions/${card.id}/${action}`, {
            method: "POST", headers: { authorization: "Bearer " + actor, "x-mao-csrf": "upload-test",
              ...(typeof body === "string" && { "content-type": "application/json" }) }, body,
          }));
        return { send, card, inbox: envelope.id };
      };
      const { send, card, inbox } = await ask(system.id);
      const global = await ask();
      expect((await global.send("claim", "{}")).status).toBe(403);
      expect((await send("claim", "{}", "other")).status).toBe(403);
      expect((await send("claim", "{}", "viewer")).status).toBe(403);
      const claim = await send("claim", "{}");
      expect(claim.status).toBe(200);
      const { claimToken } = await claim.json() as { claimToken: string };
      const files: Array<[string, string]> = [
        ["src/示例.ts", "same-content"], ["test/示例.ts", "same-content"], [".env.example", "template"],
        [".git/config", "private"], [".env", "private"], ["sub/.env.local", "private"],
        [".npmrc", "private"], ["node_modules/lib/index.js", "private"],
      ];
      const submit = () => send("answer", upload(claimToken, files));
      expect((await send("answer", upload("wrong-token", files))).status).toBe(409);
      expect((await send("answer", upload(claimToken, files), "other")).status).toBe(403);
      expect((await send("answer", JSON.stringify({ claim_token: claimToken,
        answer: { action: "upload", digest: "sha256:" + "0".repeat(64), fileCount: 1, value: "fake" } }))).status).toBe(400);
      const forged = upload(claimToken, files);
      forged.set("file_ref", "cas://sha256:" + "0".repeat(64));
      expect((await send("answer", forged)).status).toBe(400);
      const missing = upload(claimToken, files);
      missing.delete("paths");
      expect((await send("answer", missing)).status).toBe(400);
      for (const names of [[], [".env"], ["../x"], ["C:/x"], ["x", "x"], ["X.ts", "x.ts"], ["a", "a/b"]]) {
        expect((await send("answer", upload(claimToken, names.map(name => [name, "private"])))).status).toBe(400);
      }
      expect((await store.getForemanMessage(inbox))?.status).toBe("paused");
      const answers = await Promise.all([submit(), submit()]);
      expect(answers.map(answer => answer.status)).toEqual([200, 200]);
      const { answer } = await answers[0].json() as { answer: { digest: string } };
      expect(answer.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(answer).toEqual({ action: "upload", digest: answer.digest,
        fileCount: 3, value: "已上传本地项目（3 个文件）" });
      const archive = await readAuthoredProjectSourceArchive(await app.storage.blob.get(answer.digest));
      expect([...archive.keys()].sort()).toEqual([".env.example", "src/示例.ts", "test/示例.ts"]);
      expect(new TextDecoder().decode(archive.get("src/示例.ts"))).toBe("same-content");
      expect((await submit()).status).toBe(200);
      files[0][1] = "different";
      expect((await submit()).status).toBe(409);
      expect((await store.getForemanMessage(inbox))?.status).toBe("queued");
      expect((await store.getForemanMessage(global.inbox))?.status).toBe("paused");
      expect((await store.listTalkMessages()).filter(item => item.metadata.foreman_question_id === card.id))
        .toMatchObject([{ body: "已上传本地项目（3 个文件）", metadata: { inbox_id: inbox, foreman_mode: "plan" } }]);
      expect(await store.db.query("SELECT id FROM human_action_answers WHERE card_id=?").all(card.id)).toHaveLength(1);
      expect(await store.listProjects()).toHaveLength(0);
      expect(await store.listBusinessSystems()).toHaveLength(1);
      expect(await store.listBusinessUnits(system.id)).toHaveLength(0);
      if (mode === "async") expect(resumed).toEqual([inbox]);
      const globalClaim = await global.send("claim", "{}", "admin");
      const { claimToken: globalToken } = await globalClaim.json() as { claimToken: string };
      await store.db.query("UPDATE human_action_cards SET claim_expires_at=? WHERE id=?")
        .run("2000-01-01T00:00:00.000Z", global.card.id);
      expect((await global.send("answer", upload(globalToken, files), "admin")).status).toBe(409);
    } finally {
      if (savedScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = savedScopes;
      if (savedCsrf === undefined) delete process.env.MAO_CSRF_TOKEN;
      else process.env.MAO_CSRF_TOKEN = savedCsrf;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  }
});
