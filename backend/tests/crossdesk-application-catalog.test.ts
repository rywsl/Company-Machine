import { expect, test } from "bun:test";
import { CrossDeskApplicationCatalog } from "../src/crossdesk-application-catalog";

test("CrossDesk application catalog discovers tools and reads resources and prompts through the same pipe", async () => {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const catalog = new CrossDeskApplicationCatalog(async (op, args) => {
    calls.push({ op, args });
    if (op === "application.catalog") return {
      applicationId: "editor", generation: "host-v1", revision: "sha256:catalog-v1",
      tools: [{ name: "editor.inspect", description: "Inspect", inputSchema: { type: "object", properties: {} }, effect: "read" }],
      resources: [{ uri: "memo://editor", name: "Editor state" }],
      prompts: [{ name: "summarize", description: "Summarize" }],
    };
    if (op === "application.resource.read") return { result: { contents: [{ uri: args.uri, text: "state" }] } };
    if (op === "application.prompt.get") return { result: { messages: [{ role: "user", content: { type: "text", text: String(args.name) } }] } };
    return { result: { structuredContent: { ok: true } } };
  });
  const discovered = await catalog.discover("editor");
  expect(discovered.tools.map(tool => tool.name)).toEqual(["editor.inspect"]);
  const provider = await catalog.provider("editor");
  expect(provider.actions[0]!.binding).toMatchObject({ readOnly: true });
  expect(await provider.actions[0]!.invoke({}, "request-1", { revision: "sha256:catalog-v1", sourceGeneration: "host-v1" })).toMatchObject({ structuredContent: { ok: true } });
  await expect(provider.readResource!("memo://editor")).resolves.toMatchObject({ contents: [{ text: "state" }] });
  await expect(provider.getPrompt!("summarize", {})).resolves.toMatchObject({ messages: [{ role: "user" }] });
  expect(calls.map(call => call.op)).toEqual(["application.catalog", "application.catalog", "application.call", "application.resource.read", "application.prompt.get"]);
  expect(calls[2]!.args).toMatchObject({ applicationId: "editor", tool: "editor.inspect", applicationRevision: "sha256:catalog-v1", applicationGeneration: "host-v1", requestId: "request-1" });
  expect(calls[3]!.args).toMatchObject({ applicationId: "editor", uri: "memo://editor", applicationRevision: "sha256:catalog-v1", applicationGeneration: "host-v1" });
  expect(calls[4]!.args).toMatchObject({ applicationId: "editor", name: "summarize", applicationRevision: "sha256:catalog-v1", applicationGeneration: "host-v1" });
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
