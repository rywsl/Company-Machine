import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { constitutionActiveKey, constitutionDraftKey, constitutionLegacyKey } from "../src/constitution-governance";

for (const backend of ["sync", "async"] as const) {
  test(`${backend} constitution compiles drafts and applies a current proposal only after administrator signoff`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-constitution-governance-"));
    const path = join(root, "state.db");
    const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const oldCsrf = process.env.MAO_CSRF_TOKEN;
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ "admin-first": { role: "admin" }, "admin-second": { role: "admin" }, "agent-fixture": { role: "foreman" } });
    process.env.MAO_CSRF_TOKEN = "csrf-fixture";
    const app = backend === "sync" ? createApp({ dbPath: path, legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + path }, ensureRuntime: async () => {} });
    const call = (pathname: string, method = "GET", data?: unknown, credential = "admin-first") => app.fetch(new Request("http://localhost" + pathname, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${credential}`, "x-mao-csrf": "csrf-fixture" },
      body: data === undefined ? undefined : JSON.stringify(data),
    }));
    const base = "/api/v1/constitution";
    const card = (id: string, action: string) => `/api/v1/human-actions/${id}/${action}`;
    const view = async () => (await call(base)).json();
    const approve = (id: string, token: string, credential?: string) => call(card(id, "answer"), "POST", { claim_token: token, by: "caller-supplied", answer: { action: "approve" } }, credential);
    try {
      const store = await app.store;
      const original = await view();
      const compiled = `${original.source}\nlimit("test_candidate_usd", 25).\n`;
      const draft = await (await call(base + "/drafts", "PUT", { natural_text: "Draft candidate", compiled_mrl: compiled })).json();
      expect(draft.draft.status).toBe("valid");
      expect(await view()).toMatchObject({ digest: original.digest, draft: { compiledMrl: compiled } });
      expect((await call(base + "/drafts", "PUT", { natural_text: "Agent draft", compiled_mrl: compiled }, "agent-fixture")).status).toBe(403);

      const prior = { source: compiled, digest: draft.draft.compiledDigest, draft: draft.draft };
      await store.setPlatformRecord(constitutionActiveKey, prior);
      expect(await view()).toMatchObject({ digest: original.digest, legacyReviewRequired: true });
      expect((await call(base, "PUT", { source: compiled }, "agent-fixture")).status).toBe(403);
      const submitted = await call(base, "PUT", { source: compiled });
      expect(submitted.status).toBe(201);
      const proposal = await submitted.json();
      const alternative = await (await call(base + "/proposals", "POST", { source: `${original.source}\nlimit("test_alternative_usd", 30).\n` })).json();
      expect(await view()).toMatchObject({ digest: original.digest });
      expect((await call(card(proposal.id, "claim"), "POST", {}, "agent-fixture")).status).toBe(403);
      const [claimed, other] = await Promise.all([proposal.id, alternative.id].map(async id => (await call(card(id, "claim"), "POST", { by: "caller-supplied" })).json()));
      expect(claimed.claimedBy).toMatch(/^admin-/);
      expect((await approve(proposal.id, claimed.claimToken, "agent-fixture")).status).toBe(403);
      expect((await approve(proposal.id, claimed.claimToken, "admin-second")).status).toBe(409);
      expect((await approve(proposal.id, "incorrect-token")).status).toBe(409);
      expect(await view()).toMatchObject({ digest: original.digest });
      expect((await approve(proposal.id, claimed.claimToken)).status).toBe(200);
      expect((await approve(proposal.id, claimed.claimToken)).status).toBe(200);
      expect((await approve(alternative.id, other.claimToken)).status).toBe(409);
      expect(await view()).toMatchObject({ source: compiled, digest: proposal.validation.digest });
      expect((await store.getPlatformRecord(constitutionLegacyKey))?.value.value).toEqual(prior);
      expect((await store.getPlatformRecord(constitutionDraftKey))?.value.draft).toEqual(draft.draft);
      expect((await store.recentEvents(50)).filter(event => event.type === "constitution.updated")).toHaveLength(1);
    } finally {
      await app.shutdown();
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      if (oldCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = oldCsrf;
      rmSync(root, { recursive: true, force: true });
    }
  });
}
