import { expect, test } from "bun:test";
import { validateSources } from "../src/capabilities/common";

const lifecycleRef = "sha256:" + "a".repeat(64);
const projection = {
  projectionId: "desktop:remote",
  clusterId: "cluster-a",
  nodeId: "node-b",
  runtimeId: "runtime-7",
  sourceRevision: "sha256:source-v1",
  sourceGeneration: "desktop-generation-3",
  lifecycleRef,
};

test("capability registry accepts a reviewed cluster projection without relay credentials", () => {
  expect(() => validateSources([{
    id: "remote",
    machine: "machine.remote",
    protocol: "mcp",
    clusterProjection: projection,
    allow: { "remote.inspect": { surface: "cli", effect: "read" } },
  }])).not.toThrow();
});

test("capability registry rejects cluster projections that smuggle transport or application endpoints", () => {
  expect(() => validateSources([{
    id: "remote",
    machine: "machine.remote",
    protocol: "mcp",
    clusterProjection: projection,
    url: "https://node.example.invalid/mcp",
    allow: { "remote.inspect": { surface: "cli", effect: "read" } },
  }])).toThrow("BAD_CLUSTER_PROJECTION");
  expect(() => validateSources([{
    id: "remote",
    machine: "machine.remote",
    protocol: "mcp",
    clusterProjection: { ...projection, lifecycleRef: "bad" },
    application: { mode: "custom", template: "crossdesk_app_mcp", recipeRef: "fixture", revision: lifecycleRef },
    allow: { "remote.inspect": { surface: "cli", effect: "read" } },
  }])).toThrow("BAD_CLUSTER_PROJECTION");
});
