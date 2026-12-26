export {};

// Independent external application fixture used by the process-level MCP
// acceptance. It owns its state and communicates only through JSON-RPC stdio.
type RpcRequest = { id?: string | number; method?: string; params?: Record<string, unknown> };
const state = { configured: false, healthy: true, effects: 0, lastId: "" };
const generation = process.env.MAO_EXTERNAL_APP_GENERATION ?? "fixture-v1";
const write = (id: RpcRequest["id"], result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
const error = (id: RpcRequest["id"], code: number, message: string) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");

let buffer = "";
for await (const chunk of (Bun as unknown as { stdin: Blob }).stdin.stream()) {
  buffer += new TextDecoder().decode(chunk);
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const text of lines.map(item => item.trim()).filter(Boolean)) {
  let request: RpcRequest;
  try { request = JSON.parse(text) as Request; } catch { error(undefined, -32700, "invalid JSON"); continue; }
  const method = request.method;
  if (method === "initialize") { write(request.id, { protocolVersion: "2025-11-25", capabilities: { tools: {} } }); continue; }
  if (method === "notifications/initialized") continue;
  if (method === "tools/list") {
    write(request.id, { tools: [
      { name: "crossdesk.configure", description: "configure app through CrossDesk", inputSchema: { type: "object" } },
      { name: "application.fail", description: "simulate an external application failure", inputSchema: { type: "object" } },
      { name: "orders.draft", description: "create an order draft", inputSchema: { type: "object" } },
      { name: "application.state", description: "read external app state", inputSchema: { type: "object" } },
    ] });
    continue;
  }
  if (method !== "tools/call") { error(request.id, -32601, "method not found"); continue; }
  const name = String(request.params?.name ?? "");
  const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
  if (name === "crossdesk.configure") {
    state.configured = true;
    state.healthy = true;
    write(request.id, { content: [{ type: "text", text: "configured" }], structuredContent: { configured: true, mode: "crossdesk" } });
    continue;
  }
  if (name === "application.fail") {
    state.healthy = false;
    write(request.id, { content: [{ type: "text", text: "failed" }], structuredContent: { healthy: false } });
    continue;
  }
  if (name === "application.state") {
    write(request.id, { content: [{ type: "text", text: "state" }], structuredContent: { ...state, generation } });
    continue;
  }
  if (name === "orders.draft") {
    if (!state.configured || !state.healthy) { error(request.id, -32010, "application MCP unavailable"); continue; }
    state.effects += 1;
    state.lastId = String(args.id ?? "");
    const result = { id: state.lastId, draft: "created", effect: state.effects };
    // The effect is committed before the reply is intentionally dropped.
    if (args.dropReply === true) continue;
    write(request.id, { content: [{ type: "text", text: "created" }], structuredContent: result });
    continue;
  }
  error(request.id, -32602, "unknown tool");
  }
}
