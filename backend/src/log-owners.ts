import type { Event } from "./models";
import { faultReviewEvent, faultReviewLocation, type FaultReviewScope } from "./web-log-category";

// Load only ownership fields. An event page can reference hundreds of distinct
// turns; fetching each entity separately also loads unrelated sources and secrets.
export const logOwnerQuery = `
  SELECT 'turn' AS kind, t.id, t.message_id AS ref, m.metadata AS extra, NULL AS project
    FROM foreman_outbox t LEFT JOIN business_talk_messages m ON m.id=t.message_id
    WHERE t.id IN (SELECT value FROM json_each(?))
  UNION ALL
  SELECT 'project', p.id, p.business_system_id, NULL, NULL FROM projects p
    WHERE p.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin b WHERE b.business_system_id=p.business_system_id)
  UNION ALL
  SELECT 'run', r.id, r.business_system_id, NULL, NULL FROM business_runs r
    WHERE r.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin b WHERE b.business_system_id=r.business_system_id)
  UNION ALL
  SELECT 'review', u.id, r.id, r.business_system_id, d.project_id
    FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
    JOIN business_units d ON d.id=u.unit_id AND d.business_system_id=r.business_system_id
    WHERE u.id IN (SELECT value FROM json_each(?))`;

export type OwnerRow = { kind: "turn" | "project" | "run" | "review"; id: string; ref: string | null; extra: string | null; project: string | null };
type Parent = { businessSystemId?: string };
type Turn = { messageId: string };
type Review = FaultReviewScope & { runId: string };

export class LogOwners {
  readonly turns = new Map<string, Turn | undefined>();
  readonly metadata = new Map<string, Record<string, unknown>>();
  readonly projects = new Map<string, Parent | undefined>();
  readonly runs = new Map<string, { businessSystemId: string } | undefined>();
  readonly reviews = new Map<string, Review | undefined>();

  // The only lifetime for these maps is one HTTP request. Remember misses too.
  pending(events: Event[]) {
    const keys = [this.turns, this.projects, this.runs, this.reviews].map(() => [] as string[]);
    const collect = (index: number, map: Map<string, unknown>, id: unknown) => {
      if (typeof id !== "string" || map.has(id)) return;
      map.set(id, undefined);
      keys[index].push(id);
    };
    for (const event of events) {
      if (faultReviewEvent(event)) {
        collect(3, this.reviews, faultReviewLocation(event).unitRunId);
        continue;
      }
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") continue;
      const meta = data.metadata as Record<string, unknown> | undefined;
      collect(0, this.turns, data.inboxId ?? data.inbox_id ?? meta?.inbox_id ?? (event.type.startsWith("foreman.") ? data.id : undefined));
      collect(1, this.projects, data.projectId ?? data.project_id ?? meta?.project_id ?? (event.type.startsWith("project.") ? data.id : undefined));
      collect(2, this.runs, data.runId ?? data.run_id ?? meta?.run_id ?? (event.type.startsWith("business-run.") ? data.id : undefined));
    }
    return keys.some(batch => batch.length) ? keys.map(batch => JSON.stringify(batch)) : undefined;
  }

  fill(rows: OwnerRow[]) {
    for (const { kind, id, ref, extra, project } of rows) {
      if (kind === "project") this.projects.set(id, { businessSystemId: ref ?? undefined });
      if (kind === "run" && ref !== null) this.runs.set(id, { businessSystemId: ref });
      if (kind === "review" && ref !== null && extra !== null) this.reviews.set(id, { runId: ref, system_id: extra, project_id: project });
      if (kind === "turn" && ref !== null) {
        this.turns.set(id, { messageId: ref });
        if (extra === null) continue;
        let metadata = {};
        try {
          const raw = JSON.parse(extra);
          if (raw && typeof raw === "object") metadata = raw;
        } catch { /* Match the repository's empty metadata fallback. */ }
        this.metadata.set(ref, metadata);
      }
    }
  }

  review(runId: string, unitId: string) {
    const row = this.reviews.get(unitId);
    return row?.runId === runId ? row : undefined;
  }
}
