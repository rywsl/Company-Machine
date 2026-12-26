import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ContainerProvider, SandboxSpec } from "../runtime/podman";
import { AuthoredMachineRuntime, syncAuthoredMachineState } from "../src/authored-machine";
import { authoredProjectSourceFormat } from "../src/authored-project-source";
import type { BusinessUnit, Project } from "../src/models";
import { SqliteStore } from "../src/db";

test("authored Machine terminal executes raw argv with stdin and returns raw process output", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-machine-exec-"));
  const sourceRef = "cas://sha256:" + "a".repeat(64);
  const now = "2026-01-01T00:00:00.000Z";
  const project: Project = {
    id: "project", businessSystemId: "system", name: "Terminal", metadata: {}, secretRequests: [], createdAt: now, updatedAt: now,
    sources: [{ id: "source", projectId: "project", kind: "uploaded_file", fileRef: sourceRef, createdAt: now, metadata: { format: authoredProjectSourceFormat } }],
  };
  mkdirSync(join(sourceRoot, "tools"));
  await Bun.write(join(sourceRoot, "entry.ts"), "export default {}\n");
  const machine: BusinessUnit = {
    id: "machine", businessSystemId: "system", projectId: "project", kind: "machine", name: "Terminal", status: "ready",
    machineRef: sourceRef, metadata: { authoredMachine: { sourceRef, entrypoint: "entry.ts", access: "system" } },
    createdAt: now, updatedAt: now,
  };
  const store = new SqliteStore(":memory:", ":memory:");
  let observed: { argv: string[]; options: Record<string, unknown>; spec: SandboxSpec } | undefined;
  const provider: ContainerProvider = {
    name: "local",
    buildRunArgv: () => [],
    async health() { return { available: true, platform: "test", executable: "fixture", machine: null, rootless: true }; },
    async ensureReady() { return this.health(); },
    async resolveImage(image) { return image; },
    async prepareInjectVolume() {},
    async removeVolume() { return false; },
    async reap() { return 0; },
    async open(spec) {
      return {
        name: spec.name,
        async exec(argv, options) {
          observed = { argv, options: options as unknown as Record<string, unknown>, spec };
          await Bun.write(options.stdout, "native stdout");
          await Bun.write(options.stderr, "native stderr");
          return { exitCode: 7, timedOut: false, durationMs: 12 };
        },
        async close() {},
      };
    },
  };
  const lifecycle: string[] = [];
  const runtime = new AuthoredMachineRuntime({
    provider: () => provider,
    prepareSources: async () => ({ mounts: [{ source: sourceRoot, index: 1 }], facts: [], close() {} }),
    state: syncAuthoredMachineState(store.db),
    localLifecycle: { acquire: async () => { lifecycle.push("ready"); return { generation: 0, stop: async () => { lifecycle.push("stopped"); } }; } },
  });
  try {
    const result = await runtime.execTerminal({
      machine, project, caller: { unitId: "operator", runId: "run", unitRunId: "unit", businessSystemId: "system" },
      requestId: "terminal", argv: ["node", "cli.js"], cwd: "tools", stdin: new TextEncoder().encode("hello"),
      timeoutMs: 5000,
    });
    expect(result).toEqual({ exitCode: 7, timedOut: false, durationMs: 12, stdout: "native stdout", stderr: "native stderr" });
    expect(observed?.argv).toEqual(["node", "cli.js"]);
    expect(observed?.options.stdin).toEqual(new TextEncoder().encode("hello"));
    expect(observed?.options.workdir).toBe("/mao/machine/tools");
    expect(lifecycle).toEqual(["ready", "stopped"]);
  } finally {
    store.close();
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});
