export {};
type JsonObject = Record<string, unknown>;

const endpoint = process.argv[2];
const token = process.argv[3];
if (!endpoint || !token) throw new Error("Missing local perception bridge endpoint");

const definitions = [
  {
    name: "perception_start",
    description: "Open an authorized desktop MCU perception lease. This is equivalent to mcu.perception.start.",
    inputSchema: { type: "object", properties: {
      mode: { type: "string", enum: ["on_demand", "continuous", "watch"] },
      purpose: { type: "string", minLength: 1 },
    }, required: ["mode", "purpose"], additionalProperties: false },
  },
  {
    name: "observe",
    description: "Inspect the current lease. Use consistency=fresh and includePage=true for post-edit verification. For an initial full screenshot use image={relevant:true,level:5}. If an image is already attached, use it directly. The optional frameSource=continuous fallback is for text-only prompts. Use it only with a leaseId and a level-2 image, without consistency or includePage.",
    inputSchema: { type: "object", properties: {
      leaseId: { type: "string" },
      consistency: { type: "string", enum: ["latest", "fresh"] },
      frameSource: { type: "string", enum: ["continuous"] },
      includePage: { type: "boolean" },
      image: { type: "object", properties: {
        relevant: { type: "boolean" },
        level: { type: "integer", enum: [2, 5] },
      }, required: ["relevant", "level"], additionalProperties: false,
        description: "Attach the current host-authorized PNG." },
    }, required: ["leaseId"], additionalProperties: false },
  },
  {
    name: "correct",
    description: "Edit visible structure with its own exact frame, structureRevision and ref. Use change={op:'hallucination',target:ref} to suppress an unsupported detection, {op:'update',target:ref,name} to label a target, or {op:'add',box:[left,top,right,bottom],name,kind:'button',layer:'ui'} to add a missing control. Verify with a new fresh observation. Does not send input.",
    inputSchema: { type: "object", properties: {
      leaseId: { type: "string" }, frame: { type: "integer", minimum: 1 },
      structureRevision: { type: "integer", minimum: 0 }, change: { type: "object" },
    }, required: ["leaseId", "frame", "structureRevision", "change"], additionalProperties: false },
  },
  {
    name: "submit_inventory",
    description: "Submit the current display value and the key labels in the last row, left to right, to the isolated work order. Include the last reviewed revision.",
    inputSchema: { type: "object", properties: {
      display: { type: "string" }, keys: { type: "array", items: { type: "string" } },
      revision: { type: "integer", minimum: 0 },
    }, required: ["display", "keys", "revision"], additionalProperties: false },
  },
  {
    name: "watch",
    description: "Register a background observation watch and optionally suspend this Agent turn until a durable result event arrives. The host will resume the same ACP session.",
    inputSchema: { type: "object", properties: {
      leaseId: { type: "string" }, waitForWake: { type: "boolean" },
      watch: { type: "object", properties: {
        timeoutMs: { type: "integer", minimum: 1 }, stallTimeoutMs: { type: "integer", minimum: 1 },
        notify: { type: "array", items: { type: "string" } },
        completion: { type: "object", properties: { onTargetClosed: { type: "string", enum: ["verify-output"] }, expectedArtifact: { type: "string" } }, additionalProperties: false },
      }, required: ["timeoutMs"], additionalProperties: false },
    }, required: ["leaseId", "watch"], additionalProperties: false },
  },
  {
    name: "events_read",
    description: "Read durable MCU events after the provided sequence. Event previews do not grant acknowledgement.",
    inputSchema: { type: "object", properties: { leaseId: { type: "string" }, after: { type: "integer", minimum: 0 } }, required: ["leaseId"], additionalProperties: false },
  },
  {
    name: "events_ack",
    description: "Acknowledge the delivered durable MCU event sequence after handling its result.",
    inputSchema: { type: "object", properties: { leaseId: { type: "string" }, through: { type: "integer", minimum: 0 } }, required: ["leaseId", "through"], additionalProperties: false },
  },
  {
    name: "perception_stop",
    description: "Close the current MCU perception lease. This is equivalent to mcu.perception.stop.",
    inputSchema: { type: "object", properties: { leaseId: { type: "string" } }, required: ["leaseId"], additionalProperties: false },
  },
];

async function callBridge(name: string, args: JsonObject) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ name, args }),
  });
  const value = await response.json() as JsonObject;
  if (!response.ok) return { isError: true, content: [{ type: "text", text: JSON.stringify(value) }] };
  const content: JsonObject[] = [{ type: "text", text: JSON.stringify(value.result ?? {}) }];
  if (typeof value.imageData === "string") content.push({ type: "image", data: value.imageData, mimeType: "image/png" });
  return { content };
}

async function handle(message: JsonObject) {
  const id = message.id;
  const method = message.method;
  const params = message.params && typeof message.params === "object" ? message.params as JsonObject : {};
  const reply = (result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  if (method === "initialize") {
    reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mcu-perception-test", version: "1" } });
    return;
  }
  if (method === "ping") { reply({}); return; }
  if (method === "tools/list") { reply({ tools: definitions }); return; }
  if (method === "tools/call") {
    const name = params.name;
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments as JsonObject : {};
    const routed = typeof name === "string" ? definitions.find(tool => tool.name === name) : undefined;
    if (!routed) { reply({ isError: true, content: [{ type: "text", text: "Unknown MCU test operation" }] }); return; }
    reply(await callBridge(routed.name, args));
    return;
  }
  if (typeof id === "number" || typeof id === "string") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }) + "\n");
  }
}

const reader = (Bun as typeof Bun & { stdin: Blob }).stdin.stream().getReader();
const decoder = new TextDecoder();
let buffer = "";
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  for (;;) {
    const newline = buffer.indexOf("\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    try { await handle(JSON.parse(line) as JsonObject); }
    catch (error) {
      process.stderr.write(String(error instanceof Error ? error.message : error) + "\n");
    }
  }
}
