import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { API } from "../frontend/typescript-api";
import { runMrlConformance } from "./mrl-conformance";
import { prepareAcceptanceGitFixture } from "./acceptance-git-fixture";
import { exactBunTestPath } from "./acceptance-paths";
import { acceptanceProblems, acceptanceRoots, activePolicyProblems, inspectSpecifications, parseAcceptanceReport } from "./spec-consistency";
import { listFiles } from "../backend/mrl/factory/paths";
import { misplacedExternalAcceptanceMarkers } from "./external-acceptance-paths";

const root = fileURLToPath(new URL("..", import.meta.url));
const decoder = new TextDecoder();

function run(label: string, argv: string[], quiet = false): void {
  const output = quiet ? "pipe" : "inherit";
  const result = Bun.spawnSync(argv, {
    cwd: root,
    stdout: output,
    stderr: output,
    ...(process.platform === "win32" ? { windowsHide: true } : {}),
  });
  if (quiet && result.exitCode !== 0) {
    process.stdout.write(decoder.decode(result.stdout));
    process.stderr.write(decoder.decode(result.stderr));
  }
  if (result.exitCode !== 0) throw new Error(`${label} exit=${result.exitCode}`);
}

function reportProblems(problems: string[]): void {
  if (problems.length) throw new Error(problems.join("\n"));
}

function acceptanceFiles(root: string): string[] {
  return acceptanceRoots.flatMap((directory) => listFiles(join(root, directory)))
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => !/^\/\/\s*@external-acceptance-file\b/m.test(readFileSync(file, "utf8")))
    .map((file) => exactBunTestPath(root, file, acceptanceRoots))
    .sort();
}

const externalEnvironmentKeys = [
  "LEAN_EXE",
  "MAO_ACCEPTANCE_CHROME",
  "MAO_TEST_CHROME",
  "MAO_TEST_CHROME_EXECUTABLE",
  "MAO_CROSSDESK_TEST_HOST",
  "MAO_CROSSDESK_TEST_WINDOW",
  "MAO_CROSSDESK_TEST_CHECKBOX",
  "MAO_CROSSDESK_PREFLIGHT_HOST",
  "MAO_CROSSDESK_CANDIDATE_MANIFEST",
  "MAO_MCU_TEST_MODULE",
  "MAO_MCU_TEST_LIBRARY",
  "MAO_MCU_TEST_ORT",
  "MAO_TEST_MACHINE_POSTGRES_DSN",
  "MAO_TEST_MACHINE_POSTGRES_PODMAN",
  "MAO_TEST_POSTGRES_NATIVE_DSN",
  "MAO_TEST_POSTGRES_NATIVE_CONTAINER",
  "MAO_TEST_AUTHORED_MACHINE_PODMAN",
  "MAO_PODMAN_EXECUTABLE",
  "MAO_TEST_DOCKERHUB_MIRROR",
];

function workerCount(): number {
  const configured = Number.parseInt(process.env.MAO_VERIFY_WORKERS ?? "4", 10);
  return Number.isFinite(configured) ? Math.max(1, Math.min(15, configured)) : 12;
}

function estimatedTestWeight(file: string): number {
  const name = file.replaceAll("\\", "/");
  if (name.endsWith("/harness-matrix.test.ts")) return 100;
  if (name.endsWith("/backup.test.ts")) return 80;
  if (name.endsWith("/m17-witness.test.ts")) return 45;
  if (name.endsWith("/objective-authority.test.ts")) return 35;
  if (name.endsWith("/changesets.test.ts")) return 30;
  if (name.endsWith("/foreman.test.ts")) return 25;
  if (name.endsWith("/business-package.test.ts")) return 18;
  if (name.endsWith("/business-runtime.test.ts")) return 15;
  if (name.includes("/legacy-")) return 8;
  return 3;
}

function splitAcceptanceFiles(files: string[], count: number): string[][] {
  const shards = Array.from({ length: Math.min(count, files.length) }, () => [] as string[]);
  const weights = shards.map(() => 0);
  const ordered = [...files].sort((left, right) => estimatedTestWeight(right) - estimatedTestWeight(left));
  for (const file of ordered) {
    let target = 0;
    for (let index = 1; index < weights.length; index += 1) {
      if (weights[index] < weights[target]) target = index;
    }
    shards[target].push(file);
    weights[target] += estimatedTestWeight(file);
  }
  return shards.filter((shard) => shard.length > 0);
}

async function runAcceptanceShard(files: string[], report: string, json: boolean, index: number, env: NodeJS.ProcessEnv): Promise<number> {
  const args = [
    process.execPath,
    "test",
    "--preload",
    join(root, "tools/test-windows.ts"),
    // Leave room for concurrent archive and restore I/O. Explicit test timeouts still take precedence.
    "--timeout=15000",
    "--reporter=junit",
    `--reporter-outfile=${report}`,
    // The ./ prefix makes Bun run these exact files instead of treating bare paths as filename filters.
    ...files,
  ];
  const quiet = json;
  const child = Bun.spawn(args, {
    cwd: root,
    env,
    stdout: quiet ? "pipe" : "inherit",
    stderr: quiet ? "pipe" : "inherit",
    ...(process.platform === "win32" ? { windowsHide: true } : {}),
  });
  const stdout = quiet ? new Response(child.stdout).text() : Promise.resolve("");
  const stderr = quiet ? new Response(child.stderr).text() : Promise.resolve("");
  const [exitCode, [out, err]] = await Promise.all([child.exited, Promise.all([stdout, stderr])]);
  if (exitCode !== 0 && quiet) {
    process.stdout.write(out);
    process.stderr.write(err);
  }
  if (exitCode !== 0) throw new Error(`Bun 验收分片 ${index + 1} exit=${exitCode}`);
  return files.length;
}

async function acceptance(spec: Awaited<ReturnType<typeof inspectSpecifications>>, json: boolean) {
  const directory = mkdtempSync(join(tmpdir(), "mao-acceptance-"));
  try {
    const isolatedEnv = { ...process.env };
    for (const key of externalEnvironmentKeys) delete isolatedEnv[key];
    const env = prepareAcceptanceGitFixture(directory, isolatedEnv);
    // The default unit and acceptance suite is self-contained. Browser,
    // CrossDesk, database-server and other host integrations are registered
    // separately and never enter these shards.
    const files = acceptanceFiles(root);
    const shards = splitAcceptanceFiles(files, workerCount());
    const reports = shards.map((_, index) => join(directory, `bun-${index + 1}.junit.xml`));
    const shardResults = await Promise.allSettled(shards.map((shard, index) => runAcceptanceShard(shard, reports[index], json, index, env)));
    const shardFailure = shardResults.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (shardFailure) throw shardFailure.reason;
    const cases = reports.flatMap((report) => parseAcceptanceReport(root, readFileSync(report, "utf8")));
    reportProblems(acceptanceProblems(spec, cases));
    if (!json) console.error(`✔ Bun 验收全部通过（${cases.length} 项、${spec.mappedFiles.size} 个文件、${shards.length} 个并行分片）`);
    return cases.length;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function verifyMrl(spec: Awaited<ReturnType<typeof inspectSpecifications>>) {
  const mrl = runMrlConformance(root, spec.kernelCodes);
  const unwitnessedRules = spec.diagnosticRules.filter((rule) => !mrl.coveredRules[rule.file + ":" + rule.line]);
  return { mrl, unwitnessedRules };
}

function checkBackendTypes(json: boolean): void {
  run("后端 TypeScript", [process.execPath, "--bun", "run", "--cwd", "frontend", "tsc", "--noEmit", "-p", "../backend/tsconfig.json", "--pretty", "false"], json);
}

function verifyParity(spec: Awaited<ReturnType<typeof inspectSpecifications>>, caseCount: number, json: boolean): number {
  const { mrl, unwitnessedRules } = verifyMrl(spec);
  const checks = {
    mrl,
    kernelRulesWithoutExecutionEvidence: unwitnessedRules,
    policyMigrationRemaining: [],
    activeAcceptance: { files: spec.mappedFiles.size, passed: caseCount },
  };
  if (json) {
    console.log(JSON.stringify(checks, null, 2));
  } else {
    const total = Object.values(mrl.counts).reduce((sum, count) => sum + count, 0);
    const passed = Object.values(mrl.passed).reduce((sum, count) => sum + count, 0);
    console.error(`MRL ${passed}/${total} 项通过，${mrl.unverifiedCodes.length} 个诊断码缺少通过的覆盖用例，${checks.kernelRulesWithoutExecutionEvidence.length} 条内核规则尚无触发证据`);
  }
  return mrl.failures.length || mrl.unverifiedCodes.length
    || checks.kernelRulesWithoutExecutionEvidence.length || checks.policyMigrationRemaining.length ? 1 : 0;
}

async function checkPolicies(docsOnly: boolean) {
  await using api = new API();
  const spec = await inspectSpecifications(api, root);
  reportProblems([...spec.problems, ...misplacedExternalAcceptanceMarkers(root).map(file => `外部验收标记位于非验收目录 ${file}`), ...(docsOnly ? [] : await activePolicyProblems(api, root))]);
  return spec;
}

async function main(): Promise<number> {
  const [command = "verify", ...args] = Bun.argv.slice(2);
  const json = args.length === 1 && args[0] === "--json";
  if (!["docs", "acceptance", "verify", "parity"].includes(command) || (args.length > 0 && (command !== "parity" || !json))) {
    console.error("bun run tools/harness.ts <docs|acceptance|verify|parity [--json]>");
    return 2;
  }
  const spec = await checkPolicies(command === "docs");
  if (!json) console.error(`✔ 活动规范一致性（${spec.componentSpecs} 个组件、${spec.mappedFiles.size} 个验收文件、${spec.bindings.implementations.length} 个实现绑定、${spec.bindings.cases.length} 个用例绑定）`);
  if (command === "docs") return 0;
  const caseCount = await acceptance(spec, json);
  if (command === "parity") {
    checkBackendTypes(json);
    return verifyParity(spec, caseCount, json);
  }
  if (command === "verify") {
    // A bare test path is a name filter and may also match old release copies.
    run("工具与代码策略回归", [process.execPath, "test", "--preload", join(root, "tools/test-windows.ts"), "./tools/"]);
    const { mrl, unwitnessedRules } = verifyMrl(spec);
    reportProblems([
      ...mrl.failures.map(({ name, reason }) => name + " " + reason),
      ...mrl.unverifiedCodes.map((code) => "诊断码缺少通过的用例 " + code),
      ...unwitnessedRules.map(({ file, line }) => `内核诊断规则缺少触发证据 ${file}:${line}`),
    ]);
    const count = Object.values(mrl.passed).reduce((sum, value) => sum + value, 0);
    console.error(`✔ MRL 一致性（${count} 项，${spec.diagnosticRules.length} 条内核诊断规则有触发证据）`);
    checkBackendTypes(json);
    run("Web 回归", [process.execPath, "test", "--preload", join(root, "tools/test-windows.ts"), "./frontend/tests/"]);
    run("Web TypeScript", [process.execPath, "--bun", "run", "--cwd", "frontend", "check"]);
    run("Web 发布构建", [process.execPath, "--bun", "run", "--cwd", "frontend", "build"], json);
    console.error("✔ 后端与 Web TypeScript");
    console.error("活动验收、MRL、后端和 Web 校验均已完成");
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
