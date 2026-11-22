import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";

test("createAsyncApp exposes Promise-only business and Foreman routes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-route-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const created = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Route factory" }) }));
    expect(created.status).toBe(201);
    const system = await created.json() as { id: string };
    const project = await app.fetch(new Request("http://localhost/api/async/projects", { method: "POST", body: JSON.stringify({ businessSystemId: system.id, name: "Route project" }) }));
    expect(project.status).toBe(201);
    const talk = await app.fetch(new Request("http://localhost/api/async/talk", { method: "POST", body: JSON.stringify({ body: "hello" }) }));
    expect(talk.status).toBe(202);
    const inbox = await app.fetch(new Request("http://localhost/api/async/foreman/inbox"));
    expect((await inbox.json() as { items: unknown[] }).items).toHaveLength(1);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});
