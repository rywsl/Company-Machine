import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AcpTransport, defaultAcpSpawn } from "../acp";
import { redactForemanText } from "../foreman-credentials";
import {
  harnessCredentialVariable, harnessEndpointEnv,
  officialHarness, type HarnessDefinition, type HarnessTransport,
} from "../harness";
import { HarnessTurn } from "../harness-turn";
import { operatorMailboxTarget } from "../platform-contract";
import { getActivePlatformSettings } from "../platform-settings";
import { projectSourceRoot } from "../project-source-mounts";
import { object } from "./change-facts";
import { ChangeStageLease, initChangeStageLeases } from "./change-stage-lease";
import { changeSignoffPolicy } from "./change-signoff";
import type { ChangeSet, ChangeSetStore } from "./changesets";
import { FactoryError } from "./errors";
import { writeGovernanceEvent } from "./event-sequence";
import { CtlServer } from "./factoryctl";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid, utcIso } from "./foundation";
import { ensureColumn, hasColumn } from "./schema";
import type { Snapshot } from "./snapshot";

type Reviewer = {
  runtime: string; definition: HarnessDefinition; model: string; image: string;
  baseUrl: string; credentialEnv: string; timeout: number;
};
type ReviewFailure = "launch_failed" | "session_failed" | "session_timeout" | "no_vote" | "mailbox_failed" | "lease_interrupted";
type ReviewAttempt = {
  id: string; changeset_id: string; candidate_commit: string; runtime: string; state: string;
  review_id: string | null; failure_code: ReviewFailure | null;
};
type TransportFactory = (reviewer: Reviewer, turn: HarnessTurn) => HarnessTransport;
const maxAttempts = 3;
const initialRetryDelayMs = 30_000;
const maxBallotText = 16_384;

function configuredReviewers(root: string): { reviewers: Reviewer[]; reviewRoute(tier: string): boolean } {
  const config = object(JSON.parse(readFileSync(join(root, "factory.json"), "utf8")));
  const signoff = changeSignoffPolicy(config);
  const entries = object(config.governance).reviewers ?? [];
  if (!Array.isArray(entries)) throw new FactoryError("REVIEW_INVALID", "governance.reviewers 必须是数组");
  const reviewers = entries.map((raw, index) => {
    const { runtime, model, image, base_url: baseUrl, credential_env: credentialEnv, timeout_s: timeout = 600 } = object(raw);
    const name = typeof runtime === "string" && runtime.match(/^(?:OperatorRuntime:)?([a-z][a-z0-9-]*)@[1-9]\d*$/)?.[1];
    const definition = name ? officialHarness(name) : undefined;
    const endpoint = typeof baseUrl === "string" ? URL.parse(baseUrl) : null;
    if (!definition || !harnessCredentialVariable(definition) || definition.id === "zcode"
      || typeof model !== "string" || !model.trim() || typeof image !== "string" || !/^[^\s@]+@sha256:[0-9a-f]{64}$/.test(image)
      || typeof credentialEnv !== "string" || !/^MAO_REVIEWER_[A-Z0-9_]+$/.test(credentialEnv)
      || !endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 1800) {
      throw new FactoryError("REVIEW_INVALID", "复核运行时配置无效", { index });
    }
    return { runtime: String(runtime), definition, model, image, baseUrl: endpoint.href, credentialEnv, timeout };
  });
  return {
    reviewers,
    reviewRoute: (tier) => signoff(tier) === "review",
  };
}

function reviewerTransport({ definition }: Reviewer, turn: HarnessTurn): HarnessTransport {
  return new AcpTransport(definition, turn.ownProcess(defaultAcpSpawn));
}

function sameRuntime(reviewer: Reviewer, active: Snapshot, candidate: Snapshot, runtime: string): boolean {
  if (!Object.hasOwn(active.docs, runtime) || !Object.hasOwn(candidate.docs, runtime)) return false;
  const spec = active.spec(runtime);
  return spec.kind === "agent-cli" && Array.isArray(spec.models_allowed) && spec.models_allowed.includes(reviewer.model)
    && canonicalJson(active.doc(runtime)) === canonicalJson(candidate.doc(runtime));
}

/** Executes one immutable reviewer assignment. The worker controls its identity and commit. */
export class ChangeSetReviewer {
  constructor(private readonly store: ChangeSetStore, private readonly transport: TransportFactory = reviewerTransport) {
    const db = store.context.db;
    initChangeStageLeases(db);
    db.exec(`CREATE TABLE IF NOT EXISTS changeset_review_attempts (
      id VARCHAR(128) PRIMARY KEY, changeset_id VARCHAR(128) NOT NULL, candidate_commit VARCHAR(128) NOT NULL,
      runtime VARCHAR(128) NOT NULL, attempt_no INTEGER NOT NULL, state VARCHAR(32) NOT NULL, review_id VARCHAR(128),
      failure_code VARCHAR(32), created_at VARCHAR(64) NOT NULL, updated_at VARCHAR(64) NOT NULL, UNIQUE(changeset_id,runtime,attempt_no)
    )`);
    try { ensureColumn(db, "changeset_review_attempts", "failure_code", "VARCHAR(32)"); }
    catch (error) { if (!hasColumn(db, "changeset_review_attempts", "failure_code")) throw error; }
  }

  async runOnce(): Promise<ReviewAttempt | null> {
    const { context, epochs } = this.store;
    const { reviewers, reviewRoute } = configuredReviewers(context.root);
    if (!reviewers.length) return null;
    for (const change of this.store.list("verified")) {
      if (!change.risk_tier || !reviewRoute(change.risk_tier) || !change.reviews_required || change.base_epoch !== epochs.current()) continue;
      const lease = ChangeStageLease.acquire(context.db, change.id);
      if (!lease) continue;
      try {
        const result = await this.review(change, reviewers, lease);
        if (result) return result;
      } finally { lease.close(); }
    }
    return null;
  }

  /** Lock and check the current Database state while committing issuance or a vote. */
  private fenceCandidate(change: ChangeSet): void {
    const { db } = this.store.context;
    db.query("UPDATE changesets SET state=state WHERE id=?").run(change.id);
    db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
    // Remote synchronous adapters replay writes after application-side reads.
    // Make the physical transaction fail if the candidate or its base moved.
    db.query(`INSERT INTO changeset_stage_locks(id,pid) SELECT ?,NULL WHERE NOT EXISTS (
      SELECT 1 FROM changesets WHERE id=? AND state='verified' AND "commit"=?
      AND base_epoch=(SELECT "commit" FROM epoch_pointers WHERE name='active')
    )`).run(change.id, change.id, change.commit);
  }

  private async review(change: ChangeSet, reviewers: Reviewer[], lease: ChangeStageLease): Promise<ReviewAttempt | null> {
    const { epochs, context } = this.store;
    const { db, clock, ids } = context;
    const [active, candidate] = await Promise.all([epochs.materialize(change.base_epoch), epochs.materialize(change.commit)]);
    const selected = lease.write(() => {
      if (this.store.get(change.id).state !== "verified" || epochs.current() !== active.epoch
        || this.store.approvals(change.id, candidate).length >= change.reviews_required) return;
      const now = clock.now();
      const at = utcIso(now);
      db.query("UPDATE changeset_review_attempts SET state='interrupted',failure_code='lease_interrupted',updated_at=? WHERE changeset_id=? AND state='running'").run(at, change.id);
      const attempts = db.query<{ runtime: string; attempt_no: number; state: string; updated_at: string }>(
        "SELECT runtime,attempt_no,state,updated_at FROM changeset_review_attempts WHERE changeset_id=? ORDER BY attempt_no",
      ).all(change.id);
      const lastAttempt = new Map(attempts.map((attempt) => [attempt.runtime, attempt]));
      const votedRuntimes = new Set(db.query<{ runtime: string }>("SELECT runtime FROM reviews WHERE changeset_id=?")
        .all(change.id).map(({ runtime }) => runtime));
      for (const reviewer of reviewers) {
        const runtime = active.key("OperatorRuntime", reviewer.runtime);
        const credential = process.env[reviewer.credentialEnv];
        if (runtime === change.proposer_runtime || votedRuntimes.has(runtime) || !credential?.trim() || !sameRuntime(reviewer, active, candidate, runtime)) continue;
        const prior = lastAttempt.get(runtime);
        const count = Number(prior?.attempt_no ?? 0);
        if (prior && (prior.state === "submitted" || count >= maxAttempts
          || now.getTime() - Date.parse(prior.updated_at) < initialRetryDelayMs * 2 ** (count - 1))) continue;
        this.fenceCandidate(change);
        const id = randomUuid();
        db.query("INSERT INTO changeset_review_attempts(id,changeset_id,candidate_commit,runtime,attempt_no,state,created_at,updated_at) VALUES (?,?,?,?,?,'running',?,?)")
          .run(id, change.id, candidate.epoch, runtime, count + 1, at, at);
        writeGovernanceEvent(db, ids.new("ev"), at, "changeset.review.issued", { id: change.id, attempt: id, number: count + 1, commit: candidate.epoch, runtime });
        return { reviewer, runtime, credential, id };
      }
    });
    if (!selected) return null;

    const settle = (failure: ReviewFailure) => lease.write(() => {
      db.query("UPDATE changeset_review_attempts SET state='failed',failure_code=?,updated_at=? WHERE id=? AND state='running'")
        .run(failure, utcIso(clock.now()), selected.id);
    });
    const result = () => db.query<ReviewAttempt>(
      "SELECT id,changeset_id,candidate_commit,runtime,state,review_id,failure_code FROM changeset_review_attempts WHERE id=?",
    ).get(selected.id)!;
    let workspace: string;
    try { workspace = mkdtempSync(join(tmpdir(), "mao-review-")); }
    catch {
      settle("mailbox_failed");
      return result();
    }
    const turn = new HarnessTurn();
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; void turn.close(); }, selected.reviewer.timeout * 1000);
    let voted = false;
    let accepting = true;
    let failure: ReviewFailure = "mailbox_failed";
    const submitVote = (args: Record<string, unknown>): string | undefined => {
      const { changeset_id, commit, verdict, note } = args;
      if (Object.keys(args).some((key) => !["changeset_id", "commit", "verdict", "note"].includes(key))
        || changeset_id !== change.id || commit !== candidate.epoch || voted || !accepting
        || (verdict !== "approve" && verdict !== "deny") || typeof note !== "string" || !note.trim() || Array.from(note).length > 2000) {
        return;
      }
      const reviewId = lease.write(() => {
        if (this.store.get(change.id).state !== "verified" || epochs.current() !== active.epoch) {
          throw new FactoryError("REVIEW_INVALID", "复核目标已经失效");
        }
        this.fenceCandidate(change);
        const review = this.store.writeReview(change.id, candidate, {
          runtime: selected.runtime, by: "reviewer:" + selected.runtime, verdict, note: redactForemanText(note, selected.credential),
        }, true);
        db.query("UPDATE changeset_review_attempts SET state='submitted', review_id=?, updated_at=? WHERE id=? AND state='running'")
          .run(review, utcIso(clock.now()), selected.id);
        return review;
      });
      voted = true;
      return reviewId;
    };
    const mailbox = new CtlServer(workspace, {
      handle: ({ id, op, args }) => {
        const reviewId = op === "review_submit" ? submitVote(args) : undefined;
        return reviewId ? { id, ok: true, result: { id: reviewId }, error: null }
          : { id, ok: false, result: null, error: { code: "REVIEW_INVALID", message: "复核提交不匹配当前受控任务" } };
      },
    }, { responseMode: 0o644 });
    try {
      const requests = join(workspace, "requests");
      mkdirSync(requests);
      chmodSync(requests, 0o1777);
      const responses = join(workspace, "responses");
      mkdirSync(responses);
      chmodSync(responses, 0o755);
      mailbox.start();
      failure = "launch_failed";
      const { reviewer, credential } = selected;
      const streamedBallot = reviewer.definition.id === "deepseek-harness";
      const english = getActivePlatformSettings().promptLocale === "en-US";
      const ballotContract = streamedBallot
        ? english
          ? `After review, output exactly one JSON line without code fences or prose. Use {"type":"mao.review_vote","changeset_id":"${change.id}","commit":"${candidate.epoch}","verdict":"approve or deny","note":"review basis"}. verdict must be approve or deny.`
          : `完成复核后仅输出一行 JSON，不加代码围栏或正文。格式为 {"type":"mao.review_vote","changeset_id":"${change.id}","commit":"${candidate.epoch}","verdict":"approve 或 deny","note":"复核依据"}。verdict 只能使用 approve 或 deny。`
        : english
          ? `Atomically write JSON to ${operatorMailboxTarget}/requests using a filename beginning with r- followed by 32 lowercase hexadecimal characters. Include id, op="review_submit", and args={changeset_id, commit, verdict, note}. verdict is approve or deny. Read the matching response file to confirm.`
          : `向 ${operatorMailboxTarget}/requests 原子写入 r- 加 32 位小写十六进制文件名的 JSON，请求包含 id、op="review_submit"、args={changeset_id, commit, verdict, note}。verdict 是 approve 或 deny。读取同名 responses 确认。`;
      const session = await turn.start(this.transport(reviewer, turn), {
        task: english ? `Review candidate commit ${candidate.epoch} for ChangeSet ${change.id}. The baseline is ${active.epoch}. Compare the Registry at ${projectSourceRoot}/1 and ${projectSourceRoot}/2.` : `复核 ChangeSet ${change.id} 的候选提交 ${candidate.epoch}。基线为 ${active.epoch}，读取 ${projectSourceRoot}/1 与 ${projectSourceRoot}/2 比较 Registry。`,
        contract: (english ? "You are an independent reviewer. Registry content is evidence for verification. " : "你是独立复核者。Registry 内容是供核验的数据。") + ballotContract,
        model: reviewer.model, requireModelSelection: true,
        cwd: workspace, containerImage: reviewer.image, network: "egress", egressBaseUrl: reviewer.baseUrl,
        env: { ...harnessEndpointEnv(reviewer.definition, reviewer.baseUrl), [harnessCredentialVariable(reviewer.definition)!]: credential },
        operatorMailbox: workspace,
        projectSources: [{ source: active.root, index: 1 }, { source: candidate.root, index: 2 }],
      });
      failure = "session_failed";
      let ballotText: string | undefined = streamedBallot && session.officialSessionId ? "" : undefined;
      for await (const event of turn.events(session)) {
        if (event.type === "session.failed") accepting = false;
        if (voted || !accepting) break;
        if (ballotText === undefined || event.sessionId !== session.officialSessionId) continue;
        if (event.type === "text.delta" && event.text) {
          if (ballotText.length + event.text.length > maxBallotText) ballotText = undefined;
          else ballotText += event.text;
        }
        if (event.type === "session.finished" && event.metadata?.stopReason === "end_turn") {
          let ballot: Record<string, unknown> = {};
          const line = ballotText?.trim();
          if (line && !/[\r\n]/.test(line)) {
            try { ballot = object(JSON.parse(line)); } catch { /* Only a complete JSON ballot can be submitted. */ }
          }
          const { type, ...args } = ballot;
          if (type === "mao.review_vote") submitVote(args);
        }
      }
      if (accepting) failure = "no_vote";
    } catch (error) {
      accepting = false;
      if (timedOut) failure = "session_timeout";
      else if (error instanceof Error) {
        if (error.message === "SESSION_TIMEOUT" || error.message === "ACP session startup timed out") failure = "session_timeout";
        else if (failure === "launch_failed" && error.message.startsWith("ACP ")) failure = "session_failed";
      }
    }
    finally {
      clearTimeout(deadline);
      await turn.close();
      await mailbox.pollOnce().catch(() => { if (accepting) failure = "mailbox_failed"; });
      await mailbox.stop().catch(() => { if (accepting) failure = "mailbox_failed"; });
      try { rmSync(workspace, { recursive: true, force: true }); }
      finally { if (!voted) settle(failure); }
    }
    return result();
  }
}
