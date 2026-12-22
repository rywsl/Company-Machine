import type { AsyncStateDatabase, StateDatabase } from "./state-database";

/** Dedicated additive schema for durable perception subscriptions and events. */
const perceptionEventMigrationStatements = [
`CREATE TABLE IF NOT EXISTS perception_event_subscriptions (
  subscription_id VARCHAR(128) PRIMARY KEY,
  scope_json TEXT NOT NULL,
  source_generation VARCHAR(256) NOT NULL,
  created_at BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  acknowledged_through BIGINT NOT NULL DEFAULT 0,
  next_sequence BIGINT NOT NULL DEFAULT 1,
  gap_from BIGINT,
  gap_to BIGINT
);`,
`CREATE TABLE IF NOT EXISTS perception_events (
  subscription_id VARCHAR(128) NOT NULL,
  sequence BIGINT NOT NULL,
  event_id VARCHAR(128) NOT NULL,
  priority VARCHAR(2) NOT NULL,
  type VARCHAR(255) NOT NULL,
  source_generation VARCHAR(256) NOT NULL,
  frame_id BIGINT,
  action_id VARCHAR(128),
  observed_at BIGINT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  requires_ack INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY(subscription_id, sequence),
  UNIQUE(event_id),
  FOREIGN KEY(subscription_id) REFERENCES perception_event_subscriptions(subscription_id) ON DELETE CASCADE
);`,
];

export const perceptionEventsSchema = perceptionEventMigrationStatements.join("\n");

export function migratePerceptionEvents(db: StateDatabase): void {
  for (const statement of perceptionEventMigrationStatements) db.exec(statement);
}

export async function migratePerceptionEventsAsync(db: AsyncStateDatabase): Promise<void> {
  for (const statement of perceptionEventMigrationStatements) await db.exec(statement);
}
