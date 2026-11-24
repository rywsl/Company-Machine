import type { BusinessRun, UnitRun } from "./models";
import { buildInClause } from "./sql";
import type { AsyncStateDatabase } from "./state-database";
import type { NodeState, RunState } from "./legacy/runs";

type EvidenceRow = {
  unit_run_id: string; id: string; line: string; epoch: string; state: RunState;
  trigger: string; outputs: string; error: string | null; budget_cap_usd: number;
  spent_usd: number; reserved_usd: number; as_of_seq: number;
  node_id: string | null; node_state: NodeState | null; job_id: string | null;
  node_outputs: string | null; node_error: string | null; cache_hit: number | string | boolean | null;
  receipt_id: string | null; duplicate_receipt: string | null;
};

const beanId = /^sha256:[0-9a-f]{64}$/;
const artifactRef = /^(?:artifact|material|record):\/\/[A-Za-z0-9][A-Za-z0-9_.:-]*$|^(?:cas:\/\/)?sha256:[0-9a-f]{64}$/;
const triggerKinds = new Set(["business", "manual", "rebuild", "cron", "webhook", "event", "on-bean"]);

function outputs(source: string | null): Record<string, string[]> {
  const value = JSON.parse(source ?? "{}") as Record<string, string[]>;
  return Object.fromEntries(Object.entries(value).map(([port, refs]) => [port, refs.filter((id) => beanId.test(id))]));
}

function diagnostic(source: string | null): { code: string } | null {
  const value = JSON.parse(source ?? "null") as { code?: unknown } | null;
  return typeof value?.code === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(value.code) ? { code: value.code } : null;
}

function registryRun(row: EvidenceRow, businessRunId: string) {
  const trigger = JSON.parse(row.trigger) as { on?: unknown };
  const cap = Number(row.budget_cap_usd);
  const spent = Number(row.spent_usd);
  const reserved = Number(row.reserved_usd);
  return {
    unit_run_id: row.unit_run_id, id: row.id, line: row.line, epoch: row.epoch, state: row.state,
    trigger: {
      on: typeof trigger.on === "string" && triggerKinds.has(trigger.on) ? trigger.on : "business",
      business_run_id: businessRunId, unit_run_id: row.unit_run_id,
    },
    nodes: [] as Array<{
      node_id: string; job_id: string | null; state: NodeState; outputs: Record<string, string[]>;
      error: { code: string } | null; cache_hit: boolean;
    }>,
    outputs: outputs(row.outputs), error: diagnostic(row.error),
    budget: { cap_usd: cap, spent_usd: spent, reserved_usd: reserved, remaining_usd: cap - spent - reserved },
    receipts: new Set<string>(), as_of_seq: Number(row.as_of_seq),
  };
}

export async function readBusinessRunEvidence(db: AsyncStateDatabase, run: BusinessRun, authorizedUnits: readonly UnitRun[]) {
  const scoped = buildInClause(authorizedUnits.map(({ id }) => id));
  const rows = !scoped.params.length ? [] : await db.query<EvidenceRow>(`
    WITH bound AS (
      SELECT binding.unit_run_id, execution.id, execution.line, execution.epoch, execution.state,
        execution.trigger, execution.outputs, execution.error, execution.budget_cap_usd,
        execution.spent_usd, execution.reserved_usd
      FROM async_business_registry_runs AS binding
      JOIN unit_runs AS unit ON unit.id=binding.unit_run_id AND unit.run_id=binding.business_run_id
      JOIN runs AS execution ON execution.id=binding.legacy_run_id
      WHERE binding.business_run_id=? AND binding.unit_run_id IN (${scoped.sql})
    ), evidence AS (
      SELECT bound.id AS run_id, node.node_id, node.ord, node.state AS node_state, node.job_id,
        node.outputs AS node_outputs, node.error AS node_error, node.cache_hit, NULL AS receipt_id, NULL AS duplicate_receipt
      FROM bound JOIN run_nodes AS node ON node.run_id=bound.id
      UNION ALL
      SELECT bound.id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, receipt.id, NULL
      FROM bound JOIN receipts AS receipt ON receipt.run_id=bound.id
      UNION ALL
      SELECT bound.id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, event.data
      FROM bound JOIN run_node_jobs AS link ON link.run_id=bound.id
      JOIN job_events AS event ON event.job_id=link.job_id AND event.kind='sink.duplicate'
    )
    SELECT bound.*, evidence.node_id, evidence.node_state, evidence.job_id, evidence.node_outputs,
      evidence.node_error, evidence.cache_hit, evidence.receipt_id, evidence.duplicate_receipt,
      (SELECT COALESCE(MAX(seq),0) FROM events WHERE run_id=bound.id) AS as_of_seq
    FROM bound LEFT JOIN evidence ON evidence.run_id=bound.id
    ORDER BY bound.unit_run_id, evidence.ord, evidence.receipt_id
  `).all(run.id, ...scoped.params);
  const registryRuns = new Map<string, ReturnType<typeof registryRun>>();
  for (const row of rows) {
    let evidence = registryRuns.get(row.id);
    if (!evidence) {
      evidence = registryRun(row, run.id);
      registryRuns.set(row.id, evidence);
    }
    if (row.node_id !== null && row.node_state !== null) evidence.nodes.push({
      node_id: row.node_id, state: row.node_state, job_id: row.job_id, outputs: outputs(row.node_outputs),
      error: diagnostic(row.node_error), cache_hit: row.cache_hit === true || row.cache_hit === 1 || row.cache_hit === "1",
    });
    if (row.receipt_id !== null) evidence.receipts.add(row.receipt_id);
    if (row.duplicate_receipt !== null) {
      const event = JSON.parse(row.duplicate_receipt) as { receipt?: unknown };
      if (typeof event.receipt === "string" && /^(?:rc-|[a-f0-9]{8}-)[A-Za-z0-9-]{1,128}$/.test(event.receipt)) evidence.receipts.add(event.receipt);
    }
  }
  return {
    id: run.id, status: run.status, trigger: triggerKinds.has(run.trigger) || run.trigger === "foreman" ? run.trigger : null,
    units: authorizedUnits.map(({ id, unitId, status, outputs }) => ({ id, unit_id: unitId, status,
      outputs: outputs.filter((ref) => artifactRef.test(ref)),
    })),
    registry_runs: [...registryRuns.values()].map((registry) => ({ ...registry, receipts: [...registry.receipts].sort() })),
  };
}
