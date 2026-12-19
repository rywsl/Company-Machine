import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { copyFile, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { Database } from "bun:sqlite";
import { resolveGitExecutable } from "../runtime/git";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, randomUuid, SystemClock, utcIso, type Clock } from "./legacy/foundation";
import { readGovernedRegistry } from "./legacy/registry-config";
import { holdRestoredWork, maintenanceDrain } from "./backup-recovery";
import { ManagedDatabase } from "./sqlite";
import { assertAllowedTable } from "./sql";
import { LocalMachineGit } from "./machine-git-local";
import { readGitBundle } from "./machine-git-pack";
import { collectManagementRoots } from "./management-retention";
import { resolveStorageProviderConfig } from "./providers";
import { assertIndependentConstitutionAuthority } from "./constitution-authority";

const format = "mao-backup/bun/1";
const manifestName = "manifest.json";
const factoryName = "factory.db";
const businessName = "business.db";
const bundleName = "registry.bundle";
const machineBundle=/^machine-bundles\/([a-f0-9]{64})\.(bundle|empty)$/;
const hashPattern = /^sha256:[0-9a-f]{64}$/;
const casPattern = /^cas\/sha256\/([0-9a-f]{2})\/([0-9a-f]{62})$/;

type BackupOptions = { root: string; businessDatabase?: string; withLogs?: boolean; by?: string; registry?: string; clock?: Clock };
type BackupFile = { path: string; sha256: string; size: number };
type ObjectFormat = "sha1" | "sha256";
type RegistryBundle = {
  bundle: typeof bundleName;
  head: string | null;
  head_oid: string;
  object_format: ObjectFormat;
  refs: Record<string, string>;
};
type BackupManifest = {
  format: typeof format;
  created_at: string;
  by: string;
  databases: { factory: typeof factoryName; business: typeof factoryName | typeof businessName | null };
  files: BackupFile[];
  secrets: string[];
  with_logs: boolean;
  registry?: RegistryBundle;
};
type Problem = { kind: string; path: string };
type Verification = { ok: boolean; problems: Problem[] };

function stat(path: string): ReturnType<typeof lstatSync> | undefined {
  try { return lstatSync(path); }
  catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  }
}

function regularFile(path: string): boolean {
  return Boolean(stat(path)?.isFile());
}

function availableTarget(target: string): void {
  const info = stat(target);
  if (info && (!info.isDirectory() || readdirSync(target).length > 0)) {
    throw new FactoryError("BACKUP_TARGET_NOT_EMPTY", "备份或恢复目标非空", { path: target });
  }
}

function stageBeside(target: string): string {
  availableTarget(target);
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `.${basename(target)}-`));
}

async function retryWindowsFileOperation(operation: () => void): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try { operation(); return; }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (process.platform !== "win32" || attempt === 6 || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES" && code !== "ENOTEMPTY")) throw error;
      // A Git subprocess or Windows file scanner can briefly hold a directory open after checkout.
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}

async function publish(stage: string, target: string): Promise<void> {
  await retryWindowsFileOperation(() => {
    availableTarget(target);
    if (stat(target)) rmdirSync(target);
    renameSync(stage, target);
  });
}

async function removeStage(stage: string): Promise<void> {
  if (process.platform === "win32" && stat(stage)?.isDirectory()) {
    // Git packs are read-only on Windows, which prevents Bun from deleting a failed staging tree.
    for (const relative of listTree(stage).files) {
      const path = join(stage, relative);
      const info = stat(path);
      if (info?.isFile() && (info.mode & 0o200) === 0) chmodSync(path, info.mode | 0o200);
    }
  }
  await retryWindowsFileOperation(() => rmSync(stage, { recursive: true, force: true }));
}

async function discardStage(stage: string, error: unknown): Promise<never> {
  try { await removeStage(stage); }
  catch (cleanupError) {
    throw new Error(`${String(error)}\nUnable to remove the backup staging directory: ${String(cleanupError)}`, { cause: error });
  }
  throw error;
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function underPath(root: string, child: string): boolean {
  return samePath(root, child) || samePath(child.slice(0, root.length + 1), root + sep);
}

function listTree(root: string, relativeRoot = ""): { files: string[]; links: string[] } {
  const files: string[] = [];
  const links: string[] = [];
  function visit(path: string): void {
    const absolute = join(root, path);
    const info = stat(absolute);
    if (!info) return;
    if (info.isFile()) files.push(path);
    else if (info.isDirectory()) {
      for (const name of readdirSync(absolute) as string[]) visit(path ? `${path}/${name}` : name);
    } else links.push(path);
  }
  visit(relativeRoot);
  return { files, links };
}

function safePath(path: string): boolean {
  return path.split("/").every((part) => part.length > 0 && part !== "." && part !== ".."
    && !/[<>:"\\|?*\x00-\x1f]/.test(part) && !/[ .]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function allowedPath(path: string, withLogs: boolean): boolean {
  if (!safePath(path)) return false;
  if (path === factoryName || path === businessName || machineBundle.test(path) || casPattern.test(path)) return true;
  if (!withLogs || /(?:^|\/)(?:console\.token|vault\.(?:key|json)|\.env)(?:\/|$)/i.test(path) || /(?:^|\/)secrets\/values(?:\/|$)/i.test(path)) return false;
  return /^logs\/(?:jobs\/[^/]+\/[^/]+|foreman\/sessions\/[^/]+)\/.+/.test(path);
}

function openReadonly(path: string): ManagedDatabase {
  const db = new ManagedDatabase(path, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function tables(db: Database): Set<string> {
  return new Set(db.query<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").all().map(({ name }) => name));
}

function hasObjectives(db: Database, known: Set<string>): boolean {
  return known.has("objectives") && Boolean(db.query("SELECT 1 FROM objectives LIMIT 1").get()
    || known.has("objective_restore_state") && db.query("SELECT 1 FROM objective_restore_state WHERE singleton=1").get());
}

export function assertObjectiveOperationsResolved(db: Database, known: ReadonlySet<string>): void {
  if (!known.has("execution_origins")) return;
  const hasServiceJournal = known.has("service_operations");
  if (hasServiceJournal) {
    const operation = db.query<{ job_id: string }>(`
      SELECT operation.job_id FROM service_operations AS operation
      JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=operation.job_id
      WHERE operation.state NOT IN ('prepared','completed') LIMIT 1
    `).get();
    if (operation) throw new FactoryError("BACKUP_EXTERNAL_UNRESOLVED", "目标服务操作仍需对账", { job_id: operation.job_id, operation: "service" });
  }
  if (known.has("job_events")) {
    const withoutJournal = hasServiceJournal
      ? "AND NOT EXISTS (SELECT 1 FROM service_operations WHERE job_id=event.job_id)" : "";
    const events = db.query<{ job_id: string; kind: string; data: string }>(`
      SELECT event.job_id,event.kind,event.data FROM job_events AS event
      JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=event.job_id
      WHERE event.kind IN ('service.submit.started','service.submit','service.fetch') ${withoutJournal} ORDER BY event.job_id,event.seq
    `).all();
    const pending = new Map<string, "started" | "submitted">();
    for (const { job_id, kind, data } of events) {
      const operation = pending.get(job_id);
      if (kind === "service.submit.started" && !operation) pending.set(job_id, "started");
      else if (kind === "service.submit" && operation !== "submitted") {
        const { task_id } = JSON.parse(data);
        pending.set(job_id, typeof task_id === "string" && task_id ? "submitted" : "started");
      } else if (kind === "service.fetch" && operation === "submitted") pending.delete(job_id);
      else if (kind !== "service.fetch") {
        throw new FactoryError("BACKUP_EXTERNAL_UNRESOLVED", "目标服务操作仍需对账", { job_id, operation: "service" });
      }
    }
    for (const job_id of pending.keys()) {
      throw new FactoryError("BACKUP_EXTERNAL_UNRESOLVED", "目标服务操作仍需对账", { job_id, operation: "service" });
    }
  }
  if (known.has("receipts")) {
    const receipt = db.query<{ id: string; job_id: string }>(`
      SELECT receipt.id,receipt.job_id FROM receipts AS receipt
      JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=receipt.job_id
      WHERE receipt.status IN ('claimed','published','failed') ORDER BY receipt.id LIMIT 1
    `).get();
    if (receipt) throw new FactoryError("BACKUP_EXTERNAL_UNRESOLVED", "目标 Sink 回执仍需核验", { job_id: receipt.job_id, receipt_id: receipt.id, operation: "sink" });
  }
}

function objectiveSourceBarrier(source: string, at: string): ManagedDatabase | undefined {
  if (!regularFile(source)) return undefined;
  const reader = openReadonly(source);
  try {
    if (!hasObjectives(reader, tables(reader))) return undefined;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "SQLITE_NOTADB" || code === "SQLITE_CORRUPT") sourceCorrupt(source);
    throw error;
  } finally { reader.close(); }

  const db = new ManagedDatabase(source);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    const known = tables(db);
    assertObjectiveOperationsResolved(db, known);
    if (known.has("jobs") && db.query("SELECT id FROM jobs WHERE state IN ('PROVISIONING','RUNNING','GATING') LIMIT 1").get()) {
      throw new FactoryError("BACKUP_BUSY", "目标检查点需要先停止执行中的 Job", { resource: "jobs" });
    }
    if (known.has("instances") && db.query("SELECT id FROM instances WHERE state<>'stopped' LIMIT 1").get()) {
      throw new FactoryError("BACKUP_BUSY", "目标检查点需要先停止服务实例", { resource: "instances" });
    }
    if ((known.has("objective_dispatches") && db.query("SELECT 1 FROM objective_dispatches WHERE state='claimed' AND claim_until>? LIMIT 1").get(at))
      || (known.has("objective_closeout_claims") && db.query("SELECT 1 FROM objective_closeout_claims WHERE claim_until>? LIMIT 1").get(at))) {
      throw new FactoryError("BACKUP_BUSY", "目标检查点需要先结束有效的目标认领", { resource: "objectives" });
    }
    if (known.has("objective_cycle_inboxes") && known.has("foreman_outbox")) {
      // Match the Foreman claim recovery cutoff in the async control plane.
      const cutoff = utcIso(new Date(Date.parse(at) - 15 * 60_000));
      const planner = db.query(`
        SELECT 1 FROM foreman_outbox AS message JOIN objective_cycle_inboxes AS objective ON objective.inbox_id=message.id
        WHERE message.status='claimed' AND (message.claimed_at IS NULL OR message.claimed_at>=?) LIMIT 1
      `).get(cutoff);
      if (planner) throw new FactoryError("BACKUP_BUSY", "目标检查点需要先结束 Foreman 计划认领", { resource: "objective-planner" });
    }
    return db;
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code === "SQLITE_BUSY") {
      throw new FactoryError("BACKUP_BUSY", "SQLite 暂时无法取得目标检查点写屏障", { path: source });
    }
    throw error;
  }
}

async function inspectDatabase(root: string, name: string, source=root) {
  const db = openReadonly(join(root, name));
  try {
    const integrity = db.query<{ integrity_check: string }>("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("SQLite integrity check failed");
    const known = tables(db);
    const objectives = hasObjectives(db, known);
    const liveBlobs = known.has("payload_files") && known.has("beans") ? db.query<{ digest: string }>(`
      SELECT DISTINCT p.digest FROM payload_files p JOIN beans b ON b.id=p.bean_id WHERE b.expired_at IS NULL
    `).all().map(({ digest }) => digest) : [];
    if (known.has("intake_uploads") && known.has("project_sources")) {
      const uploaded = db.query<{ digest: string }>(`
        SELECT DISTINCT upload.digest FROM project_sources AS source
        JOIN intake_uploads AS upload ON upload.digest = substr(source.file_ref, 7)
        WHERE source.kind = 'uploaded_file' AND source.file_ref GLOB 'cas://sha256:*'
      `).all();
      for (const { digest } of uploaded) liveBlobs.push(digest);
    }
    if (known.has("artifact_file_grants") && known.has("artifacts")) {
      const files = db.query<{ digest: string }>(`
        SELECT DISTINCT grant.digest FROM artifact_file_grants AS grant
        JOIN artifacts AS artifact ON artifact.id=grant.artifact_id
      `).all();
      for (const { digest } of files) liveBlobs.push(digest);
    }
    if (objectives && known.has("async_registry_files") && known.has("runs")) {
      const snapshots = db.query<{ files: string }>(`
        SELECT files FROM async_registry_files AS snapshot WHERE EXISTS (
          SELECT 1 FROM runs
          WHERE runs.epoch=snapshot.epoch AND runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING')
            AND json_extract(runs.trigger,'$.on')='objective'
        )
      `).all();
      for (const { files } of snapshots) {
        const digests: unknown = JSON.parse(files);
        if (!object(digests)) throw new Error("invalid Registry manifest");
        for (const digest of Object.values(digests)) {
          if (typeof digest !== "string" || !hashPattern.test(digest)) throw new Error("invalid Registry digest");
          liveBlobs.push(digest);
        }
      }
    }
    // Read the snapshot, never a newer set of pointers from the live database.
    const reader={get:async(digest:string)=>{
      if(!hashPattern.test(digest))return sourceCorrupt(name);
      const path=join(source,"cas","sha256",digest.slice(7,9),digest.slice(9));
      if(!regularFile(path)) return sourceCorrupt(digest);
      return new Uint8Array(await Bun.file(path).arrayBuffer());
    }};
    const roots=await collectManagementRoots(db,reader);
    for (const digest of roots.required) liveBlobs.push(digest);
    const secrets = known.has("secret_requests") ? db.query<{ name: string }>("SELECT DISTINCT name FROM secret_requests").all().map(({ name }) => name) : [];
    return { liveBlobs, secrets, hasBusiness: known.has("business_systems"), objectives };
  } finally { db.close(); }
}

function snapshotDatabase(source: string, target: string): void {
  if (!regularFile(source)) throw new FactoryError("BACKUP_SOURCE_MISSING", "找不到可备份的 SQLite 数据库", { path: source });
  const db = openReadonly(source);
  try {
    db.query("VACUUM INTO ?").run(target);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") throw new FactoryError("BACKUP_BUSY", "SQLite 暂时无法取得快照", { path: source });
    if (code === "SQLITE_NOTADB" || code === "SQLITE_CORRUPT") sourceCorrupt(source);
    throw error;
  } finally { db.close(); }
}

function assertSqliteBackupProvider(): void {
  const config = resolveStorageProviderConfig();
  if (config.state !== "sqlite") {
    throw new FactoryError("BACKUP_UNSUPPORTED", "文件级 SQLite 备份不能用于远程状态 provider", { provider: config.state });
  }
}

function sourceCorrupt(path: string): never {
  throw new FactoryError("BACKUP_SOURCE_CORRUPT", "源数据库或仓库文件无法备份", { path });
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  const buffer = new Uint8Array(256 * 1024);
  // An explicitly closed descriptor lets Windows rename the staging directory immediately.
  const file = await open(path, "r");
  try {
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
  return `sha256:${hash.digest("hex")}`;
}

async function describeFile(root: string, path: string): Promise<BackupFile> {
  const absolute = join(root, path);
  const info = stat(absolute);
  if (!info?.isFile()) return sourceCorrupt(path);
  return { path, sha256: await digestFile(absolute), size: info.size };
}

async function copyBackupFile(source: string, stage: string, path: string): Promise<BackupFile> {
  if (!regularFile(source)) return sourceCorrupt(path);
  const target = join(stage, path);
  mkdirSync(dirname(target), { recursive: true });
  await copyFile(source, target);
  const item = await describeFile(stage, path);
  const cas = casPattern.exec(path);
  if (cas && item.sha256 !== `sha256:${cas[1]}${cas[2]}`) return sourceCorrupt(path);
  return item;
}

function logFiles(root: string): Array<{ source: string; path: string }> {
  const files: Array<{ source: string; path: string }> = [];
  for (const prefix of ["jobs", "foreman/sessions"]) {
    const prefixPath = join(root, prefix);
    if (!stat(prefixPath)?.isDirectory() || (prefix.startsWith("foreman/") && !stat(join(root, "foreman"))?.isDirectory())) continue;
    for (const first of readdirSync(prefixPath) as string[]) {
      if (!stat(join(prefixPath, first))?.isDirectory()) continue;
      const attempts = prefix === "jobs" ? readdirSync(join(prefixPath, first)) as string[] : [""];
      for (const attempt of attempts) {
        if (!stat(join(prefixPath, first, attempt))?.isDirectory()) continue;
        const logs = join(prefixPath, first, attempt, "logs");
        const archivePrefix = ["logs", prefix, first, attempt].filter(Boolean).join("/");
        for (const name of listTree(logs).files) {
          const path = `${archivePrefix}/${name}`;
          if (allowedPath(path, true)) files.push({ source: join(logs, name), path });
        }
      }
    }
  }
  return files;
}

function secretNames(root: string): string[] {
  const parent = join(root, "secrets");
  const path = join(parent, "manifest.json");
  if (!stat(parent)?.isDirectory() || !regularFile(path)) return [];
  try {
    const names: unknown = JSON.parse(readFileSync(path, "utf8"));
    return object(names) ? Object.keys(names) : [];
  } catch { return []; }
}

type GitProcess = { exited: Promise<number>; stdout: ReadableStream; stderr: ReadableStream; kill(signal?: number): void };

async function git(cwd: string, args: string[], allowedExit = [0]): Promise<string> {
  const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    !/^GIT_/i.test(entry[0]) && typeof entry[1] === "string"));
  const argv = [resolveGitExecutable(), "-C", cwd, ...args];
  const bun = Bun as unknown as { spawn(argv: string[], options: Record<string, unknown>): GitProcess };
  let child: GitProcess;
  try {
    child = bun.spawn(argv, {
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
      env: {
        ...environment,
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0",
      },
    });
  } catch (error) {
    throw new FactoryError("GIT_FAILED", "无法启动 Git", { command: args[0], reason: error instanceof Error ? error.message : String(error) });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(9); }, 120_000);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    if (timedOut || !allowedExit.includes(code)) {
      throw new FactoryError("GIT_FAILED", timedOut ? "Git 命令超时" : "Git 命令失败", { command: args[0], stderr: stderr.trim().slice(0, 4000) });
    }
    return stdout.trimEnd();
  } finally { clearTimeout(timer); }
}

function referenceMap(text: string): Record<string, string> {
  const refs: Array<[string, string]> = [];
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const match = /^([0-9a-f]{40}|[0-9a-f]{64}) (HEAD|refs\/\S+)$/.exec(line);
    if (!match) throw new FactoryError("GIT_FAILED", "Git 引用列表格式不合法");
    refs.push([match[2], match[1]]);
  }
  return Object.fromEntries(refs);
}

async function createRegistryBundle(directory: string, stage: string): Promise<RegistryBundle> {
  const source = resolve(directory);
  if (!stat(source)?.isDirectory()) throw new FactoryError("BACKUP_SOURCE_MISSING", "找不到 Registry 仓库目录", { path: source });
  const isBare = await git(source, ["rev-parse", "--is-bare-repository"]);
  const root = await git(source, ["rev-parse", isBare === "true" ? "--absolute-git-dir" : "--show-toplevel"]);
  if (!samePath(source, resolve(root))) {
    // Git may expand the Windows short spelling of the same directory.
    const sourceEntry = statSync(source, { bigint: true });
    const rootEntry = statSync(root, { bigint: true });
    if (sourceEntry.ino === 0n || sourceEntry.ino !== rootEntry.ino || sourceEntry.dev !== rootEntry.dev) {
      throw new FactoryError("BACKUP_SOURCE_INVALID", "请选择 Registry Git 仓库的根目录", { path: source });
    }
  }
  const objectFormat = await git(source, ["rev-parse", "--show-object-format"]);
  if (objectFormat !== "sha1" && objectFormat !== "sha256") throw new FactoryError("BACKUP_UNSUPPORTED", "Registry 使用不受支持的 Git 对象格式", { path: source });
  const head = await git(source, ["symbolic-ref", "--quiet", "HEAD"], [0, 1]) || null;
  const headOid = await git(source, ["rev-parse", "--verify", "HEAD"]);
  const bundlePath = join(stage, bundleName);
  await git(source, ["bundle", "create", bundlePath, "--all", "HEAD"]);
  const { HEAD: capturedHead, ...refs } = referenceMap(await git(source, ["bundle", "list-heads", bundlePath]));
  if (capturedHead !== headOid || (head && refs[head] !== headOid) || (await git(source, ["symbolic-ref", "--quiet", "HEAD"], [0, 1]) || null) !== head) {
    throw new FactoryError("BACKUP_BUSY", "Registry 的 HEAD 在备份期间发生变化", { path: source });
  }
  return { bundle: bundleName, head, head_oid: headOid, object_format: objectFormat, refs };
}

function validRegistryBundle(value: unknown): value is RegistryBundle {
  if (!object(value) || value.bundle !== bundleName || (value.object_format !== "sha1" && value.object_format !== "sha256")) return false;
  const oid = value.object_format === "sha1" ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/;
  if (typeof value.head_oid !== "string" || !oid.test(value.head_oid) || !object(value.refs)) return false;
  if (!Object.entries(value.refs).every(([name, id]) => /^refs\/\S+$/.test(name) && typeof id === "string" && oid.test(id))) return false;
  return value.head === null || (typeof value.head === "string" && value.refs[value.head] === value.head_oid);
}

async function verifyRegistryBundle(path: string, registry: RegistryBundle): Promise<boolean> {
  const temporary = mkdtempSync(join(tmpdir(), "mao-bundle-"));
  try {
    await git(temporary, ["init", "--bare", "--template=", `--object-format=${registry.object_format}`]);
    await git(temporary, ["bundle", "verify", path]);
    const refs = referenceMap(await git(temporary, ["bundle", "list-heads", path]));
    return canonicalJson(refs) === canonicalJson({ ...registry.refs, HEAD: registry.head_oid });
  } catch { return false; }
  finally { await retryWindowsFileOperation(() => rmSync(temporary, { recursive: true, force: true })); }
}

async function restoreRegistryBundle(stage: string, registry: RegistryBundle): Promise<void> {
  const directory = join(stage, "registry");
  const bundle = join(stage, bundleName);
  mkdirSync(directory);
  await git(directory, ["init", "--template=", `--object-format=${registry.object_format}`]);
  const refspecs = Object.keys(registry.refs).length ? ["+refs/*:refs/*", "HEAD"] : ["HEAD"];
  await git(directory, ["fetch", "--update-head-ok", "--no-recurse-submodules", "--no-tags", "--no-auto-gc", "--no-write-fetch-head", bundle, ...refspecs]);
  if (registry.head) {
    await git(directory, ["symbolic-ref", "HEAD", registry.head]);
    await git(directory, ["reset", "--hard", registry.head_oid]);
  } else {
    await git(directory, ["checkout", "--detach", "--no-recurse-submodules", registry.head_oid]);
  }
  const refs = referenceMap(await git(directory, ["for-each-ref", "--format=%(objectname) %(refname)"]));
  const head = await git(directory, ["rev-parse", "--verify", "HEAD"]);
  if (head !== registry.head_oid || canonicalJson(refs) !== canonicalJson(registry.refs)) {
    throw new FactoryError("BACKUP_CORRUPT", "恢复后的 Registry 引用不一致", { path: bundleName });
  }
}

export async function createBackup(options: BackupOptions, destination: string): Promise<BackupManifest> {
  assertSqliteBackupProvider();
  const root = resolve(options.root);
  const target = resolve(destination);
  const factory = join(root, factoryName);
  const configuredBusiness = options.businessDatabase && resolve(options.businessDatabase);
  assertIndependentConstitutionAuthority(root, target, ...(options.registry ? [options.registry] : []),
    ...(configuredBusiness && options.businessDatabase !== ":memory:" ? [configuredBusiness] : []));
  if (options.businessDatabase === ":memory:") throw new FactoryError("BACKUP_UNSUPPORTED", "内存数据库没有可备份的文件");
  if (underPath(join(root, "machine-git"), target) || underPath(join(root, "cas"), target) || underPath(join(root, "jobs"), target) || underPath(join(root, "foreman"), target)) {
    throw new FactoryError("BACKUP_TARGET_INVALID", "备份目录必须独立于仓库和执行目录", { path: target });
  }
  const source = regularFile(factory) ? factory : configuredBusiness ?? factory;
  const split = Boolean(configuredBusiness && !samePath(source, configuredBusiness));
  const stage = stageBeside(target);
  const clock = options.clock ?? new SystemClock();
  const barriers = new Map<string, ManagedDatabase>();
  try {
    const databases = [[factoryName, source], ...(split && configuredBusiness ? [[businessName, configuredBusiness]] : [])];
    const checkpointAt = utcIso(clock.now());
    for (const [name, path] of databases) {
      const barrier = objectiveSourceBarrier(path, checkpointAt);
      if (barrier) barriers.set(name, barrier);
    }
    for (const [name, path] of databases) snapshotDatabase(path, join(stage, name));
    const files: BackupFile[] = [];
    const needed = new Set<string>();
    const secretSet = new Set(secretNames(root));
    let hasBusiness = false;
    for (const [name] of databases) {
      let summary;
      try { summary = await inspectDatabase(stage, name, root); } catch { return sourceCorrupt(name); }
      if (summary.objectives && !barriers.has(name)) {
        throw new FactoryError("BACKUP_BUSY", "检查点开始后出现了目标状态", { database: name });
      }
      if (name === businessName && !summary.hasBusiness) return sourceCorrupt(configuredBusiness ?? name);
      for (const secret of summary.secrets) secretSet.add(secret);
      for (const digest of summary.liveBlobs) needed.add(digest);
      hasBusiness ||= summary.hasBusiness;
      files.push(await describeFile(stage, name));
    }
    const casDir = join(root, "cas");
    if (stat(casDir)?.isDirectory()) {
      for (const path of listTree(root, "cas/sha256").files.filter((file) => casPattern.test(file))) {
        const item = await copyBackupFile(join(root, path), stage, path);
        files.push(item);
        needed.delete(item.sha256);
      }
    }
    for (const digest of needed) return sourceCorrupt(digest);
    const bare=join(root,"machine-git");
    if(stat(bare)){
      if(!stat(bare)?.isDirectory()||listTree(bare).links.length) return sourceCorrupt("machine-git");
      for(const key of readdirSync(bare) as string[]) {
        if(!/^[a-f0-9]{64}$/.test(key)) continue;
        const repository=new LocalMachineGit(join(bare,key));
        const refs=await repository.refs();
        const bytes=await repository.bundle([]);
        if(bytes){
          const parsed=readGitBundle(bytes);
          if(canonicalJson([...refs].sort())!==canonicalJson([...parsed.refs].sort()))return sourceCorrupt(key);
          await repository.reachable(parsed.refs,parsed.objects);
        } else if(refs.size||!regularFile(join(bare,key,"HEAD")))return sourceCorrupt(key);
        // An unborn branch has no valid Git bundle. Its marker distinguishes it from a lost repository.
        const path="machine-bundles/"+key+(bytes?".bundle":".empty");
        mkdirSync(join(stage,"machine-bundles"),{recursive:true});
        await Bun.write(join(stage,path),bytes??new Uint8Array());
        files.push(await describeFile(stage,path));
      }
    }
    if (options.withLogs) {
      for (const { source: log, path } of logFiles(root)) files.push(await copyBackupFile(log, stage, path));
    }
    const registryRoot = options.registry ?? readGovernedRegistry(root)?.registry;
    const registry = registryRoot ? await createRegistryBundle(registryRoot, stage) : undefined;
    if (registry) files.push(await describeFile(stage, bundleName));
    files.sort((a, b) => a.path.localeCompare(b.path, "en"));
    const manifest: BackupManifest = {
      format, created_at: utcIso(clock.now()), by: options.by ?? "human", files,
      databases: { factory: factoryName, business: split ? businessName : hasBusiness ? factoryName : null },
      secrets: [...secretSet].sort(), with_logs: Boolean(options.withLogs),
      ...(registry ? { registry } : {}),
    };
    await Bun.write(join(stage, manifestName), `${canonicalJson(manifest)}\n`);
    await publish(stage, target);
    return manifest;
  } catch (error) { return discardStage(stage, error); }
  finally { for (const barrier of barriers.values()) barrier.close(); }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readManifest(root: string): Promise<BackupManifest | undefined> {
  const path = join(root, manifestName);
  if (!stat(root)?.isDirectory() || !regularFile(path)) return undefined;
  try {
    const value: unknown = JSON.parse(await Bun.file(path).text());
    if (!object(value) || value.format !== format || typeof value.created_at !== "string" || typeof value.by !== "string"
      || typeof value.with_logs !== "boolean" || !Array.isArray(value.secrets) || value.secrets.some((key) => typeof key !== "string")
      || !object(value.databases) || value.databases.factory !== factoryName || ![factoryName, businessName, null].includes(value.databases.business as string | null)
      || (value.registry !== undefined && !validRegistryBundle(value.registry))
      || !Array.isArray(value.files)) return undefined;
    const names = new Set<string>();
    for (const item of value.files) {
      if (!object(item) || typeof item.path !== "string" || (item.path !== bundleName && !allowedPath(item.path, value.with_logs)) || names.has(item.path.toLowerCase())
        || typeof item.sha256 !== "string" || !hashPattern.test(item.sha256) || typeof item.size !== "number" || !Number.isSafeInteger(item.size) || item.size < 0) return undefined;
      const machine=machineBundle.exec(item.path);
      if(machine && (machine[2]==="empty" && item.size!==0 ||
        names.has("machine-bundles/"+machine[1]+(machine[2]==="empty"?".bundle":".empty"))))return undefined;
      names.add(item.path.toLowerCase());
    }
    if (!names.has(factoryName) || names.has(businessName) !== (value.databases.business === businessName) || names.has(bundleName) !== (value.registry !== undefined)) return undefined;
    return value as BackupManifest;
  } catch { return undefined; }
}

export async function verifyBackup(destination: string): Promise<Verification> {
  const root = resolve(destination);
  const manifest = await readManifest(root);
  if (!manifest) return { ok: false, problems: [{ kind: "manifest", path: manifestName }] };
  return verifyManifest(root, manifest);
}

async function verifyManifest(root: string, manifest: BackupManifest): Promise<Verification> {
  const tree = listTree(root);
  const actual = new Set(tree.files);
  const listed = new Set(manifest.files.map(({ path }) => path));
  const valid = new Set<string>();
  const problems: Problem[] = tree.links.map((path) => ({ kind: "link", path }));
  for (const path of actual) if (path !== manifestName && !listed.has(path)) problems.push({ kind: "extra", path });
  for (const entry of manifest.files) {
    if (!actual.has(entry.path)) { problems.push({ kind: "missing", path: entry.path }); continue; }
    const current = await describeFile(root, entry.path);
    const cas = casPattern.exec(entry.path);
    if (current.sha256 !== entry.sha256 || current.size !== entry.size || (cas && current.sha256 !== `sha256:${cas[1]}${cas[2]}`)) {
      problems.push({ kind: "mismatch", path: entry.path });
    } else valid.add(entry.path);
  }
  const blobPaths = new Set(manifest.files.filter(({ path }) => casPattern.test(path) && valid.has(path)).map(({ sha256 }) => sha256));
  for (const name of [factoryName, businessName].filter((file) => valid.has(file))) {
    try {
      const { liveBlobs, hasBusiness } = await inspectDatabase(root, name);
      if (manifest.databases.business === name && !hasBusiness) problems.push({ kind: "database", path: name });
      for (const digest of liveBlobs) if (!blobPaths.has(digest)) problems.push({ kind: "blob", path: digest });
    } catch { problems.push({ kind: "database", path: name }); }
  }
  for(const path of valid) if(machineBundle.exec(path)?.[2]==="bundle"){
    try {
      const {refs,objects}=readGitBundle(readFileSync(join(root,path)));
      await new LocalMachineGit(root).reachable(refs,objects);
    } catch {problems.push({kind:"bundle",path});}
  }
  if (manifest.registry && valid.has(bundleName) && !await verifyRegistryBundle(join(root, bundleName), manifest.registry)) {
    problems.push({ kind: "bundle", path: bundleName });
  }
  problems.sort((a, b) => a.kind.localeCompare(b.kind, "en") || a.path.localeCompare(b.path, "en"));
  return { ok: problems.length === 0, problems };
}

function restoredPath(path: string): string {
  if (!path.startsWith("logs/")) return path;
  const [, category, folder, id, ...file] = path.split("/");
  return `${category}/${folder}/${id}/logs/${file.join("/")}`;
}

const restoreReason = "restore_needs_acceptance";

function restoreObjectiveBudget(db: Database, known: Set<string>, at: string): void {
  if (!known.has("budget_entries") || !known.has("objective_cycles")) return;
  const open = db.query<{ scope: string; operation_id: string; amount_microusd: number }>(`
    SELECT reserve.scope,reserve.operation_id,reserve.amount_microusd FROM budget_entries AS reserve
    WHERE reserve.kind='reserve' AND reserve.scope GLOB 'objective:*' AND NOT EXISTS (
      SELECT 1 FROM budget_entries AS settled
      WHERE settled.operation_id=reserve.operation_id AND settled.scope=reserve.scope
        AND settled.kind IN ('settle','release','unknown')
    )
  `).all();
  const add = db.query("INSERT INTO budget_entries(id,operation_id,scope,kind,amount_microusd,at) VALUES(?,?,?,?,?,?)");
  const findRun = known.has("objective_dispatches") && known.has("run_requests") && known.has("runs") ? db.query<{
    state: string | null; spent_usd: number | null; run_id: string | null;
  }>(`
    SELECT runs.state,runs.spent_usd,request.run_id FROM objective_dispatches AS dispatch
    JOIN objective_cycles AS cycle ON cycle.id=dispatch.cycle_id
    LEFT JOIN run_requests AS request ON request.cycle_id=dispatch.cycle_id AND request.task_id=dispatch.task_id
    LEFT JOIN runs ON runs.id=request.run_id
    WHERE cycle.objective_id=? AND dispatch.message_id=?
  `) : undefined;
  const findCloseout = db.query("SELECT id FROM objective_cycles WHERE id=? AND objective_id=?");
  for (const { scope, operation_id, amount_microusd } of open) {
    const objectiveId = scope.slice("objective:".length);
    if (amount_microusd === 0 && operation_id.startsWith("objective-closeout:")
      && findCloseout.get(operation_id.slice("objective-closeout:".length), objectiveId)) {
      add.run(randomUuid(), operation_id, scope, "release", 0, at);
    } else if (operation_id.startsWith("objective-run:")) {
      const run = findRun?.get(objectiveId, operation_id.slice("objective-run:".length));
      if (!run) continue;
      const actual = Math.round(Number(run.spent_usd) * 1_000_000);
      if (!run.run_id) add.run(randomUuid(), operation_id, scope, "release", 0, at);
      else if (run.state && ["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.state) && Number.isSafeInteger(actual) && actual >= 0) {
        add.run(randomUuid(), operation_id, scope, "settle", actual, at);
      } else add.run(randomUuid(), operation_id, scope, "unknown", 0, at);
    }
  }
}

function resetObjectiveExecutions(db: Database, known: Set<string>, at: string): void {
  const error = canonicalJson({ code: "RESTORE_CANCELLED" });
  db.exec("CREATE TEMP TABLE restored_objective_runs(id TEXT PRIMARY KEY); CREATE TEMP TABLE restored_objective_jobs(id TEXT PRIMARY KEY)");
  if (known.has("runs")) {
    db.exec(`
      INSERT INTO restored_objective_runs
      SELECT id FROM runs WHERE state IN ('PENDING','RUNNING','FAILING','CANCELLING') AND json_extract(trigger,'$.on')='objective'
    `);
    if (known.has("execution_origins")) db.exec(`
      INSERT OR IGNORE INTO restored_objective_runs
      SELECT runs.id FROM runs JOIN execution_origins AS origin ON origin.kind='run' AND origin.execution_id=runs.id
      WHERE runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING')
    `);
    if (known.has("run_requests")) db.exec(`
      INSERT OR IGNORE INTO restored_objective_runs
      SELECT runs.id FROM runs JOIN run_requests AS request ON request.run_id=runs.id
      WHERE request.cycle_id IS NOT NULL AND runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING')
    `);
  }
  if (known.has("jobs")) {
    if (known.has("execution_origins")) db.exec(`
      INSERT INTO restored_objective_jobs
      SELECT jobs.id FROM jobs JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=jobs.id
      WHERE jobs.state NOT IN ('SEALED','DEAD')
    `);
    if (known.has("run_node_jobs")) db.exec(`
      INSERT OR IGNORE INTO restored_objective_jobs
      SELECT DISTINCT jobs.id FROM jobs JOIN run_node_jobs AS node ON node.job_id=jobs.id
      JOIN restored_objective_runs AS run ON run.id=node.run_id WHERE jobs.state NOT IN ('SEALED','DEAD')
    `);
    db.query(`
      UPDATE jobs SET state='DEAD',error=?,updated_at=? WHERE id IN (SELECT id FROM restored_objective_jobs)
    `).run(error, at);
  }
  if (known.has("runs")) db.query(`
    UPDATE runs SET state='CANCELLED',error=?,reserved_usd=0,updated_at=? WHERE id IN (SELECT id FROM restored_objective_runs)
  `).run(error, at);
  if (known.has("run_nodes")) db.query(`
    UPDATE run_nodes SET state='SKIPPED',error=?,reserved_usd=0,updated_at=?
    WHERE run_id IN (SELECT id FROM restored_objective_runs) AND state IN ('WAITING','SUBMITTED')
  `).run(error, at);
  if (known.has("async_schedule_queue")) db.exec("DELETE FROM async_schedule_queue WHERE job_id IN (SELECT id FROM restored_objective_jobs)");
  if (known.has("async_schedule_claims")) db.exec("DELETE FROM async_schedule_claims WHERE job_id IN (SELECT id FROM restored_objective_jobs)");
  if (known.has("async_dispatches")) db.query(`
    UPDATE async_dispatches SET status='dead',error=?,updated_at=? WHERE job_id IN (SELECT id FROM restored_objective_jobs)
  `).run(error, at);
  if (known.has("approvals")) db.query(`
    UPDATE approvals SET status='denied',decision='deny',decided_by='system',note=?,decided_at=?
    WHERE status='pending' AND job_id IN (SELECT id FROM restored_objective_jobs)
  `).run(restoreReason, at);
}

function resetObjectiveState(db: Database, known: Set<string>, at: string): number | undefined {
  if (!hasObjectives(db, known)) return undefined;
  assertObjectiveOperationsResolved(db, known);
  restoreObjectiveBudget(db, known, at);
  resetObjectiveExecutions(db, known, at);
  if (known.has("objective_cycles")) db.query(`
    UPDATE objective_cycles SET state='failed',checks=json_insert(checks,'$[#]',json(?)),finished_at=?
    WHERE state IN ('discovering','executing')
  `).run(canonicalJson({ reason: restoreReason }), at);
  if (known.has("objective_dispatches")) db.exec(`
    UPDATE objective_dispatches SET state='failed',owner=NULL,claim_until=NULL WHERE state IN ('pending','claimed')
  `);
  if (known.has("objective_closeout_claims")) db.exec("DELETE FROM objective_closeout_claims");
  if (known.has("objective_cycle_inboxes") && known.has("foreman_outbox")) {
    db.query(`
      UPDATE foreman_outbox SET status='cancelled',claimed_at=NULL,completed_at=?,last_event_at=?,
        business_status='failed',business_reason=?
      WHERE status IN ('queued','claimed') AND id IN (SELECT inbox_id FROM objective_cycle_inboxes)
    `).run(at, at, restoreReason);
    const columns = db.query<{ name: string }>("PRAGMA table_info(foreman_outbox)").all();
    if (columns.some(({ name }) => name === "claim_token")) {
      db.query(`
        UPDATE foreman_outbox SET claim_token=NULL
        WHERE status='cancelled' AND business_reason=? AND id IN (SELECT inbox_id FROM objective_cycle_inboxes)
      `).run(restoreReason);
    }
  }
  db.query(`
    UPDATE objectives SET state='paused',active_cycle=NULL,reason=?,updated_at=?
    WHERE state IN ('active','paused') AND json_extract(grant_json,'$.expires_at')>?
  `).run(restoreReason, at, at);
  return beginRestoreGeneration(db);
}

function beginRestoreGeneration(db: Database): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS objective_restore_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), restore_generation INTEGER NOT NULL, accepted_at TEXT, accepted_by TEXT
    )
  `);
  const previous = db.query<{ restore_generation: number }>("SELECT restore_generation FROM objective_restore_state WHERE singleton=1").get();
  const generation = (previous?.restore_generation ?? 0) + 1;
  if (!Number.isSafeInteger(generation) || generation < 1) throw new FactoryError("BACKUP_CORRUPT", "目标恢复代数无效");
  db.query(`
    INSERT INTO objective_restore_state(singleton,restore_generation,accepted_at,accepted_by) VALUES (1,?,NULL,NULL)
    ON CONFLICT(singleton) DO UPDATE SET restore_generation=excluded.restore_generation,accepted_at=NULL,accepted_by=NULL
  `).run(generation);
  return generation;
}

function clearHostState(stage: string, name: string, at: string, historical:boolean): { governed: boolean; restoreGeneration?: number } {
  const db = new ManagedDatabase(join(stage, name));
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const known = tables(db);
    const hostStateTables = ["job_execution_locks", "schedule_claims", "changeset_stage_locks", "leases"] as const;
    const governed = known.has("epoch_pointers") && Boolean(db.query("SELECT 1 FROM epoch_pointers WHERE name = 'active'").get());
    const restoreGeneration = db.transaction(() => {
      if(!historical) {
        const state=maintenanceDrain(db,known);
        if(state.freezeRequired||!state.drained)
          throw new FactoryError("MANAGEMENT_DRAIN_REQUIRED","切换副本仍有未完成的工作或管理写入未冻结",state);
      }
      // A Registry with scheduled lines may have no Objective grant at all.
      // Only a historical restore can introduce a new hold for those lines.
      const generation = resetObjectiveState(db, known, at)
        ?? (historical && governed ? beginRestoreGeneration(db) : undefined);
      if(known.has("management_authority")){
        // Only the drained source proves this old Git outbox entry was never
        // claimed. Its remote login is revoked below. Never infer this from
        // a historical backup or transfer a worker's former dispatch token.
        if(!historical&&known.has("management_effects"))db.query(`UPDATE management_effects
          SET state='cancelled',expires_at=NULL,updated_at=? WHERE state='authorized' AND operation='git.push' AND fence=0
          AND authority_epoch=(SELECT incarnation||'.'||generation FROM management_authority WHERE id=1 AND phase='frozen')`)
          .run(Date.parse(at));
        if(historical&&known.has("management_fences"))db.exec("DELETE FROM management_fences WHERE lock_id LIKE 'stage:%'");
        db.query("UPDATE management_authority SET incarnation=?,generation=generation+1,phase='frozen',changed_at=? WHERE id=1").run(randomUuid(),Date.parse(at));
        if(known.has("management_effects"))db.exec("UPDATE management_effects SET state='uncertain' WHERE state IN ('dispatching','authorized')");
        if(known.has("management_conflicts"))db.exec("UPDATE management_conflicts SET owner_token=NULL,expires_at=NULL");
        if(known.has("management_git_repositories"))db.exec("UPDATE management_git_repositories SET grants_json='[]',remote_json=NULL");
        if(known.has("execution_invites"))db.exec("DELETE FROM execution_invites");
        if(known.has("execution_hosts"))db.exec(`UPDATE execution_hosts SET body=json_set(body,'$.tokenHash','','$.challenge','','$.challengeUntil',0,
          '$.host.grantVersion',json_extract(body,'$.host.grantVersion')+1,'$.host.state','revoked') WHERE json_extract(body,'$.host.local')=0`);
        if(known.has("execution_bindings"))db.exec("UPDATE execution_bindings SET body=json_set(body,'$.revoked',json('true'))");
        if(known.has("execution_tasks"))db.exec(`UPDATE execution_tasks SET state='result_unknown',body=json_set(body,'$.state','result_unknown','$.reason','restore-review')
          WHERE state NOT IN ('completed','cancelled','failed','result_unknown')`);
      }
      if(historical)holdRestoredWork(db,known,at);
      for (const table of hostStateTables) {
        if (known.has(table)) db.exec(`DELETE FROM ${assertAllowedTable(table, hostStateTables)}`);
      }
      if (known.has("unit_run_owners")) db.exec("DELETE FROM unit_run_owners");
      if (known.has("machine_attempts")) {
        db.exec("UPDATE machine_attempts SET status='failed', error=coalesce(error, 'restore-reset'), finished_at=coalesce(finished_at, started_at) WHERE status='running'");
      }
      if (known.has("secret_requests")) db.exec("UPDATE secret_requests SET status='requested' WHERE status='available'");
      return generation;
    }).immediate();
    return { governed, restoreGeneration };
  } finally { db.close(); }
}

export async function restoreBackup(destination: string, root: string) {
  return restoreSnapshot(destination,root,true);
}

/** Take a fresh copy of the drained source in this maintenance window.
 * Historical backup files can never opt in to preserving dispatch rights. */
export async function stageDrainedBackup(options:BackupOptions,destination:string,root:string) {
  await createBackup(options,destination);
  return restoreSnapshot(destination,root,false);
}

async function restoreSnapshot(destination:string,root:string,historical:boolean) {
  assertSqliteBackupProvider();
  const source = resolve(destination);
  const target = resolve(root);
  assertIndependentConstitutionAuthority(source, target);
  availableTarget(target);
  if (underPath(source, target)) throw new FactoryError("BACKUP_TARGET_INVALID", "恢复目录必须独立于备份目录", { path: target });
  const manifest = await readManifest(source);
  if (!manifest) throw new FactoryError("BACKUP_CORRUPT", "备份清单不合法", { problems: [{ kind: "manifest", path: manifestName }] });
  const verification = await verifyManifest(source, manifest);
  if (!verification.ok) throw new FactoryError("BACKUP_CORRUPT", "备份校验失败", { problems: verification.problems });
  const stage = stageBeside(target);
  try {
    for (const entry of manifest.files) {
      const machine=machineBundle.exec(entry.path);
      if(machine){
        const bytes=readFileSync(join(source,entry.path));
        if("sha256:"+createHash("sha256").update(bytes).digest("hex")!==entry.sha256)return sourceCorrupt(entry.path);
        await new LocalMachineGit(join(stage,"machine-git",machine[1])).init(machine[2]==="empty"?undefined:bytes);
        continue;
      }
      const relative = restoredPath(entry.path);
      const item = await copyBackupFile(join(source, entry.path), stage, relative);
      if (item.sha256 !== entry.sha256 || item.size !== entry.size) {
        throw new FactoryError("BACKUP_CORRUPT", "备份文件在恢复期间发生变化", { path: entry.path });
      }
    }
    const at = utcIso(new SystemClock().now());
    const factory = clearHostState(stage, factoryName, at,historical);
    const business = manifest.databases.business === businessName ? clearHostState(stage, businessName, at,historical) : undefined;
    const restoreGeneration = business?.restoreGeneration ?? factory.restoreGeneration;
    if (business?.restoreGeneration !== undefined && factory.restoreGeneration !== undefined) {
      throw new FactoryError("BACKUP_UNSUPPORTED", "一个检查点只能恢复一份目标状态库");
    }
    if (manifest.registry) {
      await restoreRegistryBundle(stage, manifest.registry);
      if (factory.governed || business?.governed) await Bun.write(join(stage, "factory.json"), `${canonicalJson({ governance: { registry: "registry" } })}\n`);
      await retryWindowsFileOperation(() => rmSync(join(stage, bundleName)));
    }
    await publish(stage, target);
    return {
      root: target,
      factory_database: join(target, factoryName),
      business_database: manifest.databases.business ? join(target, manifest.databases.business) : null,
      secrets_missing: manifest.secrets,
      ...(restoreGeneration !== undefined ? { restore_generation: restoreGeneration } : {}),
      ...(manifest.registry ? { registry: join(target, "registry") } : {}),
    };
  } catch (error) { return discardStage(stage, error); }
}
