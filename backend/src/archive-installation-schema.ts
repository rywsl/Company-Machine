export const archiveInstallationSchema = `CREATE TABLE IF NOT EXISTS archive_resource_installations (
  business_system_id VARCHAR(192) PRIMARY KEY, installation_id VARCHAR(192) NOT NULL,
  source_system_id VARCHAR(192) NOT NULL, resources TEXT NOT NULL, results TEXT NOT NULL
);`;
