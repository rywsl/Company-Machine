import { afterAll, beforeAll } from "bun:test";
import { API } from "../typescript-api";

// Start the native compiler once per suite, outside individual assertion timeouts.
export function testCompiler() {
  const api = new API();
  beforeAll(async () => { await api.parseCommandLine([]); }, 30_000);
  afterAll(() => api.close());
  return api;
}
