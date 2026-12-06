import { readFileSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ManagedDatabase } from "./sqlite";
import { CtlServer, type CtlRequest, type CtlResponse } from "./legacy/factoryctl";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { FactoryReleases, releaseManifest } from "./factory-releases";
import { prepareSourceRelease, registeredCandidate, validateSourceRelease, type SourceReleaseRegistration } from "./factory-release-builder";
import { readConstitutionAuthority } from "./constitution-authority";
import { FactorySourceCandidates, type CandidateFileEdit } from "./factory-source-candidates";

type HostResource = { service: string; probes: string[]; manager: "windows" | "windows-task" | "systemd-user" | "systemd" };
type HostRegistration = { resources: Record<string, HostResource>; intervalMs?: number; release?: SourceReleaseRegistration };
type Job = { id: string; resource: string; phase: string; detail: string; changed_at: string };
const safeName = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function validateProbe(address: string) {
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) throw new Error("invalid-maintenance-probe");
}

export function maintenanceRegistration(input: unknown): HostRegistration {
  const config = input as HostRegistration | null;
  if (!config?.resources || typeof config.resources !== "object" || Array.isArray(config.resources)
      || !Object.keys(config.resources).length) throw new Error("maintenance-resources-required");
  for (const [name, target] of Object.entries(config.resources)) {
    if (!safeName.test(name) || !target || !safeName.test(target.service)
        || !["windows", "windows-task", "systemd-user", "systemd"].includes(target.manager)
        || !Array.isArray(target.probes) || !target.probes.length) throw new Error("invalid-maintenance-resource");
    for (const address of target.probes) validateProbe(address);
  }
  if (config.intervalMs !== undefined && (!Number.isSafeInteger(config.intervalMs) || config.intervalMs < 1000 || config.intervalMs > 300000)) {
    throw new Error("invalid-maintenance-interval");
  }
  if (config.release) {
    if (!Object.hasOwn(config.resources, config.release.resource)) throw new Error("invalid-maintenance-release-resource");
    for (const address of [config.release.revisionProbe, config.release.readinessProbe, config.release.businessProbe]) validateProbe(address);
    validateSourceRelease(config.release);
  }
  return config;
}

export async function verifyReleaseProbes(reg: SourceReleaseRegistration, revision: string, version: number) {
  const read = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error", cache: "no-store" });
    if (!response.ok) throw new Error("release-probe-failed");
    const value: unknown = await response.json();
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  };
  try {
    const [identity, readiness, business] = await Promise.all([reg.revisionProbe, reg.readinessProbe, reg.businessProbe].map(read));
    return identity.buildRevision === revision && typeof identity.constitutionVersion === "number" && identity.constitutionVersion >= version
      && (readiness.ready === true || readiness.ok === true) && Object.hasOwn(business, reg.businessField)
      && business[reg.businessField] === reg.businessValue;
  } catch { return false; }
}

export async function maintenanceProbe(resource: HostResource) {
  const results = await Promise.all(resource.probes.map(async target => {
    try {
      const response = await fetch(target, { signal: AbortSignal.timeout(3000), redirect: "error", cache: "no-store" });
      await response.body?.cancel();
      return { path: new URL(target).pathname, ok: response.ok };
    } catch { return { path: new URL(target).pathname, ok: false }; }
  }));
  return { ok: results.every(check => check.ok), checks: results };
}

async function serviceCommand(args: string[], tolerated: number[] = [], env?: Record<string, string | undefined>) {
  const process = Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 30_000, env });
  const code = await process.exited;
  if (code !== 0 && !tolerated.includes(code)) throw new Error("registered-service-command-failed-" + code);
}

export async function restartRegisteredService(target: HostResource) {
  if (target.manager === "windows-task") {
    if (process.platform !== "win32") throw new Error("maintenance-host-platform-mismatch");
    if (!safeName.test(target.service)) throw new Error("invalid-maintenance-resource");
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const restartTask = [
      "$ErrorActionPreference = 'Stop'",
      "$task = Get-ScheduledTask -TaskPath '\\' -TaskName $env:MAO_MAINTENANCE_TASK",
      "if ($task.State -in 'Running','Queued') { Stop-ScheduledTask -InputObject $task }",
      "$deadline = [DateTime]::UtcNow.AddSeconds(20)",
      "while (($task = Get-ScheduledTask -TaskPath '\\' -TaskName $env:MAO_MAINTENANCE_TASK).State -in 'Running','Queued') {",
      "  if ([DateTime]::UtcNow -gt $deadline) { exit 1 }",
      "  Start-Sleep -Milliseconds 250",
      "}",
      "Start-ScheduledTask -InputObject $task",
    ].join("\n");
    await serviceCommand([powershell, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", restartTask], [],
      { ...process.env, MAO_MAINTENANCE_TASK: target.service });
    return;
  }
  if (target.manager === "windows") {
    if (process.platform !== "win32") throw new Error("maintenance-host-platform-mismatch");
    await serviceCommand(["sc.exe", "stop", target.service], [1062]);
    for (let n = 0; n < 30; n++) {
      try { await serviceCommand(["sc.exe", "start", target.service]); return; }
      catch (error) {
        if (!(error instanceof Error) || !error.message.endsWith("-1061")) throw error;
        await wait(1000);
      }
    }
    throw new Error("registered-service-stop-timeout");
  }
  if (process.platform !== "linux") throw new Error("maintenance-host-platform-mismatch");
  await serviceCommand(["systemctl", ...(target.manager === "systemd-user" ? ["--user"] : []), "restart", target.service]);
}

/** Journal and registration are owned by the supervisor, separately from the release and business database. */
export class FactoryMaintenance {
  private readonly db: ManagedDatabase;
  private readonly mailbox: CtlServer;
  private readonly releases?: FactoryReleases;
  private readonly candidates?: FactorySourceCandidates;
  private building?: Promise<void>;
  constructor(readonly directory: string, readonly config: HostRegistration,
    private readonly probe = maintenanceProbe, private readonly restart = restartRegisteredService, private readonly prepare = prepareSourceRelease,
    private readonly clock: Clock = new SystemClock()) {
    this.db = new ManagedDatabase(join(directory, "maintenance.db"), { create: true });
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, resource TEXT NOT NULL, phase TEXT NOT NULL, detail TEXT NOT NULL, changed_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS jobs_by_resource ON jobs(resource,changed_at)");
    for (const name of ["requests", "responses"]) mkdirSync(join(directory, name), { recursive: true, mode: name === "requests" ? 0o1770 : 0o750 });
    this.mailbox = new CtlServer(directory, { handle: request => this.handle(request) }, { responseMode: 0o640 });
    if (config.release) {
      const releases = new FactoryReleases(this.db, config.release, this.clock);
      this.releases = releases;
      if (config.release.allowForeman && config.release.candidateRepository) {
        this.candidates = new FactorySourceCandidates(this.db, config.release, () => {
          const state = releases.state();
          return ["verified", "rolled_back"].includes(state.phase) ? state.active : "";
        });
      }
    }
  }

  private latest(resource: string) {
    return this.db.query<Job>("SELECT * FROM jobs WHERE resource=? ORDER BY rowid DESC LIMIT 1").get(resource);
  }

  private queue(id: string, resource: string) {
    return this.db.transaction(() => {
      const prior = this.db.query<Job>("SELECT * FROM jobs WHERE id=?").get(id);
      if (prior) {
        if (prior.resource !== resource) throw new Error("maintenance-request-conflict");
        return prior;
      }
      const active = this.latest(resource);
      if (active && ["queued", "restarting", "checking"].includes(active.phase)) return active;
      const at = this.clock.now().toISOString();
      this.db.query("INSERT INTO jobs VALUES(?,?,'queued','',?)").run(id, resource, at);
      return { id, resource, phase: "queued", detail: "", changed_at: at };
    }).immediate();
  }

  handle(request: CtlRequest): CtlResponse {
    const { id, op, args } = request;
    const reply = (result: unknown): CtlResponse => ({ id, ok: true, result, error: null });
    const denied = (code: string): CtlResponse => ({ id, ok: false, result: null, error: { code, message: code } });
    if (op === "maintenance.resources" && !Object.keys(args).length) return reply(Object.keys(this.config.resources));
    if (op === "maintenance.jobs" && !Object.keys(args).length) return reply(this.db.query<Job>("SELECT * FROM jobs ORDER BY rowid DESC LIMIT 100").all());
    if (op === "maintenance.releases" && this.releases && this.config.release && !Object.keys(args).length) {
      const status = this.releases.status();
      const request = status.lastRequest;
      return reply({
        active: status.active, previous: status.previous, pending: status.pending, phase: status.phase,
        signedVersionFloor: status.before_version, resource: this.config.release.resource,
        foremanAllowed: this.config.release.allowForeman === true, candidate: registeredCandidate(this.config.release),
        sourceWorkspaces: Boolean(this.candidates),
        lastRequest: request && { id: request.id, candidate: request.candidate, phase: request.phase, detail: request.detail },
      });
    }
    if (["maintenance.source.begin", "maintenance.source.read", "maintenance.source.commit"].includes(op)) {
      if (!this.candidates || typeof args.owner !== "string" || typeof args.workspace !== "string") return denied("MAINTENANCE_INVALID");
      try {
        if (op === "maintenance.source.begin" && typeof args.expected === "string" && Object.keys(args).length === 3) {
          return reply(this.candidates.begin(args.owner, args.workspace, args.expected));
        }
        if (op === "maintenance.source.read" && typeof args.path === "string" && Object.keys(args).length === 3) {
          return reply(this.candidates.read(args.owner, args.workspace, args.path));
        }
        if (op === "maintenance.source.commit" && typeof args.expected === "string" && typeof args.message === "string"
          && Array.isArray(args.files) && Object.keys(args).length === 5) {
          return reply(this.candidates.commit(args.owner, args.workspace, args.expected, args.message, args.files as CandidateFileEdit[]));
        }
      } catch (error) {
        const detail = error instanceof Error && /^candidate-[a-z-]+$/.test(error.message) ? error.message : "candidate-operation-failed";
        return denied(detail);
      }
      return denied("MAINTENANCE_INVALID");
    }
    if ((op === "maintenance.release" || op === "maintenance.rollback") && this.releases && this.config.release) {
      const foreman = args.origin === "foreman";
      if (typeof args.revision !== "string" || typeof args.expected !== "string" || typeof args.requestId !== "string"
        || !safeName.test(args.requestId) || Object.keys(args).length !== (foreman ? 4 : 3)
        || (foreman && !this.config.release.allowForeman)) return denied("MAINTENANCE_INVALID");
      try { return reply(this.releases.request(args.requestId, args.revision, args.expected, op === "maintenance.rollback")); }
      catch { return denied("MAINTENANCE_RELEASE_REFUSED"); }
    }
    if (op !== "maintenance.repair" || typeof args.resource !== "string" || !Object.hasOwn(this.config.resources, args.resource)
        || typeof args.requestId !== "string" || !safeName.test(args.requestId) || Object.keys(args).length !== 2) return denied("MAINTENANCE_INVALID");
    try { return reply(this.queue(args.requestId, args.resource)); }
    catch { return denied("MAINTENANCE_CONFLICT"); }
  }

  private advance(job: Job, phase: string, detail: string) {
    return Boolean(this.db.query("UPDATE jobs SET phase=?,detail=?,changed_at=? WHERE id=? AND phase=?").run(
      phase, detail, this.clock.now().toISOString(), job.id, job.phase).changes);
  }

  async tick() {
    await this.mailbox.pollOnce();
    await this.tickRelease();
    for (const [name, target] of Object.entries(this.config.resources)) {
      if (name === this.config.release?.resource && this.releases
        && !["verified", "rolled_back"].includes(this.releases.state().phase)) continue;
      const observed = await this.probe(target);
      const detail = JSON.stringify(observed.checks);
      let job = this.latest(name);
      if (observed.ok) {
        if (job && job.phase !== "verified") this.advance(job, "verified", detail);
        continue;
      }
      if (!job || job.phase === "verified") job = this.queue(randomUuid(), name);
      if (job.phase === "checking" || job.phase === "restarting") {
        // A lost response after a restart must be reconciled by observation, never replayed blindly.
        if (this.clock.now().getTime() - Date.parse(job.changed_at) > 60000) this.advance(job, "unresolved", detail);
        continue;
      }
      if (job.phase !== "queued" || !this.advance(job, "restarting", detail)) continue;
      try {
        await this.restart(target);
        this.advance({ ...job, phase: "restarting" }, "checking", detail);
      } catch (error) {
        this.advance({ ...job, phase: "restarting" }, "unresolved", error instanceof Error ? error.message.slice(0,160) : "maintenance-failed");
      }
    }
  }

  private async tickRelease() {
    const release = this.config.release;
    const jobs = this.releases;
    if (!release || !jobs) return;
    const state = jobs.state();
    if (state.phase === "preparing" && state.pending && !this.building) {
      this.building = this.prepare(release, state.pending, state.before_version ?? 0, this.clock, state.active)
        .then(manifest => jobs.prepared(manifest.checkpoint))
        .catch(error => jobs.failPreparation(error instanceof Error && /^[a-z0-9-]{1,100}$/.test(error.message) ? error.message : "release-preparation-failed"))
        .finally(() => { this.building = undefined; });
      return;
    }
    if (state.phase === "switching" || state.phase === "reverting") {
      const checking = state.phase === "switching" ? "checking" : "checking_rollback";
      try {
        releaseManifest(release, state.active);
      } catch {
        try { jobs.finish(state.phase, state.phase === "switching" ? "reverting" : "unresolved"); }
        catch { /* A regressed constitution prevents switching the service. */ }
        return;
      }
      try { if (!jobs.finish(state.phase, checking)) return; }
      catch { return; }
      try { await this.restart(this.config.resources[release.resource]); }
      catch { jobs.finish(checking, checking === "checking" ? "reverting" : "unresolved"); }
      return;
    }
    if (state.phase !== "checking" && state.phase !== "checking_rollback") return;
    try { readConstitutionAuthority(release.authority, state.before_version ?? 0); }
    catch { return; }
    const isRollback = state.phase === "checking_rollback";
    if (await verifyReleaseProbes(release, state.active, state.before_version ?? 0)) {
      jobs.finish(state.phase, isRollback ? "rolled_back" : "verified");
    } else if (this.clock.now().getTime() - state.phase_at >= 45_000) {
      jobs.finish(state.phase, isRollback ? "unresolved" : "reverting");
    }
  }

  close() { this.db.close(); }
}

export async function enrollRegisteredRelease(directory: string) {
  if (!isAbsolute(directory)) throw new Error("absolute-maintenance-directory-required");
  const root = realpathSync(directory);
  const release = maintenanceRegistration(JSON.parse(readFileSync(join(root, "resources.json"), "utf8"))).release;
  if (!release) throw new Error("maintenance-release-not-registered");
  return prepareSourceRelease(release, release.initial, 0);
}

export async function launchRegisteredRelease(directory: string) {
  if (!isAbsolute(directory)) throw new Error("absolute-maintenance-directory-required");
  const root = realpathSync(directory);
  const release = maintenanceRegistration(JSON.parse(readFileSync(join(root, "resources.json"), "utf8"))).release;
  if (!release) throw new Error("maintenance-release-not-registered");
  const db = new ManagedDatabase(join(root, "maintenance.db"), { readonly: true });
  let state: { active: string; before_version: number | null } | null;
  try { state = db.query<{ active: string; before_version: number | null }>("SELECT active,before_version FROM release_state WHERE singleton=1").get(); }
  finally { db.close(); }
  if (!state) throw new Error("maintenance-release-not-initialized");
  const active = releaseManifest(release, state.active);
  const authority = readConstitutionAuthority(release.authority, state.before_version ?? 0);
  const app = Bun.spawn([process.execPath, "run", join(active.directory, "backend", "src", "index.ts")], {
    cwd: active.directory, stdin: "ignore", stdout: "inherit", stderr: "inherit",
    env: { ...process.env, MAO_BUILD_REVISION: active.revision, FACTORY_ROOT: release.factoryRoot,
      MAO_WEB_DIST: join(active.directory, "frontend", "dist"), MAO_CONSTITUTION_AUTHORITY_DIR: release.authority,
      MAO_CONSTITUTION_AUTHORITY_MIN_VERSION: String(authority.entries.length) },
  });
  return app.exited;
}

export async function runMaintenance(directory: string) {
  if (!isAbsolute(directory)) throw new Error("absolute-maintenance-directory-required");
  const root = realpathSync(directory);
  const config = maintenanceRegistration(JSON.parse(readFileSync(join(root, "resources.json"), "utf8")));
  const supervisor = new FactoryMaintenance(root, config);
  try {
    for (;;) {
      await supervisor.tick();
      await wait(config.intervalMs ?? 5000);
    }
  } finally { supervisor.close(); }
}
