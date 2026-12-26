import { expect, test } from "bun:test";
import { CrossDeskApplicationCatalog } from "../src/crossdesk-application-catalog";

test("CrossDesk application catalog discovers a bounded host MCP surface and invokes through the same pipe", async () => {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const catalog = new CrossDeskApplicationCatalog(async (op, args) => {
    calls.push({ op, args });
    if (op === "application.catalog") return {
      applicationId: "editor", generation: "host-v1", revision: "sha256:catalog-v1",
      tools: [{ name: "editor.inspect", description: "Inspect", inputSchema: { type: "object", properties: {} }, effect: "read" }],
      resources: [{ uri: "memo://editor", name: "Editor state" }],
      prompts: [{ name: "summarize", description: "Summarize" }],
    };
    return { result: { structuredContent: { ok: true } } };
  });
  const discovered = await catalog.discover("editor");
  expect(discovered.tools.map(tool => tool.name)).toEqual(["editor.inspect"]);
  const provider = await catalog.provider("editor");
  expect(provider.actions[0]!.binding).toMatchObject({ readOnly: true });
  expect(await provider.actions[0]!.invoke({}, "request-1", { revision: "sha256:catalog-v1", sourceGeneration: "host-v1" })).toMatchObject({ structuredContent: { ok: true } });
  expect(calls.map(call => call.op)).toEqual(["application.catalog", "application.catalog", "application.call"]);
  expect(calls[2]!.args).toMatchObject({ applicationId: "editor", tool: "editor.inspect", applicationRevision: "sha256:catalog-v1", applicationGeneration: "host-v1", requestId: "request-1" });
});

test("CrossDesk application catalog rejects arbitrary app ids, malformed entries and stale generations", async () => {
  const invalidId = new CrossDeskApplicationCatalog(async () => ({}));
  await expect(invalidId.discover("../socket")).rejects.toMatchObject({ code: "CROSSDESK_APPLICATION_CATALOG_INVALID" });

  const malformed = new CrossDeskApplicationCatalog(async () => ({
    applicationId: "editor", generation: "host-v1", revision: "r1", tools: [{ name: "editor.inspect", inputSchema: {}, effect: "admin" }],
  }));
  await expect(malformed.discover("editor")).rejects.toMatchObject({ code: "CROSSDESK_APPLICATION_CATALOG_INVALID" });

  const stale = new CrossDeskApplicationCatalog(async (op) => op === "application.catalog"
    ? { applicationId: "editor", generation: "host-v1", revision: "r1", tools: [{ name: "editor.inspect", inputSchema: {} }] }
    : { ok: true });
  const provider = await stale.provider("editor");
  await expect(provider.actions[0]!.invoke({}, undefined, { sourceGeneration: "host-v2" }))
    .rejects.toMatchObject({ code: "CROSSDESK_APPLICATION_GENERATION_CHANGED" });
});
