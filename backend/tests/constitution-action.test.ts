import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";

test("sync constitution request stays a structured human boundary", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const response = await app.fetch(new Request("http://localhost/api/v1/constitution/requests", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ option: "change_policy", comment: "需要审核新的沙箱边界", idempotency_key: "constitution-fixture" }),
    }));
    expect(response.status).toBe(201);
    const card = await response.json() as { kind: string; status: string; payload: Record<string, unknown> };
    expect(card).toMatchObject({ kind: "constitution_request", status: "open", payload: { option: "change_policy" } });
    expect(app.store.listHumanActionCards().some(({ kind }) => kind === "constitution_request")).toBe(true);
  } finally { app.stop(); }
});

test("async constitution request uses the same card protocol", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-constitution-action-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const response = await app.fetch(new Request("http://localhost/api/v1/constitution/requests", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ option: "tighten_boundary", comment: "fixture" }),
    }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "constitution_request", status: "open", payload: { option: "tighten_boundary" } });
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});
