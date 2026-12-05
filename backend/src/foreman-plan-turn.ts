import { createHash } from "node:crypto";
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

function proposedPlan(text: string): { body: string; complete: boolean } | undefined {
  const marker = /^\s*<(\/?)proposed_plan>\s*$/;
  let fence: string | undefined;
  let body: string[] | undefined;
  for (const line of text.split(/\r?\n/)) {
    const delimiter = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter && !fence) fence = delimiter;
    else if (delimiter && fence && delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
    const tag = !fence && marker.exec(line);
    if (tag) {
      if (!tag[1]) body = [];
      else if (body) return { body: body.join("\n").trim(), complete: true };
    } else body?.push(line);
  }
  return body && { body: body.join("\n").trim(), complete: false };
}

export class ForemanPlanTurn {
  private entries: ForemanPlanEntry[] = [];
  private published?: ForemanPlanPatch;
  private lastDraftAt = -Infinity;
  private streamedBody?: string;
  private nativeBody?: string;
  private executing = false;

  constructor(
    private readonly turn: HarnessTurn,
    private readonly clock: Clock,
    private readonly access: PlanAccess,
    private readonly redact: (value: string) => string,
    readonly planning: boolean,
    private readonly executingPlan: boolean,
  ) {}

  get canWrite(): boolean { return !this.planning || this.executing; }

  async recover(): Promise<void> {
    if (!this.planning) return;
    const old = await this.access.get();
    if (old?.status === "executing") throw new Error("计划已经批准，原执行会话已中断");
    if (old?.status === "ready" && old.nativeReview) {
      await this.access.save({ body: old.body, entries: old.entries, status: "ready", nativeReview: false });
    }
  }

  async observeText(text: string): Promise<void> {
    if (!this.planning || this.nativeBody || this.streamedBody || this.executing) return;
    if (this.clock.monotonic() - this.lastDraftAt < draftIntervalSeconds || !text.includes("<proposed_plan>")) return;
    const content = proposedPlan(text);
    if (content?.body) await this.publishDraft(content.body);
  }

  async complete(text: string): Promise<void> {
    if (!this.planning || this.nativeBody || this.executing) return;
    const content = proposedPlan(text);
    const body = this.streamedBody ?? (content?.complete ? content.body : undefined);
    if (body) {
      await this.publish(body, "ready");
    } else if (!text.trim() && this.entries.length) {
      await this.publish(this.entries.map(({ content }, index) => String(index + 1) + ". " + content).join("\n"), "ready");
    }
  }

  async observeBody(body: string): Promise<void> {
    if (!this.planning || this.nativeBody || this.executing) return;
    const content = (proposedPlan(body)?.body ?? body).trim();
    if (!content) return;
    this.streamedBody = this.redact(content);
    await this.publishDraft(this.streamedBody);
  }

  async observeEntries(entries: ForemanPlanEntry[]): Promise<void> {
    if (!this.planning && !this.executingPlan) return;
    this.entries = entries.map((entry) => ({ ...entry, content: this.redact(entry.content) }));
    if (this.executingPlan || this.executing) {
      await this.access.saveExecutionEntries(this.entries);
    } else {
      await this.publish(this.published?.body ?? "", this.published?.status ?? "draft");
    }
  }

  async review(body: string): Promise<"execute" | "revise"> {
    const nativeBody = (proposedPlan(body)?.body ?? body).trim();
    if (!this.planning || this.executing || !nativeBody) return "revise";
    this.nativeBody = this.redact(nativeBody);
    const plan = await this.publish(this.nativeBody, "ready", true);
    if (!plan) return "revise";
    try {
      while (await this.access.ownsClaim()) {
        const current = await this.access.get();
        if (current?.version !== plan.version) break;
        if (current.status === "executing") {
          if (!await this.access.acceptReview(plan.version)) return "revise";
          this.executing = true;
          return "execute";
        }
        if (!current.nativeReview) break;
        await this.turn.wait(new Promise<void>((resolve) => setTimeout(resolve, 250)));
      }
      return "revise";
    } finally {
      if (!this.executing && await this.access.ownsClaim()) await this.publish(this.nativeBody, "ready");
    }
  }

  reply(text: string): string {
    const body = this.nativeBody ?? this.streamedBody ?? (this.published?.status === "ready" ? this.published.body : undefined);
    if (!body || proposedPlan(text) || text.includes(body)) return text;
    return [text.trimEnd(), "<proposed_plan>\n" + body + "\n</proposed_plan>"].filter(Boolean).join("\n\n");
  }

  private async publishDraft(body: string): Promise<void> {
    // The plan event contains a full snapshot for replay. Coalesce bursts of text.
    const now = this.clock.monotonic();
    if (now - this.lastDraftAt < draftIntervalSeconds) return;
    this.lastDraftAt = now;
    await this.publish(body, "draft");
  }

  private async publish(body: string, status: ForemanPlanPatch["status"], nativeReview = false) {
    const patch = { body, entries: this.entries, status, nativeReview } satisfies ForemanPlanPatch;
    if (this.published && JSON.stringify(this.published) === JSON.stringify(patch)) return this.access.get();
    this.published = patch;
    return this.access.save(patch);
  }
}
