import { randomUUID } from "node:crypto";
import { request } from "./machine.mjs";
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";

const args = process.argv.slice(2);
const native = args[0] === "serve";
const surface = native ? "native" : "cli";
const call = (op, params = {}, options = {}) => request("capability." + op, { ...params, surface,
  ...(native && { channel: process.env.MAO_INSIDE_CHANNEL }) }, options);
const print = data => stdout.write(JSON.stringify(data) + "\n");
const code = error => /^[A-Z0-9_]+$/.test(error?.code ?? "") ? error.code : "CAPABILITY_FAILED";

async function cli() {
  const command = args.shift();
  if (command === "resource") {
    const sub = args.shift() ?? "list";
    if (sub === "list") return call("resource.list");
    const uri = args.shift();
    if (!uri) throw Error("Missing resource URI");
    if (sub === "read") return call("resource.read", { uri });
    if (sub === "subscribe") return call("resource.subscribe", { uri });
    if (sub === "unsubscribe") return call("resource.unsubscribe", { uri });
    throw Error("Unknown resource command");
  }
  if (command === "prompt") {
    const sub = args.shift() ?? "list";
    if (sub === "list") return call("prompt.list");
    const name = args.shift();
    if (!name) throw Error("Missing prompt name");
    let input = {};
    if (args.length === 2 && args[0] === "--input") input = JSON.parse(args[1]);
    else if (args.length) throw Error("Invalid prompt options");
    if (sub === "get") return call("prompt.get", { name, arguments: input });
    throw Error("Unknown prompt command");
  }
  if (command === "list") {
    const search = args.shift() ?? "";
    return (await call("list")).filter(item => item.id.includes(search));
  }
  if (command === "describe") return call("describe", { id: args.shift() });
  const id = command === "call" ? args.shift() : command;
  if (!id || !id.includes(".")) throw Error("Missing operation");
  if (id.startsWith("mcu.")) {
    const task = await request("operator.task.get");
    if (!task.mcu?.cli.includes(id) || args.length !== 2 || args[0] !== "--input") throw Error("Unavailable MCU command");
    return request(id, JSON.parse(args[1]));
  }
  const dry = args.includes("--dry-run");
  if (dry) args.splice(args.indexOf("--dry-run"), 1);
  const apply = args.includes("--apply");
  if (apply) args.splice(args.indexOf("--apply"), 1);
  const take = key => {
    const index = args.indexOf(key);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw Error("Invalid option");
    args.splice(index, 2);
    return value;
  };
  const requestId = take("--request-id");
  const revision = take("--revision");
  let input = Object.create(null);
  if (args.length === 1 && args[0] === "--stdin") {
    let text = "";
    stdin.setEncoding("utf8");
    for await (const part of stdin) {
      text += part;
      if (Buffer.byteLength(text) > 900000) throw Error("Input too large");
    }
    input = JSON.parse(text);
  } else if (args.length === 2 && args[0] === "--input") input = JSON.parse(args[1]);
  else if (args.length) {
    const { inputSchema } = await call("describe", { id });
    for (let i = 0; i < args.length; i += 2) {
      const key = args[i].slice(2), value = args[i + 1];
      if (!args[i].startsWith("--") || !Object.hasOwn(inputSchema.properties, key) || value === undefined || Object.hasOwn(input, key)) {
        throw Error("Invalid option");
      }
      input[key] = inputSchema.properties[key].type === "string" ? value : JSON.parse(value);
    }
  }
  const described = await call("describe", { id });
  if (described.effect === "write") {
    if (!dry && (!apply || !requestId || !revision)) throw Error("Write requires --apply --request-id and --revision");
    if (revision && revision !== described.revision) throw Error("Stale revision");
  } else if (apply || requestId || revision) {
    throw Error("Write options are only valid for write actions");
  }
  return call("call", { id, input, dry, ...(apply && {apply}), ...(requestId && {requestId}), ...(revision && {revision}) });
}

async function serve() {
  const internal = JSON.parse(process.env.MAO_PERCEPTION_TOOLS ?? "[]");
  let initialized = false, ready = false;
  const cancellations = new Map();
  const pending = new Set();
  let toolQueue = Promise.resolve();
  const info = { name: "mao-inside", version: "1" };
  const legacy = "2025-11-25", modern = "2026-07-28";
  const handle = async (message, suppliedController) => {
    if (!message || message.jsonrpc !== "2.0") return;
    const { id, method, params } = message;
    const version = params?._meta?.["io.modelcontextprotocol/protocolVersion"];
    const stateless = version === modern;
    if (id === undefined) {
      if (method === "notifications/initialized" && initialized) ready = true;
      if (method === "notifications/cancelled") {
        const requestId = params?.requestId;
        if (typeof requestId === "string" || typeof requestId === "number") {
          const target = cancellations.get(String(requestId));
          target?.controller.abort();
          void target?.hostCancel?.().catch(() => {});
        }
      }
      return;
    }
    const error = (status, text) => print({ jsonrpc:"2.0", id, error:{ code:status, message:text } });
    const reply = result => print({ jsonrpc:"2.0", id, result: stateless ? { ...result, resultType:"complete",
      _meta:{ ...result._meta, "io.modelcontextprotocol/serverInfo":info },
      ...(["server/discover","tools/list"].includes(method) && { ttlMs:0, cacheScope:"private" }) } : result });
    const target = method === "tools/call" ? cancellations.get(String(id)) : undefined;
    const controller = method === "tools/call" ? (suppliedController ?? target?.controller ?? new AbortController()) : undefined;
    if (controller && !target) cancellations.set(String(id), { controller });
    try {
      if (version !== undefined && !stateless) error(-32022, "Unsupported protocol version");
      else if (method === "ping") reply({});
      else if (method === "server/discover" && stateless) reply({ supportedVersions:[modern], capabilities:{tools:{},resources:{subscribe:true},prompts:{} } });
      else if (method === "initialize" && !stateless && !initialized) {
        initialized = true;
        reply({ protocolVersion:legacy, capabilities:{ tools:{ listChanged:false }, resources:{ subscribe:true }, prompts:{} }, serverInfo:info });
      } else if (!ready && !stateless) error(-32002, "Not initialized");
      else if (method === "tools/list") {
        const external = process.env.MAO_INSIDE_CHANNEL ? await call("list") : [];
        reply({tools:[...internal,...external]});
      } else if (method === "resources/list") {
        reply({resources:process.env.MAO_INSIDE_CHANNEL ? await call("resource.list") : []});
      } else if (method === "resources/read") {
        reply(process.env.MAO_INSIDE_CHANNEL ? await call("resource.read", { uri: params?.uri }) : { contents:[] });
      } else if (method === "resources/subscribe") {
        if (process.env.MAO_INSIDE_CHANNEL) await call("resource.subscribe", { uri: params?.uri });
        reply({});
      } else if (method === "resources/unsubscribe") {
        if (process.env.MAO_INSIDE_CHANNEL) await call("resource.unsubscribe", { uri: params?.uri });
        reply({});
      } else if (method === "prompts/list") {
        reply({prompts:process.env.MAO_INSIDE_CHANNEL ? await call("prompt.list") : []});
      } else if (method === "prompts/get") {
        reply(process.env.MAO_INSIDE_CHANNEL ? await call("prompt.get", { name: params?.name, arguments: params?.arguments ?? {} }) : { messages:[] });
      } else if (method === "tools/call" && internal.some(tool => tool.name === params?.name)) {
        const data = await request(params.name, params.arguments ?? {}, { signal: controller?.signal });
        reply({ content:[{type:"text",text:JSON.stringify(data)}], structuredContent:data });
      } else if (method === "tools/call") {
        const meta = params?._meta && typeof params._meta === "object" ? params._meta : {};
        const described = await call("describe", { id: params?.name }, { signal: controller?.signal });
        const cancellation = cancellations.get(String(id));
        const callToken = cancellation?.callToken ?? `mcp:${randomUUID().replaceAll("-", "")}`;
        if (cancellation) {
          cancellation.callToken = callToken;
          cancellation.write = described.effect === "write";
          cancellation.hostCancel = () => call("cancel", { callToken });
        }
        const revision = typeof meta["mao/revision"] === "string" ? meta["mao/revision"] : undefined;
        const requestId = typeof meta["mao/requestId"] === "string" ? meta["mao/requestId"] : undefined;
        const apply = meta["mao/apply"] === true;
        if (described.effect === "write") {
          if (!apply || !requestId || !revision) throw Error("WRITE_REQUIRES_METADATA");
          if (revision !== described.revision) throw Error("STALE_REVISION");
        } else if (apply || requestId || revision) {
          throw Error("WRITE_OPTIONS_ON_READ");
        }
        controller?.signal.throwIfAborted();
        const receipt = await call("call",{id:params.name, input:params.arguments ?? {},
          ...(revision && {revision}), ...(apply && {apply}), ...(requestId && {requestId}), callToken}, { signal: controller?.signal });
        const data = receipt.data;
        const value = receipt.protocol === "mcp" ? { content:data.content, structuredContent:data.structuredContent }
          : { content:[{type:"text",text:JSON.stringify(data)}], structuredContent:{ data } };
        reply({ ...value, _meta:{"mao/receipt":{id:receipt.id,revision:receipt.revision,status:receipt.status}} });
      } else error(-32601, "Method not found");
    } catch (cause) {
      if (method === "tools/call" && (cause?.name === "AbortError" || cause?.code === "ABORT_ERR" || cause?.code === "CAPABILITY_CANCELLED")) {
        const target = cancellations.get(String(id));
        error(-32800, target?.write ? "Request cancelled; write effect is unknown" : "Request cancelled");
      }
      else if (method === "tools/call" && cause?.code === "CAPABILITY_WRITE_CANCELLED") error(-32800, "Request cancelled; write effect is unknown");
      else if (method === "tools/call") reply({isError:true,content:[{type:"text",text:code(cause)}]});
      else error(-32000,code(cause));
    } finally {
      if (controller) cancellations.delete(String(id));
    }
  };
  for await (const line of createInterface({ input: stdin, crlfDelay: Infinity })) {
    let message;
    try { message = JSON.parse(line); }
    catch { print({ jsonrpc:"2.0", id:null, error:{ code:-32700, message:"Parse error" } }); continue; }
    // Keep the protocol handshake and discovery messages ordered. Tool calls
    // may run concurrently after the handshake, while cancellation notices
    // continue through this loop and can abort an in-flight call immediately.
    const isToolCall = message?.id !== undefined && message?.method === "tools/call";
    const controller = isToolCall ? new AbortController() : undefined;
    if (controller) cancellations.set(String(message.id), { controller });
    // Keep tool replies in request order for clients that expect the legacy
    // serialized behavior. Cancellation notifications are handled outside this
    // queue, so a running call can still be interrupted promptly.
    if (isToolCall) {
      const task = toolQueue.then(() => handle(message, controller));
      pending.add(task);
      void task.finally(() => pending.delete(task));
      toolQueue = task.catch(() => {});
    } else if (message?.method === "notifications/cancelled") {
      // Cancellation must bypass the serialized response queue.
      await handle(message);
    } else {
      await toolQueue;
      await handle(message);
    }
  }
  await Promise.allSettled(pending);
}
try { if (native) await serve(); else print(await cli()); }
catch (error) { print({error:code(error)}); process.exitCode = 1; }
