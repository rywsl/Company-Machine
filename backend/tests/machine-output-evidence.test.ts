import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";

test("Machine outputs preserve generic evidence alongside business record fields", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Evidence" });
    const project = store.createIntake({ name: "Evidence project", business_system_id: system.id, skip_default_units: true });
    const machine = store.createBusinessUnit({
      id: "evidence-machine", businessSystemId: system.id, projectId: project.id,
      kind: "machine", name: "Evidence Machine", status: "ready", metadata: {},
    });
    store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: machine.id }], edges: [] } });
    const run = store.createBusinessRun(system.id)!;
    const unitRun = store.listUnitRuns(run.id)[0];
    const claimed = store.claimUnitRun(run.id, machine.id, "machine:evidence");
    expect(claimed?.status).toBe("running");

    const refs = store.recordMachineOutputs({
      machineId: machine.id, runId: run.id, unitRunId: unitRun.id, attempt: 1, callId: "evidence-call",
      products: [{
        record_type: "material", kind: "research.evidence", ref: "material://research/evidence",
        summary: "页面证据", files: [],
        evidence: {
          source_urls: ["https://example.com/story"],
          captured_at: "2026-12-08T10:00:00.000Z",
          access_status: "public-page",
          confidence: 0.93,
        },
        metadata: { raw_command: ["extract", "--json"], source_digest: "sha256:fixture" },
      }],
    });

    expect(refs).toHaveLength(1);
    const [artifact] = store.listArtifacts(project.id);
    expect(artifact.metadata.evidence).toEqual({
      source_urls: ["https://example.com/story"],
      captured_at: "2026-12-08T10:00:00.000Z",
      access_status: "public-page",
      confidence: 0.93,
    });
    expect(artifact.metadata.raw_command).toEqual(["extract", "--json"]);
    expect(artifact.metadata.source_digest).toBe("sha256:fixture");
  } finally {
    store.close();
  }
});
