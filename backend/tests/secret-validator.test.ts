import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { VaultStore } from "../src/vault";
import { createAsyncApp } from "../src/async-server";
import { runProjectSecretValidator } from "../src/secret-validator";
import { validateHumanActionAnswer } from "../src/human-action-cards";
import { importAsyncBusinessSystem } from "../src/async-portability";
import { requiredPackageCredential } from "../src/package-credentials";

test("failed Foreman retry cards require a live claim and commit one requeue, answer and receipt together on both routes",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-retry-authority-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try {
      const store=await app.store;
      const {envelope}=await store.enqueueForemanTalk({body:"private-contents",role:"user",metadata:{}});
      const fail=async(token:string)=>{
        expect(await store.claimForemanMessage(envelope.id,token)).toBeDefined();
        if("dbPath" in store)store.failForemanMessage(envelope.id,{sessionId:"s",harness:"fixture",reason:"failure"},token);
        else await store.failForemanMessage(envelope.id,"failure",token);
        const card=(await store.listHumanActionCards()).find(c=>c.sourceRef===envelope.id&&c.status==="open")!;
        return (await store.claimHumanActionCard(card.id,"human"))!;
      };
      const first=await fail("first");
      const post=(card:typeof first,token=card.claimToken,action="retry")=>app.fetch(new Request(
        "http://localhost/api/v1/human-actions/"+card.id+"/answer",{method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({claim_token:token,answer:{action}})}));
      expect((await post(first,"wrong")).status).toBe(409);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("failed");
      await store.retryForemanMessage(envelope.id,"other");
      const fresh=await fail("second");
      expect((await post(first)).status).toBe(409);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("failed");
      await store.db.query("UPDATE human_action_cards SET claim_expires_at=? WHERE id=?").run("2001-01-01T00:00:00.000Z",fresh.id);
      expect((await post(fresh)).status).toBe(409);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("failed");
      await store.db.query("UPDATE human_action_cards SET claim_expires_at=? WHERE id=?").run("2099-01-01T00:00:00.000Z",fresh.id);
      await store.db.exec("CREATE TRIGGER stop_card BEFORE INSERT ON human_action_answers BEGIN SELECT RAISE(ABORT,'cannot persist card answer'); END");
      const failure=await Promise.resolve(post(fresh)).catch(()=>undefined);
      expect(failure?.ok??false).toBe(false);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("failed");
      await store.db.exec("DROP TRIGGER stop_card");
      const outcomes=await Promise.all([post(fresh),post(fresh)]);
      expect(outcomes.map(r=>r.status)).toEqual([200,200]);
      expect((await post(fresh,fresh.claimToken,"acknowledge")).status).toBe(409);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("queued");
      expect(await store.db.query("SELECT id FROM human_action_answers WHERE card_id=?").all(fresh.id)).toHaveLength(1);
      const receipts=await store.db.query("SELECT * FROM management_intents WHERE operation='foreman.retry'").all();
      expect(receipts).toHaveLength(1);
      expect(JSON.stringify(receipts)).not.toContain(fresh.claimToken!);
      expect(JSON.stringify(receipts)).not.toContain("private-contents");
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("project credential submissions serialize card and direct writes and reject stale claims on both routes",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-secret-authority-"));
    const file=join(root,"vault.json"),key=join(root,"vault.key");
    const app=mode==="sync"
      ?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false,vault:new VaultStore(file,key)})
      :createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:",FACTORY_ROOT:root,
        MAO_VAULT_PATH:file,MAO_VAULT_KEY_PATH:key},dispatchers:{}});
    try {
      const store=await app.store;
      const project="dbPath" in store?store.createIntake({name:"Example"}):await store.createProject({name:"Example"});
      const post=(path:string,body:unknown)=>app.fetch(new Request("http://localhost/api/v1/"+path,{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
      }));
      const prepare=async(name:string)=>{
        const record=await store.createSecretRequest({projectId:project.id,name,vaultRef:"vault://secret/"+store.uuid()});
        const card=(await store.listHumanActionCards()).find(item=>item.sourceRef===record.id)!;
        const token=(await store.claimHumanActionCard(card.id,"user"))!.claimToken!;
        return {record,card,token,
          answer:(value:string,claim=token)=>post("human-actions/"+card.id+"/answer",{claim_token:claim,answer:{value}}),
          direct:(value:string)=>post("secrets/requests/"+record.id+"/value",{value})};
      };
      const vault=app.storage.secret;
      const put=vault.put.bind(vault);
      const writes:string[]=[];
      vault.put=async(ref,value)=>{writes.push(ref);await put(ref,value);};
      const first=await prepare("SYNTHETIC_ONE");
      const active="synthetic-private-A";
      expect((await first.answer(active,"wrong")).status).toBe(409);
      await store.db.query("UPDATE human_action_cards SET claim_expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z",first.card.id);
      expect((await first.answer(active)).status).toBe(409);
      expect(writes).toHaveLength(0);
      await store.db.query("UPDATE human_action_cards SET claim_expires_at=? WHERE id=?").run("2099-01-01T00:00:00.000Z",first.card.id);
      await store.db.exec("CREATE TRIGGER reject_answer BEFORE INSERT ON human_action_answers BEGIN SELECT RAISE(ABORT,'cannot answer'); END");
      const failure=await Promise.resolve(first.answer("uncommitted")).catch(()=>undefined);
      expect(failure?.ok??false).toBe(false);
      expect((await store.getSecretRequest(first.record.id))?.status).toBe("requested");
      expect(await store.db.query("SELECT id FROM validator_runs").all()).toHaveLength(0);
      expect(await store.db.query("SELECT id FROM business_events WHERE type='secret.available'").all()).toHaveLength(0);
      expect(await store.db.query("SELECT * FROM management_intents WHERE operation='secret.answer'").all()).toHaveLength(0);
      await store.db.exec("DROP TRIGGER reject_answer");
      writes.length=0;
      const saved=await Promise.all([first.answer(active),first.answer(active)]);
      expect(saved.map(res=>res.status)).toEqual([200,200]);
      expect((await first.answer(active)).status).toBe(200);
      expect((await first.answer("different")).status).toBe(409);
      expect((await first.direct("different")).status).toBe(409);
      expect(writes).toEqual([first.record.vaultRef]);
      expect(await vault.get(first.record.vaultRef)).toBe(active);
      expect(await store.db.query("SELECT id FROM validator_runs WHERE status='passed'").all()).toHaveLength(1);
      expect(await store.db.query("SELECT id FROM business_events WHERE type='secret.available'").all()).toHaveLength(1);
      expect(await store.db.query("SELECT id FROM human_action_answers").all()).toHaveLength(1);
      const commands=await store.db.query("SELECT * FROM management_intents WHERE operation='secret.answer'").all();
      expect(commands).toHaveLength(1);
      expect(JSON.stringify(commands)).not.toContain(first.token);
      expect(JSON.stringify([commands,await store.db.query("SELECT * FROM management_commands").all(),
        await store.db.query("SELECT * FROM human_action_answers").all(),await store.db.query("SELECT * FROM business_events").all()])).not.toContain(active);

      const second=await prepare("SYNTHETIC_TWO");
      const outcomes=await Promise.all([second.answer("from-card"),second.direct("from-direct")]);
      expect(outcomes.map(res=>res.status).sort()).toEqual([200,409]);
      expect(writes.filter(ref=>ref===second.record.vaultRef)).toHaveLength(1);
      expect(await vault.get(second.record.vaultRef)).toBe(outcomes[0].ok?"from-card":"from-direct");
      const third=await prepare("SYNTHETIC_THREE");
      expect((await third.direct("submitted")).status).toBe(200);
      expect((await third.answer("superseded")).status).toBe(409);
      expect((await third.answer("submitted")).status).toBe(200);
      expect((await third.answer("submitted")).status).toBe(200);
      expect((await third.answer("superseded")).status).toBe(409);
      expect(writes.filter(ref=>ref===third.record.vaultRef)).toHaveLength(1);
      const fourth=await prepare("SYNTHETIC_FOUR");
      vault.put=async()=>{throw new Error("private-vault-diagnostic");};
      const unavailable=await fourth.answer("private-vault-diagnostic");
      expect(unavailable.status).toBe(503);
      expect(await unavailable.text()).not.toContain("private-vault-diagnostic");
      expect((await store.getSecretRequest(fourth.record.id))?.status).toBe("requested");
      vault.put=put;
      const read=vault.get.bind(vault);
      vault.get=async()=>"readback-mismatch";
      const mismatch=await fourth.answer("other-value");
      expect(mismatch.status).toBe(422);
      expect(await mismatch.json()).toMatchObject({reason:"SECRET_READBACK_MISMATCH"});
      expect((await store.getSecretRequest(fourth.record.id))?.status).toBe("requested");
      vault.get=read;
      await store.cancelHumanActionCard(fourth.card.id,"user");
      expect((await fourth.answer("cancelled")).status).toBe(409);
      const frozen=await prepare("SYNTHETIC_FIVE");
      const {ledger}=await app.management.start();
      await ledger.freeze((await ledger.status()).epoch);
      expect((await frozen.answer("frozen")).ok).toBe(false);
      expect((await frozen.direct("frozen")).ok).toBe(false);
      expect(await vault.has(frozen.record.vaultRef)).toBe(false);
      expect((await store.getSecretRequest(frozen.record.id))?.status).toBe("requested");
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("human action answers are limited to the card's declared options", () => {
  expect(() => validateHumanActionAnswer({ kind: "foreman_failed", payload: {} }, { action: "configure" })).toThrow("HUMAN_ACTION_OPTION_INVALID");
  expect(() => validateHumanActionAnswer({ kind: "constitution_request", payload: {} }, { action: "retry" })).toThrow("HUMAN_ACTION_OPTION_INVALID");
  expect(validateHumanActionAnswer({ kind: "foreman_failed", payload: {} }, { action: "retry" })).toEqual({ action: "retry" });
});

test("project secret validator reads back the Vault value and returns only a digest", async () => {
  let stored = "valid-secret";
  const result = await runProjectSecretValidator({ name: "PROJECT_API_KEY", readSecret: async () => stored });
  expect(result).toMatchObject({ ok: true, validatorId: "project-secret-structure@1" });
  expect(result.verificationDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  stored = "\u0000invalid";
  expect(await runProjectSecretValidator({ name: "PROJECT_API_KEY", readSecret: async () => stored })).toMatchObject({ ok: false, code: "SECRET_CONTROL_CHARACTER" });
});

test("sync human secret card keeps the card open when deterministic validation fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-secret-validator-sync-"));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
    vault: new VaultStore(join(root,"vault.json"),join(root,"vault.key")) });
  try {
    const project = app.store.createIntake({ name: "Validator project" });
    const request = app.store.createSecretRequest({ projectId: project.id, name: "PROJECT_API_KEY", vaultRef: "vault://secret/validator-sync" });
    const card = app.store.listHumanActionCards().find((item) => item.payload.request_id === request.id)!;
    const evidence = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/evidence`));
    expect(evidence.status).toBe(200);
    expect((await evidence.json() as { card: { id: string }; validatorRuns: unknown[] }).card.id).toBe(card.id);
    const claimed = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/claim`, { method: "POST", body: "{}" }));
    const claim = await claimed.json() as { claimToken: string };
    const rejected = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: claim.claimToken, answer: { value: "bad\u0000secret" } }),
    }));
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ code: "SECRET_VALIDATION_FAILED", validator: "project-secret-structure@1" });
    expect(app.store.getSecretRequest(request.id)?.status).toBe("requested");
    expect(app.store.listHumanActionCards().find((item) => item.id === card.id)?.status).toBe("open");
    expect(await app.storage.secret.get(request.vaultRef)).toBeUndefined();
    expect(app.store.db.query("SELECT validator_id,status,reason,verification_digest FROM validator_runs WHERE request_id=?").all(request.id)).toMatchObject([
      { validator_id: "project-secret-structure@1", status: "failed", reason: "SECRET_CONTROL_CHARACTER", verification_digest: null },
    ]);
    const retryClaim = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/claim`, { method: "POST", body: "{}" }));
    const retry = await retryClaim.json() as { claimToken: string };
    expect((await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: retry.claimToken, answer: { value: "valid-secret" } }),
    }))).status).toBe(200);
    expect(app.store.getSecretRequest(request.id)?.status).toBe("available");
    expect(app.store.db.query("SELECT status FROM validator_runs WHERE request_id=? ORDER BY created_at").all(request.id).at(-1)).toMatchObject({ status: "passed" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("async human secret card validates before making the request available", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-secret-validator-async-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const project = await store.createProject({ name: "Validator project" });
    const request = await store.createSecretRequest({ projectId: project.id, name: "PROJECT_API_KEY", vaultRef: "vault://secret/validator-async", metadata: { purpose: "token=super-secret", token: "raw-secret" } });
    expect((await store.getSecretRequest(request.id))?.metadata).toMatchObject({ purpose: "token=[REDACTED]", token: "[REDACTED]" });
    const constitution = await app.fetch(new Request("http://localhost/api/v1/constitution/requests", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ option: "change_policy", comment: "token=super-secret 需要人工审查", by: "token=another-secret" }),
    }));
    expect(constitution.status).toBe(201);
    const constitutionCard = await constitution.json() as { id: string; detail?: string; payload: Record<string, unknown> };
    expect(constitutionCard.detail).toBe("token=[REDACTED] 需要人工审查");
    expect(constitutionCard.payload.requested_by).toBe("token=[REDACTED]");
    const constitutionEvidence = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${constitutionCard.id}/evidence`));
    expect((await constitutionEvidence.json() as { events: Array<{ type: string }> }).events.map((event) => event.type)).toContain("constitution.requested");
    const constitutionClaim = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${constitutionCard.id}/claim`, { method: "POST", body: "{}" }));
    const constitutionClaimBody = await constitutionClaim.json() as { claimToken: string };
    const constitutionAnswer = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${constitutionCard.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: constitutionClaimBody.claimToken, answer: { action: "submit", option: "change_policy", comment: "token=answer-secret" } }),
    }));
    expect(constitutionAnswer.status).toBe(200);
    const submittedEvent = (await store.recentEvents(100)).find((event) => event.type === "constitution.request.submitted");
    expect(submittedEvent?.data).toMatchObject({ comment: "token=[REDACTED]" });
    const constitutionEvidenceAfter = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${constitutionCard.id}/evidence`));
    expect((await constitutionEvidenceAfter.json() as { events: Array<{ type: string }> }).events.map((event) => event.type)).toContain("constitution.request.submitted");
    const card = (await store.listHumanActionCards()).find((item) => item.payload.request_id === request.id)!;
    const evidence = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/evidence`));
    expect(evidence.status).toBe(200);
    expect((await evidence.json() as { card: { id: string }; validatorRuns: unknown[] }).card.id).toBe(card.id);
    const listed = await app.fetch(new Request("http://localhost/api/v1/human-actions?limit=10"));
    expect(listed.status).toBe(200);
    expect((await listed.json() as { items: Array<{ id: string }> }).items.map((item) => item.id)).toContain(card.id);
    const claimResponse = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/claim`, { method: "POST", body: "{}" }));
    const claim = await claimResponse.json() as { claimToken: string };
    const rejected = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: claim.claimToken, answer: { value: "bad\u0000secret" } }),
    }));
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ code: "SECRET_VALIDATION_FAILED", validator: "project-secret-structure@1" });
    expect((await store.getSecretRequest(request.id))?.status).toBe("requested");
    expect((await store.listHumanActionCards()).find((item) => item.id === card.id)?.status).toBe("open");
    expect(await app.storage.secret.get(request.vaultRef)).toBeUndefined();
    const runs = await store.db.query("SELECT validator_id,status,reason,verification_digest FROM validator_runs WHERE request_id=?").all(request.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ validator_id: "project-secret-structure@1", status: "failed", reason: "SECRET_CONTROL_CHARACTER", verification_digest: null });
    const retryClaim = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/claim`, { method: "POST", body: "{}" }));
    const retry = await retryClaim.json() as { claimToken: string };
    expect((await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: retry.claimToken, answer: { value: "valid-secret" } }),
    }))).status).toBe(200);
    expect((await store.getSecretRequest(request.id))?.status).toBe("available");
    expect((await store.db.query("SELECT status FROM validator_runs WHERE request_id=? ORDER BY created_at").all(request.id)).at(-1)).toMatchObject({ status: "passed" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

for (const mode of ["async", "sync"] as const) {
  test(`${mode} rotating or revoking a shared Vault reference rebinds only the affected connector`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-shared-credential-"));
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } }) : undefined;
    const syncApp = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root,
      vault: new VaultStore(join(root,"vault.json"),join(root,"vault.key")), dispatchWork: false }) : undefined;
    try {
      const app = asyncApp ?? syncApp!;
      const asyncStore = await asyncApp?.store;
      const store = asyncStore ?? syncApp!.store;
      const system = await store.createBusinessSystem({ name: "Shared credentials" });
      const project = asyncStore ? await asyncStore.createProject({ name: "Shared credentials", businessSystemId: system.id })
        : syncApp!.store.createIntake({ name: "Shared credentials", business_system_id: system.id });
      const vaultRef = `vault://secret/${store.uuid()}`;
      const ingress = (route: string) => store.createIngressRoute({ businessSystemId: system.id, projectId: project.id, route,
        sourceKind: "external.material", authKind: "bearer", secretRef: vaultRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: true });
      const rotating = await ingress("rotating");
      const unchanged = await ingress("other-consumer");
      const deliveryId = store.uuid();
      const at = new Date().toISOString();
      await store.createDeliveryWebhook({ id: deliveryId, businessSystemId: system.id, targetUrl: "https://example.invalid/delivery",
        eventTypes: "[]", authKind: "hmac-sha256", secretRef: vaultRef, enabled: true, maxAttempts: 3, backoffSeconds: 1,
        timeoutSeconds: 3, createdAt: at, updatedAt: at });
      const make = (name: string, connector?: { kind: string; id: string; enabled: boolean }) => store.createSecretRequest({
        projectId: project.id, name, vaultRef, metadata: connector ? { connector } : undefined,
      });
      const rotate = await make("FIRST_KEY", { kind: "ingress", id: rotating.id, enabled: true });
      const revoke = await make("SECOND_KEY", { kind: "delivery", id: deliveryId, enabled: true });
      const pending = await make("PENDING_KEY", { kind: "ingress", id: unchanged.id, enabled: true });
      const denied = await make("DENIED_KEY");
      await store.setSecretStatus(denied.id, "denied");
      await app.storage.secret.put(vaultRef, "shared-fixture-value");
      await store.markSecretAvailable(rotate.id);
      await store.markSecretAvailable(revoke.id);
      const refused=await app.fetch(new Request("http://localhost/api/v1/secrets/requests/"+pending.id+"/value",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({value:"unauthorized-replacement"}),
      }));
      expect(refused.status).toBe(409);
      expect(await app.storage.secret.get(vaultRef)).toBe("shared-fixture-value");
      expect((await store.getSecretRequest(pending.id))?.status).toBe("requested");

      const request = (id: string, action: "rotate" | "revoke") => app.fetch(new Request(
        `http://localhost/api/v1/secrets/requests/${id}/${action}`, { method: "POST" },
      ));
      const rotated = await request(rotate.id, "rotate");
      expect(rotated.status).toBe(201);
      const result = await rotated.json() as { id?: string; request_id?: string };
      const replacement = await store.getSecretRequest(result.id ?? result.request_id!);
      expect(replacement).toMatchObject({ status: "requested", name: rotate.name, metadata: { rotated_from: rotate.id } });
      expect(replacement?.vaultRef).not.toBe(vaultRef);
      const retired = (await store.getSecretRequest(rotate.id))!;
      expect(retired.status).toBe("revoked");
      expect(requiredPackageCredential(retired)).toBe(false);
      expect(requiredPackageCredential(replacement!)).toBe(true);
      expect((await store.getIngressRoute(rotating.id))?.secretRef).toBe(replacement?.vaultRef);
      expect(await app.storage.secret.get(replacement!.vaultRef)).toBeUndefined();
      expect((await store.getIngressRoute(unchanged.id))?.secretRef).toBe(vaultRef);
      expect((await store.getSecretRequest(revoke.id))?.status).toBe("available");
      expect((await store.getDeliveryWebhook(deliveryId))?.secret_ref).toBe(vaultRef);
      expect(await app.storage.secret.get(vaultRef)).toBe("shared-fixture-value");

      const card = (await store.listHumanActionCards()).find(entry => entry.payload.request_id === replacement!.id)!;
      const cardPath = `http://localhost/api/v1/human-actions/${card.id}`;
      const claim = await app.fetch(new Request(cardPath + "/claim", { method: "POST", body: "{}" }));
      expect(claim.status).toBe(200);
      const { claimToken } = await claim.json() as { claimToken: string };
      const answered = await app.fetch(new Request(cardPath + "/answer", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ claim_token: claimToken, answer: { value: "rotated-fixture-value" } }),
      }));
      expect(answered.status).toBe(200);
      expect((await store.getSecretRequest(replacement!.id))?.status).toBe("available");
      expect(await app.storage.secret.get((await store.getIngressRoute(rotating.id))!.secretRef)).toBe("rotated-fixture-value");

      expect((await request(revoke.id, "revoke")).status).toBe(200);
      const detached = (await store.getDeliveryWebhook(deliveryId))?.secret_ref as string;
      expect(detached).not.toBe(vaultRef);
      expect(await app.storage.secret.get(detached)).toBeUndefined();
      expect((await store.getIngressRoute(unchanged.id))?.secretRef).toBe(vaultRef);
      expect(requiredPackageCredential((await store.getSecretRequest(revoke.id))!)).toBe(false);
      expect(await store.hasProjectSecretReference(vaultRef)).toBe(true);
      expect(await store.hasProjectSecretReference(vaultRef, pending.id)).toBe(false);
      expect(await app.storage.secret.get(vaultRef)).toBe("shared-fixture-value");

      expect((await request(pending.id, "revoke")).status).toBe(200);
      expect((await store.getIngressRoute(unchanged.id))?.secretRef).not.toBe(vaultRef);
      expect(await store.hasProjectSecretReference(vaultRef)).toBe(false);
      expect(await app.storage.secret.get(vaultRef)).toBeUndefined();
    } finally {
      syncApp?.stop();
      await asyncApp?.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  test(`imported credentials use the existing ${mode} notice cards and Vault validator`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-imported-credential-card-"));
    const dbPath = join(root, "factory.db");
    const installer = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://" + dbPath } });
    let syncApp: ReturnType<typeof createApp> | undefined;
    try {
      const store = await installer.store;
      const imported = await importAsyncBusinessSystem(store, {
        schema: "mao.business-system/1",
        system: { id: "source-system", name: "Imported package" },
        projects: [{ id: "source-project", name: "Imported project", secretRequests: [{ name: "PROJECT_API_KEY" }] }],
        ingress: [
          { route: "incoming-order", projectId: "source-project", sourceKind: "external.material", authKind: "bearer", bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: true },
          { route: "disabled-route", projectId: "source-project", sourceKind: "external.material", authKind: "bearer", bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: false },
        ],
        deliveryWebhooks: [{
          targetUrl: "https://fixture.example:8443/private-delivery-path", eventTypes: ["run.completed"],
          authKind: "hmac-sha256", enabled: true, maxAttempts: 3, backoffSeconds: 1, timeoutSeconds: 3,
        }],
      }, { requireAcceptance: true });
      const [project] = await store.listProjects(imported.id);
      const cards = (await store.listHumanActionCards()).filter(card => card.kind === "secret_request");
      expect(cards).toHaveLength(3);
      expect(cards.every(card => card.businessSystemId === imported.id && card.projectId === project.id)).toBe(true);
      expect(cards.map(card => card.summary).sort()).toEqual([
        "请为 Imported package 下的 Imported project 项目配置 PROJECT_API_KEY",
        "请配置 Webhook fixture.example:8443",
        "请配置 入站路由 incoming-order",
      ]);
      expect(JSON.stringify(cards)).not.toContain("private-delivery-path");
      expect(JSON.stringify(cards)).not.toContain("vault://");
      if (mode === "sync") {
        await installer.shutdown();
        syncApp = createApp({ dbPath, legacyPath: dbPath, storageRoot: root,
          vault: new VaultStore(join(root,"vault.json"),join(root,"vault.key")), dispatchWork: false });
      }
      const app = syncApp ?? installer;
      const card = cards.find(item => item.summary.includes("incoming-order"))!;
      const requestId = String(card.payload.request_id);
      const actionPath = `http://localhost/api/v1/human-actions/${card.id}`;
      const post = (path: string, body: unknown) => app.fetch(new Request(path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      const claim = async () => {
        const response = await post(actionPath + "/claim", {});
        expect(response.status).toBe(200);
        return (await response.json() as { claimToken: string }).claimToken;
      };
      const rejected = await post(actionPath + "/answer", { claim_token: await claim(), answer: { value: "invalid\u0000value" } });
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({ code: "SECRET_VALIDATION_FAILED", reason: "SECRET_CONTROL_CHARACTER" });
      const current = async () => syncApp ? syncApp.store.getSecretRequest(requestId) : store.getSecretRequest(requestId);
      const pending = await current();
      expect(pending?.status).toBe("requested");
      expect(await app.storage.secret.has(pending!.vaultRef)).toBe(false);
      const accepted = await post(actionPath + "/answer", { claim_token: await claim(), answer: { value: "initial-fixture-value" } });
      expect(accepted.status).toBe(200);
      expect((await accepted.json()).answer).toMatchObject({ state: "available", request_id: requestId });
      const configured = await current();
      expect(configured?.status).toBe("available");
      expect(await app.storage.secret.has(configured!.vaultRef)).toBe(true);

      await app.storage.secret.delete(configured!.vaultRef);
      const replacement = await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${requestId}/value`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "replacement-fixture-value" }),
      }));
      expect(replacement.status).toBe(200);
      const replaced = (await current())?.vaultRef;
      expect(replaced).not.toBe(configured?.vaultRef);
      const routes = syncApp ? syncApp.store.listIngressRoutes(imported.id) : await store.listIngressRoutes(imported.id);
      expect(routes.find(route => route.route === "incoming-order")?.secretRef).toBe(replaced);
    } finally {
      await syncApp?.shutdown();
      await installer.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
