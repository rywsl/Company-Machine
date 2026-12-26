// @external-acceptance-file
import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectM17LiveResources } from "../../tools/m17-live-resources";
import { resolveGitExecutable } from "../runtime/git";

test("formal resource inventory pins Git and checks only the product and auth references consumed by one C10 selection", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-m17-inventory-test-"));
  const registry = join(root, "registry");
  try {
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    const sourceRuntime = await Bun.file(join(registry, "runtimes/fake-agent.yaml")).text();
    writeFileSync(join(registry, "runtimes/another.yaml"), sourceRuntime.replace("name: fake-agent", "name: another"));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync([resolveGitExecutable(), "-C", registry, "-c", "core.autocrlf=false", "-c", "user.name=Inventory Fixture",
        "-c", "user.email=witness@example.invalid", "-c", "core.hooksPath=.git/hooks", "-c", "commit.gpgsign=false", ...args], { stdout: "pipe", stderr: "ignore" });
      if (result.exitCode !== 0) throw new Error("fixture Git command failed");
      return result.stdout.toString().trim();
    };
    git("init", "--quiet", "--initial-branch=main", "--template=");
    git("add", ".");
    git("commit", "--quiet", "-m", "Pin local inventory declarations");
    const epoch = git("rev-parse", "HEAD");
    rmSync(join(registry, "machines/toolbox/machine.yaml"));
    const save = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value));
    const runtime = "OperatorRuntime:fake-agent@1";
    const machine = "Machine:toolbox@1";
    const manifest = { schema_version: "mao-deployment-1", profile: "resident", root_id: "one",
      registry: { source: "registry", commit: epoch }, config: {}, runtimes: [runtime], machines: [machine], qualification_receipts: ["qualification.json"] };
    const cell = { deployment_manifest: "deployment.json", runtime_ref: runtime, domain_id: "text", objective_asset: "objective.json", grant_file: "grant.json",
      contract_ref: "asset:sha256:" + "a".repeat(64), source_schedule: "schedule.json" };
    const config = { schema_version: "mao-m17-witness-config-1", project_root: root, c10: cell, cells: [],
      authentication: { [runtime]: { source: "native_config", path: "auth.json" } },
      authorization: { grant_file: "grant.json", deployment_budget_file: null },
      products: { [machine]: "product.json", "Machine:unrelated@1": "missing.json" } };
    const configPath = join(root, "config.json");
    save("grant.json", { lines: ["Line:note-trigger@1"] });
    save("deployment.json", manifest);
    save("qualification.json", { kind: "synthetic-qualification-reference" });
    save("auth.json", { token: "fixture-private-value" });
    save("product.json", { name: "local-fixture-product" });
    save("config.json", config);
    const resolved = await inspectM17LiveResources(configPath, "c10");
    expect(resolved).toMatchObject({ status: "resources_resolved", scope: "witness_resource_inventory", authorization_checked: false,
      qualification_checked: false, provider_requests: 0, cells: [{ cell: 1, epoch, runtime, machines: [machine] }], issues: [] });
    expect(resolved.cells[0].qualification_reference_digests).toHaveLength(1);
    expect(Object.keys(resolved.products)).toEqual([machine]);
    expect(JSON.stringify(resolved)).not.toContain("fixture-private-value");
    save("deployment.json", { ...manifest, qualification_receipts: [] });
    expect(await inspectM17LiveResources(configPath, "c10")).toMatchObject({ status: "blocked",
      issues: [{ kind: "resource", code: "qualification-references-missing" }] });
    save("deployment.json", { ...manifest, machines: [] });
    expect(await inspectM17LiveResources(configPath, "c10")).toMatchObject({ status: "blocked",
      issues: [{ kind: "resource", code: "selected-machine-absent-from-manifest", subject: machine }] });
    save("deployment.json", { ...manifest, registry: { ...manifest.registry, commit: "0".repeat(40) } });
    expect(await inspectM17LiveResources(configPath, "c10")).toMatchObject({ status: "blocked", issues: [{ kind: "resource", code: "registry-commit-missing" }] });
    writeFileSync(join(root, "deployment.json"), JSON.stringify(manifest).replace('"profile":"resident"', '"profile":"local-test","pro\\u0066ile":"resident"'));
    expect(await inspectM17LiveResources(configPath, "c10")).toMatchObject({ status: "failed", issues: [{ code: "manifest-duplicate-json-key" }] });

    const secondRuntime = "OperatorRuntime:another@1";
    const cells = [0, 1, 2, 3].map((index) => {
      const runtime = index % 2 === 0 ? cell.runtime_ref : secondRuntime;
      const deployment = `deployment-${index}.json`;
      save(deployment, { ...manifest, root_id: `root-${index}`, runtimes: [runtime] });
      return { ...cell, deployment_manifest: deployment, runtime_ref: runtime, domain_id: index < 2 ? "text" : "audio",
        entry_mode: index === 0 || index === 3 ? "help_only" : "skill" };
    });
    save("config.json", { ...config, cells, authentication: { ...config.authentication, [secondRuntime]: { source: "secret_ref", secret_name: "private-reference" } } });
    const matrix = await inspectM17LiveResources(configPath, "matrix");
    expect(matrix).toMatchObject({ status: "blocked", qualification_checked: false, provider_requests: 0 });
    expect(matrix.cells).toHaveLength(4);
    expect(matrix.issues).toEqual(["Machine:grok-dance@1", "Machine:minimax-dance@1", "Machine:minimax-h3@1", "Machine:openmontage@1"].map((subject) => ({
      kind: "resource", code: "product-reference-missing", subject,
    })));
    expect(JSON.stringify(matrix)).not.toContain("private-reference");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }); }
});
