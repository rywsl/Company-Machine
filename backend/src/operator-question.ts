import type { ForemanQuestion } from "./foreman-mailbox";
import type { HumanActionCard } from "./human-action-cards";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { OperatorQuestion } from "./operator-signal";

export type QuestionRow = {
  id: string; run_id: string; unit_run_id: string; business_system_id: string; project_id: string | null;
  summary: string; detail: string | null; payload: string; attempt: number; waiting: number;
  receipt_result?: string | null; receipt_outcome?: string | null;
};

// The caller must also own the inbox claim, or the claimed card for this paused inbox.
export const questionByInbox = `
  SELECT s.id,s.run_id,s.unit_run_id,s.business_system_id,s.project_id,s.summary,s.detail,a.payload,u.attempt,
    receipt.result AS receipt_result,receipt.outcome AS receipt_outcome,
    CASE WHEN u.status='waiting_resources' AND u.error='waiting-foreman-action' AND u.waiting_foreman_id=s.foreman_inbox_id
      AND s.status IN ('queued','acknowledged') AND a.status IN ('open','waiting_human')
      AND r.status IN ('running','queued','failed','paused') AND sysrow.status='active' THEN 1 ELSE 0 END AS waiting
  FROM operator_foreman_signals s
  JOIN action_requests a ON a.source='operator_signal' AND a.source_id=s.id AND a.foreman_inbox_id=s.foreman_inbox_id
    AND a.kind='question' AND a.run_id=s.run_id AND a.unit_run_id=s.unit_run_id
  JOIN unit_runs u ON u.id=s.unit_run_id AND u.run_id=s.run_id AND u.unit_id=s.unit_id
  JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=s.business_system_id
    AND (b.project_id=s.project_id OR (b.project_id IS NULL AND s.project_id IS NULL))
  JOIN business_runs r ON r.id=s.run_id AND r.business_system_id=s.business_system_id
  JOIN business_systems sysrow ON sysrow.id=r.business_system_id
  LEFT JOIN action_receipts receipt ON receipt.action_id=a.id
  WHERE s.foreman_inbox_id=? AND s.id=? AND s.kind='question' AND s.requires_action=1
    AND (s.attempt IS NULL OR s.attempt=u.attempt)`;

export const questionPayload = `SELECT payload FROM action_requests WHERE run_id=? AND unit_run_id=?
  AND foreman_inbox_id=? AND kind='question' AND source='operator_signal'`;

export const returnedQuestions = `SELECT receipt.result FROM action_requests a
  JOIN action_receipts receipt ON receipt.action_id=a.id AND receipt.outcome='returned'
  JOIN operator_foreman_signals s ON s.id=a.source_id AND s.foreman_inbox_id=a.foreman_inbox_id
    AND s.unit_run_id=a.unit_run_id AND s.run_id=a.run_id AND s.status='resolved' AND s.kind='question'
  WHERE a.unit_run_id=? AND a.source='operator_signal' AND a.status='resolved' AND a.kind='question'
  ORDER BY a.created_at,a.id`;

export type QuestionAnswer = {
  signalId: string; attempt: number; question: string; answer: string; source: "foreman" | "human";
};

export function answersForAttempt(rows: { result: string }[], attempt: number) {
  return rows.map(row => JSON.parse(row.result) as QuestionAnswer).filter(answer =>
    answer?.attempt === attempt && typeof answer.answer === "string" && typeof answer.signalId === "string");
}

export function pendingQuestion(row?: QuestionRow | null) {
  if (!row || !Number(row.waiting)) return;
  const question = JSON.parse(row.payload).question as OperatorQuestion | undefined;
  if (question?.attempt !== Number(row.attempt)) return;
  return { signalId: row.id, summary: row.summary, detail: row.detail ?? undefined, ...question };
}

export function questionPrompt(question: ReturnType<typeof pendingQuestion>) {
  return question ? "\nOperator question: " + JSON.stringify(question) +
    "\nUse business.question.answer({signalId,value}) only with a confirmed decision. Otherwise ask the user via operator.signal " +
    "with kind=question, the same signalId, summary, options and allowCustomInput. Only this explicit link returns the choice to the Operator." : "";
}

export const resumeQuestion = `UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
  WHERE id=? AND run_id=? AND attempt=? AND status='waiting_resources' AND error='waiting-foreman-action' AND waiting_foreman_id=?`;

export function questionAnswer(row: QuestionRow | null | undefined, value: string, source: QuestionAnswer["source"]) {
  const prior = row?.receipt_outcome === "returned" && row.receipt_result ? JSON.parse(row.receipt_result) : undefined;
  if (prior && prior.signalId === row?.id) {
    if (prior.answer !== value) throw new Error("OPERATOR_QUESTION_ANSWER_CONFLICT");
    return { answer: prior as QuestionAnswer, replay: true };
  }
  const question = pendingQuestion(row);
  if (!question) throw new Error("OPERATOR_QUESTION_STALE");
  if (!value || value.length > 4000 || (!question.allowCustomInput && !question.options.some(option => option.value === value))) {
    throw new Error("OPERATOR_QUESTION_OPTION_INVALID");
  }
  const answer: QuestionAnswer = { signalId: question.signalId, question: question.summary, attempt: question.attempt, answer: value, source };
  return { answer, replay: false };
}

export const questionHistory = "SELECT * FROM human_action_cards WHERE source_ref=? AND kind='foreman_question'";

export function questionCardInput(inboxId: string, question: ForemanQuestion, history: HumanActionCard[], now: string,
  businessSystemId?: string, projectId?: string, row?: QuestionRow | null) {
  const { summary, detail, options, decisionKey, signalId, requestId } = question;
  const linked = pendingQuestion(row);
  const upload = question.input === "project_upload";
  if (upload && (options.length || question.allowCustomInput || signalId || decisionKey)) throw new Error("FOREMAN_QUESTION_UPLOAD_INVALID");
  const allowCustomInput = upload ? false : question.allowCustomInput ?? linked?.allowCustomInput ?? true;
  // Preserve the digest of existing choice cards across upgrades.
  const content = digestBytes(canonicalBytes([summary, detail ?? null, options, allowCustomInput, signalId ?? null, ...(upload ? [question.input] : [])]));
  const previous = history.find(card => requestId && card.payload.requestId === requestId && card.status === "answered");
  if (previous) {
    if (previous.payload.content !== content) throw new Error("FOREMAN_QUESTION_REQUEST_CONFLICT");
    return { previous };
  }
  if (signalId && (!row || !linked || linked.signalId !== signalId || row?.business_system_id !== businessSystemId
    || (row.project_id ?? undefined) !== projectId)) throw new Error("OPERATOR_QUESTION_STALE");
  if (linked && (allowCustomInput !== linked.allowCustomInput || digestBytes(canonicalBytes(linked.options)) !== digestBytes(canonicalBytes(options)))) {
    throw new Error("OPERATOR_QUESTION_OPTIONS_MISMATCH");
  }
  const active = history.find(card => ["open", "claimed"].includes(card.status) && (!card.expiresAt || card.expiresAt > now));
  if (active && (active.payload.content !== content || active.payload.requestId !== requestId)) throw new Error("FOREMAN_QUESTION_PENDING");
  // Card history is the durable per-inbox sequence. A retried claim reuses its live card.
  const round = active ? Number(active.payload.round) : history.length + 1;
  const key = digestBytes(canonicalBytes([inboxId, round, requestId ?? content]));
  return { input: { kind: "foreman_question" as const, title: summary, summary, detail, businessSystemId, projectId, sourceRef: inboxId,
    payload: { options, allowCustomInput, round, content, ...(upload && { input: question.input }), ...(requestId && { requestId }), ...(decisionKey && { decisionKey }),
      ...(linked && { operatorSignalId: linked.signalId, operatorAttempt: linked.attempt }) },
    answerSchema: upload
      ? { type: "object", required: ["files", "paths"], properties: { files: { type: "array", items: { type: "string", format: "binary" } }, paths: { type: "array", items: { type: "string" } } } }
      : { type: "object", required: ["action", "value"], properties: { action: { enum: ["select"] }, value: { type: "string" } } },
    idempotencyKey: "foreman-question:" + key } };
}

const waitingQuestion = "status='paused' AND business_reason='waiting-question'";
const liveQuestion = "c.kind='foreman_question' AND c.status IN ('open','claimed') AND (c.expires_at IS NULL OR c.expires_at>?)";
const missingQuestion = `${waitingQuestion} AND NOT EXISTS (
    SELECT 1 FROM human_action_cards c WHERE c.source_ref=foreman_outbox.id AND ${liveQuestion})`;
const requeueQuestion = `UPDATE foreman_outbox SET status='queued',business_status='not_started',
  business_reason='question-card-missing',queued_at=?,last_event_at=?`;

export const recoverMissingQuestionCards = `${requeueQuestion} WHERE ${missingQuestion}`;
export const missingQuestionInboxes = `SELECT id FROM foreman_outbox WHERE ${missingQuestion}`;
export const waitingQuestionInbox = `SELECT id FROM foreman_outbox WHERE id=? AND ${waitingQuestion}`;
export const liveQuestionCard = `SELECT 1 FROM human_action_cards c WHERE c.source_ref=? AND ${liveQuestion} LIMIT 1`;
export const recoverQuestionInbox = `${requeueQuestion} WHERE id=? AND ${waitingQuestion}`;
