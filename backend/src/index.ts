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
import { startServer } from "./server";
import { startAsyncServer } from "./async-server";

if (import.meta.main) {
  const app = process.env.MAO_STORAGE_MODE === "production" || process.env.MAO_ASYNC_SQL === "1"
    ? await startAsyncServer()
    : startServer();
  console.log(`backend listening on ${app.server.url}`);
}

