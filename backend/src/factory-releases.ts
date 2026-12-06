import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { digestFileSync, SystemClock, type Clock } from "./legacy/foundation";
import { ManagedDatabase } from "./sqlite";
import { readConfiguredConstitutionAuthority, readConstitutionAuthority } from "./constitution-authority";

/** This inventory and its attestation files belong to the host deployment, outside writable release slots. */
export interface ReleaseRegistration {
  resource: string;
  inventory: string;
  initial: string;
  authority: string;
}
export const revisionPattern = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function releaseHealth() {
  const revision = process.env.MAO_BUILD_REVISION;
  try {
    return { ok: true, service: "mao-control-plane", buildRevision: revision && revisionPattern.test(revision) ? revision : null,
      constitutionVersion: readConfiguredConstitutionAuthority()?.entries.length ?? 0 };
  } catch { return { ok: false, service: "mao-control-plane", buildRevision: null, constitutionVersion: null }; }
}
export function releaseManifest(reg: ReleaseRegistration, revision: string) {
  if (!revisionPattern.test(revision) || !isAbsolute(reg.inventory) || !isAbsolute(reg.authority)) throw new Error("invalid-release-registration");
  const root = realpathSync(reg.inventory);
  const receipt = join(root, revision + ".json");
  if (!existsSync(receipt) || !lstatSync(receipt).isFile() || realpathSync(receipt) !== receipt) throw new Error("release-attestation-missing");
  const manifest = JSON.parse(readFileSync(receipt, "utf8"));
  if (manifest.revision !== revision || manifest.verified !== true || !isAbsolute(manifest.directory)
    || !lstatSync(manifest.directory).isDirectory() || typeof manifest.checkpoint !== "string" || !manifest.checkpoint || manifest.rollbackCompatible !== true) throw new Error("release-acceptance-incomplete");
  const directory = realpathSync(manifest.directory);
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error("release-files-missing");
  const checked = new Set<string>();
  for (const entry of manifest.files) {
    if (!entry || typeof entry.path !== "string" || !/^[A-Za-z0-9._/@+-]+$/.test(entry.path)
        || entry.path.split("/").some((part: string) => !part || part === "." || part === "..")) throw new Error("release-file-invalid");
    const file = resolve(directory, entry.path);
    if (checked.has(entry.path) || !lstatSync(file).isFile() || relative(directory, realpathSync(file)) !== entry.path.split("/").join(sep)
      || digestFileSync(file) !== entry.digest) throw new Error("release-digest-mismatch");
    checked.add(entry.path);
  }
  for (const required of [
    "backend/src/index.ts", "backend/src/cli.ts", "backend/src/legacy/factoryctl.ts",
    "backend/src/browser-host.mjs", "backend/src/operator-machine-client.mjs",
    "deploy/mao-foreman.Containerfile", "spec/mrl/constitution/invariants.mrl",
    "node_modules/rebrowser-puppeteer-core/package.json", "frontend/dist/index.html",
  ]) {
    if (!checked.has(required)) throw new Error("release-entry-missing");
  }
  return { revision, directory, checkpoint: manifest.checkpoint as string };
}

export class FactoryReleases {
  constructor(private readonly db: ManagedDatabase, private readonly reg: ReleaseRegistration, private readonly clock: Clock = new SystemClock()) {
    releaseManifest(reg, reg.initial);
    this.db.exec("CREATE TABLE IF NOT EXISTS release_state(singleton INTEGER PRIMARY KEY, active TEXT NOT NULL, previous TEXT, request_id TEXT, pending TEXT, before_version INTEGER, phase TEXT NOT NULL, phase_at INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS release_requests(id TEXT PRIMARY KEY, candidate TEXT NOT NULL, phase TEXT NOT NULL, checkpoint TEXT NOT NULL)");
    if (!this.db.query<{ name: string }>("PRAGMA table_info(release_requests)").all().some(column => column.name === "detail")) {
      this.db.exec("ALTER TABLE release_requests ADD COLUMN detail TEXT");
    }
    this.db.query("INSERT OR IGNORE INTO release_state(singleton,active,phase) VALUES(1,?,'verified')").run(reg.initial);
  }

  state() {
    return this.db.query<{ active: string; previous: string | null; pending: string | null; request_id: string | null; phase: string; phase_at: number; before_version: number | null }>("SELECT * FROM release_state WHERE singleton=1").get()!;
  }

  status() {
    return { ...this.state(), lastRequest: this.db.query<{ id: string; candidate: string; phase: string; detail: string | null }>(
      "SELECT id,candidate,phase,detail FROM release_requests ORDER BY rowid DESC LIMIT 1").get() };
  }

  request(id: string, revision: string, expected: string, rollback = false) {
    if (!revisionPattern.test(revision) || !revisionPattern.test(expected)) throw new Error("release-revision-invalid");
    return this.db.transaction(() => {
      const prior = this.db.query<{candidate: string;phase: string}>("SELECT candidate,phase FROM release_requests WHERE id=?").get(id);
      if (prior) {
        if (prior.candidate !== revision) throw new Error("release-request-conflict");
        return prior;
      }
      const state = this.state();
      if (expected !== state.active || !["verified", "rolled_back"].includes(state.phase)) throw new Error("release-base-changed");
      if (rollback && state.previous !== revision) throw new Error("release-rollback-missing");
      const anchor = readConstitutionAuthority(this.reg.authority, state.before_version ?? 0);
      const phase = state.active === revision ? "verified" : "preparing";
      this.db.query("INSERT INTO release_requests(id,candidate,phase,checkpoint) VALUES(?,?,?,'')").run(id, revision, phase);
      if (phase === "preparing") this.db.query("UPDATE release_state SET pending=?,request_id=?,before_version=?,phase=?,phase_at=? WHERE singleton=1")
        .run(revision, id, anchor.entries.length, phase, this.clock.now().getTime());
      return {candidate: revision, phase};
    }).immediate();
  }

  prepared(checkpoint: string) {
    this.db.transaction(() => {
      const state = this.state();
      if (state.phase !== "preparing" || !state.pending) return;
      const anchor = readConstitutionAuthority(this.reg.authority, state.before_version ?? 0);
      releaseManifest(this.reg, state.pending);
      this.db.query("UPDATE release_requests SET checkpoint=?,phase='switching' WHERE id=?").run(checkpoint, state.request_id);
      this.db.query("UPDATE release_state SET previous=active,active=pending,phase='switching',phase_at=?,before_version=? WHERE singleton=1")
        .run(this.clock.now().getTime(), anchor.entries.length);
    }).immediate();
  }

  finish(expectedPhase: string, phase: string) {
    return this.db.transaction(() => {
      const state = this.state();
      if (state.phase !== expectedPhase) return false;
      const anchor = readConstitutionAuthority(this.reg.authority, state.before_version ?? 0);
      const next = phase === "reverting" ? state.previous : state.active;
      if (!next) throw new Error("release-rollback-missing");
      const terminal = ["verified", "rolled_back", "unresolved"].includes(phase);
      this.db.query("UPDATE release_state SET phase=?,active=?,pending=?,phase_at=?,before_version=? WHERE singleton=1")
        .run(phase, next, terminal ? null : state.pending, this.clock.now().getTime(), anchor.entries.length);
      this.db.query("UPDATE release_requests SET phase=? WHERE id=?").run(phase,state.request_id);
      return true;
    }).immediate();
  }

  failPreparation(reason: string) {
    this.db.transaction(() => {
      const state = this.state();
      if (state.phase !== "preparing") return;
      this.db.query("UPDATE release_requests SET phase='failed',detail=? WHERE id=?").run(reason, state.request_id);
      this.db.query("UPDATE release_state SET pending=NULL,phase='verified',phase_at=? WHERE singleton=1").run(this.clock.now().getTime());
    }).immediate();
  }
}
