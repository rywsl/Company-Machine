// @external-acceptance-file
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { preflightM17Witness, runM17ProtocolWitness, verifyM17ProtocolWitness } from "../../tools/m17-witness";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const runtime = "OperatorRuntime:script@1";

function disposableProject(root: string) {
  const projectRoot = join(root, "platform");
  for (const path of ["backend/mrl", "backend/runtime", "backend/src", "shared", "skills", "prompts", "spec", "deploy/harness", "deploy/mao-foreman.Containerfile"]) {
    cpSync(resolve(path), join(projectRoot, path), { recursive: true });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && !entry[0].toUpperCase().startsWith("GIT_")));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "core.autocrlf=false", "-c", "core.hooksPath=.git/hooks",
      "-c", "user.name=Witness Fixture", "-c", "user.email=witness@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: projectRoot, env, stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error("fixture git " + args[0] + " failed: " + new TextDecoder().decode(result.stderr));
    return new TextDecoder().decode(result.stdout).trim();
  };
  git("init", "--quiet", "--initial-branch=main", "--template=");
  git("add", "backend", "shared", "skills", "prompts", "spec", "deploy");
  git("commit", "--quiet", "-m", "Freeze witness source fixture");
  return { projectRoot, commit: git("rev-parse", "HEAD") };
}

async function fixture(root: string) {
  const registry = join(root, "registry");
  cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
  mkdirSync(join(registry, "agents"));
  writeFileSync(join(registry, "agents", "witness-worker.yaml"), Bun.YAML.stringify({
    apiVersion: "mao/v1", kind: "Agent", metadata: { name: "witness-worker", version: 1 },
    spec: { runtime: "script@1", charter: "Review the text scope", policy: "tool-default@1", lines: ["note-pipeline@1"], budget: {} },
  }));
  const contract = { key: "witness/text", kind: "contract", summary: "Check text", scope: { subject: "factory" },
    data: { cases: [{ name: "upper", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true,
      assert: "out.outputs.note[0].facts.has_lower == false" }] } };
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  let contractId: string;
  try {
    contractId = (await (await ObjectiveContractAuthority.open(db)).register(contract, "human:fixture")).id;
  } finally { await db.close(); }
  const paths = { config: join(root, "config.json"), grant: join(root, "grant.json"), auth: join(root, "native.json") };
  const grant = { agents: ["witness-worker"], lines: ["Line:note-pipeline@1"], total_usd: 2, daily_usd: 1, every_s: 300, max_cycle_s: 3600,
    expires_at: "2099-01-01T00:00:00.000Z" };
  const cell = {
    deployment_manifest: "deployment.json", runtime_ref: runtime, domain_id: "text", objective_asset: "objective.json",
    grant_file: "grant.json", contract_ref: contractId, source_schedule: "schedule.json",
  };
  const config = { schema_version: "mao-m17-witness-config-1", project_root: resolve("."), c10: cell, cells: [],
    authentication: { [runtime]: { source: "native_config", path: "native.json" } },
    authorization: { grant_file: "grant.json", deployment_budget_file: null },
    products: { "Machine:unrelated-video@1": "absent-product.json" } };
  const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data));
  save(paths.config, config);
  save(paths.grant, grant);
  save(paths.auth, { model: "fixture", token: "fixture-unexported-value" });
  save(join(root, "contract.json"), contract);
  save(join(root, "deployment.json"), { schema_version: "mao-m17-protocol-deployment-1", registry_root: "registry",
    contract_file: "contract.json", runtime_ref: runtime, domain_id: "text" });
  save(join(root, "objective.json"), { key: "witness/objective", kind: "objective", summary: "Review text scope",
    scope: { subject: "factory" }, requires: [contractId], data: { contract: contractId, intent: "Review the text outputs", observation_scope: "Text lines" } });
  save(join(root, "schedule.json"), { schema_version: "mao-m17-protocol-source-1", business_system_name: "Current protocol input" });
  return { paths, config, grant, save };
}

test("M17 preflight distinguishes strict config, selected resources and unsupported live execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-witness-config-"));
  try {
    const { paths, config, grant, save } = await fixture(root);
    const ready = preflightM17Witness(paths.config, "protocol");
    expect(ready.status).toBe("ready");
    expect(JSON.stringify(ready)).not.toContain("fixture-unexported-value");
    expect(preflightM17Witness(paths.config, "c10")).toMatchObject({ status: "failed", reason_kind: "implementation" });
    expect(preflightM17Witness(paths.config, "matrix")).toMatchObject({ status: "failed", reason_kind: "configuration", field: "cells" });
    save(paths.grant, { ...grant, expires_at: "2020-01-01T00:00:00.000Z" });
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "blocked", reason_kind: "authorization" });
    save(paths.grant, grant);
    rmSync(paths.auth);
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "blocked", reason_kind: "resource", field: "authentication.path" });
    save(paths.auth, { model: "fixture" });
    save(paths.config, { ...config, authorization: { ...config.authorization, grant_file: "other-grant.json" } });
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "failed", diagnostic: "grant-reference-conflict" });
    save(paths.config, { ...config, authentication: { [runtime]: { source: "native_config", path: "native.json", secret_name: "both" } } });
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "failed", diagnostic: "invalid-authentication-reference" });
    const duplicate = JSON.stringify(config).replace('"domain_id":"text"', '"domain_id":"other","domain_\\u0069d":"text"');
    writeFileSync(paths.config, duplicate);
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "failed", diagnostic: "duplicate-json-key" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("M17 protocol witness starts the current Async entry and verifies a fresh governed observation and event", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-witness-run-"));
  try {
    const { paths, config, save } = await fixture(root);
    const { projectRoot, commit } = disposableProject(root);
    save(paths.config, { ...config, project_root: projectRoot });
    const output = join(root, "result");
    const result = await runM17ProtocolWitness(paths.config, output);
    expect(result).toMatchObject({ scope: "witness_protocol", status: "passed" });
    if (result.status !== "passed") throw new Error(JSON.stringify(result));
    expect(result.source).toMatchObject({ commit, dirty: false });
    for (const file of ["shared/locales.ts", "shared/api-messages.ts"]) {
      expect(readFileSync(join(output, "source", file), "utf8")).toBe(readFileSync(join(projectRoot, file), "utf8"));
    }
    const expected = { runId: result.run_id, startedAt: result.started_at,
      sourceDigest: result.source.digest, configDigest: result.pins.config, root: output,
      legacyBefore: result.observation.legacy_before, businessBefore: result.observation.business_before };
    expect(result.observation.business_seq).toBeGreaterThan(result.observation.business_before);
    expect(verifyM17ProtocolWitness(result, expected)).toBe(true);
    expect(verifyM17ProtocolWitness(result, { ...expected, runId: "previous-run" })).toBe(false);
    expect(verifyM17ProtocolWitness({ ...result, observation: { ...result.observation, business_before: result.observation.business_seq } }, expected)).toBe(false);
    expect(verifyM17ProtocolWitness({ status: "passed" }, expected)).toBe(false);
    const snapshot = join(output, result.snapshot.name);
    const original = readFileSync(snapshot);
    writeFileSync(snapshot, original.subarray(0, original.length - 1));
    expect(verifyM17ProtocolWitness(result, expected)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("M17 terminal preflight binds an offline Foreman image and the selected raw input", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-witness-terminal-"));
  try {
    const { paths, config, save } = await fixture(root);
    const deployment = join(root, "deployment.json");
    const schedule = join(root, "schedule.json");
    const image = "localhost/witness@sha256:" + "a".repeat(64);
    const manifest = { schema_version: "mao-m17-terminal-deployment-1", registry_root: "registry", contract_file: "contract.json",
      runtime_ref: config.c10.runtime_ref, domain_id: "text", foreman: { runtime: "claude-code", model: "fixture", image } };
    const source = { schema_version: "mao-m17-terminal-source-1", business_system_name: "Terminal fixture",
      input: { line: "Line:note-pipeline@1", port: "note", type: "note.text@1", name: "note.txt", file: "source.txt" } };
    save(deployment, manifest);
    save(schedule, source);
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "blocked", field: "source_schedule.input.file" });
    writeFileSync(join(root, "source.txt"), "A fresh source note\n");
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "ready", input: { terminal: { foreman: manifest.foreman, line: source.input.line } } });
    expect(preflightM17Witness(paths.config, "c10")).toMatchObject({ status: "failed", reason_kind: "implementation" });
    save(schedule, { ...source, input: { ...source.input, line: "Line:outside@1" } });
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "failed", diagnostic: "input-outside-terminal-scope" });
    save(schedule, source);
    save(deployment, { ...manifest, foreman: { ...manifest.foreman, image: "localhost/witness:latest" } });
    expect(preflightM17Witness(paths.config, "protocol")).toMatchObject({ status: "failed", diagnostic: "invalid-offline-foreman" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
