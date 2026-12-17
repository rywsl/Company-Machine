// Execute only after the additive column migrations in both repositories.
export const sqliteBusinessIndexes = [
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
