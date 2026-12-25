import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessEvent } from "./harness";
import type { BlobProvider } from "./providers";
import { buildInClause, insertIgnore } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { executionFaultReason } from "./operator-faults";
import { operatorProgramSchema } from "./operator-program-schema";
import { publishedRun, runReceiptQuery, type RunReceipt } from "./production-releases";

export const operatorSkillSchema = `
  ${operatorProgramSchema}
  CREATE TABLE IF NOT EXISTS operator_skill_versions (
    id VARCHAR(71) PRIMARY KEY, business_system_id VARCHAR(255) NOT NULL,
    unit_id VARCHAR(255) NOT NULL, skill_key VARCHAR(64) NOT NULL, base_id VARCHAR(71), document TEXT NOT NULL,
    base_generation INTEGER NOT NULL, executable INTEGER NOT NULL,
    source_run_id VARCHAR(255) NOT NULL, source_unit_run_id VARCHAR(255) NOT NULL,
    source_attempt INTEGER NOT NULL, created_at VARCHAR(32) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS operator_skill_heads (
    unit_id VARCHAR(255) NOT NULL, skill_key VARCHAR(64) NOT NULL, version_id VARCHAR(71), generation INTEGER NOT NULL DEFAULT 0,
    review_pending_at VARCHAR(32), PRIMARY KEY(unit_id,skill_key)
  );
  CREATE INDEX IF NOT EXISTS operator_skill_review_pending ON operator_skill_heads(review_pending_at);
  CREATE TABLE IF NOT EXISTS operator_skill_attempts (
    unit_run_id VARCHAR(255) NOT NULL, attempt INTEGER NOT NULL, unit_id VARCHAR(255) NOT NULL,
    versions TEXT NOT NULL, trial_version_id VARCHAR(71), active_trial_unit_id VARCHAR(255) UNIQUE, evidence TEXT,
    outcome VARCHAR(24), PRIMARY KEY(unit_run_id, attempt)
  );
  CREATE TABLE IF NOT EXISTS operator_skill_attempt_uses (
    unit_run_id VARCHAR(255) NOT NULL, attempt INTEGER NOT NULL, version_id VARCHAR(71) NOT NULL,
    evidence TEXT NOT NULL, PRIMARY KEY(unit_run_id,attempt,version_id)
  );
  CREATE TABLE IF NOT EXISTS operator_skill_tool_calls (
    unit_run_id VARCHAR(255) NOT NULL, attempt INTEGER NOT NULL, call_id VARCHAR(71) NOT NULL,
    version_id VARCHAR(71) NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(unit_run_id,attempt,call_id)
  );
  CREATE TABLE IF NOT EXISTS operator_skill_publications (
    version_id VARCHAR(71) NOT NULL, business_system_id VARCHAR(255) NOT NULL,
    published_at VARCHAR(32) NOT NULL, PRIMARY KEY(business_system_id,version_id)
  );
`;

export const operatorSkillOperations = new Set(["operator.skill.list", "operator.skill.read", "operator.skill.save", "operator.skill.rollback", "operator.skill.catalog", "operator.skill.adopt"]);
export const operatorSkillManifest = "operator-skills.json";
export type OperatorSkillMailbox = (op: string, args: Record<string, unknown>) => Promise<unknown>;
const skillFolder = "operator-skills";
const skillFilePath = /^(?:[a-z0-9][a-z0-9_-]{0,63}\/){0,3}[a-z0-9][a-z0-9_.-]{0,79}\.(?:md|ts|mjs|js|json|html|css)$/;
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/;
const digest = (data: string | Uint8Array) => "sha256:" + createHash("sha256").update(data).digest("hex");

type Database = StateDatabase | AsyncStateDatabase;
export type OperatorSkillScope = { runId: string; unitRunId: string; attempt: number; unitId: string; businessSystemId: string };
type Scope = OperatorSkillScope;
export type OperatorScriptBundle = {
  key: string; versionId: string; entry: string; trial: boolean; codeDigest: string;
  files: Array<{ path: string; content: string }>;
};
type SkillFile = { path: string; digest: string; size: number };
type SkillDocument = {
  summary: string; applicability: string; files: SkillFile[];
  // Only the verified mailbox scope can produce this binding. The digest is part
  // of the existing version seal, including in a frozen production release.
  authorship?: { context: string; adoptedFrom?: string; repair?: string };
};
export type ScriptOrigin = {
  originId: string; sourceVersion: string; entry: string; entryDigest: string;
  context: OperatorSkillScope; contextRef: string; codeDigest: string;
};
function contextRef(scope: Scope) {
  return digest(JSON.stringify(["mao.operator-context/1", scope.businessSystemId, scope.unitId,
    scope.runId, scope.unitRunId, scope.attempt]));
}
type SkillVersion = Scope & { id: string; key: string; baseId: string | null; document: SkillDocument; createdAt: string };
type VersionRow = { id: string; business_system_id: string; unit_id: string; skill_key: string; base_id: string | null; document: string;
  base_generation: number; source_run_id: string; source_unit_run_id: string; source_attempt: number; created_at: string };
type AttemptRow = { versions: string; trial_version_id: string | null; evidence: string | null; outcome: string | null };
type TerminalTrialRow = AttemptRow & Pick<VersionRow, "document" | "skill_key" | "base_generation"> & {
  unit_run_id: string; attempt: number; status: string; accepted_output_contract: string | null;
  outputs: string; program_status: string | null };
type SkillAccess = { path: string; digest: string; kind: "bun-execution" | "read" | "managed-script"; repairRequired?: true };
export type OperatorSkillSelection = { version: SkillVersion; trial: boolean };

function version(row: VersionRow): SkillVersion {
  return { id: row.id, key: row.skill_key, businessSystemId: row.business_system_id, unitId: row.unit_id, baseId: row.base_id, document: JSON.parse(row.document),
    createdAt: row.created_at, runId: row.source_run_id, unitRunId: row.source_unit_run_id, attempt: Number(row.source_attempt) };
}

function field(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("OPERATOR_SKILL_INPUT_INVALID");
  return value.trim();
}

function skillKey(value: unknown): string {
  const key = field(value, 64);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(key) || windowsDevice.test(key)) throw new Error("OPERATOR_SKILL_INPUT_INVALID");
  return key;
}

const executableFile = (path: string) => /\.(?:m?js|ts)$/.test(path);
const programEntry = (path: string) => executableFile(path) && !/\.(?:test|spec)\.(?:m?js|ts)$/.test(path);
const invalidSyntax = "OPERATOR_SKILL_SYNTAX_INVALID";

// A double-encoded file can look like a valid single-line program with escaped strings.
// Only reject a suspect source if Bun cannot parse it. Never expand escapes or run macros.
function brokenLineBreaks({ path, content }: { path: string; content: string }) {
  if (!executableFile(path) || /[\r\n]/.test(content.trim()) || content.indexOf("\\n") === content.lastIndexOf("\\n")) return false;
  try {
    new Bun.Transpiler({ loader: path.endsWith(".ts") ? "ts" : "js", macro: false }).scan(content);
    return false;
  } catch { return true; }
}
// A new description, skill key or file order does not repair executable code.
const codeDigest = (document: SkillDocument) => digest(JSON.stringify(document.files
  .filter(file => executableFile(file.path)).map(file => file.digest).sort()));
const validSkillPath = (path: string) => typeof path === "string" && (path === "SKILL.md" || skillFilePath.test(path))
  && !path.split("/").some(part => part.includes("..") || windowsDevice.test(part));

function checkSkillFiles(files: SkillFile[]) {
  if (!Array.isArray(files) || !files.length || files.length > 12
    || files.some(file => !file || !validSkillPath(file.path) || !/^sha256:[0-9a-f]{64}$/.test(file.digest)
      || !Number.isSafeInteger(file.size) || file.size < 1)
    || new Set(files.map(file => file.path.toLowerCase())).size !== files.length
    || files.reduce((sum, file) => sum + file.size, 0) > 200_000) {
    throw new Error("OPERATOR_SKILL_FILES_INVALID");
  }
}

function checkVersion(selected: SkillVersion) {
  const { id, key, unitId, businessSystemId, document } = selected;
  if (document.authorship && document.authorship.context !== contextRef(selected)) {
    throw new Error("OPERATOR_SKILL_CONTEXT_MISMATCH");
  }
  checkSkillFiles(document.files);
  if (skillKey(key) !== key || id !== digest(JSON.stringify({ businessSystemId, unitId, key, document }))) {
    throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function candidate(input: Record<string, unknown>) {
  const summary = field(input.summary, 2000);
  const applicability = field(input.applicability, 500);
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > 12) throw new Error("OPERATOR_SKILL_FILES_INVALID");
  const files = input.files.map((file: unknown) => {
    const { path, content } = object(file);
    if (typeof path !== "string" || !validSkillPath(path)
      || typeof content !== "string" || !content.trim() || content.includes("\0")) throw new Error("OPERATOR_SKILL_FILES_INVALID");
    return { path, content, bytes: new TextEncoder().encode(content) };
  }).sort((left, right) => left.path.localeCompare(right.path, "en"));
  return { key: skillKey(input.key), summary, applicability, files };
}

export function operatorSkillCandidate(args: Record<string, unknown>, redact: (value: string) => string = value => value) {
  const parsed = candidate(args);
  const texts = [parsed.summary, parsed.applicability, ...parsed.files.map(file => file.content)];
  if (texts.some(value => redact(value) !== value || /\[REDACTED\]/i.test(value))) throw new Error("OPERATOR_SKILL_SECRET");
  const files = parsed.files.map(file => ({ path: file.path, digest: digest(file.bytes), size: file.bytes.length }));
  checkSkillFiles(files);
  if (parsed.files.some(brokenLineBreaks)) throw new Error(invalidSyntax);
  const document: SkillDocument = { summary: parsed.summary, applicability: parsed.applicability, files };
  return { key: parsed.key, document, parsed };
}

export class OperatorSkills {
  constructor(private readonly db: Database, readonly blob: BlobProvider, private readonly now: () => string) {}

  private async head(unitId: string, key: string) {
    const row = await this.db.query<{ version_id: string | null; generation: number }>("SELECT version_id,generation FROM operator_skill_heads WHERE unit_id=? AND skill_key=?").get(unitId, key);
    return { id: row?.version_id ?? null, generation: Number(row?.generation ?? 0) };
  }

  async list(scope: Pick<Scope, "unitId" | "businessSystemId">) {
    const rows = await this.db.query<VersionRow>(`
      SELECT * FROM operator_skill_versions WHERE business_system_id=? AND unit_id=? ORDER BY created_at DESC,id DESC LIMIT 50
    `).all(scope.businessSystemId, scope.unitId);
    const heads = await this.db.query<{ skill_key: string; version_id: string | null; generation: number }>(
      "SELECT skill_key,version_id,generation FROM operator_skill_heads WHERE unit_id=? ORDER BY skill_key",
    ).all(scope.unitId);
    const trials = await this.db.query<AttemptRow & { unit_run_id: string; attempt: number }>(
      "SELECT * FROM operator_skill_attempts WHERE unit_id=? AND trial_version_id IS NOT NULL ORDER BY CASE WHEN outcome='skipped' THEN 0 ELSE 1 END,unit_run_id,attempt",
    ).all(scope.unitId);
    const trialByVersion = new Map(trials.map(row => [row.trial_version_id, row]));
    return { heads: heads.map(row => ({ key: row.skill_key, versionId: row.version_id, generation: Number(row.generation) })), versions: rows.map(row => {
      const trial = trialByVersion.get(row.id);
      return { ...version(row), trial: trial ? { unitRunId: trial.unit_run_id, attempt: Number(trial.attempt),
        outcome: trial.outcome, evidence: trial.evidence ? JSON.parse(trial.evidence) : undefined } : undefined };
    }) };
  }

  async listSystem(businessSystemId: string) {
    const rows = await this.db.query<VersionRow & { active_version_id: string | null }>(`
      SELECT v.*,h.version_id AS active_version_id FROM operator_skill_versions AS v
      LEFT JOIN operator_skill_heads AS h ON h.unit_id=v.unit_id AND h.skill_key=v.skill_key WHERE v.business_system_id=?
      ORDER BY v.created_at DESC,v.id DESC LIMIT 100`).all(businessSystemId);
    return { versions: rows.map(row => ({ ...version(row), active: row.id === row.active_version_id })) };
  }

  async read(scope: Pick<Scope, "unitId" | "businessSystemId">, id: string, path: string) {
    const row = await this.db.query<VersionRow>("SELECT * FROM operator_skill_versions WHERE business_system_id=? AND unit_id=? AND id=?")
      .get(scope.businessSystemId, scope.unitId, id);
    const file = row && version(row).document.files.find(file => file.path === path);
    if (!file) throw new Error("OPERATOR_SKILL_FILE_UNAVAILABLE");
    return { versionId: id, ...file, content: new TextDecoder("utf-8", { fatal: true }).decode(await this.readFile(file)) };
  }

  async publish(scope: Pick<Scope, "unitId" | "businessSystemId">, id: string, targetSystemId: string) {
    const active = await this.db.query<VersionRow>(`
      SELECT v.* FROM operator_skill_versions AS v JOIN operator_skill_heads AS h ON h.unit_id=v.unit_id AND h.skill_key=v.skill_key AND h.version_id=v.id
      JOIN operator_skill_attempts AS a ON a.trial_version_id=v.id AND a.outcome='promoted'
      WHERE v.business_system_id=? AND v.unit_id=? AND v.id=?`).get(scope.businessSystemId, scope.unitId, id);
    if (!active) throw new Error("OPERATOR_SKILL_NOT_ACTIVE");
    const selected = version(active);
    checkVersion(selected);
    if (selected.document.files.some(f => executableFile(f.path)) && !await this.author(selected)) {
      throw new Error("OPERATOR_SKILL_ORIGIN_UNAVAILABLE");
    }
    const result = await this.db.query(insertIgnore(this.db.dialect ?? "sqlite", "operator_skill_publications",
      ["version_id", "business_system_id", "published_at"], ["business_system_id", "version_id"]))
      .run(id, targetSystemId, this.now());
    return { versionId: id, targetSystemId, published: true, duplicate: !result.changes };
  }

  private async catalog(systemId: string) {
    const rows = await this.db.query<VersionRow & { published_at: string }>(`
      SELECT v.*,p.published_at FROM operator_skill_publications AS p
      JOIN operator_skill_versions AS v ON v.id=p.version_id
      WHERE p.business_system_id=? ORDER BY p.published_at DESC,p.version_id DESC LIMIT 50`).all(systemId);
    return rows.map(row => {
      const { summary, applicability, files } = version(row).document;
      return { id: row.id, key: row.skill_key, unitId: row.unit_id, sourceSystemId: row.business_system_id,
        summary, applicability, files, publishedAt: row.published_at };
    });
  }

  private async save(scope: Scope, args: Record<string, unknown>, verifyOwnership: () => Promise<void>, redact: (value: string) => string) {
    const { parsed, document } = operatorSkillCandidate(args, redact);
    const { files } = document;
    for (const [index, file] of files.entries()) {
      if (await this.blob.put(parsed.files[index].bytes, file.digest) !== file.digest) throw new Error("OPERATOR_SKILL_BLOB_MISMATCH");
    }
    return this.saveDocument(scope, parsed.key, document, verifyOwnership);
  }

  private async saveDocument(scope: Scope, key: string, candidate: SkillDocument, verifyOwnership: () => Promise<void>, adoptedFrom?: string) {
    const { summary, applicability, files } = candidate;
    const document: SkillDocument = { summary, applicability, files, authorship: {
      context: contextRef(scope), ...(adoptedFrom && { adoptedFrom }),
    } };
    await verifyOwnership();
    const base = await this.head(scope.unitId, key);
    const id = digest(JSON.stringify({ businessSystemId: scope.businessSystemId, unitId: scope.unitId, key, document }));
    const dialect = this.db.dialect ?? "sqlite";
    await this.db.query(insertIgnore(dialect, "operator_skill_heads", ["unit_id", "skill_key"], ["unit_id", "skill_key"])).run(scope.unitId, key);
    const result = await this.db.query(insertIgnore(dialect, "operator_skill_versions", [
      "id", "business_system_id", "unit_id", "skill_key", "base_id", "base_generation", "executable", "document", "source_run_id", "source_unit_run_id", "source_attempt", "created_at",
    ], ["id"])).run(id, scope.businessSystemId, scope.unitId, key, base.id, base.generation, document.files.some(file => executableFile(file.path)) ? 1 : 0,
      JSON.stringify(document), scope.runId, scope.unitRunId, scope.attempt, this.now());
    return { key, versionId: id, saved: Boolean(result.changes), activeVersionId: base.id, generation: base.generation };
  }

  async mailbox(scope: Scope, op: string, args: Record<string, unknown>, verifyOwnership: () => Promise<void>, redact: (value: string) => string) {
    await verifyOwnership();
    if (op === "operator.skill.list") return this.list(scope);
    if (op === "operator.skill.read") {
      const file = await this.read(scope, field(args.versionId, 71), field(args.path, 330));
      await verifyOwnership();
      return file;
    }
    if (op === "operator.skill.save") return this.save(scope, args, verifyOwnership, redact);
    if (op === "operator.skill.catalog") return this.catalog(scope.businessSystemId);
    if (op === "operator.skill.adopt") {
      const id = field(args.versionId, 71);
      const found = await this.db.query<VersionRow>(`
        SELECT v.* FROM operator_skill_publications AS p JOIN operator_skill_versions AS v ON v.id=p.version_id
        WHERE p.business_system_id=? AND p.version_id=?`).get(scope.businessSystemId, id);
      if (!found) throw new Error("OPERATOR_SKILL_PUBLICATION_UNAVAILABLE");
      const parent = version(found);
      checkSkillFiles(parent.document.files);
      if (parent.document.files.some(f => executableFile(f.path)) && !await this.author(parent)) {
        throw new Error("OPERATOR_SKILL_ORIGIN_UNAVAILABLE");
      }
      return this.saveDocument(scope, args.key === undefined ? found.skill_key : skillKey(args.key), parent.document, verifyOwnership, id);
    }
    if (op !== "operator.skill.rollback") throw new Error("OPERATOR_SKILL_OPERATION_INVALID");
    const expected = field(args.expectedVersionId, 71);
    const generation = args.expectedGeneration;
    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) throw new Error("OPERATOR_SKILL_INPUT_INVALID");
    const current = await this.db.query<{ base_id: string | null; skill_key: string }>(
      "SELECT base_id,skill_key FROM operator_skill_versions WHERE id=? AND business_system_id=? AND unit_id=?",
    ).get(expected, scope.businessSystemId, scope.unitId);
    if (!current) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    await verifyOwnership();
    const result = await this.db.query("UPDATE operator_skill_heads SET version_id=?,generation=generation+1,review_pending_at=COALESCE(review_pending_at,?) WHERE unit_id=? AND skill_key=? AND version_id=? AND generation=?")
      .run(current.base_id, this.now(), scope.unitId, current.skill_key, expected, generation);
    if (!result.changes) throw new Error("OPERATOR_SKILL_HEAD_CHANGED");
    return { key: current.skill_key, activeVersionId: current.base_id, generation: generation + 1, rolledBack: expected };
  }

  private async finishTrials(unitId: string): Promise<void> {
    // Execution faults wait for diagnosis, but retryFaultedUnit starts a new attempt.
    // Login and other resumable waits still own their original trial.
    const rows = await this.db.query<TerminalTrialRow>(`
      SELECT a.*, CASE WHEN r.attempt=a.attempt THEN r.status ELSE 'superseded' END AS status,
        r.accepted_output_contract, r.outputs, p.status AS program_status, v.document, v.skill_key, v.base_generation
      FROM operator_skill_attempts AS a JOIN unit_runs AS r ON r.id=a.unit_run_id
      JOIN operator_skill_versions AS v ON v.id=a.trial_version_id
      LEFT JOIN operator_programs p ON p.unit_run_id=a.unit_run_id AND p.attempt=a.attempt
      WHERE a.unit_id=? AND a.trial_version_id IS NOT NULL AND a.outcome IS NULL
        AND (r.attempt<>a.attempt OR r.status IN ('completed','failed','cancelled','blocked')
          OR (r.status='waiting_resources' AND r.error IN (?, 'waiting-script-repair')))`).all(unitId, executionFaultReason);
    for (const row of rows) {
      const use = row.evidence && JSON.parse(row.evidence);
      // A shell probe before handing off to another version does not verify this trial.
      const successfulUse = use?.success === true && (use.kind === "read" || (use.kind === "managed-script"
        ? row.program_status === "completed" : !row.program_status));
      // A legacy malformed module cannot be verified by running a different file in the bundle.
      const source = await this.checkTrialSource(JSON.parse(row.document));
      if (source !== "ok" || !successfulUse || row.status !== "completed" || !row.accepted_output_contract || JSON.parse(row.outputs).length === 0) {
        const outcome = source === "repair" || row.evidence ? "unverified" : "skipped";
        await this.db.query("UPDATE operator_skill_attempts SET outcome=?,active_trial_unit_id=NULL WHERE unit_run_id=? AND attempt=? AND outcome IS NULL")
          .run(outcome, row.unit_run_id, row.attempt);
        continue;
      }
      await this.db.query("UPDATE operator_skill_heads SET version_id=?,generation=generation+1,review_pending_at=COALESCE(review_pending_at,?) WHERE unit_id=? AND skill_key=? AND generation=?")
        .run(row.trial_version_id, this.now(), unitId, row.skill_key, row.base_generation);
      const outcome = (await this.head(unitId, row.skill_key)).id === row.trial_version_id ? "promoted" : "superseded";
      await this.db.query("UPDATE operator_skill_attempts SET outcome=?,active_trial_unit_id=NULL WHERE unit_run_id=? AND attempt=? AND outcome IS NULL")
        .run(outcome, row.unit_run_id, row.attempt);
    }
  }

  async select(scope: Scope, _container: boolean): Promise<OperatorSkillSelection[]> {
    const receipt=publishedRun(await this.db.query<RunReceipt>(runReceiptQuery)
      .get(scope.runId,scope.businessSystemId),scope.businessSystemId);
    if(!receipt)await this.finishTrials(scope.unitId);
    const columns = ["unit_run_id", "attempt", "unit_id", "versions", "trial_version_id", "active_trial_unit_id"];
    const statement = this.db.query<AttemptRow>("SELECT * FROM operator_skill_attempts WHERE unit_run_id=? AND attempt=?");
    const result = await statement.get(scope.unitRunId, scope.attempt);
    if(receipt){
      const versions=receipt.skills.filter(item=>item.unit===scope.unitId).map(item=>item.revision);
      if(!result)await this.db.query(insertIgnore(this.db.dialect??"sqlite","operator_skill_attempts",columns))
        .run(scope.unitRunId,scope.attempt,scope.unitId,JSON.stringify(versions),null,null);
      const pinned=result??await statement.get(scope.unitRunId,scope.attempt);
      if(!pinned||pinned.trial_version_id||pinned.versions!==JSON.stringify(versions))throw new Error("OPERATOR_SKILL_SELECTION_UNAVAILABLE");
      const selection=await this.selection(scope,pinned);
      for(const skill of selection)checkVersion(skill.version);
      return selection;
    }
    if (result) return this.selection(scope, result);
    const active = await this.db.query<{ id: string; skill_key: string }>(`
      SELECT v.id,v.skill_key FROM operator_skill_heads AS h JOIN operator_skill_versions AS v ON h.version_id=v.id
      WHERE v.business_system_id=? AND v.unit_id=? ORDER BY v.skill_key
    `).all(scope.businessSystemId, scope.unitId);
    const pending = await this.trialCandidate(scope);
    const insert = this.db.query(insertIgnore(this.db.dialect ?? "sqlite", "operator_skill_attempts", columns));
    if (pending) {
      const versions = [...active.filter(row => row.skill_key !== pending.skill_key).map(row => row.id), pending.id];
      await insert.run(scope.unitRunId, scope.attempt, scope.unitId, JSON.stringify(versions), pending.id, scope.unitId);
    }
    await insert.run(scope.unitRunId, scope.attempt, scope.unitId, JSON.stringify(active.map(row => row.id)), null, null);
    const pinned = await statement.get(scope.unitRunId, scope.attempt);
    if (!pinned) throw new Error("OPERATOR_SKILL_SELECTION_UNAVAILABLE");
    return this.selection(scope, pinned);
  }

  private async trialCandidate(scope: Scope) {
    const candidates = this.db.query<VersionRow>(`
      SELECT v.* FROM operator_skill_versions AS v
      JOIN operator_skill_heads AS h ON h.unit_id=v.unit_id AND h.skill_key=v.skill_key
      WHERE v.business_system_id=? AND v.unit_id=? AND (v.source_unit_run_id<>? OR v.source_attempt<>?)
        AND v.base_generation=h.generation
        AND NOT EXISTS (SELECT 1 FROM operator_skill_attempts AS a WHERE a.trial_version_id=v.id AND (a.outcome IS NULL OR a.outcome<>'skipped'))
        AND NOT EXISTS (SELECT 1 FROM operator_skill_attempts AS a WHERE a.unit_id=v.unit_id AND a.trial_version_id IS NOT NULL AND a.outcome IS NULL)
      ORDER BY (SELECT COUNT(*) FROM operator_skill_attempts AS a WHERE a.trial_version_id=v.id),v.created_at DESC,v.id DESC LIMIT 16 OFFSET ?`);
    // Include documentation-only rewrites of a broken draft, without recording a fictitious execution.
    const rejected = this.db.query<{ document: string }>(`
      SELECT v.document FROM operator_skill_attempt_uses bad JOIN operator_skill_versions v ON v.id=bad.version_id
      WHERE bad.unit_run_id=? AND bad.attempt=? AND v.unit_id=? AND v.business_system_id=? AND bad.evidence LIKE ?`);
    const failures = new Map<string, Set<string>>();
    for (let offset = 0; ; offset += 16) {
      const rows = await candidates.all(scope.businessSystemId, scope.unitId, scope.unitRunId, scope.attempt, offset);
      for (const row of rows) {
        const source = row.source_unit_run_id + ":" + row.source_attempt;
        if (!failures.has(source)) {
          const broken = await rejected.all(row.source_unit_run_id, row.source_attempt, scope.unitId, scope.businessSystemId, '%"repairRequired":true%');
          failures.set(source, new Set(broken.map(item => codeDigest(JSON.parse(item.document)))));
        }
        if (!failures.get(source)!.has(codeDigest(JSON.parse(row.document)))) return row;
      }
      if (rows.length < 16) return;
    }
  }

  private async selection(scope: Scope, row: AttemptRow): Promise<OperatorSkillSelection[]> {
    const versions = JSON.parse(row.versions) as string[];
    const statement = this.db.query<VersionRow>(
      "SELECT * FROM operator_skill_versions WHERE id=? AND business_system_id=? AND unit_id=?",
    );
    return Promise.all(versions.map(async id => {
      const stored = await statement.get(id, scope.businessSystemId, scope.unitId);
      if (!stored) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
      return { version: version(stored), trial: row.trial_version_id === id };
    }));
  }

  private async program(scope: Scope, versionId: string, entry?: string) {
    const row = await this.db.query<VersionRow & Pick<AttemptRow, "versions" | "trial_version_id">>(`
      SELECT v.*, a.versions, a.trial_version_id FROM operator_skill_attempts a
      JOIN unit_runs r ON r.id=a.unit_run_id AND r.attempt=a.attempt AND r.unit_id=a.unit_id
      JOIN operator_skill_versions v ON v.unit_id=a.unit_id
      WHERE r.run_id=? AND r.id=? AND a.attempt=? AND a.unit_id=? AND v.business_system_id=? AND v.id=?`)
      .get(scope.runId, scope.unitRunId, scope.attempt, scope.unitId, scope.businessSystemId, versionId);
    if (!row) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    const selected = version(row);
    const draft = selected.runId === scope.runId && selected.unitRunId === scope.unitRunId && selected.attempt === scope.attempt;
    if(draft && publishedRun(await this.db.query<RunReceipt>(runReceiptQuery)
      .get(scope.runId,scope.businessSystemId),scope.businessSystemId))throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    if (!draft && !JSON.parse(row.versions).includes(selected.id)) {
      const work = selected.document.authorship?.repair;
      const verified = work && await this.verifiedRepair(scope,work);
      if (!verified || verified.versionId!==selected.id || entry!==verified.entry) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    }
    checkVersion(selected);
    const programs = selected.document.files.filter(file => programEntry(file.path));
    const file = entry === undefined
      ? programs.find(file => /^main\.(ts|m?js)$/.test(file.path)) ?? (programs.length === 1 ? programs[0] : undefined)
      : programs.find(file => file.path === entry);
    if (!file) throw new Error("OPERATOR_SKILL_ENTRY_UNAVAILABLE");
    return { file, selection: { version: selected, trial: row.trial_version_id === selected.id } };
  }

  // Resolve the actual publishing chain, never infer authorship from identical bytes.
  private async author(selected: SkillVersion) {
    const seen = new Set<string>();
    let current = selected;
    while (!seen.has(current.id)) {
      seen.add(current.id);
      checkVersion(current);
      const binding = current.document.authorship;
      if (!binding) return;
      if (!binding.adoptedFrom) return current;
      const row = await this.db.query<VersionRow>(`
        SELECT v.* FROM operator_skill_versions v JOIN operator_skill_publications p ON p.version_id=v.id
        WHERE v.id=? AND p.business_system_id=?`).get(binding.adoptedFrom, current.businessSystemId);
      if (!row) return;
      const parent = version(row);
      if (JSON.stringify(parent.document.files) !== JSON.stringify(current.document.files)) return;
      current = parent;
    }
  }

  /** Trusted host only. Never put another Operator's private context in the script payload or mailbox. */
  async scriptOrigin(scope: Scope, versionId: string, entry: string): Promise<ScriptOrigin | undefined> {
    const { file, selection } = await this.program(scope, versionId, entry);
    const author = await this.author(selection.version);
    if (!author) return;
    const { businessSystemId, unitId, runId, unitRunId, attempt } = author;
    const context = { businessSystemId, unitId, runId, unitRunId, attempt };
    const originId = digest(JSON.stringify(["mao.script-origin/1", author.id, entry, file.digest]));
    return { originId, sourceVersion: author.id, context, contextRef: contextRef(context), entry,
      entryDigest: file.digest, codeDigest: codeDigest(author.document) };
  }

  /** A verified repair is a narrow exception for one halted entry, never a change to a published release. */
  async verifiedRepair(scope:Scope, work:string) {
    const found=await this.db.query<{evidence:string;proof:string;owner_ref:string}>(`SELECT w.evidence,w.owner_ref,e.evidence AS proof FROM supervised_work w
      JOIN supervision_events e ON e.work_id=w.id AND e.revision=w.revision AND e.event_type='verified'
      WHERE w.id=? AND w.phase='resolved' AND w.disposition='dispatch' AND w.owner_role='operator'
        AND w.business_system_id=? AND w.unit_run_id=? AND w.attempt=?`)
      .get(work,scope.businessSystemId,scope.unitRunId,scope.attempt);
    if (!found || publishedRun(await this.db.query<RunReceipt>(runReceiptQuery).get(scope.runId,scope.businessSystemId),scope.businessSystemId)) return;
    const exit=JSON.parse(found.evidence);
    const {versionId}=JSON.parse(found.proof);
    const active=await this.db.query<VersionRow>(`SELECT v.* FROM operator_skill_versions v
      JOIN operator_skill_heads h ON h.unit_id=v.unit_id AND h.skill_key=v.skill_key AND h.version_id=v.id
      JOIN business_units b ON b.id=v.unit_id AND b.business_system_id=v.business_system_id AND b.status<>'archived'
      WHERE v.id=? AND v.unit_id=? AND v.business_system_id=?`).get(versionId,found.owner_ref,scope.businessSystemId);
    if (!active) return;
    const candidate=version(active);
    checkVersion(candidate);
    if (candidate.document.authorship?.repair!==work || candidate.document.authorship.context!==exit.origin.contextRef) return;
    if (found.owner_ref!==scope.unitId) {
      const previous=await this.scriptOrigin(scope,exit.versionId,exit.entry);
      if (previous?.originId!==exit.origin.originId || !await this.db.query(
        "SELECT 1 FROM operator_skill_publications WHERE version_id=? AND business_system_id=?"
      ).get(candidate.id,scope.businessSystemId)) return;
    }
    return {versionId:candidate.id,owner:found.owner_ref,entry:exit.entry as string,previous:exit.versionId as string,snapshot:exit.snapshot as string};
  }

  /** Rebuild only the sealed source. The consumer's inputs and workspace stay private. */
  async repairSource(origin: ScriptOrigin) {
    const scope = origin.context;
    const row = await this.db.query<VersionRow>("SELECT * FROM operator_skill_versions WHERE id=? AND unit_id=? AND business_system_id=?")
      .get(origin.sourceVersion,scope.unitId,scope.businessSystemId);
    if (!row) throw new Error("OPERATOR_SKILL_ORIGIN_UNAVAILABLE");
    const source = version(row);
    checkVersion(source);
    if (source.document.authorship?.context !== contextRef(scope) || contextRef(scope) !== origin.contextRef ||
        source.document.authorship.adoptedFrom || codeDigest(source.document) !== origin.codeDigest ||
        !source.document.files.some(file => file.path === origin.entry && file.digest === origin.entryDigest) ||
        digest(JSON.stringify(["mao.script-origin/1", source.id, origin.entry, origin.entryDigest])) !== origin.originId) {
      throw new Error("OPERATOR_SKILL_CONTEXT_MISMATCH");
    }
    return { version: source, trial:false };
  }

  // Stage bytes in CAS. A fenced supervision transaction publishes the draft and its event together.
  async prepareRepair(origin: ScriptOrigin, workId: string, args: Record<string, unknown>, redact: (s:string)=>string) {
    const {version:source} = await this.repairSource(origin);
    const {parsed,document:candidate} = operatorSkillCandidate(args,redact);
    if (parsed.key !== source.key || codeDigest(candidate) === origin.codeDigest ||
        !candidate.files.some(f=>f.path===origin.entry)) throw new Error("OPERATOR_SKILL_FILES_INVALID");
    for (const file of parsed.files) {
      if (executableFile(file.path)) {
        try { new Bun.Transpiler({ loader:file.path.endsWith(".ts")?"ts":"js",macro:false }).scan(file.content); }
        catch { throw new Error(invalidSyntax); }
      }
      const hash = digest(file.bytes);
      if (await this.blob.put(file.bytes,hash)!==hash) throw new Error("OPERATOR_SKILL_BLOB_MISMATCH");
    }
    const {unitId,businessSystemId,runId,unitRunId,attempt} = origin.context;
    const key = source.key;
    const document = {...candidate,authorship:{context:origin.contextRef,repair:workId}};
    const id = digest(JSON.stringify({businessSystemId,unitId,key,document}));
    const head = await this.head(unitId,key);
    if (head.id && head.id!==source.id && head.id!==source.baseId) throw new Error("OPERATOR_SKILL_HEAD_CHANGED");
    return { id, write: {sql:`INSERT INTO operator_skill_versions
      (id,business_system_id,unit_id,skill_key,base_id,base_generation,executable,document,source_run_id,source_unit_run_id,source_attempt,created_at)
      SELECT ?,?,?,?,version_id,generation,1,?,?,?,?,? FROM operator_skill_heads
      WHERE unit_id=? AND skill_key=? AND generation=? AND (version_id=? OR (version_id IS NULL AND ?=1))`,
      params:[id,businessSystemId,unitId,key,JSON.stringify(document),runId,unitRunId,attempt,this.now(),
        unitId,key,head.generation,head.id,head.id===null?1:0]} };
  }

  /** Resolve immutable CAS bytes, never a path in an Agent's writable workspace. */
  async scriptBundle(scope: Scope, versionId: string, entry?: string): Promise<OperatorScriptBundle> {
    const { file, selection } = await this.program(scope, versionId, entry);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const files = await Promise.all(selection.version.document.files.map(async source => ({
      path: source.path, content: decoder.decode(await this.readFile(source)),
    })));
    if (files.some(brokenLineBreaks)) throw new Error(invalidSyntax);
    return { key: selection.version.key, versionId, entry: file.path, trial: selection.trial,
      codeDigest: codeDigest(selection.version.document), files };
  }

  /** Recover the code identity of older snapshots without granting execution of a past draft. */
  async priorCodeDigest(scope: Scope, versionId: string) {
    const row = await this.db.query<VersionRow>("SELECT * FROM operator_skill_versions WHERE business_system_id=? AND unit_id=? AND id=?")
      .get(scope.businessSystemId, scope.unitId, versionId);
    if (!row) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    const prior = version(row);
    checkVersion(prior);
    return codeDigest(prior.document);
  }

  /** Only the supervisor may attest execution. The business gate still decides promotion. */
  async recordScriptUse(scope: Scope, versionId: string, entry: string, success: boolean, repairRequired = false) {
    const { file, selection } = await this.program(scope, versionId, entry);
    await this.recordUse(scope, selection, { path: file.path, digest: file.digest, kind: "managed-script", success,
      ...(!success && repairRequired && { repairRequired: true as const }) });
  }

  async observe(scope: Scope, selections: OperatorSkillSelection[], event: HarnessEvent, root: string): Promise<void> {
    if (event.type !== "tool.started" && event.type !== "tool.finished") return;
    const raw = object(event.raw);
    const dialect = this.db.dialect ?? "sqlite";
    if (raw.method === "session/update") {
      const params = object(raw.params);
      const update = object(params.update);
      if (typeof params.sessionId !== "string" || typeof update.toolCallId !== "string") return;
      const callId = digest(JSON.stringify([params.sessionId, update.toolCallId]));
      if (update.sessionUpdate === "tool_call" && update.status === "in_progress") {
        for (const selection of selections) {
          const input = object(update.rawInput);
          const candidates = Array.isArray(update.locations) && update.kind === "read" && typeof update.title === "string" && update.title.startsWith("Read file ")
            ? update.locations.map((location: unknown) => object(location).path) : [];
          const observed = matchSkillAccess(update.kind === "execute" ? input.command ?? input.cmd : undefined, candidates, selection, root);
          if (!observed) continue;
          await this.db.query(insertIgnore(dialect, "operator_skill_tool_calls", ["unit_run_id", "attempt", "call_id", "version_id", "evidence"]))
            .run(scope.unitRunId, scope.attempt, callId, selection.version.id, JSON.stringify(observed));
          break;
        }
      } else if (update.sessionUpdate === "tool_call_update" && (update.status === "completed" || update.status === "failed")) {
        const started = await this.db.query<{ version_id: string; evidence: string }>(
          "SELECT version_id,evidence FROM operator_skill_tool_calls WHERE unit_run_id=? AND attempt=? AND call_id=?",
        ).get(scope.unitRunId, scope.attempt, callId);
        const selection = started && selections.find(selection => selection.version.id === started.version_id);
        if (!started || !selection) return;
        const observed = JSON.parse(started.evidence) as SkillAccess;
        const output = object(update.rawOutput);
        const terminal = object(object(update._meta).terminal_exit);
        const code = terminal.exit_code ?? output.exitCode ?? output.exit_code;
        if (observed.kind === "bun-execution" && update.status === "completed" && typeof code !== "number") return;
        const success = update.status === "completed" && (observed.kind === "read" || code === 0);
        await this.recordUse(scope, selection, { ...observed, success });
      }
      return;
    }
    const item = object(raw.item);
    if (event.type !== "tool.finished" || raw.type !== "item.completed" || item.type !== "command_execution" || typeof item.exit_code !== "number") return;
    for (const selection of selections) {
      const observed = matchSkillAccess(item.command, [], selection, root);
      if (observed) await this.recordUse(scope, selection, { ...observed, success: item.exit_code === 0 && item.status !== "failed" });
    }
  }

  private async recordUse(scope: Scope, selection: OperatorSkillSelection, proof: SkillAccess & { success: boolean }) {
    const evidence = JSON.stringify(proof);
    const managed = proof.kind === "managed-script";
    // A successful shell probe cannot override the supervisor's failed execution.
    const managedPattern = '%"kind":"managed-script"%';
    await this.db.query(insertIgnore(this.db.dialect ?? "sqlite", "operator_skill_attempt_uses", ["unit_run_id", "attempt", "version_id", "evidence"]))
      .run(scope.unitRunId, scope.attempt, selection.version.id, evidence);
    if (managed || proof.success) await this.db.query(`UPDATE operator_skill_attempt_uses SET evidence=?
      WHERE unit_run_id=? AND attempt=? AND version_id=? AND (?=1 OR evidence NOT LIKE ?)`)
      .run(evidence, scope.unitRunId, scope.attempt, selection.version.id, managed ? 1 : 0, managedPattern);
    if (selection.trial) await this.db.query(`UPDATE operator_skill_attempts SET evidence=?
      WHERE unit_run_id=? AND attempt=? AND trial_version_id=? AND outcome IS NULL
        AND (evidence IS NULL OR ?=1 OR (?=1 AND evidence NOT LIKE ?))`)
      .run(evidence, scope.unitRunId, scope.attempt, selection.version.id, managed ? 1 : 0, proof.success ? 1 : 0, managedPattern);
  }

  async finish(scope: Scope): Promise<void> { await this.finishTrials(scope.unitId); }

  private async readFile(file: SkillFile) {
    const bytes = await this.blob.get(file.digest);
    if (bytes.byteLength !== file.size || digest(bytes) !== file.digest) throw new Error("OPERATOR_SKILL_BLOB_MISMATCH");
    return bytes;
  }

  private async checkTrialSource(document: SkillDocument) {
    const decoder = new TextDecoder();
    for (const file of document.files) {
      if (!executableFile(file.path)) continue;
      // Unavailable CAS bytes cannot justify promotion or keep an ended attempt in the trial slot.
      const bytes = await this.readFile(file).catch(() => null);
      if (!bytes) return "unavailable";
      if (brokenLineBreaks({ path: file.path, content: decoder.decode(bytes) })) return "repair";
    }
    return "ok";
  }

  async stage(root: string, selections: OperatorSkillSelection[], _container: boolean): Promise<void> {
    const deployed = [];
    for (const selection of selections) {
      checkVersion(selection.version);
      const { key, id, document } = selection.version;
      const directory = join(root, skillFolder, key);
      const files = document.files;
      const invalid: string[] = [];
      for (const file of files) {
        const destination = join(directory, ...file.path.split("/"));
        const bytes = await this.readFile(file);
        if (brokenLineBreaks({ path: file.path, content: new TextDecoder().decode(bytes) })) invalid.push(file.path);
        mkdirSync(join(destination, ".."), { recursive: true, mode: 0o755 });
        writeFileSync(destination, bytes, { mode: 0o444 });
        chmodSync(destination, 0o444);
      }
      deployed.push({ key, versionId: id, trial: selection.trial, summary: document.summary, applicability: document.applicability,
        ...(invalid.length && { repair: { code: invalidSyntax, files: invalid, action: "operator.skill.save" } }),
        files: files.map(file => ({ ...file, path: [skillFolder, key, file.path].join("/") })) });
    }
    writeFileSync(join(root, operatorSkillManifest), JSON.stringify({ schema: "mao.operator-skills/1", skills: deployed }) + "\n", { encoding: "utf8", mode: 0o444 });
  }
}

export async function handleOperatorSkillManagement(
  request: Request, skills: OperatorSkills, businessSystemId: string,
  hasOperator: (unitId: string) => boolean | Promise<boolean>, targetAllowed: (systemId: string) => boolean | Promise<boolean>,
) {
  try {
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const unitId = params.get("unit_id");
      const versionId = params.get("version_id");
      const path = params.get("path");
      if (!unitId && !versionId && !path) return Response.json(await skills.listSystem(businessSystemId));
      if (!unitId || Boolean(versionId) !== Boolean(path)) return Response.json({ code: "OPERATOR_SKILL_INPUT_INVALID" }, { status: 400 });
      if (!await hasOperator(unitId)) return Response.json({ code: "OPERATOR_SKILL_UNIT_UNAVAILABLE" }, { status: 404 });
      const scope = { businessSystemId, unitId };
      return Response.json(versionId && path ? await skills.read(scope, versionId, path) : await skills.list(scope));
    }
    const input = object(await request.json().catch(() => null));
    const unitId = field(input.unitId, 255);
    const versionId = field(input.versionId, 71);
    const targetSystemId = field(input.targetSystemId, 255);
    if (!await targetAllowed(targetSystemId)) return Response.json({ code: "FORBIDDEN_SCOPE" }, { status: 403 });
    if (!await hasOperator(unitId)) return Response.json({ code: "OPERATOR_SKILL_UNIT_UNAVAILABLE" }, { status: 404 });
    return Response.json(await skills.publish({ businessSystemId, unitId }, versionId, targetSystemId));
  } catch (error) {
    const code = error instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(error.message) ? error.message : "OPERATOR_SKILL_UNAVAILABLE";
    const status = code === "OPERATOR_SKILL_INPUT_INVALID" ? 400 : code === "OPERATOR_SKILL_FILE_UNAVAILABLE" ? 404
      : code === "OPERATOR_SKILL_NOT_ACTIVE" ? 409 : 503;
    return Response.json({ code }, { status });
  }
}

export async function readOperatorSkillHistory(db: Database, unitRunIds: string[]) {
  type Used = { unit_run_id: string; attempt: number; version_id: string; evidence: string };
  type History = { attempt: number; versionIds: string[]; trialVersionId: string | null; outcome: string | null;
    used: Array<{ versionId: string; evidence: SkillAccess & { success: boolean } }> };
  const history = new Map<string, History[]>();
  if (!unitRunIds.length) return history;
  const { sql, params } = buildInClause(unitRunIds);
  const [attempts, uses] = await Promise.all([
    db.query<AttemptRow & { unit_run_id: string; attempt: number }>(
      `SELECT * FROM operator_skill_attempts a WHERE a.unit_run_id IN (${sql})
       AND (a.versions<>'[]' OR EXISTS (SELECT 1 FROM operator_skill_attempt_uses u WHERE u.unit_run_id=a.unit_run_id AND u.attempt=a.attempt))
       ORDER BY attempt`,
    ).all(...params),
    db.query<Used>(`SELECT * FROM operator_skill_attempt_uses WHERE unit_run_id IN (${sql}) ORDER BY version_id`).all(...params),
  ]);
  const usedByAttempt = new Map<string, History["used"]>();
  for (const use of uses) {
    const key = JSON.stringify([use.unit_run_id, Number(use.attempt)]);
    const entries = usedByAttempt.get(key) ?? [];
    entries.push({ versionId: use.version_id, evidence: JSON.parse(use.evidence) });
    usedByAttempt.set(key, entries);
  }
  for (const row of attempts) {
    const attempt = Number(row.attempt);
    const entries = history.get(row.unit_run_id) ?? [];
    entries.push({ attempt, versionIds: JSON.parse(row.versions), trialVersionId: row.trial_version_id, outcome: row.outcome,
      used: usedByAttempt.get(JSON.stringify([row.unit_run_id, attempt])) ?? [] });
    history.set(row.unit_run_id, entries);
  }
  return history;
}

const shellWrapper = /^\/(?:usr\/)?bin\/(?:bash|sh)$/;
const bunCommand = /^(?:\/(?:usr\/(?:local\/)?)?bin\/)?bun$/;
const catCommand = /^(?:\/(?:usr\/(?:local\/)?)?bin\/)?cat$/;
const contractRootReference = /^\$(?:\{MAO_PLATFORM_CONTRACT_ROOT\}|MAO_PLATFORM_CONTRACT_ROOT(?![A-Za-z0-9_]))/;

/** Parse only the shell syntax needed to tie tool receipts to a single invocation. */
function skillCommandWords(command: string, root: string): string[] | undefined {
  if (command.includes("\0")) return;
  const words: string[] = [];
  const windowsRead = /^\s*Get-Content[\t ]/i.test(command);
  let position = 0;
  let redirect = false;
  while (position < command.length) {
    const spacing = command.slice(position).match(/^[\t ]+/)?.[0];
    if (spacing) {
      position += spacing.length;
      continue;
    }
    const operator = command.slice(position).match(/^(?:[0-9]+)?(?:>>?|<)/)?.[0];
    if (operator) {
      if (redirect) return;
      redirect = true;
      position += operator.length;
      continue;
    }
    let word = "";
    let quote: string | undefined;
    while (position < command.length) {
      const char = command[position];
      if (!quote && /[\t <>]/.test(char)) break;
      position++;
      if (quote === char) {
        quote = undefined;
      } else if (!quote && (char === "'" || char === '"')) {
        quote = char;
      } else if (quote !== "'" && char === "\\" && !windowsRead) {
        const next = command[position];
        if (next === undefined) return;
        if (!quote || '$`"\\\n'.includes(next)) {
          position++;
          if (next !== "\n") word += next;
        } else word += char;
      } else if (quote !== "'" && char === "$") {
        // A redirection target is discarded. Recognize a simple environment variable
        // without expanding it or assuming that it names the mounted skill.
        const expression = redirect ? /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/ : contractRootReference;
        const reference = command.slice(position - 1).match(expression)?.[0];
        if (!reference || (!redirect && !quote && /\s/.test(root))) return;
        word += redirect ? reference : root;
        position += reference.length - 1;
      } else if ((quote !== "'" && char === "`") || (!quote && /[;&|(){}\n\r]/.test(char)) || (!quote && !word && char === "#")) {
        return;
      } else word += char;
    }
    if (quote || (redirect && !word)) return;
    if (!redirect) words.push(word);
    redirect = false;
  }
  return !redirect ? words : undefined;
}

function matchSkillAccess(emitted: unknown, reads: unknown[], selection: OperatorSkillSelection, root: string): SkillAccess | undefined {
  let words = typeof emitted === "string" && emitted.length <= 4000 ? skillCommandWords(emitted, root) : undefined;
  if (words?.length === 3 && shellWrapper.test(words[0]) && /^-l?c$/.test(words[1])) words = skillCommandWords(words[2], root);
  const normalizePath = (path: string) => /^[a-z]:[\\/]/i.test(root) ? path.replaceAll("\\", "/") : path;
  const executable = selection.version.document.files.filter(file => executableFile(file.path));
  const files = executable.length ? executable.filter(file => programEntry(file.path)) : selection.version.document.files;
  const tool = words?.[0] ?? "";
  const bun = executable.length > 0 && bunCommand.test(tool);
  const read = !executable.length && (catCommand.test(tool) || tool.toLowerCase() === "get-content");
  const fileArgument = words?.[bun && words[1] === "run" ? 2 : 1];
  const argument = (bun || read) && fileArgument ? normalizePath(fileArgument) : undefined;
  for (const file of files) {
    const path = [normalizePath(root), skillFolder, selection.version.key, file.path].join("/");
    if (argument === path || !executable.length && reads.some(read => typeof read === "string" && normalizePath(read) === path)) {
      return { path: file.path, digest: file.digest, kind: executable.length ? "bun-execution" : "read" };
    }
  }
}
