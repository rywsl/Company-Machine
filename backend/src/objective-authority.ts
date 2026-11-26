import { compileExpr } from "../mrl/evaluator";
import { BOOL, DYN } from "../mrl/types";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, SystemClock, utcIso, type Clock } from "./legacy/foundation";
import { nominalTypeId, readRegistryTree, type Snapshot } from "./legacy/snapshot";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";
import { normalizeObjectiveRules, type ObjectiveRule } from "./objective-rules";

type Data = Record<string, unknown>;
type JobCase = { name: string; kind: "job"; subject: string; tags: string[]; uses_target: boolean; assert: string };
type ContractDocument = {
  key: string;
  kind: "contract";
  summary: string;
  scope: { subject: "factory"; conditions?: string };
  beans: [];
  requires: [];
  evidence: [];
  data: { registry: string[]; files: string[]; cases: JobCase[]; revision?: string };
};
type ContractAsset = { id: string; document: ContractDocument; by: string; created_at: string; released: false };
export type ObjectiveDocument = {
  key: string; kind: "objective"; summary: string; scope: { subject: "factory"; conditions?: string };
  beans: []; requires: [string]; evidence: [];
  data: { intent: string; observation_scope: string; contract: string; rules?: ObjectiveRule[] };
};
export type ObjectiveAsset = Omit<ContractAsset, "document"> & { document: ObjectiveDocument };
type ContractStandards = { registry: Record<string, string>; files: Record<string, string> };
type Authorization = { asset_id: string; standards: ContractStandards; standards_digest: string; by: string; at: string };
type AssetRow = { id: string; document: string; by_actor: string; created_at: string };
type AuthorizationRow = { asset_id: string; standards: string; by_actor: string; at: string };

const namePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const stationPattern = /^station:([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*@[0-9]+)$/;
const imagePattern = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

function invalid(field: string, reason: string): never {
  throw new FactoryError("ASSET_CONTRACT_INVALID", "契约内容或标准无效", { field, reason });
}

function record(value: unknown, fields: string[], field: string, reject = invalid): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) reject(field, "object-required");
  const data = value as Data;
  if (Object.keys(data).some((key) => !fields.includes(key))) reject(field, "unknown-field");
  return data;
}

function text(value: unknown, field: string, reject = invalid): string {
  if (typeof value !== "string" || !value.trim()) return reject(field, "text-required");
  return value;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) invalid(field, "list-required");
  return [...new Set(value.map((item) => text(item, field)))].sort();
}

function normalizeContract(input: unknown): ContractDocument {
  const root = record(input, ["key", "kind", "summary", "scope", "beans", "requires", "evidence", "data"], "document");
  const key = text(root.key, "key");
  if (!namePattern.test(key) || root.kind !== "contract") invalid("kind", "contract-asset-required");
  for (const field of ["beans", "requires", "evidence"]) {
    const references = root[field] ?? [];
    if (!Array.isArray(references) || references.length) invalid(field, "references-unsupported-for-contract-registration");
  }
  const scope = record(root.scope, ["subject", "conditions"], "scope");
  if (scope.subject !== "factory") invalid("scope.subject", "factory-scope-required");
  const data = record(root.data, ["registry", "files", "cases", "revision"], "data");
  if (!Array.isArray(data.cases) || !data.cases.length) invalid("data.cases", "cases-required");
  const cases: JobCase[] = data.cases.map((input, index) => {
    const field = "data.cases[" + index + "]";
    const entry = record(input, ["name", "kind", "subject", "tags", "uses_target", "assert"], field);
    const subject = text(entry.subject, field + ".subject");
    if (entry.kind !== "job" || !stationPattern.test(subject)) invalid(field, "registry-job-case-required");
    const tags = strings(entry.tags, field + ".tags");
    if (!tags.length || typeof entry.uses_target !== "boolean") invalid(field, "tags-and-target-required");
    const assertion = text(entry.assert, field + ".assert");
    if (assertion.length > 4096) invalid(field + ".assert", "expression-too-large");
    try { compileExpr(assertion, { environment: { out: DYN }, expect: BOOL }); }
    catch { invalid(field + ".assert", "invalid-boolean-mrl"); }
    return { name: text(entry.name, field + ".name"), kind: "job", subject, tags, uses_target: entry.uses_target, assert: assertion };
  });
  if (new Set(cases.map(({ name }) => name)).size !== cases.length || !cases.some(({ uses_target }) => uses_target)) {
    invalid("data.cases", "unique-names-and-required-target");
  }
  const files = strings(data.files ?? [], "data.files");
  for (const file of files) {
    if (/[\\:\u0000-\u001f\u007f]/.test(file) || file.split("/").some((part) => !part || part === "." || part === ".." || part === ".git")) {
      invalid("data.files", "invalid-registry-file-path");
    }
  }
  return {
    key, kind: "contract", summary: text(root.summary, "summary"),
    scope: { subject: "factory", ...(scope.conditions === undefined ? {} : { conditions: text(scope.conditions, "scope.conditions") }) },
    beans: [], requires: [], evidence: [],
    data: {
      registry: strings(data.registry ?? [], "data.registry"), files, cases,
      ...(data.revision === undefined ? {} : { revision: text(data.revision, "data.revision") }),
    },
  };
}

function hash(value: unknown): string { return digestBytes(canonicalBytes(value)); }

function normalizeObjective(input: unknown): ObjectiveDocument {
  const reject = (field: string, reason: string): never => {
    throw new FactoryError("OBJECTIVE_INVALID", "目标资产无效", { field, reason });
  };
  const doc = record(input, ["key", "kind", "summary", "scope", "beans", "requires", "evidence", "data"], "document", reject);
  if (doc.kind !== "objective") return reject("kind", "objective-required");
  const key = text(doc.key, "key", reject);
  if (!namePattern.test(key)) return reject("key", "invalid-key");
  const scope = record(doc.scope, ["subject", "conditions"], "scope", reject);
  if (scope.subject !== "factory") return reject("scope.subject", "factory-scope-required");
  const data = record(doc.data, ["intent", "observation_scope", "contract", "rules"], "data", reject);
  const contract = text(data.contract, "data.contract", reject);
  if (!/^asset:sha256:[a-f0-9]{64}$/.test(contract)) return reject("data.contract", "contract-identity-required");
  if (!Array.isArray(doc.requires) || !doc.requires.length || doc.requires.some((asset) => asset !== contract)) {
    return reject("requires", "objective-contract-reference-required");
  }
  for (const field of ["beans", "evidence"]) {
    const references = doc[field] ?? [];
    if (!Array.isArray(references) || references.length) return reject(field, "unavailable-reference-kind");
  }
  return {
    key, kind: "objective", summary: text(doc.summary, "summary", reject),
    scope: { subject: "factory", ...(scope.conditions === undefined ? {} : { conditions: text(scope.conditions, "scope.conditions", reject) }) },
    beans: [], requires: [contract], evidence: [],
    data: { intent: text(data.intent, "data.intent", reject), observation_scope: text(data.observation_scope, "data.observation_scope", reject), contract,
      ...(data.rules === undefined ? {} : { rules: normalizeObjectiveRules(data.rules) }) },
  };
}

async function resolveStandards(document: ContractDocument, snapshot: Snapshot): Promise<ContractStandards> {
  const registry: Record<string, string> = Object.create(null);
  const files: Record<string, string> = Object.create(null);
  const requiredFiles = new Set(document.data.files);
  const addType = (reference: string): void => {
    const parsed = /^(?:list<)?([a-z0-9.-]+@[0-9]+(?:\.[0-9]+)?)(?:>)?$/.exec(reference);
    if (!parsed || reference.startsWith("list<") !== reference.endsWith(">")) invalid("data.cases", "unsupported-output-type");
    const key = snapshot.typeKey(nominalTypeId(parsed[1]));
    if (Object.hasOwn(registry, key)) return;
    const spec = snapshot.spec(key);
    registry[key] = hash(spec);
    for (const validator of spec.validators ?? []) {
      if (typeof validator.image !== "string" || !imagePattern.test(validator.image)) invalid("data.cases", "unpinned-validator");
      for (const fixture of [...(validator.fixtures?.accept ?? []), ...(validator.fixtures?.reject ?? [])]) requiredFiles.add(fixture);
    }
    if (spec.extends) addType(spec.extends);
  };
  for (const { subject } of document.data.cases) {
    const key = "Station:" + stationPattern.exec(subject)![1];
    if (!Object.hasOwn(snapshot.docs, key)) invalid("data.cases", "station-not-found");
    const { role, inputs = {}, outputs = {}, gate = {} } = snapshot.spec(key);
    if (role === "sink" || gate.judge || !Object.keys(outputs).length) invalid("data.cases", "unsupported-station-standard");
    registry[key] = hash({ role, inputs, outputs, gate });
    for (const declaration of Object.values(outputs)) {
      addType(String((declaration as Data).type));
    }
  }
  for (const key of document.data.registry) {
    if (!Object.hasOwn(snapshot.docs, key)) invalid("data.registry", "spec-not-found");
    registry[key] = hash(snapshot.doc(key));
  }
  if (requiredFiles.size) {
    const trackedFiles = (await readRegistryTree(snapshot.root)).entries;
    for (const file of requiredFiles) {
      if (!Object.hasOwn(trackedFiles, file)) invalid("data.files", "registry-file-not-found");
      files[file] = trackedFiles[file];
    }
  }
  return { registry, files };
}

function actor(value: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 255 || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid("by", "invalid-host-audit-actor");
  }
  return value.trim();
}

function decodeAuthorization(row: AuthorizationRow): Authorization {
  const standards = JSON.parse(row.standards) as ContractStandards;
  return { asset_id: row.asset_id, standards, standards_digest: hash(standards), by: row.by_actor, at: row.at };
}

/** Host authority for immutable factory-scoped job contracts. */
export class ObjectiveContractAuthority {
  private constructor(private readonly db: AsyncStateDatabase, private readonly clock: Clock) {}

  static async open(db: AsyncStateDatabase, clock: Clock = new SystemClock()): Promise<ObjectiveContractAuthority> {
    await db.exec(db.dialect === "mysql" ? `CREATE TABLE IF NOT EXISTS asset_records (
      id VARCHAR(128) PRIMARY KEY, document MEDIUMTEXT NOT NULL, by_actor VARCHAR(255) NOT NULL,
      created_at VARCHAR(64) NOT NULL, released_at VARCHAR(64), release_reason TEXT
    )` : `CREATE TABLE IF NOT EXISTS asset_records (
      id VARCHAR(128) PRIMARY KEY, document TEXT NOT NULL, by_actor VARCHAR(255) NOT NULL,
      created_at VARCHAR(64) NOT NULL, released_at VARCHAR(64), release_reason TEXT
    )`);
    await db.exec(db.dialect === "mysql" ? `CREATE TABLE IF NOT EXISTS asset_authorizations (
      asset_id VARCHAR(128) PRIMARY KEY REFERENCES asset_records(id), kind VARCHAR(32) NOT NULL,
      standards MEDIUMTEXT NOT NULL, by_actor VARCHAR(255) NOT NULL, at VARCHAR(64) NOT NULL
    )` : `CREATE TABLE IF NOT EXISTS asset_authorizations (
      asset_id VARCHAR(128) PRIMARY KEY REFERENCES asset_records(id), kind VARCHAR(32) NOT NULL,
      standards TEXT NOT NULL, by_actor VARCHAR(255) NOT NULL, at VARCHAR(64) NOT NULL
    )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS asset_edges (
      asset_id VARCHAR(128) NOT NULL REFERENCES asset_records(id), kind VARCHAR(32) NOT NULL, ref_id VARCHAR(128) NOT NULL,
      PRIMARY KEY(asset_id,kind,ref_id)
    )`);
    return new ObjectiveContractAuthority(db, clock);
  }

  private async get(id: string, db = this.db): Promise<ContractAsset> {
    const row = await db.query<AssetRow>("SELECT id,document,by_actor,created_at FROM asset_records WHERE id=? AND released_at IS NULL").get(id);
    if (!row) throw new FactoryError("ASSET_NOT_FOUND", "找不到可用的契约资产", { id });
    const document = normalizeContract(JSON.parse(row.document));
    if ("asset:" + hash(document) !== row.id) invalid("id", "contract-digest-mismatch");
    return { id: row.id, document, by: row.by_actor, created_at: row.created_at, released: false };
  }

  async register(input: unknown, by: string): Promise<ContractAsset> {
    const document = normalizeContract(input);
    const bytes = canonicalBytes(document);
    if (bytes.length > 256 * 1024) invalid("document", "contract-too-large");
    const id = "asset:" + digestBytes(bytes);
    const fields = ["id", "document", "by_actor", "created_at"];
    return this.db.transaction(async (db) => {
      await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_records", fields, ["id"]))
        .run(id, new TextDecoder().decode(bytes), actor(by), utcIso(this.clock.now()));
      return this.get(id, db);
    });
  }

  async registerObjective(input: unknown, by: string): Promise<ObjectiveAsset> {
    const document = normalizeObjective(input);
    const serialized = canonicalJson(document);
    if (Buffer.byteLength(serialized) > 256 * 1024) throw new FactoryError("OBJECTIVE_INVALID", "目标资产超出大小限制", { field: "document" });
    const id = "asset:" + hash(document);
    return this.db.transaction(async (db) => {
      const contract = document.data.contract;
      await this.get(contract, db);
      if (!(await db.query("SELECT 1 AS authorized FROM asset_authorizations WHERE asset_id=? AND kind='contract'").get(contract))) {
        throw new FactoryError("ASSET_NOT_AUTHORIZED", "目标引用的契约尚未获得宿主授权", { id: contract });
      }
      await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_records", ["id", "document", "by_actor", "created_at"], ["id"]))
        .run(id, serialized, actor(by), utcIso(this.clock.now()));
      await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_edges", ["asset_id", "kind", "ref_id"], ["asset_id", "kind", "ref_id"]))
        .run(id, "requires", contract);
      return this.getObjective(id, db);
    });
  }

  async getObjective(id: string, db = this.db): Promise<ObjectiveAsset> {
    const row = await db.query<AssetRow>("SELECT id,document,by_actor,created_at FROM asset_records WHERE id=? AND released_at IS NULL").get(id);
    if (!row) throw new FactoryError("ASSET_NOT_FOUND", "找不到可用的目标资产", { id });
    const document = normalizeObjective(JSON.parse(row.document));
    const edge = await db.query("SELECT 1 AS linked FROM asset_edges WHERE asset_id=? AND kind='requires' AND ref_id=?").get(id, document.data.contract);
    if ("asset:" + hash(document) !== row.id || !edge) throw new FactoryError("ASSET_REFERENCE_INVALID", "目标资产依赖或内容摘要不匹配", { id });
    return { id, document, by: row.by_actor, created_at: row.created_at, released: false };
  }

  async authorize(id: string, snapshot: Snapshot, by: string, options: { requireActiveEpoch?: boolean } = {}): Promise<Authorization> {
    const { document } = await this.get(id);
    const standards = await resolveStandards(document, snapshot);
    const serialized = canonicalJson(standards);
    return this.db.transaction(async (db) => {
      if (options.requireActiveEpoch) {
        await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
        const pointer = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
        if (pointer?.epoch !== snapshot.epoch) throw this.stale(id);
      }
      await this.get(id, db);
      const fields = ["asset_id", "kind", "standards", "by_actor", "at"];
      await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_authorizations", fields, ["asset_id"]))
        .run(id, "contract", serialized, actor(by), utcIso(this.clock.now()));
      const row = await db.query<AuthorizationRow>("SELECT asset_id,standards,by_actor,at FROM asset_authorizations WHERE asset_id=? AND kind='contract'").get(id);
      if (!row || canonicalJson(JSON.parse(row.standards)) !== serialized) throw this.stale(id);
      return decodeAuthorization(row);
    });
  }

  async requireAuthorized(id: string, snapshot: Snapshot, db = this.db): Promise<Authorization> {
    const { document } = await this.get(id, db);
    const row = await db.query<AuthorizationRow>("SELECT asset_id,standards,by_actor,at FROM asset_authorizations WHERE asset_id=? AND kind='contract'").get(id);
    if (!row) throw new FactoryError("ASSET_NOT_AUTHORIZED", "契约尚未获得宿主授权", { id });
    let standards: ContractStandards;
    try { standards = await resolveStandards(document, snapshot); }
    catch (error) {
      if (error instanceof FactoryError && ["ASSET_CONTRACT_INVALID", "TYPE_NOT_FOUND"].includes(error.code)) throw this.stale(id);
      throw error;
    }
    if (canonicalJson(standards) !== canonicalJson(JSON.parse(row.standards))) throw this.stale(id);
    return decodeAuthorization(row);
  }

  private stale(id: string): FactoryError {
    return new FactoryError("ASSET_CONTEXT_STALE", "契约的有效标准或当前 epoch 已变化", { id });
  }
}
