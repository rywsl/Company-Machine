import { expect, test } from "bun:test";
import {
  checkExecutionJob, executionArgv, executionChecks, executionEvidence, type ExecutionJob,
} from "../evals/runners/execution";
import { machineBaseImage } from "../backend/runtime/machine-service-ports";

const job: ExecutionJob = {
  skill: { key: "demo", summary: "demo", applicability: "test", files: [{ path: "main.ts", content: "fixture" }] },
  start: { versionId: "saved", requestId: "start" }, savedVersionId: "saved", repair: false,
};

test("isolated replay validates the model's launch identities before remapping", () => {
  expect(checkExecutionJob(job)).toBeUndefined();
  expect(checkExecutionJob({ ...job, start: {} })).toBe("invalid_launch");
  expect(checkExecutionJob({ ...job, savedVersionId: "other" })).toBe("wrong_version");
  const start = { ...job.start, resumeFrom: "old" };
  expect(checkExecutionJob({ ...job, start })).toBe("wrong_checkpoint");
  expect(checkExecutionJob({ ...job, start, repair: true, priorScriptId: "other" })).toBe("wrong_checkpoint");
  expect(checkExecutionJob({ ...job, start, repair: true, priorScriptId: "old" })).toBeUndefined();
  expect(checkExecutionJob({ ...job, start: { ...start, resumeFrom: false }, repair: true })).toBeUndefined();
});

test("isolated replay passes only the read-only runner mount with no network or inherited environment", () => {
  const args = executionArgv("/tmp/runner", "evaluation", machineBaseImage);
  for (const [flag, value] of Object.entries({
    "--network": "none", "--user": "1000:1000", "--cap-drop": "ALL", "--pull": "never",
    "--security-opt": "no-new-privileges", "--mount": "type=bind,source=/tmp/runner,target=/work,readonly",
  })) expect(args[args.indexOf(flag) + 1]).toBe(value);
  expect(args).toContain("--read-only");
  expect(args.slice(args.indexOf("--entrypoint"))).toEqual([
    "--entrypoint", "/usr/bin/env", machineBaseImage, "-i", "HOME=/tmp", "PATH=/usr/local/bin:/usr/bin:/bin",
    "bun", "--no-env-file", "/work/guest.js",
  ]);
  expect(() => executionArgv("/tmp,x", "evaluation", machineBaseImage)).toThrow();
  expect(() => executionArgv("/tmp", "evaluation", "--privileged")).toThrow();
});

test("execution evidence must cover each scenario exactly once and report all failures", () => {
  const all = executionChecks.map(name => ({ name, passed: true }));
  expect(executionEvidence(JSON.stringify(all)).passed).toBe(true);
  for (const invalid of ["{", "{}", JSON.stringify(all.slice(1)), JSON.stringify([...all, ...all]),
    JSON.stringify([all[1], ...all.slice(1)]), JSON.stringify([{ name: "other", passed: true }, ...all.slice(1)]),
    JSON.stringify([{ ...all[0], passed: "true" }, ...all.slice(1)])]) {
    const result = executionEvidence(invalid);
    expect(result.passed).toBe(false);
    expect(result.unavailable).toBe(true);
  }
  const failed = executionEvidence(JSON.stringify(all.map(row => ({ ...row, passed: row.name !== "missing" }))));
  expect(failed.passed).toBe(false);
  expect(failed.unavailable).toBeUndefined();
  expect(failed.checks.filter(row => !row.passed).map(row => row.name)).toEqual(["missing"]);
});
