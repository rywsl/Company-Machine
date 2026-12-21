import { isDeepStrictEqual } from "node:util";
import { presentPerception, validBox } from "./browser-perception";
import type { DesktopPerceptionHost, DesktopPerceptionScope, DesktopPerceptionSession } from "./desktop-perception";
import { FactoryError } from "./legacy/errors";
import {
  DesktopExperienceStore,
  type DesktopExperienceCache,
  type UiAnnotation,
  type UiExperienceCandidate,
} from "./ui-experience";

type View = ReturnType<typeof presentPerception>;
type Note = Omit<UiAnnotation, "status">;
type Frame = { scope: DesktopPerceptionScope; generation: string; frame: number };
type Hit = { id: string; revision: number; target?: string; parent?: string; box?: readonly number[] };
type Evidence = { prototype: Uint8Array; iconGroup: string; surround?: Uint8Array };
export type DesktopExperienceSession = {
  /** Only opt in when the matcher verifies the current prototype, context and surroundings. */
  readonly supportsNegative?: true;
  /** A synchronous hint from this session. Only verified negatives can be skipped. */
  acceptsNegative?(id: string, revision: number, iconGroup: string): boolean;
  matchExperience?(
    input: Frame & { details: boolean; candidates: readonly UiExperienceCandidate[] },
  ): Promise<readonly Hit[]>;
  experienceEvidence?(input: Frame & { target: string; annotation: Readonly<Note> }): Evidence | undefined;
};
export type DesktopExperienceDb = ConstructorParameters<typeof DesktopExperienceStore>[0];

export function desktopStore(
  db: DesktopExperienceDb,
  scope: DesktopPerceptionScope,
  guard: () => Promise<void>,
  now: () => string,
) {
  const { businessSystemId, projectId, unitId, surfaceId, runId, unitRunId } = scope;
  return new DesktopExperienceStore(db, { businessSystemId, projectId, unitId, surfaceId }, guard, now, {
    runId,
    unitRunId,
  });
}

// Only refs present in a successful, exact, non-crop response are teachable.
// Two rows with the same reference cannot identify a single piece of evidence.
export function desktopTargets(view: View) {
  const refs = new Map<string, string>();
  const seen = new Set<string>();
  function add(row: View["objects"][number] | NonNullable<View["details"]>[number], detail: boolean) {
    const { ref, box } = row;
    if (seen.has(ref)) {
      refs.delete(ref);
      return;
    }
    seen.add(ref);
    if (!box || !(detail ? new RegExp("^g" + view.frame + "_[0-9]+$") : /^r[0-9]+$/).test(ref)) return;
    refs.set(
      ref,
      JSON.stringify([
        view.epoch,
        view.width,
        view.height,
        box,
        row.role,
        "layer" in row ? row.layer : null,
        "parent" in row ? row.parent : null,
      ]),
    );
  }
  for (const row of view.objects) add(row, false);
  for (const row of view.details ?? []) add(row, true);
  return refs;
}

function project({
  id,
  revision,
  kind,
  semanticKey,
  label,
  context,
  meaning,
  verify,
}: UiExperienceCandidate): UiAnnotation {
  return { id, revision, kind, semanticKey, label, context, meaning, verify, status: "verified" };
}

type Local = { box: number[]; can_act: false; annotations: UiAnnotation[] };
type Destination = { annotations?: UiAnnotation[]; details?: Local[] };
function attach(view: View, hits: readonly Hit[], allowed: Map<string, UiAnnotation>, negative: boolean) {
  const refs = desktopTargets(view);
  const direct = new Map<string, Destination>();
  const parents = new Map<string, View["objects"][number]>();
  for (const row of view.objects) {
    if (!refs.has(row.ref)) continue;
    direct.set(row.ref, row as typeof row & Destination);
    parents.set(row.ref, row);
  }
  for (const row of view.details ?? []) if (refs.has(row.ref)) direct.set(row.ref, row as typeof row & Destination);
  const groups = new Map<
    string,
    { dest?: Destination; parent?: Destination; box?: number[]; notes: Map<string, UiAnnotation> }
  >();
  // A parent stays available even if all of its children are suppressed.
  const protectedRefs = new Set(view.objects.map((row) => row.parent).filter(Boolean));
  const negativeHits = new Map<string, string | undefined>();
  for (const hit of hits) {
    const note = allowed.get(hit?.id);
    if (!note || note.revision !== hit.revision) continue;
    if (note.kind === "hallucination") {
      // Ambiguous or indirect matches cannot remove an object. Even a
      // duplicate report of the same target makes this record ineligible.
      const exact = negative && !negativeHits.has(note.id) && !Array.isArray(hit) &&
        Object.keys(hit).length === 3 && ["id", "revision", "target"].every((key) => Object.hasOwn(hit, key)) &&
        typeof hit.target === "string" && direct.has(hit.target);
      negativeHits.set(note.id, exact ? hit.target : undefined);
      continue;
    }
    if (
      !hit ||
      typeof hit !== "object" ||
      Array.isArray(hit) ||
      !Object.keys(hit).every((k) => ["id", "revision", "target", "parent", "box"].includes(k))
    )
      continue;
    const { id, target, parent, box } = hit;
    const dest = target === undefined ? undefined : direct.get(target);
    if (target !== undefined) {
      if (!dest || parent !== undefined || box !== undefined) continue;
      protectedRefs.add(target);
    } else {
      if (!validBox(box, view.width, view.height)) continue;
      if (parent !== undefined) {
        const bounds = parents.get(parent)?.box;
        if (!bounds || box[2] <= bounds[0] || box[3] <= bounds[1] || box[0] >= bounds[2] || box[1] >= bounds[3])
          continue;
        protectedRefs.add(parent);
      } else if (view.details) continue;
    }
    const key = JSON.stringify([target, parent, box]);
    const group = groups.get(key) ?? {
      dest,
      parent: parent ? direct.get(parent) : undefined,
      box: box && [...box],
      notes: new Map<string, UiAnnotation>(),
    };
    group.notes.set(id, note);
    groups.set(key, group);
  }
  let annotated_count = 0,
    annotation_count = 0;
  const matched_details: Local[] = [];
  for (const { dest, parent, box, notes } of groups.values()) {
    const list = [...notes.values()];
    const meanings = new Set(
      list.filter((a) => a.kind === "tool").map((a) => JSON.stringify([a.semanticKey, a.meaning, a.verify])),
    );
    const annotations = meanings.size > 1 ? list.filter((a) => a.kind !== "tool") : list;
    if (!annotations.length) continue;
    if (dest) dest.annotations = annotations;
    else {
      const row: Local = { box: box!, can_act: false, annotations };
      (parent ? (parent.details ??= []) : matched_details).push(row);
    }
    annotated_count++;
    annotation_count += annotations.length;
  }
  const hidden = new Set<string>();
  for (const target of negativeHits.values()) {
    if (target && !protectedRefs.has(target)) hidden.add(target);
  }
  if (hidden.size) {
    view.objects = view.objects.filter((row) => !hidden.has(row.ref));
    if (view.details) view.details = view.details.filter((row) => !hidden.has(row.ref));
  }
  return {
    annotated_count,
    annotation_count,
    ...(negative && { suppressed_count: hidden.size }),
    ...(matched_details.length && { matched_details }),
  };
}

export async function matchDesktopExperience(
  store: DesktopExperienceStore,
  session: DesktopPerceptionSession,
  request: Frame,
  view: View,
  purpose: "read" | "teach" = "read",
  cache: DesktopExperienceCache = {},
) {
  const negative = session.supportsNegative === true;
  const window = await store.matchWindow(cache);
  const accepts = negative ? session.acceptsNegative : undefined;
  const candidates = window.candidates.filter((item) =>
    item.kind !== "hallucination" ||
    (negative && (accepts === undefined || accepts.call(session, item.id, item.revision, item.iconGroup!) === true))
  );
  const empty = { annotation_count: 0, annotated_count: 0, ...(negative && { suppressed_count: 0 }) };
  if (!session.matchExperience || (!negative && !candidates.length)) return empty;
  if (purpose === "teach" && !candidates.some((item) => item.kind === "hallucination")) return empty;
  // An empty authorized read tells a stateful matcher to retire the last
  // revoked track. A response without a candidate basis is never evidence.
  const hits = await session.matchExperience({
    ...request,
    details: !!view.details,
    candidates: structuredClone(candidates),
  });
  if (!candidates.length || !Array.isArray(hits) || !hits.length || hits.length > 512) return empty;
  // A review, correction or revocation may have finished while inference ran.
  const allowed = new Map<string, UiAnnotation>();
  const { current, complete } = await window.recheck();
  // A hit can refer only to a record we actually offered. Recheck the entire
  // partition window even when the session requested a single correction.
  const canHide = negative && complete && session.supportsNegative === true;
  for (const item of candidates) {
    if (item.kind === "hallucination" && !canHide) continue;
    if (current.get(item.id) === item.revision) allowed.set(item.id, project(item));
  }
  return attach(view, hits, allowed, negative);
}

export async function saveDesktopExperience(
  store: DesktopExperienceStore,
  annotation: Note | { id: string; revision: number; revoke: true },
  current?: {
    host: DesktopPerceptionHost;
    session: DesktopPerceptionSession;
    request: Frame;
    target: string;
    valid: () => boolean;
  },
) {
  if ("revoke" in annotation) return store.save(annotation, async () => ({}));
  const missing = () => new FactoryError("UI_EXPERIENCE_NO_EVIDENCE", "当前控件没有可核验的视觉证据");
  if (!current) throw missing();
  const { host, session, request, target, valid } = current;
  const sample = () =>
    valid()
      ? session.experienceEvidence?.({ ...request, target, annotation: Object.freeze({ ...annotation }) })
      : undefined;
  let observed: Evidence | undefined;
  return store.saveObserved(
    annotation,
    async () => {
      const value = sample();
      if (!value) throw missing();
      observed = structuredClone(value);
      return observed;
    },
    async (_, note) => (await host.approveExperience?.(request.scope, request.generation, note)) === true,
    () => observed !== undefined && isDeepStrictEqual(observed, sample()) && valid(),
  );
}
