import { canonicalBytes, digestBytes, randomUuid } from "./legacy/foundation";
import { type CommandLedger, fingerprint, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { sanitizePortableText } from "./portable-sanitizer";
import type { BlobProvider } from "./providers";
import type { AsyncStateDatabase } from "./state-database";
import { pendingExecution, pendingUnitCalls, type RecoveryCall } from "./unit-recovery";

type Review = {
  id: string; reason: string; state: string; expires_at: number | null; claim_token: string | null;
  unit_run_id: string; run_id: string; attempt: number;
};

export async function pendingUnitRecovery(db: AsyncStateDatabase) {
  return db.query(`SELECT r.id,r.unit_run_id,r.run_id,r.attempt,r.reason,r.state,r.evidence_ref,r.created_at,r.expires_at
    FROM unit_recovery_reviews r JOIN unit_runs u ON u.id=r.unit_run_id AND u.attempt=r.attempt
    WHERE r.state<>'released' AND u.status='waiting_resources' AND u.error=r.reason ORDER BY r.created_at,r.id`).all();
}

function evidenceText(value: unknown, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || sanitizePortableText(value) !== value)
    rejectManagement("UNIT_RECOVERY_EVIDENCE_REQUIRED");
  return value.trim();
}

// Reachable only through ManagementPlane's administrator route. A mailbox, node token
// or expired local process identity cannot make this adjudication.
export async function resolveUnitRecovery(ledger: CommandLedger, blob: BlobProvider, unitRunId: string,
  action: string, data: Record<string, unknown>) {
  if (action !== "claim" && action !== "resolve") rejectManagement("UNIT_RECOVERY_ACTION_INVALID");
  const requestId = requiredId(data.requestId);
  const reviewId = requiredId(data.reviewId, 64), runId = requiredId(data.runId);
  const attempt = data.attempt;
  if (typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) rejectManagement("UNIT_RECOVERY_ATTEMPT_REQUIRED");
  const scope = "recovery:" + reviewId;
  const context = { reviewId, runId, unitRunId, attempt };
  const current = async (db: AsyncStateDatabase) => {
    const run = await db.query(`SELECT status FROM business_runs WHERE id=?${lockSuffix(db)}`).get(runId);
    if (run?.status !== "running" && run?.status !== "queued") rejectManagement("UNIT_RECOVERY_RUN_INACTIVE");
    const row = await db.query<Review>(`SELECT r.* FROM unit_recovery_reviews r
      JOIN unit_runs u ON u.id=r.unit_run_id AND u.run_id=r.run_id AND u.attempt=r.attempt AND u.error=r.reason
      WHERE r.id=? AND r.run_id=? AND r.unit_run_id=? AND r.attempt=? AND r.state IN ('open','reviewed')
      AND u.status='waiting_resources' AND u.session_id IS NULL${lockSuffix(db)}`).get(reviewId, runId, unitRunId, attempt);
    if (!row) rejectManagement("UNIT_RECOVERY_STALE");
    return row;
  };
  if (action === "claim") return ledger.run({ operation: "recovery.claim", scope, requestId, actor: "administrator", input: context },
    async ({ db, now, epoch }) => {
      const row = await current(db);
      if (row.claim_token?.startsWith(epoch + "/") && Number(row.expires_at) > now) rejectManagement("MANAGEMENT_ALREADY_CLAIMED");
      const token = epoch + "/" + randomUuid();
      const expiresAt = now + 60_000;
      await db.query("UPDATE unit_recovery_reviews SET claim_token=?,expires_at=? WHERE id=?").run(token, expiresAt, reviewId);
      return { result: { ...context, token, expiresAt, reason: row.reason } };
    });
  const { resolution, token, requeue } = data;
  if (typeof token !== "string" || !token || typeof requeue !== "boolean" ||
      resolution !== "applied" && resolution !== "not_applied" && resolution !== "rebound" || resolution === "applied" && requeue)
    rejectManagement("UNIT_RECOVERY_DECISION_INVALID");
  const detail = data.evidence as Record<string, unknown> | undefined;
  const evidence = { reference: evidenceText(detail?.reference, 512), conclusion: evidenceText(detail?.conclusion, 2000) };
  const bytes = canonicalBytes({ ...context, format: "mao.unit-recovery/1", resolution, requeue, evidence });
  const digest = digestBytes(bytes);
  const evidenceRef = "cas://" + digest;
  if (await blob.put(bytes, digest) !== digest || digestBytes(await blob.get(digest)) !== digest)
    rejectManagement("UNIT_RECOVERY_EVIDENCE_INVALID");
  return ledger.run({ operation: "recovery.resolve", scope, requestId, actor: "administrator",
    input: { ...context, tokenHash: fingerprint(token), evidenceRef, resolution, requeue } }, async ({ db, epoch, now }) => {
    const row = await current(db);
    if (!token.startsWith(epoch + "/") || row.claim_token !== token || !(Number(row.expires_at) > now))
      rejectManagement("UNIT_RECOVERY_CLAIM_LOST");
    if ((row.reason === "UNIT_HOST_BOUND") !== (resolution === "rebound")) rejectManagement("UNIT_RECOVERY_DECISION_INVALID");
    if (requeue) {
      const calls = await db.query<RecoveryCall>(pendingUnitCalls).all(unitRunId, attempt);
      for (const call of calls) if (call.kind === "execution") {
        const task = await db.query<{state: string}>(`${pendingExecution}${lockSuffix(db)}`).get("machine:" + call.call_id);
        if (task && !["host_bound","cancelled","failed","result_unknown"].includes(task.state)) rejectManagement("UNIT_RECOVERY_TASK_ACTIVE");
      }
      const result = await db.query(`UPDATE unit_runs SET status='queued',error=NULL,updated_at=?
        WHERE id=? AND run_id=? AND attempt=? AND status='waiting_resources' AND error=? AND session_id IS NULL`)
        .run(new Date(now).toISOString(), unitRunId, runId, attempt, row.reason);
      if (!result.changes) rejectManagement("UNIT_RECOVERY_STALE");
    }
    const state = requeue ? "released" : resolution === "applied" ? "confirmed" : "reviewed";
    await db.query("UPDATE unit_recovery_reviews SET state=?,claim_token=NULL,expires_at=NULL,evidence_ref=? WHERE id=?")
      .run(state, evidenceRef, reviewId);
    return { result: { ...context, state, evidenceRef, requeue }, evidence: { resolution, evidenceRef } };
  });
}
