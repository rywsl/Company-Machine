// @external-acceptance-file
import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FactoryMaintenance, maintenanceRegistration } from "../src/factory-maintenance";
import { initializeConstitutionAuthority } from "../src/constitution-authority";
import { digestFileSync } from "../src/legacy/foundation";
import { ManagedDatabase } from "../src/sqlite";
import { openForemanMailbox } from "../src/foreman-mailbox";

const config = maintenanceRegistration({ resources: { factory: { manager: "systemd-user", service: "mao.service", probes: ["http://127.0.0.1:3000/readyz"] } } });

test("supervisor detects failure, reconciles a previous restart and verifies recovery with its own journal", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-maint-test-"));
  let healthy = false;
  let restarts = 0;
  const probe = async () => ({ ok: healthy, checks: [{ path: "/readyz", ok: healthy }] });
  const launch = () => new FactoryMaintenance(root, config, probe, async () => { restarts++; });
  let worker = launch();
  try {
    await worker.tick();
    expect(restarts).toBe(1);
    const jobs = () => worker.handle({ id: "r-01234567", op: "maintenance.jobs", args: {} }).result;
    expect(jobs()).toMatchObject([{ resource: "factory", phase: "checking" }]);
    worker.close();
    worker = launch();
    await worker.tick();
    expect(restarts).toBe(1);
    healthy = true;
    await worker.tick();
    expect(jobs()).toMatchObject([{ resource: "factory", phase: "verified" }]);
    expect(worker.handle({ id: "r-01234567", op: "maintenance.repair", args: { resource: "other", requestId: "x" } }).ok).toBe(false);
  } finally {
    worker.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("maintenance registration limits targets to enrolled local services and rejects remote probes", () => {
  expect(() => maintenanceRegistration({ resources: { factory: { manager: "windows", service: "mao", probes: ["https://example.org"] } } })).toThrow();
  expect(() => maintenanceRegistration({ resources: { factory: { manager: "systemd", service: "--system", probes: ["http://localhost"] } } })).toThrow();
});

test("candidate identity and business probes gate publication and confirm rollback over HTTP", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-release-test-"));
  const names = ["inventory", "repository", "slots", "factory", "checkpoints", "approvals", "maintenance", "candidates"] as const;
  const dirs = Object.fromEntries(names.map(name => [name, join(root, name)])) as Record<typeof names[number], string>;
  for (const directory of Object.values(dirs)) mkdirSync(directory);
  const authority = join(root, "authority");
  initializeConstitutionAuthority(authority, generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" },
  }).publicKey);
  const gitBinary = Bun.which("git")!;
  const git = (directory: string, ...args: string[]) => {
    const result = Bun.spawnSync([gitBinary, "-C", directory, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    return new TextDecoder().decode(result.stdout).trim();
  };
  git(dirs.repository, "init", "--initial-branch=main", "--template=");
  mkdirSync(join(dirs.repository, "backend", "src"), { recursive: true });
  const sourcePath = "backend/src/example.ts";
  writeFileSync(join(dirs.repository, sourcePath), "export const greeting = 1;\n");
  git(dirs.repository, "add", "--", sourcePath);
  git(dirs.repository, "commit", "-m", "Fixture source");
  const initial = git(dirs.repository, "rev-parse", "HEAD");
  const accepted = "b".repeat(40);
  const rejected = "c".repeat(40);
  const checkpoint = join(dirs.checkpoints, "saved");
  for (const revision of [initial, accepted, rejected]) {
    const directory = join(dirs.slots, revision);
    const files = [
      "backend/src/index.ts", "backend/src/cli.ts", "backend/src/legacy/factoryctl.ts",
      "backend/src/browser-host.mjs", "backend/src/operator-machine-client.mjs",
      "deploy/mao-foreman.Containerfile", "spec/mrl/constitution/invariants.mrl",
      "node_modules/rebrowser-puppeteer-core/package.json", "node_modules/@scope/runtime/package.json", "frontend/dist/index.html",
    ].map(path => {
      const target = join(directory, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, revision);
      return { path, digest: digestFileSync(target) };
    });
    writeFileSync(join(dirs.inventory, revision + ".json"), JSON.stringify({ revision, directory, checkpoint, files, verified: true, rollbackCompatible: true }));
  }
  let serving = initial;
  const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/healthz") return Response.json({ buildRevision: serving, constitutionVersion: 0 });
    if (path === "/readyz") return Response.json({ ready: true });
    return Response.json({ system: serving === rejected ? "candidate-failed" : "fixture" });
  } });
  const endpoint = (path: string) => new URL(path, http.url).href;
  const release = { resource: "factory", inventory: dirs.inventory, repository: dirs.repository, approvals: dirs.approvals, initial, authority,
    podman: process.execPath, git: gitBinary, image: "sha256:" + "0".repeat(64), slots: dirs.slots,
    candidateRepository: dirs.candidates, candidatePaths: ["backend/src"],
    factoryRoot: dirs.factory, checkpoints: dirs.checkpoints, revisionProbe: endpoint("healthz"), readinessProbe: endpoint("readyz"),
    businessProbe: endpoint("business"), businessField: "system", businessValue: "fixture", allowForeman: true };
  const maintenance = maintenanceRegistration({ resources: { factory: { manager: "windows", service: "fixture", probes: [endpoint("readyz")] } }, release });
  const databasePath = join(dirs.maintenance, "maintenance.db");
  const restart = async () => {
    const db = new ManagedDatabase(databasePath);
    try { serving = db.query<{ active: string }>("SELECT active FROM release_state WHERE singleton=1").get()!.active; }
    finally { db.close(); }
  };
  const worker = new FactoryMaintenance(dirs.maintenance, maintenance, undefined, restart,
    async (_registration, revision) => ({ revision, checkpoint, directory: join(dirs.slots, revision) }));
  const handle = (op: string, args = {}) => worker.handle({ id: "r-01234567", op, args });
  const status = () => handle("maintenance.releases").result;
  const oldMaintenanceDir = process.env.MAO_MAINTENANCE_DIR;
  process.env.MAO_MAINTENANCE_DIR = dirs.maintenance;
  let canWrite = true;
  const mailbox = openForemanMailbox({ inboxId: "registered-release-turn", systems: new Set(), projectSystem: () => undefined,
    ownsClaim: () => true, canWrite: () => canWrite }, async () => Response.json({}));
  async function ask<Result = unknown>(index: number, op: string, args: Record<string, unknown> = {}) {
    const id = "r-" + String(index).padStart(32, "0");
    const request = join(mailbox.root, "requests", id + ".json");
    const response = join(mailbox.root, "responses", id + ".json");
    writeFileSync(request + ".part", JSON.stringify({ id, op, args }));
    renameSync(request + ".part", request);
    for (let attempt = 0; attempt < 200 && !existsSync(response); attempt++) {
      await worker.tick();
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return await Bun.file(response).json() as { ok: boolean; result: Result };
  }
  try {
    expect(await ask(1, "maintenance.releases")).toMatchObject({ ok: true, result: { active: initial, foremanAllowed: true } });
    expect(await ask(10, "maintenance.source.begin", { expected: accepted })).toMatchObject({ ok: false, error: { code: "candidate-base-changed" } });
    canWrite = false;
    expect(await ask(11, "maintenance.source.begin", { expected: initial })).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    canWrite = true;
    const open = await ask<{ id: string }>(12, "maintenance.source.begin", { expected: initial });
    const workspace = open.result.id;
    expect(open).toMatchObject({ ok: true, result: { base: initial, revision: null } });
    const original = await ask<{ digest: string }>(13, "maintenance.source.read", { workspace, path: sourcePath });
    expect(original).toMatchObject({ ok: true, result: { content: "export const greeting = 1;\n" } });
    expect(await ask(14, "maintenance.source.read", { workspace, path: "../resources.json" })).toMatchObject({ ok: false, error: { code: "candidate-path-forbidden" } });
    expect(await ask(15, "maintenance.source.commit", { workspace, expected: initial, message: "repair", files: [
      { path: "backend/src/factory-maintenance.ts", expected: null, content: "forbidden" },
    ] })).toMatchObject({ ok: false, error: { code: "candidate-path-forbidden" } });
    const edit = { workspace, expected: initial, message: "Repair fixture", files: [
      { path: sourcePath, expected: original.result.digest, content: "export const greeting = 2;\n" },
    ] };
    const committed = await ask<{ revision: string }>(16, "maintenance.source.commit", edit);
    expect(committed.ok).toBe(true);
    const candidate = committed.result.revision;
    expect(git(dirs.candidates, "show", candidate + ":" + sourcePath)).toBe("export const greeting = 2;");
    expect(git(dirs.repository, "rev-parse", "HEAD")).toBe(initial);
    expect(git(dirs.repository, "show", initial + ":" + sourcePath)).toBe("export const greeting = 1;");
    expect(await ask(17, "maintenance.source.commit", edit)).toMatchObject({ ok: true, result: { revision: candidate } });
    expect(await ask(18, "maintenance.source.commit", { ...edit, message: "competing change" })).toMatchObject({
      ok: false, error: { code: "candidate-workspace-committed" },
    });
    expect(await ask(2, "maintenance.release", { revision: accepted, expected: initial, command: "restart" })).toMatchObject({ ok: false });
    expect(await ask(3, "maintenance.release", { revision: accepted, expected: initial })).toMatchObject({ ok: true, result: { candidate: accepted } });
    await worker.tick();
    await worker.tick();
    await worker.tick();
    expect(status()).toMatchObject({ active: accepted, phase: "verified" });
    expect(handle("maintenance.release", { revision: rejected, expected: accepted, requestId: "bad-release" }).ok).toBe(true);
    await worker.tick();
    await worker.tick();
    expect(status()).toMatchObject({ active: rejected, phase: "checking" });
    const db = new ManagedDatabase(databasePath);
    try { db.query("UPDATE release_state SET phase_at=0 WHERE singleton=1").run(); } finally { db.close(); }
    await worker.tick();
    await worker.tick();
    await worker.tick();
    expect(status()).toMatchObject({ active: accepted, phase: "rolled_back" });
  } finally {
    await mailbox.stop();
    mailbox.remove();
    if (oldMaintenanceDir === undefined) delete process.env.MAO_MAINTENANCE_DIR;
    else process.env.MAO_MAINTENANCE_DIR = oldMaintenanceDir;
    worker.close();
    await http.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});
