import { digestBytes } from "./legacy/foundation";
import type { CtlRequest, CtlResponse } from "./legacy/factoryctl";
import { FactoryError } from "./legacy/errors";
import type { ResourceManager } from "./management-resources";
import { fingerprint, lockSuffix, rejectManagement } from "./management-command";
import type { AsyncStateDatabase } from "./state-database";
import { buildInClause } from "./sql";
import type { BlobProvider } from "./providers";
import { resourceTreeIndex, type TreeFile } from "./resource-tree";
import { sanitizePortableText } from "./portable-sanitizer";
import type { Allocation } from "./execution-model";
import { validPrioritySeconds } from "./execution-priority";

export type ArbitrationLedger = () => Promise<ResourceManager>;
export type ArbitrationOwner = { inboxId: string; claimToken: string; sessionId: string };
type Version = { resourceId: string; head: string | null; generation: number };
type Review = { id: string; resourceId: string; generation: number; candidates: string[]; baseline: Version[] };
type Recommendation = { caseId: string; generation: number; decision: string; candidate: string | null; reason: string; reuseSeconds?: number };
const operation = "conflict.recommend";
const scope = (id: string) => "case:" + id;
const intent = (generation: number) => "recommendation-" + generation;

// A case belongs to its system-created inbox. Never accept a caller-supplied case, session or actor.
export async function assignedCase(db: AsyncStateDatabase, owner: ArbitrationOwner, lock: boolean): Promise<Review> {
  const row = await db.query(`SELECT c.id,c.resource_id,c.generation,c.candidates,c.baseline
    FROM management_conflicts c JOIN foreman_conversations s ON c.session_id=s.id
    JOIN foreman_outbox t ON t.id=c.inbox_id AND t.conversation_id=s.id
    WHERE s.kind='arbitration' AND s.status='active' AND s.id=? AND c.state='open'
    AND t.id=? AND t.status='claimed' AND t.claim_token=?` + (lock ? lockSuffix(db) : ""))
    .get(owner.sessionId, owner.inboxId, owner.claimToken);
  if (!row) rejectManagement("FOREMAN_ARBITRATION_UNAVAILABLE");
  return { id: row.id, resourceId: row.resource_id, generation: Number(row.generation),
    candidates: JSON.parse(row.candidates), baseline: JSON.parse(row.baseline) };
}

export async function attachRecommendations<T extends {id: string; generation: number; state: string}>(db: AsyncStateDatabase, cases: T[]) {
  const byHash = new Map(cases.filter(c => c.state === "open").map(c => [fingerprint([scope(c.id), operation, intent(c.generation)]), c]));
  if (!byHash.size) return cases;
  const keys = buildInClause([...byHash.keys()]);
  const records = await db.query<{intent_hash: string; outcome: string}>(`SELECT intent_hash,outcome FROM management_intents
    WHERE operation=? AND actor_id='foreman' AND outcome IS NOT NULL AND intent_hash IN (${keys.sql})`).all(operation, ...keys.params);
  for (const row of records) {
    const item = byHash.get(row.intent_hash);
    const recommendation = JSON.parse(row.outcome) as Recommendation;
    if (item && item.generation === recommendation.generation && item.id === recommendation.caseId) Object.assign(item, { recommendation });
  }
  return cases;
}

async function evidence(db: AsyncStateDatabase, item: Review, candidate: string, redact: (text:string)=>string, blob?: Pick<BlobProvider, "get">) {
  if (!item.candidates.includes(candidate)) rejectManagement("MANAGEMENT_CANDIDATE_REQUIRED");
  if (item.resourceId.startsWith("execution:")) {
    const row = await db.query<{body: string}>("SELECT body FROM execution_tasks WHERE task_id=?").get(candidate);
    if (!row) rejectManagement("FOREMAN_ARBITRATION_UNAVAILABLE");
    const { spec, state, attempt, createdAt, checkpoint } = JSON.parse(row.body) as Allocation;
    // The task's payload, inputs, credentials, grants and authority stay outside the mailbox.
    const { cpu, memoryMiB, gpu } = spec.requirements;
    return { candidate, complete:true, state, attempt, createdAt, cpu, memoryMiB, gpu, business: spec.scope,
      releaseId:spec.releaseId, action:spec.action, recoveryClass: spec.recoveryClass,
      checkpoint: checkpoint ? { status: checkpoint.status, completed: checkpoint.completed } : null };
  }
  if (!blob) rejectManagement("FOREMAN_ARBITRATION_UNAVAILABLE");
  const tree = async (id?: string | null) => {
    if (!id) return new Map<string, TreeFile>();
    const row = await db.query<{tree_digest: string}>("SELECT tree_digest FROM management_revisions WHERE revision_id=? AND resource_id=?")
      .get(id, item.resourceId);
    if (!row) rejectManagement("MANAGEMENT_CANDIDATE_REQUIRED");
    return resourceTreeIndex(blob, row.tree_digest);
  };
  const base = item.baseline.find(row => row.resourceId === item.resourceId)?.head;
  const [before, after] = await Promise.all([tree(base), tree(candidate)]);
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter(path =>
    before.get(path)?.digest !== after.get(path)?.digest || before.get(path)?.executable !== after.get(path)?.executable ||
    before.get(path)?.gitlink !== after.get(path)?.gitlink).sort();
  // Only preview bounded, verified text. An opaque or incomplete comparison should be escalated.
  let remaining = 24 * 1024;
  const preview = async (file?: TreeFile) => {
    if(file?.gitlink)return "Git submodule "+file.gitlink;
    if (!file || file.size > remaining) return null;
    const bytes = await blob.get(file.digest);
    if (bytes.length !== file.size || digestBytes(bytes) !== file.digest) rejectManagement("RESOURCE_TREE_INVALID");
    remaining -= file.size;
    if (bytes.includes(0)) return null;
    try { return sanitizePortableText(redact(new TextDecoder("utf-8", {fatal:true}).decode(bytes))); }
    catch { return null; }
  };
  const changes = [];
  for (const path of paths.slice(0,100)) {
    const old = before.get(path), next = after.get(path);
    changes.push({ path, before: old ?? null, after: next ?? null, beforeText: await preview(old), afterText: await preview(next) });
  }
  const complete=paths.length===changes.length && changes.every(change=>
    (!change.before || change.beforeText!==null) && (!change.after || change.afterText!==null));
  return { candidate, base, total: paths.length, changes, complete };
}

export function arbitrationMailbox(owner: ArbitrationOwner, provider: ArbitrationLedger | undefined, blob?: Pick<BlobProvider, "get">) {
  let observed: Review | undefined;
  const inspected = new Set<string>();
  return async ({id, op, args}: CtlRequest, redact: (text: string) => string): Promise<CtlResponse> => {
    const failure = (code: string) => ({ id, ok: false, result: null, error: { code, message: code } });
    const reply = (result: unknown) => ({ id, ok: true, result, error: null });
    if (!provider) return failure("FOREMAN_ARBITRATION_UNAVAILABLE");
    if (op !== "conflict.inspect" && op !== operation && op !== "conflict.resolve") return failure("FOREMAN_ARBITRATION_SCOPE");
    try {
      const resources = await provider();
      const { ledger } = resources;
      const inspect = () => resources.inspectAssigned(owner);
      if (op === "conflict.inspect") {
        if (Object.keys(args).some(key => key !== "candidate")) return failure("FOREMAN_ARBITRATION_SCOPE");
        const item = await inspect();
        const candidate = args.candidate;
        if (candidate !== undefined && typeof candidate !== "string") return failure("MANAGEMENT_CANDIDATE_REQUIRED");
        const details = candidate ? await evidence(ledger.db, item, candidate, redact, blob) : undefined;
        if (details && (await inspect()).generation !== item.generation) return failure("MANAGEMENT_CONFLICT_MOVED");
        if (observed?.generation !== item.generation) inspected.clear();
        if (candidate && details?.complete) inspected.add(candidate);
        observed = item;
        const [current] = await attachRecommendations(ledger.db, [{ ...item, state: "open" }]);
        return reply({ ...current, details });
      }
      if (!observed || args.expectedGeneration !== observed.generation) return failure("MANAGEMENT_CONFLICT_MOVED");
      const item = observed;
      const { decision, candidate, reason, reuseSeconds } = args;
      const actions = item.resourceId.startsWith("execution:") ? ["prioritize", "escalate"]
        : item.resourceId.startsWith("git-ref:") ? ["retain", "revise", "escalate"] : ["retain", "adopt", "revise", "escalate"];
      if (Object.keys(args).some(key => !["candidate", "decision", "reason", "expectedGeneration", "reuseSeconds"].includes(key)) ||
        reuseSeconds !== undefined && (decision !== "prioritize" || !validPrioritySeconds(reuseSeconds)) ||
        typeof decision !== "string" || !actions.includes(decision) || typeof reason !== "string" || !reason.trim() || reason.length > 2000)
        return failure("MANAGEMENT_DECISION_INVALID");
      if (decision === "adopt" || decision === "prioritize") {
        if (typeof candidate !== "string" || !item.candidates.includes(candidate)) return failure("MANAGEMENT_CANDIDATE_REQUIRED");
      } else if (candidate !== undefined) return failure("MANAGEMENT_DECISION_INVALID");
      const input: Recommendation = { caseId: item.id, generation: item.generation, decision,
        ...(typeof reuseSeconds === "number" ? {reuseSeconds} : {}),
        candidate: typeof candidate === "string" ? candidate : null, reason: sanitizePortableText(redact(reason.trim())) };
      if (op === "conflict.resolve") {
        if (decision !== "escalate" && item.candidates.some(id=>!inspected.has(id)))
          return failure("MANAGEMENT_CANDIDATE_UNREVIEWED");
        const resolved = await resources.resolveAssigned(owner, item.id, {
          requestId: "foreman-" + id, expectedGeneration: item.generation, reason: input.reason,
          decision: decision as "retain" | "adopt" | "prioritize" | "revise" | "escalate",
          candidate: input.candidate ?? undefined,
          reuseSeconds: input.reuseSeconds,
        });
        return reply({ ...resolved.result, replay: resolved.replay, status: resolved.result.state });
      }
      // An advisory intent cannot advance a ref, reserve capacity, grant approval, or acquire an admin claim.
      const receipt = await ledger.run({ operation, actor: "foreman", scope: scope(item.id), intentId: intent(item.generation),
        requestId: "foreman-" + id, input }, async () => ({ result: input, evidence: { inboxId: owner.inboxId, sessionId: owner.sessionId } }),
        async db => {
          const current = await assignedCase(db, owner, true);
          if (current.generation !== item.generation || current.id !== item.id) rejectManagement("MANAGEMENT_CONFLICT_MOVED");
        });
      return reply({ recommendation: receipt.result, replay: receipt.replay, status: "pending_review" });
    } catch (cause) {
      return failure(cause instanceof FactoryError ? cause.code : "FOREMAN_ARBITRATION_UNAVAILABLE");
    }
  };
}
