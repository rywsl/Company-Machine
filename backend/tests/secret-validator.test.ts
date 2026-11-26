import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { runProjectSecretValidator } from "../src/secret-validator";
import { validateHumanActionAnswer } from "../src/human-action-cards";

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
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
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
    app.stop();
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
