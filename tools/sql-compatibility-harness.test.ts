import { expect, test } from "bun:test";
import { runCompatibility } from "./sql-compatibility-harness";

test("SQL compatibility harness runs the SQLite business path and reports security checks", { timeout: 10_000 }, async () => {
  const report = await runCompatibility("sqlite", { MAO_COMMIT: "test" });
  expect(report.provider.available).toBe(true);
  expect(report.failures).toEqual([]);
  expect(report.tests.skipped).toBe(0);
  expect(report.security.parameter_binding).toBe("passed");
  expect(report.business_paths.passed).toBeGreaterThan(0);
  expect(report.migration_version).toBe(1);
  expect(report.database_version).not.toBe("connected");
  expect(report.async_startup).toEqual({ initial_tables: 0, status: "ready" });
});

test("SQL compatibility harness fails closed when PostgreSQL is unavailable", async () => {
  const report = await runCompatibility("postgres", {});
  expect(report.provider.available).toBe(false);
  expect(report.failures[0]?.code).toBe("PROVIDER_UNAVAILABLE");
  expect(report.tests.skipped).toBe(0);
});
