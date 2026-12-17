/// <reference path="../../frontend/src/vite-env.d.ts" />
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendTalk } from "../../frontend/src/api";
import { createAsyncApp } from "../src/async-server";
import { attachmentDigests, attachmentKey } from "../src/foreman-attachments";
import { ForemanSources } from "../src/foreman-sources";
import { createApp } from "../src/server";

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman talk mounts only authorized multipart files in the target inbox and cleans up`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-talk-files-"));
    const app = mode === "sync"
      ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, dispatchers: {
          appendForeman: (id, text, metadata, db, digest) => db.appendForemanConversation(id, text, metadata, "user", digest),
        } });
    const savedFetch = globalThis.fetch;
    const { MAO_AUTH_SCOPES_JSON: savedScopes, MAO_CSRF_TOKEN: savedCsrf } = process.env;
    const sources = new ForemanSources();
    try {
      const store = await app.store;
      const { id: systemId } = await store.createBusinessSystem({ name: "附件示例" });
      const scope = { business_system_id: systemId };
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "foreman", business_systems: [systemId] },
        other: { role: "foreman", business_systems: ["other"] },
        viewer: { role: "viewer", business_systems: [systemId] },
      });
      process.env.MAO_CSRF_TOKEN = "talk-test";
      const post = (body: FormData | string, actor = "owner") => app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", body, headers: { authorization: "Bearer " + actor, "x-mao-csrf": "talk-test",
          ...(typeof body === "string" && { "content-type": "application/json" }) },
      }));
      globalThis.fetch = (async (url, init) => {
        expect(url).toBe("/api/web/talk");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).has("content-type")).toBe(false);
        expect(init?.body).toBeInstanceOf(FormData);
        return post(init!.body as FormData);
      }) as typeof fetch;
      const marker = "talk-file-private-bytes";
      const bytes = Buffer.concat([Buffer.from([0, 255]), Buffer.from(marker)]);
      const first = await sendTalk("看图", scope, [], undefined, [new File([bytes], "示例.png"), new File(["a"], "a.md")]);
      const inboxId = first.foremanTurn.id;
      const second = await sendTalk("", scope, [], inboxId, [new File(["more"], "b.txt")]);
      globalThis.fetch = savedFetch;
      expect(first.message).toMatchObject({ body: "看图\n\n附件：示例.png、a.md", metadata: scope });
      expect(second.foremanTurn.id).toBe(inboxId);
      expect(second.message).toMatchObject({ body: "附件：b.txt", metadata: { append_to_inbox_id: inboxId } });
      const digests = attachmentDigests((await store.getPlatformRecord(attachmentKey(inboxId)))?.value);
      expect(digests).toHaveLength(2);
      const history = JSON.stringify([first, second, await store.listTalkMessages(), await store.eventsAfter()]);
      for (const value of [marker, bytes.toString("base64"), ...digests]) expect(history).not.toContain(value);

      const form = (files: (File | string)[], extra = {}) => {
        const body = new FormData();
        body.set("message", JSON.stringify({ text: "问", ...scope, ...extra }));
        for (const file of files) body.append("files", file);
        return body;
      };
      const file = new File(["example"], "ok.txt");
      for (const files of [[], ["fake"], [new File([], "empty")], [file, new File(["private"], ".env")], [file, file]]) {
        expect((await post(form(files))).status).toBe(400);
      }
      expect((await post(form([file], { digest: digests[0] }))).status).toBe(400);
      expect((await post(form([file]), "viewer")).status).toBe(403);
      expect((await post(form([file]), "other")).status).toBe(403);
      expect((await post(form([file], { append_to_inbox_id: inboxId }), "other")).status).toBe(403);
      expect(await store.listTalkMessages()).toHaveLength(2);
      const forged = await post(JSON.stringify({ ...scope, text: "fake", digest: digests[0], attachment_digests: digests }));
      expect(forged.ok).toBe(true);
      const { foremanTurn } = await forged.json() as { foremanTurn: { id: string } };
      const prepare = (id: string, system = systemId) => sources.prepareUploads(store.db, app.storage.blob,
        { inboxId: id, systemId: system }, true, "zh-CN");
      expect(await prepare(foremanTurn.id)).toBe("");
      await expect(prepare(inboxId, "other")).rejects.toThrow("out-of-scope");
      const prompt = await prepare(inboxId);
      expect(prompt).toContain("/mao/sources/1");
      expect(prompt).toContain("/mao/sources/2");
      const dirs = sources.mounts!.map(mount => mount.source);
      expect(dirs).toHaveLength(2);
      expect(prompt).not.toContain(dirs[0]);
      expect(readFileSync(join(dirs[0], "示例.png"))).toEqual(bytes);
      expect(readFileSync(join(dirs[0], "a.md"), "utf8")).toBe("a");
      expect(readFileSync(join(dirs[1], "b.txt"), "utf8")).toBe("more");
      sources.close();
      for (const dir of dirs) expect(existsSync(dir)).toBe(false);
    } finally {
      sources.close();
      globalThis.fetch = savedFetch;
      if (savedScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = savedScopes;
      if (savedCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = savedCsrf;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
}
