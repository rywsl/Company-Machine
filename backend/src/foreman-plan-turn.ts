import { createHash } from "node:crypto";
import { foremanPlanMarkdown } from "./foreman-plan-markdown";
import type { ForemanPlan, ForemanPlanEntry, ForemanPlanPatch } from "./foreman-plans";
import type { HarnessTurn } from "./harness-turn";
import type { Clock } from "./legacy/foundation";

const draftIntervalSeconds = 0.2;

type PlanAccess = {
  get(): ForemanPlan | undefined | Promise<ForemanPlan | undefined>;
  save(patch: ForemanPlanPatch): ForemanPlan | undefined | Promise<ForemanPlan | undefined>;
  saveExecutionEntries(entries: ForemanPlanEntry[]): void | Promise<unknown>;
  acceptReview(version: number): boolean | Promise<boolean>;
  ownsClaim(): boolean | Promise<boolean>;
};

export function foremanNativeModeKey(profileId: string, runtime: string, sessionId: string): string {
  return "foreman_native_mode:" + createHash("sha256").update(JSON.stringify([profileId, runtime, sessionId])).digest("hex");
}

const proposedPlan = (text: string) => foremanPlanMarkdown(text).proposals.at(-1);

export class ForemanPlanTurn {
  private entries: ForemanPlanEntry[] = [];
  private published?: ForemanPlanPatch;
  private lastDraftAt = -Infinity;
  private streamedBody?: string;
  private nativeBody?: string;
  private reviewOwner?: object;
  private executing = false;
  private planId?: string;
  private observedText = "";
  private withdrawnPrefix?: string;
  private withdrawnBody?: string;
  private fallbackDraft = false;
  private stateChanges: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly turn: HarnessTurn,
    private readonly clock: Clock,
    private readonly access: PlanAccess,
    private readonly redact: (value: string) => string,
    readonly planning: boolean,
    private readonly executingPlan: boolean,
  ) {}

  get canWrite(): boolean { return !this.planning || this.executing; }

  /** Whether a planning turn has already crossed its approval boundary. */
  get isExecuting(): boolean { return this.executing; }

  async recover(): Promise<void> {
    if (!this.planning) return;
    const old = await this.access.get();
    if (old?.status === "executing") {
      if (old.executionInboxId && old.executionInboxId !== old.inboxId || !await this.access.ownsClaim()) return;
      // Approval may have been persisted immediately before pause, process
      // shutdown, or a transport interruption. Resume the approved turn as a
      // writable execution instead of treating it as a stale review.
      this.entries = old.entries.map((entry) => ({ ...entry, content: this.redact(entry.content) }));
      this.nativeBody = old.body.trim() ? this.redact(old.body) : undefined;
      this.reviewOwner = undefined;
      this.executing = true;
      return;
    }
    if (old?.status === "withdrawn") this.published = { status: "withdrawn", body: "", entries: [], nativeReview: false };
    if (old?.status === "ready" && old.nativeReview) {
      await this.access.save({ body: old.body, entries: old.entries, status: "ready", nativeReview: false });
    }
  }

  observeUpdate(update: { entries: ForemanPlanEntry[]; body?: string; removed?: boolean; planId?: string }): Promise<void> {
    return this.changeState(async () => {
      if (update.removed) {
        if (!this.planning || this.executing || (update.planId && this.planId && update.planId !== this.planId)) return;
        const body = this.nativeBody ?? this.streamedBody ?? this.published?.body;
        const saved = await this.publish("", "withdrawn", false, []);
        if (saved?.status !== "withdrawn") return;
        this.withdrawnPrefix = this.observedText;
        this.withdrawnBody = body || this.withdrawnBody;
        this.streamedBody = undefined;
        this.nativeBody = undefined;
        this.fallbackDraft = false;
        this.reviewOwner = undefined;
        this.entries = [];
        this.lastDraftAt = -Infinity;
        return;
      }
      if (update.planId) this.planId = update.planId;
      if (update.body !== undefined) await this.recordBody(update.body);
      else if (update.entries.length || this.published?.status !== "withdrawn") await this.recordEntries(update.entries);
    });
  }

  private currentText(text: string) {
    const boundary = this.withdrawnPrefix && text.startsWith(this.withdrawnPrefix) ? this.withdrawnPrefix.length : 0;
    const content = proposedPlan(text);
    return content && content.start >= boundary && content.body !== this.withdrawnBody ? content : undefined;
  }

  observeText(text: string): Promise<void> {
    return this.changeState(async () => {
      this.observedText = text;
      if (!this.planning || this.nativeBody || this.executing || this.streamedBody && !this.fallbackDraft) return;
      if (!text.includes("<proposed_plan>")) return;
      if (this.clock.monotonic() - this.lastDraftAt < draftIntervalSeconds && !this.fallbackDraft) return;
      const content = this.currentText(text);
      if (content?.body) {
        this.fallbackDraft = false;
        this.streamedBody = undefined;
        this.lastDraftAt = -Infinity;
        await this.publishDraft(content.body);
      }
    });
  }

  complete(text: string): Promise<void> {
    return this.changeState(async () => {
      if (!this.planning || this.nativeBody || this.executing) return;
      const content = this.currentText(text);
      const body = content?.complete ? content.body : this.withdrawnPrefix === undefined ? this.streamedBody : undefined;
      if (body) {
        this.fallbackDraft = false;
        await this.publish(body, "ready");
      } else if (text.trim()) {
        // Preserve ordinary prose as a reviewable draft when the Harness does
        // not emit the proposed-plan markers.
        this.fallbackDraft = true;
        this.streamedBody = this.redact(text.trim());
        await this.publishDraft(this.streamedBody);
      } else if (!foremanPlanMarkdown(text).prose.trim() && this.entries.length) {
        this.fallbackDraft = false;
        await this.publish(this.entries.map(({ content }, index) => String(index + 1) + ". " + content).join("\n"), "ready");
      }
    });
  }

  observeBody(body: string): Promise<void> {
    return this.changeState(() => this.recordBody(body));
  }

  private async recordBody(body: string): Promise<void> {
    if (!this.planning || this.nativeBody || this.executing) return;
    const content = (proposedPlan(body)?.body ?? body).trim();
    if (!content) return;
    if (this.fallbackDraft || this.withdrawnPrefix !== undefined) this.lastDraftAt = -Infinity;
    this.withdrawnPrefix = undefined;
    this.withdrawnBody = undefined;
    this.fallbackDraft = false;
    this.streamedBody = this.redact(content);
    await this.publishDraft(this.streamedBody);
  }

  observeEntries(entries: ForemanPlanEntry[]): Promise<void> {
    return this.changeState(() => this.recordEntries(entries));
  }

  private async recordEntries(entries: ForemanPlanEntry[]): Promise<void> {
    if (!this.planning && !this.executingPlan) return;
    this.fallbackDraft = false;
    this.entries = entries.map((entry) => ({ ...entry, content: this.redact(entry.content) }));
    if (this.executingPlan || this.executing) {
      await this.access.saveExecutionEntries(this.entries);
    } else {
      await this.publish(this.published?.body ?? "", this.published?.status === "ready" ? "ready" : "draft", this.published?.nativeReview);
    }
  }

  async review(body: string): Promise<"execute" | "revise"> {
    const nativeBody = this.redact((proposedPlan(body)?.body ?? body).trim());
    const owner = {};
    const plan = await this.changeState(async () => {
      if (!this.planning || this.executing || !nativeBody ||
        (nativeBody === this.withdrawnBody && this.streamedBody !== nativeBody)) return;
      const saved = await this.publish(nativeBody, "ready", true);
      if (saved?.status !== "ready") return;
      this.nativeBody = nativeBody;
      this.reviewOwner = owner;
      return saved;
    });
    if (!plan) return "revise";
    try {
      while (true) {
        const decision = await this.changeState(async () => {
          if (this.reviewOwner !== owner || !await this.access.ownsClaim()) return "revise";
          const current = await this.access.get();
          if (current?.version !== plan.version) return "revise";
          if (current.status !== "executing") return current.nativeReview ? undefined : "revise";
          if (!await this.access.acceptReview(plan.version)) return "revise";
          this.executing = true;
          return "execute";
        });
        if (decision) return decision;
        await this.turn.wait(new Promise<void>((resolve) => setTimeout(resolve, 250)));
      }
    } finally {
      await this.changeState(async () => {
        if (this.reviewOwner !== owner) return;
        this.reviewOwner = undefined;
        const latest = await this.access.get();
        if (latest?.version === plan.version && latest.status === "ready" && await this.access.ownsClaim()) {
          await this.publish(nativeBody, "ready");
        }
      });
    }
  }

  reply(text: string): string {
    const body = this.nativeBody ?? this.streamedBody ?? (this.published?.status === "ready" ? this.published.body : undefined);
    if (!this.planning || !body && this.withdrawnPrefix === undefined) return text;
    const parsed = foremanPlanMarkdown(text);
    const staleProposal = this.withdrawnBody !== undefined && parsed.proposals.some((proposal) => proposal.body === this.withdrawnBody);
    if (this.fallbackDraft) return staleProposal ? parsed.prose.trim() : text;
    if (!this.nativeBody && !this.executing && staleProposal && this.withdrawnPrefix !== undefined && this.published?.status === "draft") return parsed.prose.trim();
    if (body !== undefined && !this.nativeBody && !this.executing && parsed.proposals.some((proposal) => proposal.complete && text.slice(proposal.end).trim())) return parsed.prose.trim();
    if (this.withdrawnPrefix !== undefined && body !== undefined && text.trim().length > body.length) return text;
    const { prose, proposals } = parsed;
    if (!body) return prose.trim();
    if (proposals.length === 1 && proposals[0].complete && proposals[0].body === body && this.withdrawnPrefix === undefined) return text;
    return [prose.trim() === body ? "" : prose.trim(), "<proposed_plan>\n" + body + "\n</proposed_plan>"].filter(Boolean).join("\n\n");
  }

  private changeState<T>(work: () => Promise<T>): Promise<T> {
    // ACP can stream updates and resolve permission requests on separate paths.
    const result = this.stateChanges.then(work);
    this.stateChanges = result.catch(() => {});
    return result;
  }

  private async publishDraft(body: string): Promise<void> {
    // The plan event contains a full snapshot for replay. Coalesce bursts of text.
    const now = this.clock.monotonic();
    if (now - this.lastDraftAt < draftIntervalSeconds) return;
    this.lastDraftAt = now;
    await this.publish(body, "draft");
  }

  private async publish(body: string, status: ForemanPlanPatch["status"], nativeReview = false, entries = this.entries) {
    const patch = { body, entries, status, nativeReview } satisfies ForemanPlanPatch;
    if (this.published && JSON.stringify(this.published) === JSON.stringify(patch)) return this.access.get();
    const saved = await this.access.save(patch);
    if (saved && saved.status !== "executing") this.published = { body: saved.body, entries: saved.entries, status: saved.status, nativeReview: saved.nativeReview };
    return saved;
  }
}
