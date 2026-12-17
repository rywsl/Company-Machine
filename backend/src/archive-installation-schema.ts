export const archiveInstallationSchema = `CREATE TABLE IF NOT EXISTS archive_resource_installations (
  business_system_id VARCHAR(192) PRIMARY KEY, installation_id VARCHAR(192) NOT NULL,
  source_system_id VARCHAR(192) NOT NULL, resources TEXT NOT NULL, results TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS archive_import_receipts (
  installation_id VARCHAR(192) PRIMARY KEY, manifest_digest VARCHAR(71) NOT NULL, result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS archive_bundle_installations (
  installation_id VARCHAR(192) PRIMARY KEY, member_ids TEXT NOT NULL,
  state VARCHAR(32) NOT NULL, updated_at VARCHAR(64) NOT NULL
);
CREATE TABLE IF NOT EXISTS archive_bundle_stops (
  run_id VARCHAR(192) PRIMARY KEY, installation_id VARCHAR(192) NOT NULL
);
CREATE TABLE IF NOT EXISTS archive_postgres_allocations (
  installation_id VARCHAR(192) NOT NULL, database_name VARCHAR(64) NOT NULL, role_name VARCHAR(64) NOT NULL,
  create_database INTEGER NOT NULL, create_role INTEGER NOT NULL, target_digest VARCHAR(71) NOT NULL,
  PRIMARY KEY (installation_id,database_name)
);`;
