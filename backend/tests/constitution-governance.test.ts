import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { constitutionActiveKey, constitutionDraftKey, constitutionLegacyKey } from "../src/constitution-governance";
import { adoptConstitution, initializeConstitutionAuthority, readConstitutionAuthority } from "../src/constitution-authority";
import { restoreBackup } from "../src/backup";
import type { OfficialSpawn } from "../src/harness";

function checkConstitution(backend: "sync" | "async") {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-constitution-governance-"));
    const path = join(root, "state.db");
    const storageRoot = join(root, "factory");
    const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const oldCsrf = process.env.MAO_CSRF_TOKEN;
    const oldAuthority = process.env.MAO_CONSTITUTION_AUTHORITY_DIR;
    const authority = join(root, "authority");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    initializeConstitutionAuthority(authority, publicKey);
    process.env.MAO_CONSTITUTION_AUTHORITY_DIR = authority;
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ "admin-first": { role: "admin" }, "admin-second": { role: "admin" }, "agent-fixture": { role: "foreman" } });
    process.env.MAO_CSRF_TOKEN = "csrf-fixture";
    let naturalText = "Lower the candidate budget.";
    const change = "把单个工位的预算改成 20 美元，其他规则保持不变。";
    let source = "";
    let prompt = "";
    const mailboxReplies: unknown[] = [];
    const spawn: OfficialSpawn = async (argv, options) => {
      prompt = argv.join(" ");
      const mailbox = options.foremanMailbox!;
      const send = async (index: string, op: string, args: Record<string, string>) => {
        const id = "r-" + index.padStart(32, "0");
        const request = join(mailbox, "requests", id + ".json");
        const response = join(mailbox, "responses", id + ".json");
        await Bun.write(request + ".part", JSON.stringify({ id, op, args }));
        renameSync(request + ".part", request);
        for (let i = 0; i < 200 && !existsSync(response); i++) await new Promise(resolve => setTimeout(resolve, 10));
        return Bun.file(response).json();
      };
      if (prompt.includes(change)) {
        mailboxReplies.push(await send("0", "platform.constitution.draft.save", { naturalText: change, compiledMrl: source }));
      }
      mailboxReplies.push(await send("1", "platform.constitution.draft.save", { naturalText, compiledMrl: source }));
      mailboxReplies.push(await send("2", "platform.constitution.propose", { mrlSource: source }));
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"result","result":"Draft submitted"}\n'));
        controller.close();
      } }), kill() {} };
    };
    const syncApp = backend === "sync" ? createApp({
      dbPath: path, legacyPath: ":memory:", storageRoot, dispatchWork: false, foreman: { spawn },
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    }) : undefined;
    const app = syncApp
      ?? createAsyncApp({ root: storageRoot, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + path }, ensureRuntime: async () => {}, spawn });
    const call = (pathname: string, method = "GET", data?: unknown, credential = "admin-first") => app.fetch(new Request("http://localhost" + pathname, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${credential}`, "x-mao-csrf": "csrf-fixture" },
      body: data === undefined ? undefined : JSON.stringify(data),
    }));
    const base = "/api/v1/constitution";
    const card = (id: string, action: string) => `/api/v1/human-actions/${id}/${action}`;
    const view = async () => (await call(base)).json();
    const dashboard = async () => (await call("/api/web/bootstrap")).json();
    const approve = (id: string, token: string, credential?: string) => call(card(id, "answer"), "POST", { claim_token: token, by: "caller-supplied", answer: { action: "approve" } }, credential);
    const sign = (proposal: { id: string; card: { payload: { base_version: number; base_digest: string; source: string; digest: string } } }) => {
      const payload = proposal.card.payload;
      return adoptConstitution(authority, privateKey, proposal.id, payload.base_version, payload.base_digest, payload.source, payload.digest);
    };
    try {
      const store = await app.store;
      const original = await view();
      expect(original).toMatchObject({ version: 0, limits: [] });
      expect(original.naturalText).toContain("只有采集工位");
      expect(original.naturalText).toContain("应拒绝的样例");
      expect(original.naturalText).not.toMatch(/预算|MRL|未配置|unconfigured/);
      delete process.env.MAO_CONSTITUTION_AUTHORITY_DIR;
      expect(await view()).toMatchObject({ sourceKind: "builtin_reference", digest: original.digest, limits: [] });
      expect((await dashboard()).constitution).toMatchObject({ available: true, status: "active", naturalText: original.naturalText,
        version: original.digest.slice(0, 19), recent_change: null });
      process.env.MAO_CONSTITUTION_AUTHORITY_DIR = authority;
      const compiled = `${original.source}
limit("station_budget_usd", 25.0).
diag("E-INVARIANT", S + "/limits", "Station budget exceeds the factory limit") :-
    station_budget(S, B), limit("station_budget_usd", M), B > M.
`;
      source = compiled;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", baseUrl: "", mode: "session", image: "local/reviewer@sha256:" + "a".repeat(64) });
      const submit = async (request?: string) => {
        const message = request ?? naturalText;
        const result = await call(base + "/drafts", "PUT", request ? { change_request: request } : { natural_text: naturalText });
        expect(result.status).toBe(200);
        const sent = await result.json();
        const inboxId = String((await store.getPlatformRecord(constitutionDraftKey))?.value.inboxId);
        expect(sent.message).toMatchObject({ body: message, role: "user", metadata: { inbox_id: inboxId, constitution_draft: true } });
        if (request) {
          expect(sent.message.metadata.constitution_change).toBe(true);
          expect(sent.draft.naturalText).toContain("25 美元");
        }
        expect(sent.foremanTurn).toMatchObject({ id: inboxId, messageId: sent.message.id });
        if (syncApp) await syncApp.foreman.dispatch(inboxId);
        else for (let i = 0; i < 200 && (await store.getForemanMessage(inboxId))?.status !== "done"; i++) await new Promise(resolve => setTimeout(resolve, 10));
        expect(prompt).toContain(message);
        if (request) expect(prompt).toContain(sent.draft.naturalText);
        expect(prompt).toContain("platform.constitution.draft.save");
        expect(prompt).toContain("platform.constitution.propose");
        expect(prompt).toContain("module constitution.invariants.");
        const snapshot = await dashboard();
        expect(snapshot.talk.filter((item: { body: string }) => item.body === message)).toHaveLength(1);
        expect(snapshot.constitution).not.toHaveProperty("draft");
        return inboxId;
      };
      await submit();
      expect((await dashboard()).constitution.naturalText).toBe(original.naturalText);
      expect(mailboxReplies).toMatchObject([{ ok: true }, { ok: true, result: { status: "open" } }]);
      expect(await view()).toMatchObject({ digest: original.digest, draft: { compiledMrl: compiled } });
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
      expect(proposal.card).toMatchObject({ summary: "宪法 MRL 修订草案", payload: { summary_template: "proposal" } });
      const alternative = await (await call(base + "/proposals", "POST", { source: `${original.source}\nlimit("test_alternative_usd", 30).\n`, summary: "宪法 MRL 修订草案" })).json();
      expect(alternative.card.summary).toBe("宪法 MRL 修订草案");
      expect(alternative.card.payload.summary_template).toBeUndefined();
      expect(await view()).toMatchObject({ digest: original.digest });
      expect((await call(card(proposal.id, "claim"), "POST", {}, "agent-fixture")).status).toBe(403);
      const [claimed, other] = await Promise.all([proposal.id, alternative.id].map(async id => (await call(card(id, "claim"), "POST", { by: "caller-supplied" })).json()));
      expect(claimed.claimedBy).toMatch(/^admin-/);
      expect((await approve(proposal.id, claimed.claimToken, "agent-fixture")).status).toBe(403);
      expect((await approve(proposal.id, claimed.claimToken, "admin-second")).status).toBe(409);
      expect((await approve(proposal.id, "incorrect-token")).status).toBe(409);
      expect(await view()).toMatchObject({ digest: original.digest });
      expect(await (await approve(proposal.id, claimed.claimToken)).json()).toMatchObject({ code: "CONSTITUTION_HOST_SIGNATURE_REQUIRED" });
      expect(() => readConstitutionAuthority(authority, 1)).toThrow("宿主宪法账本无法校验");
      expect(sign(proposal)).toMatchObject({ version: 1, digest: proposal.validation.digest });
      expect(readConstitutionAuthority(authority, 1).digest).toBe(proposal.validation.digest);
      expect(() => sign(alternative)).toThrow("宪法签批所依据的版本已变化");
      await expect(restoreBackup(join(root, "snapshot"), authority)).rejects.toMatchObject({ code: "CONSTITUTION_AUTHORITY_PATH_OVERLAP" });
      expect((await approve(proposal.id, claimed.claimToken)).status).toBe(200);
      expect((await approve(proposal.id, claimed.claimToken)).status).toBe(200);
      expect((await approve(alternative.id, other.claimToken)).status).toBe(409);
      expect(await view()).toMatchObject({
        source: compiled, digest: proposal.validation.digest, limits: [{ name: "station_budget_usd", value: 25 }],
      });
      expect((await store.getPlatformRecord(constitutionLegacyKey))?.value.value).toEqual(prior);
      await store.setPlatformRecord(constitutionActiveKey, { ...prior, source: original.source });
      expect(await view()).toMatchObject({ digest: proposal.validation.digest, version: 1 });
      expect((await store.getPlatformRecord(constitutionDraftKey))?.value.draft).toEqual(draft.draft);
      expect((await store.recentEvents(50)).filter(event => event.type === "constitution.updated")).toHaveLength(1);
      expect((await dashboard()).constitution.naturalText).toContain("25 美元");
      expect((await call(base + "/drafts", "PUT", { change_request: change }, "agent-fixture")).status).toBe(403);
      for (const invalid of [{ change_request: " " }, { change_request: "x".repeat(2001) }, { change_request: change, compiled_mrl: source }]) {
        const response = await call(base + "/drafts", "PUT", invalid);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: "CONSTITUTION_CHANGE_INVALID" });
      }
      naturalText = original.naturalText + "\n每个工位的预算不得超过 20 美元。";
      source = compiled.replace("25.0", "20.0");
      const inboxId = await submit(change);
      expect(mailboxReplies.slice(2)).toMatchObject([{ ok: false }, { ok: true }, { ok: true }]);
      const candidate = (await store.listHumanActionCards()).find(item => item.kind === "constitution_proposal" && item.sourceRef === inboxId)!;
      expect(candidate).toMatchObject({ summary: "厂长提交宪法 MRL 修订草案", payload: { summary_template: "foreman" } });
      expect(candidate.payload.source).toBe(source);
      expect(candidate.payload.natural_text).toBe(naturalText);
      expect((await dashboard()).constitution.naturalText).toContain("25 美元");
      const later = await call(base + "/drafts", "PUT", { natural_text: "Another draft", compiled_mrl: source });
      expect(later.status).toBe(200);
      adoptConstitution(authority, privateKey, candidate.id, 1, proposal.validation.digest, source, String(candidate.payload.digest));
      expect(await view()).toMatchObject({ version: 2, naturalText, draft: { naturalText: "Another draft" } });
      expect((await dashboard()).constitution).toMatchObject({ naturalText, recent_change: { kind: "constitution.updated" } });
    } finally {
      await app.shutdown();
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      if (oldCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = oldCsrf;
      if (oldAuthority === undefined) delete process.env.MAO_CONSTITUTION_AUTHORITY_DIR; else process.env.MAO_CONSTITUTION_AUTHORITY_DIR = oldAuthority;
      rmSync(root, { recursive: true, force: true });
    }
  };
}

test("sync constitution compiles drafts and applies a current proposal only after administrator signoff", { timeout: 20_000 }, checkConstitution("sync"));
test("async constitution compiles drafts and applies a current proposal only after administrator signoff", { timeout: 20_000 }, checkConstitution("async"));

test("budget declarations use one compiled meaning for proposals, admission and frozen recovery", async () => {
  const { validateConstitutionMrl, builtinConstitutionSource } = await import("../src/mrl-governance-api");
  const { readRegistryTree, loadRegistryTree, freezeRegistrySnapshot, restoreRegistrySnapshot } = await import("../src/legacy/snapshot");
  const base = builtinConstitutionSource();
  const declaration = 'limit("station_budget_usd", 4.0).';
  const source = base + '\nlimit("custom", 5.0). ' + declaration + '\n// limit("line_budget_usd", 2.0).\n' + declaration;
  const check = validateConstitutionMrl(source);
  expect(check.ok).toBe(true);
  expect(check.limits).toEqual([{ name: "custom", value: 5 }, { name: "station_budget_usd", value: 4 }]);
  for (const rule of [
    'limit("station_budget_usd", 5.0).',
    'limit("station_budget_usd", 0.0) :- station(_, _).',
    'limit("line_budget_usd", -1.0).',
    'limit("line_budget_usd", 2.0 + 1.0).',
  ]) {
    expect(validateConstitutionMrl(source + "\n" + rule)).toMatchObject({ ok: false, limits: [], diagnostics: [{ code: "E-CONSTITUTION" }] });
  }
  const tree = await readRegistryTree("tests/fixtures/registry-m1");
  const original = tree.sources["stations/writer.yaml"];
  const at = (value: number) => loadRegistryTree({ ...tree, sources: { ...tree.sources,
    "constitution/invariants.mrl": source, "stations/writer.yaml": original.replace("budget_usd: 1.0", "budget_usd: " + value + ".0") } });
  const allowed = at(4);
  expect(allowed.spec("Station:writer@1").limits.budget_usd).toBe(4);
  expect(() => at(5)).toThrow("不能作为运行快照");
  // Simulate a pre-upgrade capture that was accepted with a declaration but no effective guard.
  const writer = allowed.result.registry.docs.find(doc => doc.file === "stations/writer.yaml")!;
  (writer.data as { spec: { limits: { budget_usd: number } } }).spec.limits.budget_usd = 5;
  const old = freezeRegistrySnapshot(allowed, tree.digest);
  expect(() => restoreRegistrySnapshot(tree.epoch, old)).toThrow("冻结快照超过其宪法预算上限");
});
