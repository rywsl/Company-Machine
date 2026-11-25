import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { restoreRegistrySnapshot, type FrozenRegistryRow } from "./legacy/snapshot";
import type { BlobProvider, SecretProvider } from "./providers";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";
import { OpenBaoKmsProvider } from "./storage-openbao";
import { S3BlobProvider } from "./storage-s3";

const sha256 = /^sha256:[a-f0-9]{64}$/;
const kinds = ["asset", "bean", "run", "job", "turn"] as const;
type Kind = typeof kinds[number];
type Reference = { kind: Kind; id: string };
type Problem = { kind: string; reference?: string };
export type ObjectiveClosureReaders = { blob?: Pick<BlobProvider, "get">; secret?: Pick<SecretProvider, "has"> };

export async function withSourceObjectiveClosureReaders<T>(env: NodeJS.ProcessEnv, work: (readers: ObjectiveClosureReaders) => Promise<T>): Promise<T> {
  const source = (name: string) => env["MAO_MIGRATION_SOURCE_" + name];
  const s3 = source("S3_ENDPOINT") || source("S3_BUCKET");
  const cache = s3 ? mkdtempSync(join(tmpdir(), "mao-source-closure-")) : undefined;
  try {
    const blob = s3 ? S3BlobProvider.fromEnvironment({
      MAO_S3_ENDPOINT: source("S3_ENDPOINT"),
      MAO_S3_BUCKET: source("S3_BUCKET"),
      MAO_S3_PREFIX: source("S3_PREFIX"),
      MAO_S3_REGION: source("S3_REGION"),
      MAO_S3_ADDRESSING: source("S3_ADDRESSING"),
      MAO_S3_ACCESS_KEY: source("S3_ACCESS_KEY"),
      MAO_S3_SECRET_KEY: source("S3_SECRET_KEY"),
      MAO_S3_SESSION_TOKEN: source("S3_SESSION_TOKEN"),
      MAO_S3_SESSION_TOKEN_ENV: "MAO_S3_SESSION_TOKEN",
      MAO_S3_CACHE_ROOT: cache,
    }) : undefined;
    const secret = source("OPENBAO_ADDR") ? OpenBaoKmsProvider.fromEnvironment({
      MAO_OPENBAO_ADDR: source("OPENBAO_ADDR"),
      MAO_OPENBAO_TOKEN: source("OPENBAO_TOKEN"),
      MAO_OPENBAO_KV_MOUNT: source("OPENBAO_KV_MOUNT"),
    }) : undefined;
    return await work({ blob, secret });
  } finally {
    if (cache) await rm(cache, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
}

export async function inspectObjectiveSourceClosure(db: AsyncStateDatabase, providers: ObjectiveClosureReaders = {}) {
  const problems: Problem[] = [];
  for (const table of ["beans", "payload_files", "lineage", "run_node_jobs", "registry_snapshots"]) {
    if (!(await asyncTableColumns(db, table)).size) {
      problems.push({ kind: "source_table_missing", reference: table });
    } else if (db.dialect === "mysql") {
      const metadata = await db.query<{ engine: string }>(
        "SELECT ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?",
      ).get(table);
      if (metadata?.engine !== "InnoDB") problems.push({ kind: "source_table_not_transactional", reference: table });
    }
  }
  if (problems.length) return { complete: false, problems, cas: [], registry: [], vault: [] };

  const pending: Reference[] = [];
  const visited = new Set<string>();
  const epochs = new Set<string>();
  const digests = new Map<string, number | undefined>();
  const vaultRefs = new Set<string>();
  const queue = (kind: Kind, id: string | null | undefined) => {
    if (id) pending.push({ kind, id });
  };
  const addDigest = (digest: string, size?: number) => {
    if (!sha256.test(digest)) { problems.push({ kind: "invalid_cas_reference" }); return; }
    const prior = digests.get(digest);
    if (prior !== undefined && size !== undefined && size !== prior) problems.push({ kind: "conflicting_cas_size", reference: digest });
    digests.set(digest, prior ?? size);
  };
  const scan = (value: unknown, beanPorts = false) => {
    const values = [value];
    while (values.length) {
      const current = values.pop();
      if (typeof current === "string") {
        if (current.startsWith("cas://")) addDigest(current.slice(6));
        else if (current.startsWith("vault://")) vaultRefs.add(current);
        else if (beanPorts && sha256.test(current)) queue("bean", current);
      } else if (current && typeof current === "object") values.push(...Object.values(current));
    }
  };
  const actual = await db.query<{ asset_id: string }>("SELECT asset_id FROM objectives ORDER BY id").all();
  for (const { asset_id } of actual) queue("asset", asset_id);
  if (actual.length) {
    const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
    if (active?.epoch) epochs.add(active.epoch);
    else problems.push({ kind: "active_registry_missing" });
  }
  const evidence = (kind: string, id: string) => {
    if (kind === "requires") queue("asset", id);
    else if (kinds.includes(kind as Kind)) queue(kind as Kind, id);
    else problems.push({ kind: "untracked_evidence" });
  };
  const cycles = await db.query<{ plan_asset: string | null; context: string; evidence: string }>(
    "SELECT plan_asset,context,evidence FROM objective_cycles ORDER BY id",
  ).all();
  for (const { plan_asset, context, evidence: recorded } of cycles) {
    queue("asset", plan_asset);
    const { epoch, observation_asset } = JSON.parse(context) as { epoch?: string; observation_asset?: string };
    if (epoch) epochs.add(epoch);
    else problems.push({ kind: "cycle_registry_missing" });
    queue("asset", observation_asset);
    for (const { kind, id } of Object.values(JSON.parse(recorded) as Record<string, { kind: string; id: string }>)) evidence(kind, id);
  }
  for (const { kind, execution_id } of await db.query<{ kind: "run" | "job"; execution_id: string }>(`
    SELECT kind,execution_id FROM execution_origins WHERE kind IN ('run','job') ORDER BY kind,execution_id
  `).all()) queue(kind, execution_id);
  for (const { run_id } of await db.query<{ run_id: string }>(
    "SELECT run_id FROM run_requests WHERE cycle_id IS NOT NULL",
  ).all()) queue("run", run_id);

  for (let index = 0; index < pending.length; index++) {
    const { kind, id } = pending[index]!;
    const key = kind + ":" + id;
    if (visited.has(key)) continue;
    visited.add(key);
    if (kind === "asset") {
      const asset = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=?").get(id);
      if (!asset) { problems.push({ kind: "asset_missing", reference: id }); continue; }
      const document = JSON.parse(asset.document) as { requires?: string[]; beans?: string[]; evidence?: Array<{ kind: string; id: string }> };
      scan(document);
      for (const ref of document.requires ?? []) queue("asset", ref);
      for (const ref of document.beans ?? []) queue("bean", ref);
      for (const { kind, id } of document.evidence ?? []) evidence(kind, id);
      for (const edge of await db.query<{ kind: string; ref_id: string }>(
        "SELECT kind,ref_id FROM asset_edges WHERE asset_id=? ORDER BY kind,ref_id",
      ).all(id)) {
        evidence(edge.kind, edge.ref_id);
      }
    } else if (kind === "bean") {
      const bean = await db.query<{ expired_at: string | null }>("SELECT expired_at FROM beans WHERE id=?").get(id);
      if (!bean) { problems.push({ kind: "bean_missing", reference: id }); continue; }
      const files = await db.query<{ digest: string; size: number | string | bigint }>("SELECT digest,size FROM payload_files WHERE bean_id=?").all(id);
      if (bean.expired_at && !files.length) problems.push({ kind: "bean_payload_unavailable", reference: id });
      for (const { digest, size } of files) {
        const count = Number(size);
        if (!Number.isSafeInteger(count) || count < 0) problems.push({ kind: "invalid_payload_size", reference: digest });
        else addDigest(digest, count);
      }
    } else if (kind === "run") {
      const run = await db.query<{ epoch: string; inputs: string; outputs: string; plan: string }>(
        "SELECT epoch,inputs,outputs,plan FROM runs WHERE id=?",
      ).get(id);
      if (!run) { problems.push({ kind: "run_missing", reference: id }); continue; }
      epochs.add(run.epoch);
      scan(JSON.parse(run.inputs), true);
      scan(JSON.parse(run.outputs), true);
      scan(JSON.parse(run.plan));
      for (const { job_id } of await db.query<{ job_id: string }>("SELECT job_id FROM run_node_jobs WHERE run_id=?").all(id)) queue("job", job_id);
    } else if (kind === "job") {
      const job = await db.query<{ epoch: string; inputs: string; outputs: string; params: string }>(
        "SELECT epoch,inputs,outputs,params FROM jobs WHERE id=?",
      ).get(id);
      if (!job) { problems.push({ kind: "job_missing", reference: id }); continue; }
      epochs.add(job.epoch);
      scan(JSON.parse(job.inputs), true);
      scan(JSON.parse(job.outputs), true);
      scan(JSON.parse(job.params));
      for (const { bean_id } of await db.query<{ bean_id: string }>("SELECT bean_id FROM lineage WHERE job_id=?").all(id)) queue("bean", bean_id);
    } else if (!await db.query("SELECT 1 FROM execution_origins WHERE kind='turn' AND execution_id=?").get(id)) {
      problems.push({ kind: "turn_missing", reference: id });
    }
  }

  const registry = [];
  for (const epoch of [...epochs].sort()) {
    const frozen = await db.query<FrozenRegistryRow>("SELECT tree_digest,payload,payload_digest FROM registry_snapshots WHERE epoch=?").get(epoch);
    const manifest = await db.query<{ files: string }>("SELECT files FROM async_registry_files WHERE epoch=?").get(epoch);
    if (!frozen || !manifest) { problems.push({ kind: "frozen_registry_missing", reference: epoch }); continue; }
    try {
      const files = JSON.parse(manifest.files) as Record<string, string>;
      if (!files || typeof files !== "object" || Array.isArray(files) || digestBytes(canonicalBytes(files)) !== frozen.tree_digest) throw new Error();
      const paths = new Set<string>();
      for (const [path, digest] of Object.entries(files)) {
        const folded = path.toLowerCase();
        if (paths.has(folded) || path.split("/").some((part) => !part || /^\.{1,2}$|^\.git$/i.test(part) || /[\\:\0]/.test(part))
          || typeof digest !== "string" || !sha256.test(digest)) throw new Error();
        paths.add(folded);
      }
      const snapshot = restoreRegistrySnapshot(epoch, frozen);
      scan(snapshot.docs);
      for (const digest of Object.values(files)) addDigest(digest);
      registry.push({ epoch, tree_digest: frozen.tree_digest, files });
    } catch { problems.push({ kind: "frozen_registry_invalid", reference: epoch }); }
  }
  const cas = [];
  if (digests.size && !providers.blob) problems.push({ kind: "source_blob_provider_unavailable" });
  for (const [digest, size] of [...digests].sort(([left], [right]) => left.localeCompare(right))) {
    let verified = false;
    if (providers.blob) {
      try {
        const bytes = await providers.blob.get(digest);
        verified = digestBytes(bytes) === digest && (size === undefined || bytes.byteLength === size);
        if (!verified) problems.push({ kind: "cas_integrity_failed", reference: digest });
      } catch { problems.push({ kind: "cas_unreadable", reference: digest }); }
    }
    cas.push({ digest, ...(size === undefined ? {} : { size }), verified });
  }
  const vault = [];
  if (vaultRefs.size && !providers.secret) problems.push({ kind: "source_vault_provider_unavailable" });
  for (const ref of [...vaultRefs].sort()) {
    const reference = digestBytes(canonicalBytes(ref));
    let available = false;
    if (providers.secret) {
      try { available = await providers.secret.has(ref); }
      catch { problems.push({ kind: "vault_reference_unreadable", reference }); }
      if (!available && !problems.some((issue) => issue.reference === reference)) problems.push({ kind: "vault_reference_missing", reference });
    }
    vault.push({ reference, available });
  }
  return { complete: problems.length === 0, problems, cas, registry, vault };
}
