import { createHash } from "node:crypto";
import { sanitizePortableText } from "./portable-sanitizer";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type Scope = { systemId?: string; projectId?: string };
type Turn = { inboxId: string; claimToken: string };
type Entry = { key: string; guidance: string; appliesWhen: string };

const validKey = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(value);
const ownedTurn = "FROM foreman_outbox WHERE id=? AND claim_token=? AND status='claimed'";

export const foremanExperienceSchema = `CREATE TABLE IF NOT EXISTS foreman_experience (
  scope_digest VARCHAR(64) NOT NULL, experience_key VARCHAR(63) NOT NULL,
  guidance_payload TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (scope_digest,experience_key)
);`;
const insertOwned = `INSERT INTO foreman_experience (scope_digest,experience_key,guidance_payload,updated_at)
  SELECT ?,?,?,? ${ownedTurn}`;
const updateChanged = `ON CONFLICT(scope_digest,experience_key) DO UPDATE
  SET guidance_payload=excluded.guidance_payload,updated_at=excluded.updated_at
  WHERE foreman_experience.guidance_payload<>excluded.guidance_payload
  RETURNING experience_key`;
const writeSql = {
  sqlite: `${insertOwned} ${updateChanged}`,
  postgres: `${insertOwned} FOR UPDATE ${updateChanged}`,
  mysql: `${insertOwned} FOR UPDATE ON DUPLICATE KEY UPDATE
    updated_at=IF(BINARY foreman_experience.guidance_payload<>BINARY VALUES(guidance_payload),VALUES(updated_at),foreman_experience.updated_at),
    guidance_payload=VALUES(guidance_payload)`,
};

export class ForemanExperienceError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export class ForemanExperience {
  private readonly scopeDigest: string;

  constructor(private readonly db: StateDatabase | AsyncStateDatabase, scope: Scope,
    private readonly turn: Turn, private readonly now: () => string, private readonly redact: (value: string) => string) {
    this.scopeDigest = createHash("sha256").update(JSON.stringify([scope.systemId ?? null, scope.projectId ?? null])).digest("hex");
  }

  async list(args: Record<string, unknown>) {
    const key = args.key;
    if (Object.keys(args).some(name => name !== "key") || (key !== undefined && !validKey(key))) {
      throw new ForemanExperienceError("FOREMAN_EXPERIENCE_INPUT_INVALID", "可提供经验条目的 key");
    }
    type Row = { guidance_payload: string; updated_at: string };
    const rows = key
      ? await this.db.query<Row>("SELECT guidance_payload,updated_at FROM foreman_experience WHERE scope_digest=? AND experience_key=?").all(this.scopeDigest, key)
      : await this.db.query<Row>("SELECT guidance_payload,updated_at FROM foreman_experience WHERE scope_digest=? ORDER BY updated_at DESC,experience_key LIMIT 25").all(this.scopeDigest);
    const entries = rows.map(({ guidance_payload, updated_at }) => ({ ...JSON.parse(guidance_payload) as Entry, updatedAt: updated_at }));
    return { entries };
  }

  async save(args: Record<string, unknown>) {
    const { key, appliesWhen, guidance } = args;
    if (Object.keys(args).some(name => !["key", "appliesWhen", "guidance"].includes(name)) || !validKey(key)
      || typeof appliesWhen !== "string" || !appliesWhen.trim() || appliesWhen.length > 300
      || typeof guidance !== "string" || !guidance.trim() || guidance.length > 1800
      || appliesWhen.includes("\0") || guidance.includes("\0")) {
      throw new ForemanExperienceError("FOREMAN_EXPERIENCE_INPUT_INVALID", "请提供有效的 key、适用条件 appliesWhen 和经验 guidance");
    }
    const entry: Entry = { key, appliesWhen: appliesWhen.trim(), guidance: guidance.trim() };
    if (Object.values(entry).some(value => this.redact(value) !== value || sanitizePortableText(value) !== value || /\[REDACTED\]/i.test(value))) {
      throw new ForemanExperienceError("FOREMAN_EXPERIENCE_SECRET", "请去除凭据、主机路径与业务私密值后再保存经验");
    }
    const dialect = this.db.dialect ?? "sqlite";
    const statement = this.db.query(writeSql[dialect]);
    const params = [this.scopeDigest, key, JSON.stringify(entry), this.now(), this.turn.inboxId, this.turn.claimToken];
    const saved = dialect === "mysql" ? Boolean((await statement.run(...params)).changes) : Boolean(await statement.get(...params));
    if (!saved && !await this.db.query(`SELECT id ${ownedTurn}`).get(this.turn.inboxId, this.turn.claimToken)) {
      throw new ForemanExperienceError("FOREMAN_CLAIM_LOST", "厂长轮次已结束");
    }
    return { key, saved };
  }
}
