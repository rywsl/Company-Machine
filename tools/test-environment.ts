/**
 * Remove host and service configuration from the default test environment.
 * Tests that need a browser, CrossDesk, Lean, a container or a remote data
 * service belong to the external acceptance entry point.
 */
const externalPrefixes = ["MAO_TEST_", "MAO_CROSSDESK_", "MAO_MCU_TEST_", "GIT_"];
const externalKeys = new Set([
  "LEAN_EXE",
  "MAO_ACCEPTANCE_CHROME",
  "MAO_PODMAN_EXECUTABLE",
  "MAO_DOCKERHUB_MIRRORS",
  "MAO_CONTAINER_RUNTIME",
  "MAO_KIRI_MODE",
  "MAO_KIRI_SOCKET",
  "MAO_STORAGE_MODE",
  "MAO_STATE_PROVIDER",
  "MAO_ASYNC_SQL",
  "MAO_BLOB_PROVIDER",
  "MAO_SECRET_PROVIDER",
  "MAO_POSTGRES_DSN",
  "MAO_MYSQL_DSN",
  "MAO_POSTGRES_COMMAND_PREFIX",
  "MAO_MYSQL_COMMAND_PREFIX",
  "MAO_POSTGRES_CONTAINER",
  "MAO_MYSQL_CONTAINER",
  "MAO_POSTGRES_IMAGE_DIGEST",
  "MAO_MYSQL_IMAGE_DIGEST",
  "MAO_S3_ENDPOINT",
  "MAO_S3_ACCESS_KEY",
  "MAO_S3_SECRET_KEY",
  "MAO_S3_BUCKET",
  "MAO_OPENBAO_ADDR",
  "MAO_MIGRATION_FIXTURE",
  "MAO_MIGRATION_SPLIT",
  "MAO_MIGRATION_SOURCE_OPENBAO_ADDR",
  "MAO_MIGRATION_SOURCE_OPENBAO_TOKEN",
  "MAO_MIGRATION_SOURCE_S3_ACCESS_KEY",
  "MAO_MIGRATION_SOURCE_S3_BUCKET",
  "MAO_MIGRATION_SOURCE_S3_ENDPOINT",
  "MAO_MIGRATION_SOURCE_S3_SECRET_KEY",
  "MAO_MACHINE_POSTGRES_ADMIN_DSN",
  "MAO_MACHINE_POSTGRES_KEY",
  "MAO_MACHINE_POSTGRES_ARCHIVE_KEY",
  "MAO_EXTERNAL_APP_GENERATION",
  "MAO_DESKTOP_MACHINE_ID",
  "MAO_CHROME_EXECUTABLE",
  "MAO_CHROME_CDP_URL",
  "MAO_BROWSER_DRIVER",
  "MAO_CLOAKBROWSER_ROOT",
  "MAO_EGRESS_NETWORK",
  "MAO_HARNESS_EGRESS_HOSTS",
  "MAO_EXECUTION_FIXTURE",
  "MAO_EXECUTION_TEST_DSN",
  "MAO_EXECUTION_TEST_CERT",
  "MAO_EXECUTION_TEST_KEY",
]);

export function withoutExternalTestEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...source };
  for (const key of Object.keys(result)) {
    if (externalKeys.has(key) || externalPrefixes.some(prefix => key.startsWith(prefix))) delete result[key];
  }
  return result;
}
