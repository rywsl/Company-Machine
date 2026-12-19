// The same definitions initialize a new control plane and its frozen import snapshot.
export const providerRunPlansSchema = `CREATE TABLE IF NOT EXISTS async_business_run_plans (
  run_id TEXT PRIMARY KEY, edges TEXT NOT NULL, dispatch_allowed INTEGER NOT NULL
);`;

export const providerProfilesSchema = `CREATE TABLE IF NOT EXISTS async_harness_profiles (
  id TEXT PRIMARY KEY, runtime TEXT NOT NULL, role TEXT NOT NULL, interface_type TEXT NOT NULL DEFAULT 'openai', base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL, mode TEXT NOT NULL, execution_mode TEXT, image TEXT, image_origin VARCHAR(16), network TEXT, harness_access VARCHAR(32) NOT NULL DEFAULT 'standard',
  secret_ref TEXT, settings TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
);`;
