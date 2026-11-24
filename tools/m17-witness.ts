import { Database } from "bun:sqlite";
import { constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid } from "../backend/src/legacy/foundation";
import { loadSnapshot } from "../backend/src/legacy/snapshot";

const configVersion = "mao-m17-witness-config-1";
const protocolVersion = "mao-m17-witness-protocol-1";
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const cellFields = ["deployment_manifest", "runtime_ref", "domain_id", "objective_asset", "grant_file", "contract_ref", "source_schedule"] as const;
type Cell = Record<typeof cellFields[number], string>;
type EntryCell = Cell & { entry_mode: "help_only" | "skill" };
type Authentication = { source: "native_config"; path: string } | { source: "secret_ref"; secret_name: string };
type Config = { project_root: string; c10: Cell | null; cells: EntryCell[]; authentication: Record<string, Authentication>;
  authorization: { grant_file: string | null; deployment_budget_file: string | null }; products: Record<string, string> };
type Data = Record<string, unknown>;
type Mode = "protocol" | "c10" | "matrix";
type Reason = "configuration" | "implementation" | "resource" | "authorization" | "execution" | "evidence";

class WitnessError extends Error {
  constructor(readonly reason_kind: Reason, readonly field: string, readonly diagnostic: string) {
    super(diagnostic);
  }
}

function failure(reason: Reason, field: string, diagnostic: string): never { throw new WitnessError(reason, field, diagnostic); }

function strictJson(bytes: Uint8Array, field: string): unknown {
  let input: string;
  let value: unknown;
  try {
    input = textDecoder.decode(bytes);
    value = JSON.parse(input);
  } catch {
    return failure("configuration", field, "invalid-utf8-or-json");
  }
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g;
  const entries: Array<Set<string> | null> = [];
  let previous = "";
  for (const [token] of input.matchAll(tokens)) {
    if (token === "{") entries.push(new Set());
    else if (token === "[") entries.push(null);
    else if (token === "}" || token === "]") entries.pop();
    else if ((previous === "{" || previous === ",") && token.startsWith('"')) {
      const object = entries.at(-1);
      if (object) {
        const key = JSON.parse(token) as string;
        if (object.has(key)) failure("configuration", field, "duplicate-json-key");
        object.add(key);
      }
    }
    previous = token;
  }
  return value;
}

function object(value: unknown, field: string, keys?: readonly string[]): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) return failure("configuration", field, "expected-object");
  const result = value as Data;
  if (keys && Object.keys(result).some((key) => !keys.includes(key))) failure("configuration", field, "unknown-field");
  return result;
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || /[\x00-\x1f]/.test(value)) return failure("configuration", field, "expected-nonempty-string");
  return value;
}

function key(value: unknown, kind: string, field: string) {
  const result = string(value, field);
  if (!result.startsWith(kind + ":") || !/^[A-Za-z]+:[a-z0-9]+(?:[.-][a-z0-9]+)*@[0-9]+$/.test(result)) {
    failure("configuration", field, "invalid-registry-key");
  }
  return result;
}

function inspectPath(path: string, field: string) {
  const { root } = parse(path);
  let current = root;
  try {
    for (const part of relative(root, path).split(sep).filter(Boolean)) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) failure("configuration", field, "linked-resource");
    }
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return failure("resource", field, "resource-missing");
    throw error;
  }
}

function readPinned(path: string, field: string) {
  const before = inspectPath(path, field);
  if (!before.isFile() || before.size > 32 * 1024 * 1024) failure("configuration", field, "invalid-resource-file");
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(handle);
    const data = readFileSync(handle);
    const after = inspectPath(path, field);
    if (!opened.isFile() || before.ino !== opened.ino || opened.ino !== after.ino || before.dev !== opened.dev
      || opened.dev !== after.dev || before.mtimeMs !== after.mtimeMs || opened.size !== data.length || after.size !== data.length) {
      failure("configuration", field, "resource-changed-during-read");
    }
    return { data, digest: digestBytes(data) };
  } finally { closeSync(handle); }
}

function readObject(path: string, field: string, keys?: readonly string[]) {
  const pinned = readPinned(path, field);
  return { ...pinned, value: object(strictJson(pinned.data, field), field, keys) };
}

function readCell(value: unknown, base: string, field: string, matrix: boolean) {
  const input = object(value, field, matrix ? [...cellFields, "entry_mode"] : cellFields);
  const cell = Object.fromEntries(cellFields.map((name) => [name, string(input[name], field + "." + name)])) as Cell;
  for (const field of ["deployment_manifest", "objective_asset", "grant_file", "source_schedule"] as const) cell[field] = resolve(base, cell[field]);
  key(cell.runtime_ref, "OperatorRuntime", field + ".runtime_ref");
  if (!/^asset:sha256:[a-f0-9]{64}$/.test(cell.contract_ref)) failure("configuration", field + ".contract_ref", "invalid-contract-id");
  if (!matrix) return cell;
  if (input.entry_mode !== "help_only" && input.entry_mode !== "skill") failure("configuration", field + ".entry_mode", "invalid-entry-mode");
  return { ...cell, entry_mode: input.entry_mode } as EntryCell;
}

export function readM17WitnessConfig(path: string) {
  const absolute = resolve(path);
  const raw = readObject(absolute, "config", ["schema_version", "project_root", "c10", "cells", "authentication", "authorization", "products"]);
  if (raw.value.schema_version !== configVersion) failure("configuration", "schema_version", "unexpected-schema-version");
  const base = dirname(absolute);
  const projectRoot = string(raw.value.project_root, "project_root");
  if (!isAbsolute(projectRoot)) failure("configuration", "project_root", "expected-absolute-path");
  const authentication = Object.fromEntries(Object.entries(object(raw.value.authentication, "authentication")).map(([runtime, value]) => {
    key(runtime, "OperatorRuntime", "authentication.runtime");
    const auth = object(value, "authentication.source", ["source", "path", "secret_name"]);
    if (auth.source === "native_config" && auth.secret_name === undefined) {
      return [runtime, { source: auth.source, path: resolve(base, string(auth.path, "authentication.path")) }] as const;
    }
    if (auth.source === "secret_ref" && auth.path === undefined) {
      return [runtime, { source: auth.source, secret_name: string(auth.secret_name, "authentication.secret_name") }] as const;
    }
    return failure("configuration", "authentication.source", "invalid-authentication-reference");
  }));
  const authorization = object(raw.value.authorization, "authorization", ["grant_file", "deployment_budget_file"]);
  const ref = (name: string) => authorization[name] === null ? null : resolve(base, string(authorization[name], "authorization." + name));
  const products = Object.fromEntries(Object.entries(object(raw.value.products, "products")).map(([name, path]) => [
    key(name, "Machine", "products.machine"), resolve(base, string(path, "products.path")),
  ]));
  if (!Array.isArray(raw.value.cells)) failure("configuration", "cells", "expected-array");
  const config: Config = { project_root: resolve(projectRoot), authentication,
    c10: raw.value.c10 === null ? null : readCell(raw.value.c10, base, "c10", false),
    cells: raw.value.cells.map((cell, index) => readCell(cell, base, "cells." + index, true) as EntryCell),
    authorization: { grant_file: ref("grant_file"), deployment_budget_file: ref("deployment_budget_file") }, products };
  return { config, digest: raw.digest };
}

function preflightCell(config: Config, cell: Cell, mode: Mode, now: number) {
  if (!config.authorization.grant_file) failure("authorization", "authorization.grant_file", "grant-reference-missing");
  if (config.authorization.grant_file !== cell.grant_file) failure("configuration", "grant_file", "grant-reference-conflict");
  const grant = readObject(cell.grant_file, "grant_file", ["agents", "lines", "total_usd", "daily_usd", "every_s", "expires_at", "max_cycle_s", "extensions"]);
  const { expires_at, total_usd, daily_usd, agents, lines, every_s, max_cycle_s } = grant.value;
  if (typeof expires_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(expires_at)
    || !Number.isFinite(Date.parse(expires_at))
    || typeof total_usd !== "number" || !Number.isFinite(total_usd) || total_usd <= 0
    || typeof daily_usd !== "number" || !Number.isFinite(daily_usd) || daily_usd <= 0 || daily_usd > total_usd) {
    failure("configuration", "grant_file", "invalid-budget-or-expiry");
  }
  if (!Array.isArray(agents) || !agents.length || new Set(agents).size !== agents.length
    || agents.some((agent) => typeof agent !== "string" || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(agent))
    || !Array.isArray(lines) || !lines.length || new Set(lines).size !== lines.length
    || !Number.isSafeInteger(every_s) || Number(every_s) < 60 || Number(every_s) > 86_400
    || !Number.isSafeInteger(max_cycle_s) || Number(max_cycle_s) < 60) {
    failure("configuration", "grant_file", "invalid-objective-scope-or-cadence");
  }
  for (const line of lines) key(line, "Line", "grant_file.lines");
  const explicitBudget = process.env.MAO_BUDGET_USD;
  if (mode !== "protocol" && explicitBudget !== undefined && (!explicitBudget.trim() || Number(explicitBudget) !== total_usd)) {
    failure("configuration", "MAO_BUDGET_USD", "deployment-budget-conflict");
  }
  if (Date.parse(expires_at) <= now) failure("authorization", "grant_file.expires_at", "grant-expired");
  const objective = readObject(cell.objective_asset, "objective_asset");
  if (objective.value.kind !== "objective" || object(objective.value.data, "objective_asset.data").contract !== cell.contract_ref) {
    failure("configuration", "contract_ref", "objective-contract-conflict");
  }
  const manifest = readObject(cell.deployment_manifest, "deployment_manifest");
  const schedule = readObject(cell.source_schedule, "source_schedule");
  const auth = config.authentication[cell.runtime_ref];
  if (auth?.source === "native_config" && !inspectPath(auth.path, "authentication.path").isFile()) {
    failure("configuration", "authentication.path", "expected-file");
  }
  const budget = config.authorization.deployment_budget_file ? readPinned(config.authorization.deployment_budget_file, "authorization.deployment_budget_file") : undefined;
  if (mode !== "protocol") {
    return { cell, grant, objective, manifest, schedule, budget };
  }
  if (manifest.value.schema_version !== "mao-m17-protocol-deployment-1") {
    failure("implementation", "deployment_manifest.schema_version", "protocol-deployment-adapter-unavailable");
  }
  object(manifest.value, "deployment_manifest", ["schema_version", "registry_root", "contract_file", "runtime_ref", "domain_id"]);
  if (manifest.value.runtime_ref !== cell.runtime_ref || manifest.value.domain_id !== cell.domain_id) {
    failure("configuration", "deployment_manifest", "deployment-selection-conflict");
  }
  const base = dirname(cell.deployment_manifest);
  const registry = resolve(base, string(manifest.value.registry_root, "deployment_manifest.registry_root"));
  if (!inspectPath(registry, "deployment_manifest.registry_root").isDirectory()) failure("configuration", "deployment_manifest.registry_root", "expected-directory");
  const contract = readObject(resolve(base, string(manifest.value.contract_file, "deployment_manifest.contract_file")), "deployment_manifest.contract_file");
  object(schedule.value, "source_schedule", ["schema_version", "business_system_name"]);
  if (schedule.value.schema_version !== "mao-m17-protocol-source-1") failure("configuration", "source_schedule.schema_version", "unexpected-schema-version");
  const businessName = string(schedule.value.business_system_name, "source_schedule.business_system_name");
  return { cell, grant, objective, manifest, schedule, budget, registry, contract, businessName };
}

export function preflightM17Witness(path: string, mode: Mode, now = Date.now()) {
  try {
    const { config, digest } = readM17WitnessConfig(path);
    if (!inspectPath(config.project_root, "project_root").isDirectory()) failure("configuration", "project_root", "expected-directory");
    let selected: Cell[];
    if (mode === "matrix") {
      const runtimes = new Set(config.cells.map(({ runtime_ref }) => runtime_ref));
      const domains = new Set(config.cells.map(({ domain_id }) => domain_id));
      const pairs = new Set(config.cells.map(({ runtime_ref, domain_id }) => canonicalJson([domain_id, runtime_ref])));
      const repeats = [...runtimes].some((runtime) => new Set(config.cells.filter(({ runtime_ref }) => runtime_ref === runtime).map(({ entry_mode }) => entry_mode)).size !== 2)
        || [...domains].some((domain) => new Set(config.cells.filter(({ domain_id }) => domain_id === domain).map(({ entry_mode }) => entry_mode)).size !== 2);
      if (config.cells.length !== 4 || runtimes.size !== 2 || domains.size !== 2 || pairs.size !== 4
        || repeats) {
        failure("configuration", "cells", "invalid-matrix");
      }
      selected = config.cells;
    } else {
      if (!config.c10) failure("configuration", "c10", "selection-missing");
      selected = [config.c10];
    }
    const inputs = selected.map((cell) => preflightCell(config, cell, mode, now));
    if (mode !== "protocol") return { status: "failed" as const, reason_kind: "implementation" as const,
      field: "witness", diagnostic: "live-product-qualification-and-evidence-runner-unavailable" };
    return { status: "ready" as const, config, digest, input: inputs[0]! };
  } catch (error) {
    if (!(error instanceof WitnessError)) throw error;
    return { status: error.reason_kind === "resource" || error.reason_kind === "authorization" ? "blocked" as const : "failed" as const,
      reason_kind: error.reason_kind, field: error.field, diagnostic: error.diagnostic };
  }
}

function command(argv: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  const result = Bun.spawnSync(argv, { cwd, env, stdout: "pipe", stderr: "ignore", timeout: 30_000 });
  if (result.exitCode !== 0) failure("execution", "subprocess", "command-failed");
  return textDecoder.decode(result.stdout).trimEnd();
}

function copyPinnedFile(source: string, destination: string, name: string) {
  const { data, digest } = readPinned(source, name);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  writeFileSync(destination, data, { flag: "wx" });
  return [name, digest] as const;
}

function pinSource(projectRoot: string, destination: string) {
  const commit = command(["git", "rev-parse", "HEAD"], projectRoot);
  const dirty = command(["git", "status", "--porcelain", "--", "backend", "spec"], projectRoot).length > 0;
  const files = command(["git", "ls-files", "-z", "-co", "--exclude-standard", "--", "backend", "spec"], projectRoot);
  const identities = [...new Set(files.split("\0").filter(Boolean))].sort()
    .filter((file) => existsSync(join(projectRoot, file)))
    .map((file) => copyPinnedFile(join(projectRoot, file), join(destination, file), file));
  if (!identities.some(([name]) => name === "backend/src/index.ts")) failure("implementation", "platform", "async-entry-unavailable");
  return { commit, dirty, digest: digestBytes(canonicalBytes(identities)) };
}

function pinRegistry(root: string, destination: string) {
  const identities: Array<readonly [string, string]> = [];
  function visit(path: string) {
    for (const name of readdirSync(join(root, path)).sort()) {
      if (name === ".git") continue;
      const file = join(path, name);
      const source = join(root, file);
      if (inspectPath(source, "registry").isDirectory()) visit(file);
      else identities.push(copyPinnedFile(source, join(destination, file), file));
    }
  }
  visit("");
  if (!identities.length) failure("resource", "registry", "empty-registry");
  return digestBytes(canonicalBytes(identities));
}

function isolateEnvironment(root: string): NodeJS.ProcessEnv {
  const allowed = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR"]);
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase()))),
    HOST: "127.0.0.1", PORT: "0", FACTORY_ROOT: root, FACTORY_DB_PATH: join(root, "factory.db"), BUSINESS_DB_PATH: join(root, "factory.db"),
    MAO_ASYNC_SQL: "1", MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite", MAO_SQLITE_DSN: "sqlite://" + join(root, "factory.db"),
    MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local", MAO_VAULT_PATH: join(root, "vault.json"), MAO_VAULT_KEY_PATH: join(root, "vault.key"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty-git-config") };
}

async function localAddress(stdout: ReadableStream<Uint8Array>, exited: Promise<number>) {
  const reader = stdout.getReader();
  const startupDecoder = new TextDecoder("utf-8", { fatal: true });
  let stdoutText = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    // The server announces its address only after opening the stores and recovering queued work.
    timer = setTimeout(() => reject(new WitnessError("execution", "serve", "startup-timeout")), 60_000);
  });
  const earlyExit = exited.then(() => failure("execution", "serve", "process-exited-before-listening"));
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), earlyExit, timeout]);
      if (chunk.done) return await Promise.race([earlyExit, timeout]);
      stdoutText += startupDecoder.decode(chunk.value, { stream: true });
      const match = /^backend listening on (http:\/\/127\.0\.0\.1:\d+\/)\r?\n/m.exec(stdoutText);
      if (match) return new URL(match[1]!);
      if (stdoutText.length > 4096) failure("execution", "serve", "invalid-startup-output");
    }
  } finally {
    if (timer) clearTimeout(timer);
    reader.releaseLock();
  }
}

type ProtocolReport = {
  schema_version: typeof protocolVersion; scope: "witness_protocol"; status: "passed";
  run_id: string; started_at: string; ended_at: string;
  source: { commit: string; dirty: boolean; digest: string; registry_digest: string };
  pins: { config: string; manifest: string; grant: string; objective: string; contract: string; schedule: string; deployment_budget?: string };
  observation: { epoch: string; objective_id: string; objective_asset: string; cycle_id: string; legacy_before: number;
    business_before: number; business_seq: number; business_id: string; business_run_id: string; server_pid: number };
  snapshot: { name: "factory-snapshot.db"; digest: string };
};

function nextSequence(db: Database, relation: "events" | "business_events") {
  if (!db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(relation)) return 0;
  const select = relation === "events" ? "SELECT COALESCE(MAX(seq),0) AS value FROM events" : "SELECT COALESCE(MAX(seq),0) AS value FROM business_events";
  return Number(db.query<{ value: number }>(select).get()?.value ?? 0);
}

function observedCycle(db: Database, objectiveId: string) {
  return db.query<{ id: string; watermark: number; context: string; created_at: string }>(
    "SELECT cycle.id,cycle.watermark,cycle.context,cycle.created_at FROM objective_cycles AS cycle JOIN objectives AS target ON target.active_cycle=cycle.id WHERE cycle.objective_id=? AND cycle.state='discovering'",
  ).get(objectiveId);
}

function runEvent(db: Database, baseline: number, systemId: string, runId: string) {
  return db.query<{ seq: number; created_at: string }>(
    "SELECT event.seq,event.created_at FROM business_events AS event JOIN business_runs AS run ON run.id=json_extract(event.data,'$.runId') WHERE event.seq>? AND event.type='run.created' AND run.business_system_id=? AND run.id=? ORDER BY event.seq LIMIT 1",
  ).get(baseline, systemId, runId);
}

export function verifyM17ProtocolWitness(input: unknown, expected: {
  runId: string; startedAt: string; sourceDigest: string; configDigest: string; root: string;
  legacyBefore: number; businessBefore: number;
}): boolean {
  if (!input || typeof input !== "object") return false;
  const report = input as ProtocolReport;
  try {
    const started = Date.parse(report.started_at);
    const ended = Date.parse(report.ended_at);
    if (report.schema_version !== protocolVersion || report.scope !== "witness_protocol" || report.status !== "passed"
      || report.run_id !== expected.runId || report.started_at !== expected.startedAt || report.source.digest !== expected.sourceDigest
      || report.pins.config !== expected.configDigest || report.snapshot.name !== "factory-snapshot.db"
      || report.observation.legacy_before !== expected.legacyBefore || report.observation.business_before !== expected.businessBefore
      || !Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return false;
    const path = join(expected.root, report.snapshot.name);
    const pinned = readPinned(path, "snapshot");
    if (pinned.digest !== report.snapshot.digest || existsSync(path + "-wal")) return false;
    const db = Database.deserialize(pinned.data, true);
    try {
      const { observation } = report;
      const cycle = observedCycle(db, observation.objective_id);
      const event = runEvent(db, observation.business_before, observation.business_id, observation.business_run_id);
      const context = cycle ? JSON.parse(cycle.context) : undefined;
      return !!cycle && cycle.id === observation.cycle_id && cycle.created_at >= report.started_at && cycle.created_at <= report.ended_at
        && Number(cycle.watermark) >= observation.legacy_before && context.epoch === observation.epoch
        && context.objective_asset_id === observation.objective_asset
        && !!event && Number(event.seq) === observation.business_seq && event.created_at >= report.started_at && event.created_at <= report.ended_at;
    } finally { db.close(); }
  } catch {
    return false;
  }
}

export async function runM17ProtocolWitness(path: string, destination: string) {
  const ready = preflightM17Witness(path, "protocol");
  if (ready.status !== "ready") return ready;
  const output = resolve(destination);
  const factory = join(output, "factory");
  const sourceRoot = join(output, "source");
  const registry = join(factory, "registry");
  const startedAt = new Date().toISOString();
  const runId = randomUuid();
  const { input } = ready;
  if (!input.registry || !input.contract || !input.businessName) failure("implementation", "protocol", "protocol-adapter-unavailable");
  try {
    if (!inspectPath(dirname(output), "output").isDirectory() || existsSync(output)) failure("configuration", "output", "fresh-output-required");
    mkdirSync(output, { mode: 0o700 });
    mkdirSync(factory, { mode: 0o700 });
    const source = pinSource(ready.config.project_root, sourceRoot);
    const registryDigest = pinRegistry(input.registry, registry);
    const registrySnapshot = await loadSnapshot(registry);
    if (!Object.hasOwn(registrySnapshot.docs, input.cell.runtime_ref)) failure("resource", "c10.runtime_ref", "selected-runtime-unavailable");
    const env = isolateEnvironment(factory);
    writeFileSync(join(factory, "empty-git-config"), "", { flag: "wx" });
    writeFileSync(join(factory, "factory.json"), canonicalJson({
      assets: { environment: { domain: input.cell.domain_id } }, governance: { registry: "registry" },
      foreman: { mode: "resident" }, continuity: { enabled: true },
    }), { flag: "wx" });
    for (const [name, data] of [["contract", input.contract.data], ["objective", input.objective.data], ["grant", input.grant.data]] as const) {
      writeFileSync(join(output, name + ".json"), data, { flag: "wx" });
    }
    const git = (...args: string[]) => command(["git", "-c", "core.autocrlf=false", "-c", "user.name=Protocol Witness",
      "-c", "user.email=witness@example.invalid", "-c", "commit.gpgsign=false", ...args], registry, env);
    git("init", "--quiet", "--initial-branch=main", "--template=");
    git("add", ".");
    git("commit", "--quiet", "-m", "Freeze protocol Registry");
    const epoch = git("rev-parse", "HEAD");
    const cli = (...args: string[]) => command([process.execPath, "run", join(sourceRoot, "backend", "src", "cli.ts"), ...args], sourceRoot, env);
    cli("epoch", "init", epoch);
    const registered = JSON.parse(cli("asset", "put", join(output, "contract.json"), "--by", "human:witness-fixture"));
    if (registered.id !== input.cell.contract_ref) failure("configuration", "contract_ref", "contract-version-conflict");
    cli("knowledge", "authorize", registered.id, "--by", "human:witness-fixture");
    const objective = JSON.parse(cli("asset", "put", join(output, "objective.json"), "--by", "human:witness-fixture"));
    const authorization = JSON.parse(cli("objective", "authorize", objective.id, "--grant", join(output, "grant.json"), "--by", "human:witness-fixture"));
    const state = new Database(join(factory, "factory.db"), { readonly: true });
    const legacyBefore = nextSequence(state, "events");
    const businessBefore = nextSequence(state, "business_events");
    state.close();
    const server = Bun.spawn([process.execPath, "run", join(sourceRoot, "backend", "src", "index.ts")], {
      cwd: sourceRoot, env, stdout: "pipe", stderr: "ignore",
    });
    try {
      const url = await localAddress(server.stdout, server.exited);
      const health = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(5000) });
      if (!health.ok) failure("execution", "serve", "health-unavailable");
      await health.arrayBuffer();
      const response = await fetch(new URL("/api/async/business-systems", url), { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ name: input.businessName }), signal: AbortSignal.timeout(5000) });
      if (response.status !== 201) failure("execution", "source_schedule", "stimulus-rejected");
      const business = await response.json() as { id: string };
      const admitted = await fetch(new URL("/api/async/business-systems/" + business.id + "/runs", url), { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ dispatch: false }), signal: AbortSignal.timeout(5000) });
      if (admitted.status !== 202) failure("execution", "source_schedule", "run-stimulus-rejected");
      const run = await admitted.json() as { id: string };
      const snapshot = join(output, "factory-snapshot.db");
      const db = new Database(join(factory, "factory.db"), { readonly: true });
      let cycle: ReturnType<typeof observedCycle>;
      let event: ReturnType<typeof runEvent>;
      try {
        cycle = observedCycle(db, authorization.id);
        event = runEvent(db, businessBefore, business.id, run.id);
        if (!cycle || !event) failure("evidence", "snapshot", "fresh-cycle-or-event-missing");
        db.query("VACUUM INTO ?").run(snapshot);
      } finally { db.close(); }
      const report: ProtocolReport = {
        schema_version: protocolVersion, status: "passed", scope: "witness_protocol", run_id: runId,
        started_at: startedAt, ended_at: new Date().toISOString(), source: { ...source, registry_digest: registryDigest },
        pins: { config: ready.digest, manifest: input.manifest.digest, grant: input.grant.digest, objective: input.objective.digest,
          contract: input.contract.digest, schedule: input.schedule.digest, ...(input.budget && { deployment_budget: input.budget.digest }) },
        observation: { epoch, objective_id: authorization.id, objective_asset: objective.id, cycle_id: cycle.id, legacy_before: legacyBefore,
          business_before: businessBefore, business_seq: Number(event.seq), business_id: business.id, business_run_id: run.id, server_pid: server.pid },
        snapshot: { name: "factory-snapshot.db", digest: readPinned(snapshot, "snapshot").digest },
      };
      if (!verifyM17ProtocolWitness(report, { runId, startedAt, sourceDigest: source.digest, configDigest: ready.digest, root: output,
        legacyBefore, businessBefore })) {
        failure("evidence", "snapshot", "fresh-evidence-verification-failed");
      }
      writeFileSync(join(output, "witness-protocol.json"), canonicalJson(report) + "\n", { flag: "wx" });
      return report;
    } finally {
      if (server.exitCode === null) server.kill();
      await server.exited;
    }
  } catch (error) {
    if (error instanceof WitnessError) return { status: "failed" as const, reason_kind: error.reason_kind, field: error.field, diagnostic: error.diagnostic };
    return { status: "failed" as const, reason_kind: "execution" as const, field: "protocol", diagnostic: "protocol-execution-failed" };
  }
}

if (import.meta.main) {
  const [operation, argument, explicitConfig] = Bun.argv.slice(2);
  const config = explicitConfig ?? process.env.MAO_M17_WITNESS_CONFIG;
  if (!argument || !config || (operation !== "protocol" && !(operation === "preflight" && ["protocol", "c10", "matrix"].includes(argument)))) {
    console.error("bun tools/m17-witness.ts preflight <protocol|c10|matrix> [CONFIG] | protocol DESTINATION [CONFIG]");
    process.exitCode = 2;
  } else {
    const result = operation === "preflight" ? preflightM17Witness(config, argument as Mode) : await runM17ProtocolWitness(config, argument);
    // Readiness output contains resolved resource references for the caller,
    // while the CLI exposes only the outcome and configuration digest.
    console.log(JSON.stringify(result.status === "ready" ? { status: "ready", config_digest: result.digest } : result));
    process.exitCode = result.status === "ready" || result.status === "passed" ? 0 : 1;
  }
}
