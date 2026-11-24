import { expect, test } from "bun:test";
import { FactoryError } from "../src/legacy/errors";
import { mcpManifest, openapiToTools } from "../src/legacy/service-gateway";

const document = {
  openapi: "3.0.3",
  paths: {
    "/tasks": { post: { operationId: "submitTask", description: "Submit", parameters: [{ name: "body", schema: { type: "object" } }] } },
    "/tasks/{id}": { get: { operationId: "pollTask", parameters: [{ name: "id", in: "path", schema: { type: "string" } }] } },
    "/unrelated": { delete: { operationId: "deleteTask" } },
  },
};

test("maps the supported OpenAPI operations deterministically and honors an allow list", () => {
  expect(openapiToTools(document)).toEqual([]);
  expect(openapiToTools(document, ["pollTask", "submitTask"]).map(({ name, method, path }) => ({ name, method, path }))).toEqual([
    { name: "pollTask", method: "GET", path: "/tasks/{id}" },
    { name: "submitTask", method: "POST", path: "/tasks" },
  ]);
  expect(openapiToTools(document, ["submitTask"])).toHaveLength(1);
});

test("rejects invalid or missing named OpenAPI operations", () => {
  expect(() => openapiToTools({ openapi: "2.0", paths: {} })).toThrow("OpenAPI 文档必须是 3.x 对象");
  try { openapiToTools(document, ["missing"]); } catch (error) {
    expect(error).toBeInstanceOf(FactoryError);
    expect(error).toMatchObject({ code: "OPENAPI_UNSUPPORTED", detail: { missing: ["missing"] } });
  }
});

test("produces a stable Claude MCP manifest", () => {
  const tools = openapiToTools(document, ["submitTask"]);
  expect(mcpManifest(tools)).toEqual(mcpManifest(tools));
  expect(mcpManifest(tools)).toMatchObject({ mcpServers: { factory: { tools: [{ name: "submitTask", input_schema: { type: "object" } }] } } });
  expect(() => mcpManifest(tools, "unknown")).toThrow("不支持的 MCP manifest 格式");
});
