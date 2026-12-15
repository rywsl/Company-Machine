import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { ForemanSources } from "../src/foreman-sources";
import type { Project } from "../src/models";
import type { PreparedProjectSources } from "../src/project-source-mounts";

test("async intake supplies scoped repository facts and only mounts authenticated uploads", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-scoped-foreman-"));
  const selected = join(root, "selected");
  mkdirSync(selected);
  const calls: { prompt: string; bytes: string[] }[] = [];
  const app = createAsyncApp({
    root: join(root, "factory"), env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (args, options) => {
      const bytes: string[] = [];
      for (const mount of options.projectSources ?? []) {
        bytes.push(mount.source === selected ? "selected folder" : await Bun.file(mount.source).text());
      }
      calls.push({ prompt: args.join(" "), bytes });
      return { stdout: new ReadableStream({ start(c) {
        c.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", result: "received" }) + "\n"));
        c.close();
      } }), kill() {} };
    },
  });
  try {
    const store = await app.store;
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
      baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
    const intake = async (body: FormData | object) => {
      const response = await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST",
        ...(body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }));
      expect(response.status).toBe(201);
      const { foreman_inbox_id, project_id } = await response.json() as { foreman_inbox_id: string; project_id: string };
      for (let i = 0; i < 300; i++) {
        const message = await store.getForemanMessage(foreman_inbox_id);
        if (message?.status === "failed") throw new Error(message.businessReason);
        if (message?.status === "done") return project_id;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("intake did not complete");
    };
    const form = new FormData();
    form.append("name", "A standalone name");
    form.append("repo_url", "https://example.invalid/unique-repository.git");
    form.append("local_folder", selected);
    form.append("files", new File(["upload content"], "invoice.txt"));
    const first = await intake(form);
    expect(calls[0].prompt).toContain("https://example.invalid/unique-repository.git");
    expect(calls[0].prompt).toContain("invoice.txt");
    expect(calls[0].prompt).toContain("/mao/sources/");
    expect(calls[0].prompt).not.toContain(root);
    expect(calls[0].bytes.sort()).toEqual(["selected folder", "upload content"]);
    const { fileRef } = (await store.listProjectSources(first)).find(source => source.kind === "uploaded_file")!;
    const second = await intake({ name: "Different project", file_ref: fileRef });
    expect(calls[1].bytes).toEqual([]);
    expect(calls[1].prompt).toContain("project-source-unavailable");
    expect((await store.listForemanSources(second))[0].fileRef).toBeUndefined();
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Foreman source preparation redacts credentials and releases mounts even after cancellation", async () => {
  const project: Project = { id: "project", businessSystemId: "own", name: "example", secretRequests: [],
    metadata: {}, createdAt: "", updatedAt: "", sources: [{ id: "repo", projectId: "project", kind: "repo_url",
      repoUrl: "https://user:secret@example.invalid/repo?token=private", metadata: {}, createdAt: "" }] };
  const sources = new ForemanSources();
  const plan = await sources.prepare(project, "own", true, true, undefined, "en-US");
  expect(plan).toContain("https://example.invalid/repo");
  expect(plan).not.toContain("secret");
  expect(plan).not.toContain("private");
  expect(plan).not.toContain("shallow-clone");
  await expect(sources.prepare(project, "other", true, true, undefined, "en-US")).rejects.toThrow("project-source-out-of-scope");
  let released = 0;
  let resolve!: (source: PreparedProjectSources) => void;
  const pending = sources.prepare(project, "own", true, false, async (_, options) => {
    expect(options?.cloneRepositories).toBe(false);
    return new Promise<PreparedProjectSources>(done => { resolve = done; });
  }, "en-US");
  sources.close();
  resolve({ facts: [], mounts: [], close: () => { released++; } });
  await pending;
  expect(released).toBe(1);
  expect(sources.mounts).toBeUndefined();
});
