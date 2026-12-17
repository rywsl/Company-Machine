import type { StateDatabase } from "./state-database";
import { hasTable, tableColumns } from "./legacy/schema";

// Legacy run tables can predate the business store or be created by the
// first local RunStore later. Never migrate a separate read-only legacy DB.
export function ensureRegistryRunIndexes(db: StateDatabase) {
  if ((db.dialect ?? "sqlite") !== "sqlite") return;
  if (hasTable(db, "runs")) {
    const columns = tableColumns(db, "runs");
    if (["line", "created_at", "id", "state"].every(name => columns.has(name))) {
      db.exec("CREATE INDEX IF NOT EXISTS runs_line_history ON runs(line,created_at,id,state)");
    }
  }
  if (hasTable(db, "run_nodes")) {
    const columns = tableColumns(db, "run_nodes");
    if (["job_id", "run_id", "node_id", "state"].every(name => columns.has(name))) {
      db.exec("CREATE INDEX IF NOT EXISTS run_nodes_submitted ON run_nodes(job_id,run_id,node_id) WHERE state='SUBMITTED'");
    }
  }
}

// The history reader uses exactly this expression for both replies and follow-ups.
export const sqliteTalkInbox = "CASE WHEN json_valid(metadata) THEN coalesce(json_extract(metadata,'$.inbox_id'),json_extract(metadata,'$.turn_id')) END";

// Execute only after the additive column migrations in both repositories.
export const sqliteBusinessIndexes = [
  "CREATE INDEX IF NOT EXISTS foreman_outbox_history ON foreman_outbox(created_at,id)",
  "CREATE INDEX IF NOT EXISTS foreman_outbox_message ON foreman_outbox(message_id)",
  `CREATE INDEX IF NOT EXISTS business_talk_history_inbox ON business_talk_messages(${sqliteTalkInbox},created_at,id)`,
  "CREATE INDEX IF NOT EXISTS business_runs_system_status ON business_runs(business_system_id,status)",
  "DROP INDEX IF EXISTS unit_runs_pending_dispatch",
  "DROP INDEX IF EXISTS unit_runs_waiting_resources",
  "DROP INDEX IF EXISTS unit_runs_unfinished",
  "CREATE INDEX IF NOT EXISTS operator_fault_attempt ON operator_fault_verifications(fault_unit_run_id,fault_attempt,run_id)",
  "CREATE INDEX IF NOT EXISTS human_action_cards_correlation ON human_action_cards(correlation_id,updated_at,status)",
  "CREATE INDEX IF NOT EXISTS human_action_cards_source ON human_action_cards(source_ref,status)",
  "CREATE INDEX IF NOT EXISTS operator_foreman_signals_inbox ON operator_foreman_signals(foreman_inbox_id,status)",
] as const;

const replyInbox = `CASE WHEN json_valid(metadata) THEN
  CASE WHEN json_type(metadata,'$.inbox_id')='text' THEN json_extract(metadata,'$.inbox_id') END END`;

export const sqliteForemanHistoryIndexes = [
  "CREATE INDEX IF NOT EXISTS foreman_outbox_queue ON foreman_outbox(status,queue_seq,id)",
  `CREATE INDEX IF NOT EXISTS business_talk_reply_inbox ON business_talk_messages(
    ${replyInbox},created_at DESC,id DESC) WHERE role='foreman'`,
] as const;

export const latestForemanReply = `
  SELECT body FROM business_talk_messages
  WHERE role='foreman' AND ${replyInbox}=?
  ORDER BY created_at DESC,id DESC LIMIT 1
`;
