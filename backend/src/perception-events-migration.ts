import type { AsyncStateDatabase, StateDatabase } from "./state-database";

/** Dedicated additive schema for durable perception subscriptions and events. */
export const perceptionEventsSchema = `
CREATE TABLE IF NOT EXISTS perception_event_subscriptions (
  subscription_id VARCHAR(128) PRIMARY KEY,
  scope_json TEXT NOT NULL,
  source_generation VARCHAR(256) NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  acknowledged_through INTEGER NOT NULL DEFAULT 0,
  next_sequence INTEGER NOT NULL DEFAULT 1,
  gap_from INTEGER,
  gap_to INTEGER
);
CREATE INDEX IF NOT EXISTS perception_event_subscriptions_scope_idx
  ON perception_event_subscriptions(source_generation, status);
CREATE TABLE IF NOT EXISTS perception_events (
  subscription_id VARCHAR(128) NOT NULL,
  sequence INTEGER NOT NULL,
  event_id VARCHAR(128) NOT NULL,
  priority TEXT NOT NULL,
  type TEXT NOT NULL,
  source_generation VARCHAR(256) NOT NULL,
  frame_id INTEGER,
  action_id TEXT,
  observed_at INTEGER NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  requires_ack INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY(subscription_id, sequence),
  UNIQUE(event_id),
  FOREIGN KEY(subscription_id) REFERENCES perception_event_subscriptions(subscription_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS perception_events_delivery_idx
  ON perception_events(subscription_id, sequence);
`;

export function migratePerceptionEvents(db: StateDatabase): void {
  db.exec(perceptionEventsSchema);
}

export async function migratePerceptionEventsAsync(db: AsyncStateDatabase): Promise<void> {
  await db.exec(perceptionEventsSchema);
}
