import { closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AsyncRegistrySnapshots } from "../backend/src/legacy/async-registry-snapshots";
import { compileDynamicRunPlan } from "../backend/src/legacy/dynamic-switch";
import { digestBytes } from "../backend/src/legacy/foundation";
import { LocalBlobProvider } from "../backend/src/providers";
import { AsyncProviderStateDatabase } from "../backend/src/state-database";
import { BunSqliteStateProvider } from "../backend/src/storage-bun-sql";
import { readM17WitnessConfig } from "./m17-witness";

type Scope = "c10" | "matrix";
type Data = Record<string, unknown>;
type Issue = { kind: "configuration" | "resource"; code: string; cell?: number; subject?: string };
type CellResources = { cell: number; epoch: string; manifest_digest: string; runtime: string; machines: string[]; qualification_reference_digests: string[] };

class InputIssue extends Error {
  constructor(readonly issue: Issue) { super(issue.code); }
}

function stop(kind: Issue["kind"], code: string): never {
  throw new InputIssue({ kind, code });
}

function object(value: unknown, code: string): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) stop("configuration", code);
  return value as Data;
}

function localPath(path: string, code: string, directory = false) {
  if (process.platform === "win32" && path.startsWith("\\\\")) stop("configuration", code + "-not-local-file-or-directory");
  try {
    const actual = realpathSync(path);
    const info = lstatSync(path);
    if ((process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path)
      || (directory ? !info.isDirectory() : !info.isFile())) stop("configuration", code + "-not-local-file-or-directory");
    return info;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") stop("resource", code + "-missing");
    throw error;
  }
}

function pinnedFile(path: string, code: string) {
  const before = localPath(path, code);
  if (before.size < 1 || before.size > 32 * 1024 * 1024) stop("configuration", code + "-invalid-size");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
      stop("configuration", code + "-changed");
    }
    const data = readFileSync(fd);
    const after = localPath(path, code);
    if (data.length !== before.size || opened.dev !== after.dev || opened.ino !== after.ino || before.mtimeMs !== after.mtimeMs) {
      stop("configuration", code + "-changed");
    }
    return { data, digest: digestBytes(data) };
  } finally { closeSync(fd); }
}

function readJson(path: string, code: string) {
  const file = pinnedFile(path, code);
  let text: string;
  let parsed: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
    parsed = JSON.parse(text);
  }
  catch { return stop("configuration", code + "-invalid-json"); }
  // JSON.parse retains only the final value for duplicate keys. Keep the pinned input unambiguous.
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g;
  const objects: Array<Set<string> | null> = [];
  let previous = "";
  for (const [token] of text.matchAll(tokens)) {
    if (token === "{") objects.push(new Set());
    else if (token === "[") objects.push(null);
    else if (token === "}" || token === "]") objects.pop();
    else if (token.startsWith('"') && (previous === "{" || previous === ",")) {
      const keys = objects.at(-1);
      if (keys) {
        const key = JSON.parse(token) as string;
        if (keys.has(key)) stop("configuration", code + "-duplicate-json-key");
        keys.add(key);
      }
    }
    previous = token;
  }
  return { value: object(parsed, code + "-invalid-object"), digest: file.digest };
}

function entries(value: unknown, pattern: RegExp, code: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !pattern.test(item)) || new Set(value).size !== value.length) {
    stop("configuration", code);
  }
  return value;
}

const suffix = "[a-z0-9]+(?:[.-][a-z0-9]+)*@[1-9][0-9]*";
const keyPattern = (kind: string) => new RegExp("^" + kind + ":" + suffix + "$");

async function cellResources(manifestPath: string, runtime: string, lines: string[], snapshots: AsyncRegistrySnapshots): Promise<Omit<CellResources, "cell"> & { rootId: string }> {
  const manifest = readJson(manifestPath, "manifest");
  const value = manifest.value;
  const fields = new Set(["schema_version", "profile", "root_id", "registry", "config", "runtimes", "machines", "qualification_receipts"]);
  if (value.schema_version !== "mao-deployment-1" || value.profile !== "resident" || Object.keys(value).some((field) => !fields.has(field))
    || Object.keys(value).length !== fields.size || typeof value.root_id !== "string" || !value.root_id.trim()) {
    stop("configuration", "resident-deployment-manifest-required");
  }
  const registry = object(value.registry, "invalid-registry-reference");
  if (Object.keys(registry).length !== 2 || typeof registry.source !== "string" || !registry.source.trim()
    || /^[a-z][a-z0-9+.-]*:\/\//i.test(registry.source) || typeof registry.commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(registry.commit)) {
    stop("configuration", "local-registry-and-full-commit-required");
  }
  const source = resolve(dirname(manifestPath), registry.source);
  localPath(source, "registry", true);
  const runtimes = entries(value.runtimes, keyPattern("OperatorRuntime"), "invalid-runtime-inventory");
  const machines = entries(value.machines, keyPattern("Machine"), "invalid-machine-inventory");
  if (!runtimes.includes(runtime)) stop("resource", "selected-runtime-absent-from-manifest");
  const receipts = entries(value.qualification_receipts, /^[^\x00-\x1f]+$/, "invalid-qualification-references");
  if (!receipts.length) stop("resource", "qualification-references-missing");
  let snapshot;
  try { snapshot = await snapshots.capture(source, registry.commit); }
  catch (error) {
    if ((error as { code?: string }).code === "EPOCH_NOT_FOUND") return stop("resource", "registry-commit-missing");
    return stop("configuration", "registry-snapshot-unavailable");
  }
  if (runtimes.concat(machines).some((name) => !Object.hasOwn(snapshot.docs, name))) stop("resource", "inventory-declaration-missing-from-commit");
  if (snapshot.spec(runtime).kind !== "agent-cli") stop("configuration", "selected-runtime-is-not-agent-cli");

  const required = new Set<string>();
  const pending = [...lines];
  const visited = new Set<string>();
  while (pending.length) {
    const line = pending.pop()!;
    if (visited.has(line)) continue;
    visited.add(line);
    if (!Object.hasOwn(snapshot.docs, line)) stop("resource", "authorized-line-absent-from-commit");
    for (const node of compileDynamicRunPlan(snapshot, line).nodes) {
      if (node.subline) pending.push(node.subline.line);
      if (node.kind !== "station" && node.kind !== "converter") continue;
      const machine = snapshot.spec(node.station).machine;
      if (typeof machine === "string") required.add(snapshot.key("Machine", machine));
    }
  }
  for (const machine of required) {
    if (!machines.includes(machine)) throw new InputIssue({ kind: "resource", code: "selected-machine-absent-from-manifest", subject: machine });
  }
  const qualificationReferenceDigests = receipts.map((receipt) => pinnedFile(resolve(dirname(manifestPath), receipt), "qualification-reference").digest);
  return { rootId: value.root_id, epoch: snapshot.epoch, manifest_digest: manifest.digest, runtime, machines: [...required].sort(),
    qualification_reference_digests: qualificationReferenceDigests };
}

export async function inspectM17LiveResources(path: string, scope: Scope) {
  const report = { scope: "witness_resource_inventory" as const, selection: scope, cells: [] as CellResources[], issues: [] as Issue[],
    products: {} as Record<string, string>, authorization_checked: false, qualification_checked: false, provider_requests: 0 };
  try {
    const { config } = readM17WitnessConfig(path);
    const cells = scope === "c10" ? (config.c10 ? [config.c10] : []) : config.cells;
    if (cells.length !== (scope === "c10" ? 1 : 4)) stop("configuration", "invalid-cell-selection");
    if (scope === "matrix") {
      const domains = new Set(config.cells.map(({ domain_id }) => domain_id));
      const runtimes = new Set(config.cells.map(({ runtime_ref }) => runtime_ref));
      const pairs = new Set(config.cells.map(({ domain_id, runtime_ref }) => JSON.stringify([domain_id, runtime_ref])));
      const crossed = (key: "domain_id" | "runtime_ref", values: Set<string>) => [...values].every((keyValue) =>
        new Set(config.cells.filter((cell) => cell[key] === keyValue).map(({ entry_mode }) => entry_mode)).size === 2);
      if (domains.size !== 2 || runtimes.size !== 2 || pairs.size !== 4 || !crossed("domain_id", domains) || !crossed("runtime_ref", runtimes)) {
        stop("configuration", "invalid-matrix-selection");
      }
    }
    const stage = mkdtempSync(join(tmpdir(), "mao-m17-live-inventory-"));
    const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
    try {
      const snapshots = new AsyncRegistrySnapshots(db, new LocalBlobProvider(stage));
      await snapshots.init();
      const roots = new Set<string>();
      for (const [index, cell] of cells.entries()) {
        try {
          if (cell.grant_file !== config.authorization.grant_file) stop("configuration", "grant-reference-conflict");
          const grant = readJson(cell.grant_file, "grant").value;
          const lines = entries(grant.lines, keyPattern("Line"), "invalid-grant-lines");
          if (!lines.length) stop("configuration", "empty-grant-lines");
          const auth = config.authentication[cell.runtime_ref];
          if (!auth) stop("resource", "runtime-authentication-reference-missing");
          if (auth.source === "native_config") localPath(auth.path, "native-authentication-reference");
          const { rootId, ...resources } = await cellResources(cell.deployment_manifest, cell.runtime_ref, lines, snapshots);
          if (roots.has(rootId)) stop("configuration", "reused-deployment-root");
          roots.add(rootId);
          report.cells.push({ cell: index + 1, ...resources });
        } catch (error) {
          report.issues.push({ ...(error instanceof InputIssue ? error.issue : { kind: "configuration" as const, code: "cell-inventory-unavailable" }), cell: index + 1 });
        }
      }
      const products = new Set(report.cells.flatMap(({ machines }) => machines));
      if (scope === "matrix") {
        const closure = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../plan/evidence/m17/closure.yaml"), "utf8")) as { required_live_products: Array<{ machine_key: string }> };
        for (const { machine_key } of closure.required_live_products) products.add(machine_key);
      }
      for (const product of [...products].sort()) {
        try {
          const resource = config.products[product];
          if (!resource) stop("resource", "product-reference-missing");
          report.products[product] = pinnedFile(resource, "product-reference").digest;
        } catch (error) {
          report.issues.push({ ...(error instanceof InputIssue ? error.issue : { kind: "configuration" as const, code: "product-reference-unavailable" }), subject: product });
        }
      }
    } finally {
      await db.close();
      rmSync(stage, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
    }
  } catch (error) {
    const kind = (error as { reason_kind?: unknown }).reason_kind === "resource" ? "resource" : "configuration";
    report.issues.push(error instanceof InputIssue ? error.issue : { kind, code: "witness-configuration-unavailable" });
  }
  const status = report.issues.some(({ kind }) => kind === "configuration") ? "failed" : report.issues.length ? "blocked" : "resources_resolved";
  return { ...report, status };
}

if (import.meta.main) {
  const [scope, config, ...extra] = Bun.argv.slice(2);
  if ((scope !== "c10" && scope !== "matrix") || !config || extra.length) {
    console.error("bun tools/m17-live-resources.ts <c10|matrix> CONFIG");
    process.exitCode = 2;
  } else {
    const result = await inspectM17LiveResources(config, scope);
    console.log(JSON.stringify(result));
    process.exitCode = result.status === "resources_resolved" ? 0 : 1;
  }
}
