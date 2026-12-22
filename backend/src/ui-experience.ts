import { createHash } from "node:crypto";
import { FactoryError } from "./legacy/errors";
import type { BrowserActionResult } from "./managed-browser";
import { sanitizePortableText } from "./portable-sanitizer";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

export const uiExperienceSchema = `
  CREATE TABLE IF NOT EXISTS ui_experience (
    scope_digest VARCHAR(64) NOT NULL, experience_id VARCHAR(96) NOT NULL,
    business_system_id VARCHAR(192) NOT NULL, project_id VARCHAR(192) NOT NULL, unit_id VARCHAR(192) NOT NULL,
    revision INTEGER NOT NULL, status VARCHAR(16) NOT NULL, payload TEXT NOT NULL, updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY(scope_digest,experience_id)
  );`;

type Db = StateDatabase | AsyncStateDatabase;
type Owner = { businessSystemId: string; projectId: string; unitId: string };
export type UiExperienceScope = Owner & { origin: string };
/** Stable application or surface identity assigned by the host, independent of the transport and session. */
export type DesktopExperienceScope = Owner & { surfaceId: string };
export type UiAnnotation = {
  id: string;
  revision: number;
  kind: "tool" | "situation" | "hallucination";
  semanticKey: string;
  label: string;
  context: string;
  meaning: string;
  verify: string;
  status: "verified";
};
export type UiExperienceCandidate = UiAnnotation & {
  anchor?: string;
  prototype?: number[];
  iconGroup?: string;
  surround?: number[];
};
export type UiIcon = { prototype: Uint8Array; iconGroup: string };
export type UiIconSource = {
  scope: Readonly<UiExperienceScope>;
  page: BrowserActionResult;
  capture?: () => Promise<Uint8Array>;
};
export type UiExperienceMatcher = (input: {
  scope: Readonly<UiExperienceScope>;
  page: BrowserActionResult;
  origin: string;
  candidates: readonly UiExperienceCandidate[];
  capture?: () => Promise<Uint8Array>;
}) => Promise<readonly { index: number; id: string; revision: number }[]>;
type Approve<S> = (scope: Readonly<S>, entry: Readonly<Omit<UiAnnotation, "status">>) => Promise<boolean>;
type Evidence = { anchor?: string; prototype?: Uint8Array; iconGroup?: string };
type DesktopEvidence = Evidence & { surround?: Uint8Array };
export type UiExperienceHooks = {
  approve?: Approve<UiExperienceScope>;
  sampleIcons?: (source: UiIconSource) => Promise<ReadonlyMap<number, UiIcon>>;
};
/** Only the trusted desktop binding supplies these digests. No image, alias,
 * raw window title or executable instruction belongs in the provenance. */
export type DesktopCorrection = Readonly<{
  source: "mcu.correct";
  session: string;
  application: string;
  page: string;
  window: string;
  panel: string;
  region: string;
  role?: string;
  layer?: string;
  operation: "add" | "update" | "hallucination";
  frame: number;
  before: number;
  after: number;
  replaces?: string;
  verification: "native_and_pixels";
}>;
type Data = Omit<UiExperienceCandidate, "id" | "revision" | "status"> & { correction?: DesktopCorrection };
type Version = { experience_id: string; revision: number };
type Row = Version & { payload: string };
type Decoded = { payload: string; item: UiExperienceCandidate; valid: boolean };

// Owned by one desktop pool entry. Never hand these decoded rows to a matcher.
export type DesktopExperienceCache = {
  previous?: { db: Db; partition: string; entries: Map<string, Decoded> };
};

function decode(row: Row): UiExperienceCandidate {
  const { correction: _provenance, ...data } = JSON.parse(row.payload) as Data;
  return {
    ...data,
    id: row.experience_id,
    revision: Number(row.revision),
    status: "verified",
  };
}
type RecordInput = Omit<UiAnnotation, "status">;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const reject = (code = "UI_EXPERIENCE_INVALID") => new FactoryError(code, "请核对页面授权、控件位置和标注版本");
const invalid = () => {
  throw reject();
};
const keyPattern = /^[a-z0-9][a-z0-9_.-]{0,95}$/;
const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  !/[\x00-\x1f\x7f]|\[REDACTED\]|(?:https?|file):\/\/|\bbearer\s+|\bsk-[a-z0-9_-]{8,}/i.test(value) &&
  sanitizePortableText(value) === value;
const own = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const fields = ["id", "revision", "kind", "semanticKey", "label", "context", "meaning", "verify"];
const correctionId = /^mcu\.correct\.[0-9a-f]{64}$/;

function correctionRecord(value: DesktopCorrection): DesktopCorrection {
  if (!own(value)) throw reject();
  const { source, session, application, page, window, panel, region, role, layer, operation,
    frame, before, after, replaces, verification } = value;
  if (source !== "mcu.correct" || verification !== "native_and_pixels" ||
      ![session, application, page, window, panel, region].every(key => typeof key === "string" && /^[0-9a-f]{64}$/.test(key)) ||
      (role !== undefined && (!text(role) || role.length > 64)) ||
      (layer !== undefined && (typeof layer !== "string" || !["unknown", "ui", "overlay"].includes(layer))) ||
      typeof operation !== "string" || !["add", "update", "hallucination"].includes(operation) ||
      ![frame, before, after].every(Number.isSafeInteger) || frame < 1 || before < 0 || after <= before ||
      after > 0x7fffffff || (replaces !== undefined && (typeof replaces !== "string" || !correctionId.test(replaces))))
    throw reject();
  return Object.freeze({ source, session, application, page, window, panel, region, role, layer,
    operation, frame, before, after, replaces, verification });
}

export function parseUiAnnotation(
  value: unknown,
  surface: "browser" | "desktop" = "browser",
): RecordInput | { id: string; revision: number; revoke: true } {
  if (
    !own(value) ||
    !text(value.id) ||
    !keyPattern.test(value.id) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    value.revision >= 2147483647
  )
    throw reject();
  const { id, revision } = value;
  if (value.revoke === true && revision > 0 && Object.keys(value).length === 3) return { id, revision, revoke: true };
  const { kind, semanticKey, label, context, meaning, verify } = value;
  if (
    Object.keys(value).some((k) => !fields.includes(k)) ||
    (kind !== "tool" && kind !== "situation" && !(surface === "desktop" && kind === "hallucination")) ||
    !text(semanticKey) ||
    !keyPattern.test(semanticKey) ||
    !text(label) ||
    !text(context) ||
    !text(meaning) ||
    !text(verify)
  )
    throw reject();
  return { id, revision, kind, semanticKey, label, context, meaning, verify };
}

// The caller supplies an already authorized page, never an account, selector or box from tool arguments.
function anchor(page: BrowserActionResult, index: number) {
  const el = page.elements?.[index];
  if (
    !el?.selector ||
    !/(^#|\[data-testid=|\[name=)/.test(el.selector) ||
    page.elements!.filter((e) => e.selector === el.selector).length !== 1
  )
    return;
  return digest([new URL(page.url).pathname, el.tag, el.role ?? "", el.label, el.selector]);
}
export const matchVerifiedStructure: UiExperienceMatcher = async ({ page, candidates }) => {
  const entries = (page.elements ?? []).map((_, index) => anchor(page, index));
  return candidates.flatMap((c) => {
    if (!c.anchor || c.prototype) return [];
    const index = entries.indexOf(c.anchor);
    return index < 0 ? [] : [{ index, id: c.id, revision: c.revision }];
  });
};

const ownerSql = `FROM business_units AS unit
  JOIN projects AS project ON project.id=unit.project_id AND project.business_system_id=unit.business_system_id
  JOIN business_systems AS system_row ON system_row.id=unit.business_system_id
  WHERE unit.business_system_id=? AND unit.project_id=? AND unit.id=? AND unit.kind='operator'
    AND system_row.status='active'`;
type Execution = { runId: string; unitRunId: string };
function negativeEvidence(data: Data) {
  const bytes = (values: number[] | undefined, size: number) =>
    Array.isArray(values) && values.length === size && values.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  return (
    !("anchor" in data) &&
    typeof data.iconGroup === "string" &&
    /^[0-9a-f]{64}$/.test(data.iconGroup) &&
    bytes(data.prototype, 160) &&
    bytes(data.surround, 144)
  );
}
// Bind the SQL check to the same running attempt as the mailbox. Its transient
// identifiers deliberately do not enter the durable experience partition.
const runningOwner = `unit.status='running' AND EXISTS (
  SELECT 1 FROM unit_runs AS attempt JOIN business_runs AS execution ON execution.id=attempt.run_id
  WHERE attempt.unit_id=unit.id AND execution.business_system_id=unit.business_system_id
    AND execution.id=? AND attempt.id=? AND execution.status='running' AND attempt.status='running')`;

// One conditional DML statement works with the sync SQLite fence and async provider transactions.
class ScopedExperienceStore<S extends Owner> {
  protected readonly partition: string;
  protected readonly owner: string[];
  protected readonly ownerSql: string;
  private get desktop() {
    return "surfaceId" in this.scope && !("origin" in this.scope);
  }
  constructor(
    protected readonly db: Db,
    protected readonly scope: S,
    protected readonly check: () => Promise<void>,
    protected readonly now: () => string,
    namespace: (scope: Readonly<S>) => string[],
    execution?: Execution,
  ) {
    this.scope = Object.freeze({ ...scope });
    this.owner = [this.scope.businessSystemId, this.scope.projectId, this.scope.unitId];
    if (this.owner.some((v) => !v)) throw reject();
    this.partition = digest([...this.owner, ...namespace(this.scope)]);
    // Browser sessions also support an authorized ready unit before dispatch.
    // A desktop mailbox always requires a live claim.
    const readyOwner = "unit.status='ready'";
    const condition = !execution ? readyOwner
      : "origin" in scope ? `(${readyOwner} OR (${runningOwner}))` : runningOwner;
    this.ownerSql = ownerSql + " AND " + condition;
    if (execution) {
      if (!execution.runId || !execution.unitRunId) throw reject();
      this.owner.push(execution.runId, execution.unitRunId);
    }
  }

  protected async verified(payload: true): Promise<Row[]>;
  protected async verified(payload: false): Promise<Version[]>;
  protected async verified(payload: boolean): Promise<Version[]> {
    await this.check();
    const rows = await this.db
      .query<Version>(
        `SELECT experience_id,revision${payload ? ",payload" : ""} FROM ui_experience
      WHERE scope_digest=? AND status='verified' AND EXISTS (SELECT 1 ${this.ownerSql})
      ORDER BY updated_at DESC,experience_id LIMIT ${this.desktop ? 257 : 256}`,
      )
      .all(this.partition, ...this.owner);
    await this.check();
    return rows;
  }

  async candidates(): Promise<UiExperienceCandidate[]> {
    const rows = await this.verified(true);
    // A positive counterexample beyond the window could invalidate any
    // suppression. The extra row only detects overflow and never leaves MAO.
    const completeDesktop = this.desktop && rows.length <= 256;
    return rows.slice(0, 256)
      .map(decode)
      .filter((entry) => entry.kind !== "hallucination" || (completeDesktop && negativeEvidence(entry)));
  }

  protected decodeWindow(rows: Row[], cache: DesktopExperienceCache) {
    const last = cache.previous;
    const previous = last?.db === this.db && last.partition === this.partition ? last.entries : undefined;
    const entries = new Map<string, Decoded>();
    const candidates: UiExperienceCandidate[] = [];
    for (const row of rows.slice(0, 256)) {
      const old = previous?.get(row.experience_id);
      // Even a repaired or damaged legacy row with the same revision must decode again.
      let current = old;
      if (!current || current.item.revision !== Number(row.revision) || current.payload !== row.payload) {
        const item = decode(row);
        current = { payload: row.payload, item, valid: item.kind !== "hallucination" || negativeEvidence(item) };
      }
      entries.set(row.experience_id, current);
      if (current.valid && (current.item.kind !== "hallucination" || rows.length <= 256))
        candidates.push(current.item);
    }
    cache.previous = { db: this.db, partition: this.partition, entries };
    return candidates;
  }

  protected async persist(
    value: unknown,
    evidence: () => Promise<DesktopEvidence>,
    approve?: Approve<S>,
    stillCurrent?: () => boolean,
    correction?: DesktopCorrection,
  ) {
    const item = parseUiAnnotation(value, this.desktop ? "desktop" : "browser");
    await this.check();
    const { id, revision } = item;
    let status: "verified" | "candidate" | "revoked" = "revoked";
    let payload = "{}";
    if (!("revoke" in item)) {
      if (item.kind === "hallucination" && typeof approve !== "function") throw reject();
      const seen = await evidence();
      if (item.kind === "hallucination" && !seen.surround) throw reject("UI_EXPERIENCE_NO_EVIDENCE");
      if (seen.prototype !== undefined && (!(seen.prototype instanceof Uint8Array) || seen.prototype.length !== 160))
        throw reject();
      if (seen.surround !== undefined &&
        (!this.desktop || !(seen.surround instanceof Uint8Array) || seen.surround.length !== 144)) throw reject();
      if (seen.anchor && !/^[0-9a-f]{64}$/.test(seen.anchor)) throw reject();
      if (seen.iconGroup && (!seen.prototype || !/^[0-9a-f]{64}$/.test(seen.iconGroup))) throw reject();
      if (!seen.anchor && !seen.prototype) throw reject("UI_EXPERIENCE_NO_EVIDENCE");
      const { kind, semanticKey, label, context, meaning, verify } = item;
      const data: Data = {
        correction,
        kind,
        semanticKey,
        label,
        context,
        meaning,
        verify,
        anchor: seen.anchor,
        iconGroup: seen.iconGroup,
        prototype: seen.prototype && Array.from(seen.prototype),
        surround: seen.surround && Array.from(seen.surround),
      };
      payload = JSON.stringify(data);
      status =
        (await approve?.(Object.freeze({ ...this.scope }), Object.freeze({ ...item }))) === true ? "verified" : "candidate";
    }
    await this.check();
    // The grant check itself may have yielded to a different observation.
    if (stillCurrent && stillCurrent() !== true) throw reject("UI_EXPERIENCE_CONFLICT");
    const mysql = this.db.dialect === "mysql";
    const result =
      revision === 0
        ? await this.db
            .query(
              `INSERT ${mysql ? "IGNORE" : ""} INTO ui_experience
        (scope_digest,experience_id,business_system_id,project_id,unit_id,revision,status,payload,updated_at)
        SELECT ?,?,unit.business_system_id,unit.project_id,unit.id,1,?,?,? ${this.ownerSql}
        ${mysql ? "" : "ON CONFLICT(scope_digest,experience_id) DO NOTHING"}`,
            )
            .run(this.partition, id, status, payload, this.now(), ...this.owner)
        : await this.db
            .query(
              `UPDATE ui_experience SET revision=revision+1,status=?,payload=?,updated_at=?
          WHERE scope_digest=? AND experience_id=? AND revision=? AND status<>'revoked'
            AND (status='candidate' OR ? IN ('verified','revoked'))
            AND EXISTS(SELECT 1 ${this.ownerSql})`,
            )
            .run(status, payload, this.now(), this.partition, id, revision, status, ...this.owner);
    if (result.changes !== 1) throw reject("UI_EXPERIENCE_CONFLICT");
    await this.check();
    return { id, revision: revision + 1, status };
  }
}

export class UiExperienceStore extends ScopedExperienceStore<UiExperienceScope> {
  save(value: unknown, evidence: () => Promise<Evidence>, approve?: Approve<UiExperienceScope>) {
    return this.persist(value, evidence, approve);
  }

  constructor(db: Db, scope: UiExperienceScope, check: () => Promise<void>, now: () => string, execution?: Execution) {
    super(db, scope, check, now, ({ origin }) => {
      if (!origin || new URL(origin).origin !== origin) throw reject();
      return [origin];
    }, execution);
  }
}

export class DesktopExperienceStore extends ScopedExperienceStore<DesktopExperienceScope> {
  /** Record the native result before requesting independent host approval.
   * An interrupted or declined review leaves an inert candidate. */
  async proposeCorrection(
    value: unknown, source: DesktopCorrection, evidence: () => Promise<DesktopEvidence>, stillCurrent: () => boolean,
  ) {
    const note = parseUiAnnotation(value, "desktop");
    const record = correctionRecord(source);
    if ("revoke" in note || note.revision !== 0 || !correctionId.test(note.id) || note.id === record.replaces ||
        (record.operation === "hallucination" ? note.kind !== "hallucination" : note.kind !== "tool") ||
        typeof stillCurrent !== "function") throw reject();
    return this.persist(note, async () => {
      const seen = await evidence();
      if (!own(seen) || "anchor" in seen || !seen.prototype || !seen.surround ||
          typeof seen.iconGroup !== "string" || !seen.iconGroup) throw reject("UI_EXPERIENCE_NO_EVIDENCE");
      return { prototype: seen.prototype, iconGroup: seen.iconGroup, surround: seen.surround };
    }, async () => false, stillCurrent, record);
  }

  async reviewCorrection(
    id: string, revision: number,
    approve: (scope: Readonly<DesktopExperienceScope>, item: Readonly<RecordInput>, source: DesktopCorrection) => Promise<boolean>,
    stillCurrent: () => boolean,
  ) {
    if (!correctionId.test(id) || revision !== 1 || typeof approve !== "function" || typeof stillCurrent !== "function")
      throw reject();
    await this.check();
    const row = await this.db.query<Row>(`SELECT experience_id,revision,payload FROM ui_experience
      WHERE scope_digest=? AND experience_id=? AND revision=? AND status='candidate'
        AND EXISTS(SELECT 1 ${this.ownerSql})`).get(this.partition, id, revision, ...this.owner);
    await this.check();
    if (!row || stillCurrent() !== true) throw reject("UI_EXPERIENCE_CONFLICT");
    const data = JSON.parse(row.payload) as Data;
    const source = correctionRecord(data.correction!);
    const { kind, semanticKey, label, context, meaning, verify } = data;
    const note = parseUiAnnotation({ id, revision, kind, semanticKey, label, context, meaning, verify }, "desktop");
    if (!negativeEvidence(data) || "revoke" in note ||
        (source.operation === "hallucination" ? kind !== "hallucination" : kind !== "tool")) throw reject();
    const approved = await approve(this.scope, Object.freeze(note), source);
    await this.check();
    if (stillCurrent() !== true) throw reject("UI_EXPERIENCE_CONFLICT");
    if (approved !== true) return { id, revision, status: "candidate" };
    const result = await this.db.query(`UPDATE ui_experience SET status='verified',revision=revision+1,updated_at=?
      WHERE scope_digest=? AND experience_id=? AND revision=? AND status='candidate' AND payload=?
        AND EXISTS(SELECT 1 ${this.ownerSql})`).run(this.now(), this.partition, id, revision, row.payload, ...this.owner);
    if (result.changes !== 1) throw reject("UI_EXPERIENCE_CONFLICT");
    await this.check();
    return { id, revision: revision + 1, status: "verified" };
  }

  /** A correction ID names one immutable proposal. Retirement also wins
   * against a concurrent approval, even if that approval ran first. */
  async retireCorrection(id: string, status: "revoked" | "expired", stillCurrent: () => boolean) {
    if (!correctionId.test(id) || (status !== "revoked" && status !== "expired")) throw reject();
    await this.check();
    if (stillCurrent() !== true) throw reject("UI_EXPERIENCE_CONFLICT");
    const result = await this.db.query(`UPDATE ui_experience SET status=?,revision=revision+1,payload='{}',updated_at=?
      WHERE scope_digest=? AND experience_id=? AND status IN ('candidate','verified')
        AND EXISTS(SELECT 1 ${this.ownerSql})`).run(status, this.now(), this.partition, id, ...this.owner);
    await this.check();
    return result.changes === 1;
  }

  async matchWindow(cache: DesktopExperienceCache) {
    const rows = await this.verified(true);
    const candidates = this.decodeWindow(rows, cache);
    // Compare the entire authorized window, including rows excluded from matching.
    // All experience writes advance the revision or remove the row from this query.
    const revisions = new Map(rows.map((row) => [row.experience_id, Number(row.revision)]));
    const recheck = async () => {
      const live = await this.verified(false);
      const current = new Map(live.slice(0, 256).map((row) => [row.experience_id, Number(row.revision)]));
      const complete = live.length <= 256 && rows.length === live.length &&
        live.every((row) => revisions.get(row.experience_id) === Number(row.revision));
      return { current, complete };
    };
    return { candidates, recheck };
  }

  constructor(db: Db, scope: DesktopExperienceScope, check: () => Promise<void>, now: () => string, execution?: Execution) {
    super(db, scope, check, now, (binding) => {
      const { surfaceId } = binding;
      if (
        typeof check !== "function" ||
        "origin" in binding ||
        typeof surfaceId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(surfaceId)
      )
        throw reject();
      return ["desktop", surfaceId];
    }, execution);
  }

  save(value: unknown, evidence: () => Promise<DesktopEvidence>, approve?: Approve<DesktopExperienceScope>) {
    return this.saveObserved(value, evidence, approve, () => true);
  }

  async saveObserved(
    value: unknown,
    evidence: () => Promise<DesktopEvidence>,
    approve: Approve<DesktopExperienceScope> | undefined,
    stillCurrent: () => boolean,
  ) {
    if (typeof stillCurrent !== "function") throw reject();
    if (own(value) && typeof value.id === "string" && correctionId.test(value.id) && value.revoke !== true)
      throw reject();
    return this.persist(
      value,
      async () => {
        const seen = await evidence();
        if (!own(seen) || "anchor" in seen) throw reject();
        const { prototype, iconGroup } = seen;
        if (prototype === undefined || iconGroup === undefined) throw reject("UI_EXPERIENCE_NO_EVIDENCE");
        if (typeof iconGroup !== "string" || !iconGroup) throw reject();
        return { prototype, iconGroup, surround: seen.surround };
      },
      approve,
      stillCurrent,
    );
  }
}

type Observation = { page: BrowserActionResult; document: string };
type Input = {
  store: UiExperienceStore;
  scope: UiExperienceScope;
  binding: string;
  read: () => Promise<Observation>;
  capture?: () => Promise<Uint8Array>;
  matcher?: UiExperienceMatcher;
  hooks?: UiExperienceHooks;
  args: Record<string, unknown>;
  write: boolean;
};
export async function observeUiExperience({ store, scope, binding, read, capture, matcher, hooks, args, write }: Input) {
  if (write) {
    if ("prototype" in args || "status" in args) throw reject();
    parseUiAnnotation(args.annotation);
  }
  const observed = await read();
  const { page, document } = observed;
  const revoke = write && own(args.annotation) && args.annotation.revoke === true;
  const samples = async ({ page, document }: Observation) => {
    if (
      !hooks?.sampleIcons ||
      !page.elements?.some((el) => el.icon && el.box) ||
      revoke ||
      (!write && args.forAnnotation !== true) ||
      !document ||
      page.captcha?.found ||
      new URL(page.url).origin !== scope.origin
    )
      return;
    return hooks.sampleIcons({ page: structuredClone(page), scope: Object.freeze({ ...scope }), capture });
  };
  const icons = await samples(observed);
  const version = ({ page, document }: Observation, samples?: ReadonlyMap<number, UiIcon>) =>
    digest([
      binding,
      document,
      page.url,
      page.viewport,
      page.elements,
      page.captcha?.found,
      samples && [...samples.entries()].sort(([a], [b]) => a - b),
    ]);
  const annotationVersion = version(observed, icons);
  const view = () => {
    // Geometry is host evidence. Keep the original public shape if nothing was attached.
    const elements = page.elements?.map(({ box, icon, ...rest }) => rest);
    return { page: { ...page, ...(elements && { elements }) }, ...(args.forAnnotation === true && { annotationVersion }) };
  };
  const permitted = !!document && !page.captcha?.found && new URL(page.url).origin === scope.origin;
  if (!permitted) {
    if (write || args.forAnnotation === true) throw reject("UI_EXPERIENCE_PAGE_UNAVAILABLE");
    return view();
  }
  if (revoke) {
    return { annotation: await store.save(args.annotation, async () => invalid()) };
  }
  const fresh = async () => {
    const current = await read();
    if (version(current, await samples(current)) !== annotationVersion) throw reject("UI_EXPERIENCE_PAGE_CHANGED");
  };
  if (write) {
    const index = args.index;
    if (
      args.annotationVersion !== annotationVersion ||
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      !page.elements?.[index]
    )
      throw reject();
    const annotation = await store.save(
      args.annotation,
      async () => {
        if (icons && own(args.annotation) && args.annotation.kind === "tool") {
          const icon = icons.get(index);
          if (!icon && page.elements?.[index]?.icon) throw reject("UI_EXPERIENCE_NO_EVIDENCE");
          return { anchor: anchor(page, index), ...icon };
        }
        return { anchor: anchor(page, index) };
      },
      async (s, entry) => {
        const approved = await hooks?.approve?.(s, entry);
        await fresh();
        return approved === true;
      },
    );
    return { annotation };
  }
  if (!matcher || !page.elements?.length) return view();
  const candidates = await store.candidates();
  if (!candidates.length) return view();
  let matches: Awaited<ReturnType<UiExperienceMatcher>>;
  try {
    matches = await matcher({
      page: structuredClone(page),
      scope: Object.freeze({ ...scope }),
      origin: scope.origin,
      candidates: structuredClone(candidates),
      capture,
    });
  } catch {
    return view();
  }
  if (!Array.isArray(matches) || !matches.length || matches.length > 512) return view();
  await fresh();
  const live = await store.candidates();
  const result = view();
  const seen = new Set<string>();
  for (const match of matches) {
    if (!own(match) || typeof match.index !== "number" || !Number.isSafeInteger(match.index) || match.index < 0) continue;
    const { index, id, revision } = match;
    const element = result.page.elements?.[index];
    const item = live.find((c) => c.id === id && c.revision === revision);
    if (!element || !item || !candidates.some((c) => c.id === id && c.revision === revision)) continue;
    const token = index + "-" + item.id;
    if (seen.has(token)) continue;
    seen.add(token);
    const { prototype, anchor, iconGroup, ...annotation } = item;
    (element.annotations ??= []).push(annotation);
  }
  for (const element of result.page.elements ?? []) {
    if (!element.annotations) continue;
    const tools = element.annotations.filter((a) => a.kind === "tool");
    if (new Set(tools.map((a) => digest([a.semanticKey, a.meaning, a.verify]))).size > 1) {
      element.annotations = element.annotations.filter((a) => a.kind !== "tool");
      if (!element.annotations.length) delete element.annotations;
    }
  }
  return result;
}
