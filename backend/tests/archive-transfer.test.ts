import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBusinessArchiveInstallation } from "../src/archive-import-receipt";
import { handleArchiveCredentials, handleArchiveUpload, stageArchiveCredentials } from "../src/archive-transfer";
import { FakeClock, randomUuid } from "../src/legacy/foundation";
import type { SecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

test("archive tickets check the full digest before resuming, installing and replaying a receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-identity-"));
  let installs = 0;
  try {
    const payload = "archive-a";
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const other = createHash("sha256").update("archive-b").digest("hex");
    const upload = (segments: string[], init: RequestInit) => handleArchiveUpload(
      new Request("http://localhost/upload", init), root, segments, async () => {
        installs++;
        return Response.json({ installed: true }, { status: 201 });
      });
    const start = (digest: string) => upload([], { method: "POST", body: JSON.stringify({ type: "tar", size: payload.length, sha256: digest }) });
    expect((await start("wrong")).status).toBe(400);
    for (const data of ["archive-b", payload]) {
      const { id, token } = await (await start(sha256)).json() as { id: string; token: string };
      const headers = { "x-mao-upload-token": token, "x-mao-upload-sha256": sha256 };
      const wrong = { ...headers, "x-mao-upload-sha256": other };
      expect((await upload([id], { headers: wrong })).status).toBe(404);
      expect((await upload([id], { headers: { "x-mao-upload-token": token } })).status).toBe(404);
      for (const offset of [0, 3]) {
        const part = data.slice(offset, offset ? data.length : 3);
        expect(await (await upload([id], { headers })).json()).toMatchObject({ offset });
        const sent = await upload([id], { method: "PUT", body: part, headers: { ...headers,
          "x-mao-upload-offset": String(offset), "x-mao-chunk-size": String(part.length),
          "x-mao-chunk-sha256": createHash("sha256").update(part).digest("hex"),
        } });
        expect(sent.status).toBe(200);
      }
      const complete = () => upload([id, "complete"], { method: "POST", headers });
      if (data !== payload) {
        expect(await (await complete()).json()).toMatchObject({ code: "ARCHIVE_UPLOAD_MISMATCH" });
        expect(installs).toBe(0);
      } else {
        expect((await complete()).status).toBe(201);
        expect((await upload([id, "complete"], { method: "POST", headers: wrong })).status).toBe(404);
        expect((await complete()).status).toBe(201);
        expect(installs).toBe(1);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

function testVault() {
  const values = new Map<string, string>();
  const vault: SecretProvider = {
    kind: "local",
    async put(ref, value) { values.set(ref, value); },
    async get(ref) {
      const value = values.get(ref);
      return value === "simulate-readback-mismatch" ? "wrong-readback" : value;
    },
    async has(ref) { return values.has(ref); },
    async delete(ref) { return values.delete(ref); },
    status() { return { kind: "local", mode: "local", available: true }; },
  };
  return { values, vault };
}

type CredentialReceipt = { pendingCredentials: true; installationId: string; credentials: Array<{ id: string; name: string; projectName?: string }> };

test("archive upload replays only pending credentials and then the successful installation receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-credential-upload-"));
  const { vault, values } = testVault();
  const clock = new FakeClock();
  try {
    const requested = [{ id: "source-field-a", name: "FIRST", projectName: "Fixture" }, { id: "source-field-b", name: "SECOND" }];
    const install = (path: string, type: "zip" | "tar", id: string) => stageArchiveCredentials(root, path, type, id, requested, vault, clock);
    let committed = false;
    const installed = async () => committed;
    const upload = (segments: string[], init?: RequestInit) => handleArchiveUpload(new Request("http://localhost/upload", init),
      root, segments, install, clock, { vault, isInstalled: installed });
    const payload = "validated archive fixture";
    const initialized = await upload([], { method: "POST", body: JSON.stringify({ type: "zip", size: payload.length }) });
    expect(initialized.status).toBe(201);
    const { id, token } = await initialized.json() as { id: string; token: string };
    const authorization = { "x-mao-upload-token": token };
    const uploaded = await upload([id], { method: "PUT", headers: { ...authorization, "x-mao-upload-offset": "0", "x-mao-chunk-size": String(payload.length) }, body: payload });
    expect(uploaded.status).toBe(200);
    const complete = () => upload([id, "complete"], { method: "POST", headers: authorization });
    const staged = await complete();
    expect(staged.status).toBe(202);
    const pending = await staged.json() as CredentialReceipt;
    expect(pending).toMatchObject({ installationId: id, pendingCredentials: true, credentials: [{ name: "FIRST", projectName: "Fixture" }, { name: "SECOND" }] });
    expect(pending.credentials.every((entry) => /^[0-9a-f-]{36}$/.test(entry.id))).toBe(true);
    expect(JSON.stringify(pending)).not.toContain("source-field");

    const first = pending.credentials[0].id;
    const second = pending.credentials[1].id;
    let materializeAttempts = 0;
    let startInstall!: () => void;
    let releaseInstall!: () => void;
    const started = new Promise<void>(resolve => { startInstall = resolve; });
    const released = new Promise<void>(resolve => { releaseInstall = resolve; });
    const configure = (requestId: string, value: string) => handleArchiveCredentials(
      new Request("http://localhost/credentials", { method: "POST", body: JSON.stringify({ id: requestId, value }) }),
      root, id, vault, async (file, type, installationId, credentials) => {
        expect(await readFile(file, "utf8")).toBe(payload);
        expect(type).toBe("zip");
        expect(installationId).toBe(id);
        if (committed) {
          expect(credentials.size).toBe(0);
          return Response.json({ installationId, acceptance: "needs_acceptance" }, { status: 201 });
        }
        expect([...credentials.keys()]).toEqual(requested.map(field => field.id));
        expect(credentials.get("source-field-a")?.value).toBe(" value-first ");
        expect(credentials.get("source-field-b")?.value).toBe(materializeAttempts === 0 ? "value-second" : "corrected-second");
        materializeAttempts++;
        if (materializeAttempts === 1) return Response.json({ code: "FIXTURE_RETRY" }, { status: 409 });
        startInstall();
        await released;
        committed = true;
        throw new Error("fixture lost the response after commit");
      }, installed, clock);
    expect((await configure(randomUuid(), "unrelated")).status).toBe(404);
    const invalid = await configure(first, "fixture\u0000value");
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ reason: "SECRET_CONTROL_CHARACTER" });
    expect((await configure(first, "simulate-readback-mismatch")).status).toBe(422);
    expect(values.size).toBe(0);
    const continued = await configure(first, " value-first ");
    expect(continued.status).toBe(202);
    expect((await continued.json() as CredentialReceipt).credentials).toEqual([pending.credentials[1]]);
    const replay = await complete();
    expect(replay.status).toBe(202);
    expect((await replay.json() as CredentialReceipt).credentials).toEqual([pending.credentials[1]]);

    const directory = join(root, "archive-transfers", "pending-credentials", id);
    expect(await readFile(join(directory, "stage.json"), "utf8")).not.toContain("value-first");
    expect((await configure(second, "value-second")).status).toBe(409);
    expect((await (await complete()).json() as CredentialReceipt).credentials).toEqual([pending.credentials[1]]);
    expect((await configure(second, "fixture\u0000value")).status).toBe(422);
    expect((await configure(second, "simulate-readback-mismatch")).status).toBe(422);
    expect([...values.values()]).toContain("value-second");
    const finishing = configure(second, "corrected-second");
    await started;
    try { expect((await configure(second, "value-second")).status).toBe(409); }
    finally { releaseInstall(); }
    expect((await finishing).status).toBe(503);
    const completeResult = await configure(second, "should-not-overwrite");
    expect(completeResult.status).toBe(201);
    expect([...values.values()]).toEqual([" value-first ", "corrected-second"]);
    expect(materializeAttempts).toBe(2);
    const finalReplay = await complete();
    expect(finalReplay.status).toBe(201);
    expect(await finalReplay.json()).toEqual(await completeResult.json());
    expect((await configure(second, "value-second")).status).toBe(201);
    expect((await configure(randomUuid(), "unrelated")).status).toBe(404);
    expect(await stat(join(directory, "payload")).catch(() => undefined)).toBeUndefined();
    expect(values.size).toBe(2);
    clock.advance(25 * 60 * 60);
    expect((await complete()).status).toBe(410);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("installation recovery matches exact ZIP and TAR identifiers including archived systems", async () => {
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  try {
    await db.exec("CREATE TABLE business_systems(id TEXT PRIMARY KEY,name TEXT NOT NULL,status TEXT NOT NULL,metadata TEXT NOT NULL)");
    const archiveId = randomUuid();
    const zipId = randomUuid();
    const insert = db.query("INSERT INTO business_systems(id,name,status,metadata) VALUES (?,?,?,?)");
    await insert.run("alias", "Unrelated", "active", JSON.stringify({ filename: `archive-${archiveId}` }));
    await insert.run("tar", "Restorable TAR", "archived", JSON.stringify({ packageInstallationId: archiveId }));
    await insert.run("zip", "ZIP member", "active", JSON.stringify({ bundleInstallationId: zipId }));
    expect(await findBusinessArchiveInstallation(db, archiveId)).toEqual({ id: "tar", name: "Restorable TAR" });
    expect(await findBusinessArchiveInstallation(db, archiveId, "bundleInstallationId")).toBeUndefined();
    expect(await findBusinessArchiveInstallation(db, zipId)).toEqual({ id: "zip", name: "ZIP member" });
    expect(await findBusinessArchiveInstallation(db, zipId, "packageInstallationId")).toBeUndefined();
  } finally { await db.close(); }
});

test("expired archive credential staging removes only uncommitted Vault values", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-credential-expiry-"));
  const { vault, values } = testVault();
  const clock = new FakeClock();
  const input = join(root, "archive");
  try {
    await writeFile(input, "fixture");
    const field = [{ id: "portable", name: "FIRST" }];
    const installId = randomUuid();
    const committedId = randomUuid();
    const staged = await stageArchiveCredentials(root, input, "tar", installId, field, vault, clock);
    const { credentials: [credential] } = await staged.json() as CredentialReceipt;
    const committedStage = await stageArchiveCredentials(root, input, "tar", committedId, field, vault, clock);
    const { credentials: [committedCredential] } = await committedStage.json() as CredentialReceipt;
    const submit = (id = credential.id) => new Request("http://localhost/credentials", { method: "POST", body: JSON.stringify({ id, value: "accepted-fixture-value" }) });
    const failedInstall = () => Promise.resolve(Response.json({ code: "FIXTURE_RETRY" }, { status: 409 }));
    const knownInstallation = (id: string) => Promise.resolve(id === committedId);
    expect((await handleArchiveCredentials(submit(), root, installId, vault, failedInstall, knownInstallation, clock)).status).toBe(409);
    expect((await handleArchiveCredentials(submit(committedCredential.id), root, committedId, vault, failedInstall, knownInstallation, clock)).status).toBe(409);
    expect(values.size).toBe(2);
    clock.advance(25 * 60 * 60);
    expect((await handleArchiveCredentials(submit(), root, installId, vault, failedInstall, knownInstallation, clock)).status).toBe(410);
    expect(values.size).toBe(1);
    expect(await stat(join(root, "archive-transfers", "pending-credentials", installId)).catch(() => undefined)).toBeUndefined();
    expect(await stat(join(root, "archive-transfers", "pending-credentials", committedId)).catch(() => undefined)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
