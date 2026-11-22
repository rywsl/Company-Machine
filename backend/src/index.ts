export * from "./models";
export * from "./db";
export * from "./async-db";
export * from "./async-server";
export * from "./runtime-revisions";
export * from "./platform-contract";
export * from "./event-bus";
export * from "./server";
export * from "./harness";
export * from "./acp";
export * from "./foreman";
export * from "./operator";
export * from "./storage";
// The Bun control plane exposes the MRL boundary so business projections and
// Foreman adapters can validate predicates without importing the Python tree.
export * from "../mrl";
export * from "../runtime/kiri";
import { ProviderError } from "./provider-errors";
import { resolveStorageProviderConfig } from "./providers";

export function controlPlaneMode(env: NodeJS.ProcessEnv = process.env): "full" | "async" {
  const storage = resolveStorageProviderConfig(env);
  if (storage.mode === "production" && storage.state !== "sqlite" && env.MAO_ASYNC_SQL !== "1") {
    throw new ProviderError(
      "PROVIDER_CONFIG_INVALID",
      "production PostgreSQL/MySQL state requires MAO_ASYNC_SQL=1",
      { state: storage.state, required: "MAO_ASYNC_SQL=1" },
    );
  }
  return env.MAO_ASYNC_SQL === "1" ? "async" : "full";
}

import { startServer } from "./server";
import { startAsyncServer } from "./async-server";

if (import.meta.main) {
  // The default production entry keeps the complete Foreman/Operator control
  // loop. MAO_ASYNC_SQL is an explicit Promise-only deployment mode for
  // installations that provide an external Foreman/Operator worker.
  const app = controlPlaneMode() === "async" ? await startAsyncServer() : startServer();
  console.log(`backend listening on ${app.server.url}`);
}

