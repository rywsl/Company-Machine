// @external-acceptance-file
import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { foremanProjection, prepareInside, operatorCapabilityServers } from "../src/capabilities/inside";
import { Catalog } from "../src/capabilities/catalog";
import { crossdesk, mcu, systemPlan } from "../src/capabilities/policy";
import { operatorMachines } from "../src/operator-machines";
import { openOperatorMailbox, writePlatformContract } from "../src/platform-contract";
import { pendingUnitCalls } from "../src/unit-recovery";
import { demo } from "./capability-fixtures";
import { Fault } from "../src/capabilities/common";

async function fixture(synchronous: boolean,persistent=false) {
  const api = demo();
  const root = mkdtempSync(join(tmpdir(), "mao-catalog-test-"));
  mkdirSync(join(root,"capabilities"));
  const database= persistent?join(root,"control.db"):":memory:";
  const openStore=()=>synchronous ? new SqliteStore(database,database) :
    AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+database.replaceAll("\\","/")})));
  let store=await openStore();
  const {id:businessSystemId} = await store.createBusinessSystem({name:"Inside"});
  const project = store instanceof SqliteStore
    ? store.createIntake({business_system_id:businessSystemId,name:"Tools",skip_default_units:true})
    : await store.createProject({businessSystemId,name:"Tools"});
  const base = {businessSystemId, projectId:project.id,status:"ready" as const};
  const machineRef = "cas://sha256:"+"a".repeat(64);
  await store.createBusinessUnit({...base,id:"producer",name:"Producer",kind:"machine",machineRef,
    metadata:{authoredMachine:{sourceRef:machineRef, entrypoint:"main.ts",access:"system"}}});
  const capabilityPlan = { "inside.inspect":"native","inside.history":"cli","orders.draft":"cli","reports.report":"native" };
  const operator = await store.createBusinessUnit({...base,id:"worker",name:"Worker",kind:"operator",metadata:{ capabilityPlan }});
  const run = store instanceof SqliteStore ? store.createBusinessRun(businessSystemId)! : await store.createBusinessRun({businessSystemId});
  const attempt = (await store.listUnitRuns(run.id)).find(item => item.unitId===operator.id)!;
  await store.db.query("UPDATE unit_runs SET status='running' WHERE id=?").run(attempt.id);
  const binding = { businessSystemId, machineId:"producer",machineRef,operatorId:operator.id,
    sources:api.sources.map(source => ({...source,machine:"producer"})),approvals:[] as Record<string,unknown>[] };
  const publish = () => writeFileSync(join(root,"capabilities","inside.json"), JSON.stringify({version:1,bindings:[binding]}),"utf8");
  publish();
  const options = {root,store,operator,attempt,primaryMachineId:"producer",native:true,synchronous,active:()=>true};
  const session = (await prepareInside(options))!;
  return {api, session, options, binding, publish, async restart() {
      await session.close();
      await store.close();
      store=await openStore();
      options.store=store;
    }, async close() {
    await session.close(); api.close(); await store.close(); rmSync(root,{recursive:true,force:true,maxRetries:5});
  }};
}

test("native MCP exposes only the frozen projection and rejects a guest-selected channel or stale binding", {timeout:30_000}, async () => {
  const f = await fixture(true);
  const {operator, attempt,store} = f.options;
  const calls = operatorMachines(undefined, store, operator, attempt, "test", () => true, () => {}, undefined,
    undefined, undefined, {inside:f.session});
  const mailbox = openOperatorMailbox(undefined, calls);
  try {
    const contract = writePlatformContract(join(mailbox.root,"platform"), "operator");
    const [server] = operatorCapabilityServers(contract,mailbox.root,false,f.session);
    const child = Bun.spawn([server.command,...server.args], { stdin:"pipe",stdout:"pipe",stderr:"pipe",timeout:10_000,
      env:Object.fromEntries(server.env.map(item=>[item.name,item.value])) });
    for (const [index, [method,params]] of ([
      ["initialize",{protocolVersion:"2025-11-25"}],["notifications/initialized",{}],
      ["tools/call",{name:"inside.inspect",arguments:{id:"board"}}],
      ["tools/list",{}], ["tools/call",{name:"reports.report",arguments:{id:"r1"}}],
      ["tools/call",{name:"inside.history",arguments:{id:"board"}}],
    ] as const).entries()) child.stdin!.write(JSON.stringify({jsonrpc:"2.0",...(index!==1&&{id:index}),method,params})+"\n");
    child.stdin!.end();
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    const replies = output.trim().split("\n").map(line=>JSON.parse(line).result);
    expect(replies[1].structuredContent).toMatchObject({id:"board",operation:"inspect"});
    expect(replies[2].tools.map((item:any)=>item.name)).toEqual(["inside.inspect","reports.report"]);
    expect(replies[3].structuredContent.data).toMatchObject({id:"r1",state:"ready"});
    expect(replies[4].isError).toBe(true);
    expect(output).not.toContain(f.api.url);
    expect(output).not.toContain("inside.admin");
    await expect(f.session.handle("capability.list",{surface:"native"})).rejects.toMatchObject({code:"ACTION_NOT_AVAILABLE"});
    await expect(prepareInside({...f.options,native:false})).rejects.toMatchObject({code:"NATIVE_MCP_REQUIRED"});
    f.binding.sources[0].allow = {};
    f.publish();
    await expect(f.session.handle("capability.list",{surface:"cli"})).rejects.toMatchObject({code:"CAPABILITY_REVISION_CHANGED"});
  } finally { await mailbox.stop(); mailbox.remove(); await f.close(); }
});

test("Inside capability sessions bind the shared Machine runtime lifecycle when configured", async () => {
  const f = await fixture(true);
  const events: string[] = [];
  await f.session.close();
  try {
    const session = await prepareInside({ ...f.options, runtime: {
      machineId: "producer",
      transition: async (type) => { events.push(type); return { status: type === "start" ? "starting" : type === "ready" ? "ready" : type }; },
    } });
    await session!.close();
    expect(events).toEqual(["start", "ready", "stop", "stopped"]);
  } finally { await f.close(); }
});

test("host-approved writes reserve before dispatch and unknown effects stay fenced across restarts on both stores", {timeout:30_000}, async () => {
  for (const synchronous of [true,false]) {
    const f = await fixture(synchronous);
    try {
      const {store,attempt} = f.options;
      for (const id of ["demo", "fail"]) {
        const args = {surface:"cli",id:"orders.draft",input:{id,body:{title:"sample"}}};
        const preview = await f.session.handle("capability.call",{...args,dry:true}) as any;
        expect(preview.dispatched).toBe(false);
        const approvedArgs = {...args,apply:true,requestId:id,revision:preview.revision};
        await expect(f.session.handle("capability.call",approvedArgs)).rejects.toMatchObject({code:"WRITE_REQUIRES_APPROVAL"});
        f.binding.approvals.push({id,operation:args.id,unitRunId:attempt.id,attempt:attempt.attempt,
          inputDigest:preview.inputDigest,revision:preview.revision});
        f.publish();
        if (id==="demo") expect(await f.session.handle("capability.call",approvedArgs)).toMatchObject({data:{id,draft:"sample"}});
        else await expect(f.session.handle("capability.call",approvedArgs)).rejects.toMatchObject({code:"EFFECT_UNKNOWN"});
        const next = (await prepareInside(f.options))!;
        try { await expect(next.handle("capability.call",approvedArgs)).rejects.toMatchObject({code:"CAPABILITY_ALREADY_RESERVED"}); }
        finally { await next.close(); }
      }
      expect(f.api.calls.filter(call=>call.path.endsWith("/draft"))).toHaveLength(2);
      const pending = await store.db.query(pendingUnitCalls).all(attempt.id,attempt.attempt);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({kind:"capability",receipt:null,browser_state:null});
      const effects = await store.db.query("SELECT * FROM capability_effects ORDER BY state").all();
      expect(effects.map(row=>row.state)).toEqual(["pending","returned"]);
      expect(pending[0].call_id).toBe(effects[0].call_id);
      expect(JSON.stringify(effects)).not.toContain("sample");
    } finally { await f.close(); }
  }
});

test("InsideSession enforces write metadata and keeps read calls free of approval metadata", async () => {
  const f = await fixture(true);
  try {
    const args = {surface:"cli",id:"orders.draft",input:{id:"metadata",body:{title:"sample"}}};
    const preview = await f.session.handle("capability.call",{...args,dry:true}) as any;
    await expect(f.session.handle("capability.call",{...args,revision:preview.revision,requestId:"metadata"}))
      .rejects.toMatchObject({code:"WRITE_REQUIRES_APPROVAL"});
    await expect(f.session.handle("capability.call",{...args,apply:true,requestId:"metadata"}))
      .rejects.toMatchObject({code:"WRITE_REQUIRES_REVISION"});
    await expect(f.session.handle("capability.call",{...args,apply:true,requestId:"bad id",revision:preview.revision}))
      .rejects.toMatchObject({code:"WRITE_REQUEST_INVALID"});
    f.binding.approvals.push({id:"approved",operation:args.id,unitRunId:f.options.attempt.id,
      attempt:f.options.attempt.attempt,inputDigest:preview.inputDigest,revision:preview.revision});
    f.publish();
    await expect(f.session.handle("capability.call",{...args,apply:true,requestId:"other",revision:preview.revision}))
      .rejects.toMatchObject({code:"WRITE_REQUEST_MISMATCH"});
    await expect(f.session.handle("capability.call",{surface:"cli",id:"inside.history",input:{id:"board"},apply:true,requestId:"read-1"}))
      .rejects.toMatchObject({code:"READ_METADATA_FORBIDDEN"});
  } finally { await f.close(); }
});

test("MCP HTTP and SSE preserve pagination and MAO controls the internal native tool selection", async () => {
  const api = demo();
  try {
    for (const route of ["/mcp","/events"]) for (const version of ["2025-11-25","2026-07-28"] as const) {
      const catalog = await new Catalog([{...api.sources[0],argv:undefined,url:api.url+route,version}]).open();
      try {
        const item = catalog.describe("inside.history","cli");
        expect(await catalog.invoke(item.id,"cli",{id:"example"},item.revision)).toMatchObject({structuredContent:{revision:7}});
        expect(()=>catalog.describe("inside.admin","native")).toThrow("ACTION_NOT_AVAILABLE");
      } finally { await catalog.close(); }
    }
    expect(systemPlan("desktop",[...mcu,...crossdesk]).native).toEqual(["mcu.observe","mcu.watch","mcu.execute","mcu.execution.interrupt","crossdesk_release_inputs"]);
    expect(systemPlan("browser",["mcu.observe","mcu.experience","unknown"])).toMatchObject({native:["mcu.observe"],cli:["mcu.experience"]});
    expect(systemPlan("teaching",[]).native).toEqual([]);
  } finally { api.close(); }
});

test("MCP write request IDs cross the unified catalog into legacy and modern tool metadata", async () => {
  for (const version of ["2025-11-25", "2026-07-28"] as const) {
    const calls: any[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const body = await request.json().catch(() => ({}));
      calls.push(body);
      const reply = (result: any) => Response.json({ id: body.id, jsonrpc: "2.0", result:
        body.params?._meta?.["io.modelcontextprotocol/protocolVersion"] === "2026-07-28"
          ? { ...result, resultType: "complete" } : result }, {
        headers: { "mcp-session-id": "test-write" },
      });
      if (body.method === "server/discover") return reply({ supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} } });
      if (body.method === "initialize") return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "tools/list") return reply({ tools: [{ name: "draft", description: "write", inputSchema: {
        type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false,
      }, annotations: { readOnlyHint: false } }] });
      if (body.method === "resources/list") return reply({ resources: [{ uri: "memo://example", name: "example", mimeType: "text/plain" }] });
      if (body.method === "resources/read") return reply({ contents: [{ uri: body.params.uri, mimeType: "text/plain", text: "hello" }] });
      if (body.method === "resources/subscribe" || body.method === "resources/unsubscribe") return reply({});
      if (body.method === "prompts/list") return reply({ prompts: [{ name: "summarize", description: "Summarize", arguments: [{ name: "text", required: true }] }] });
      if (body.method === "prompts/get") return reply({ description: "Summarize", messages: [{ role: "user", content: { type: "text", text: body.params.arguments.text } }] });
      if (body.method === "tools/call") return reply({ content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } });
      return new Response(null, { status: 404 });
    }});
    const catalog = new Catalog([{ id: "editor", machine: "editor", protocol: "mcp", url: `http://127.0.0.1:${server.port}/mcp`, version,
      allow: { draft: { surface: "cli", effect: "write" } } }]);
    try {
      await catalog.open();
      const entry = catalog.describe("editor.draft", "cli");
      await catalog.invoke(entry.id, "cli", { id: "A1" }, entry.revision, "approved-write-1", { revision: entry.revision, sourceGeneration: "editor-v1" });
      expect(catalog.resources()).toMatchObject([{ uri: "memo://example", source: "editor" }]);
      expect(await catalog.readResource("memo://example")).toMatchObject({ contents: [{ text: "hello" }] });
      expect(catalog.prompts()).toMatchObject([{ name: "summarize", source: "editor" }]);
      expect(await catalog.getPrompt("summarize", { text: "hello" })).toMatchObject({ messages: [{ content: { text: "hello" } }] });
      await catalog.subscribeResource("memo://example");
      await catalog.unsubscribeResource("memo://example");
      const call = calls.find(item => item.method === "tools/call");
      expect(call?.params?._meta?.["mao/requestId"]).toBe("approved-write-1");
      expect(call?.params?._meta?.["mao/apply"]).toBe(true);
      expect(call?.params?._meta?.["mao/revision"]).toBe(entry.revision);
      expect(call?.params?._meta?.["mao/sourceGeneration"]).toBe("editor-v1");
      if (version === "2026-07-28") expect(call?.params?._meta?.["io.modelcontextprotocol/protocolVersion"]).toBe(version);
    } finally {
      await catalog.close();
      server.stop(true);
    }
  }
});

test("OpenAPI and GraphQL adapters forward revision and source generation metadata", async () => {
  const api = demo();
  try {
    const selected = api.sources.filter(source => source.id === "orders" || source.id === "reports").map(source => ({
      ...source,
      allow: Object.fromEntries(Object.entries(source.allow).filter(([name]) => name === "draft")),
    }));
    const catalog = await new Catalog(selected).open();
    try {
      const open = catalog.describe("orders.draft", "cli");
      await catalog.invoke(open.id, "cli", { id: "A", body: { title: "sample" } }, open.revision, "openapi-1", { revision: open.revision, sourceGeneration: "orders-v1" });
      const graph = catalog.describe("reports.draft", "cli");
      await catalog.invoke(graph.id, "cli", { id: "R" }, graph.revision, "graphql-1", { revision: graph.revision, sourceGeneration: "reports-v1" });
      const openCall = api.calls.find(call => call.path.endsWith("/draft") && call.method === "POST");
      const graphCall = api.calls.find(call => call.path === "/graphql" && call.data?.operationName === "MaoOperation");
      expect(openCall).toMatchObject({ key: "openapi-1", revision: open.revision, generation: "orders-v1" });
      expect(graphCall).toMatchObject({ key: "graphql-1", revision: graph.revision, generation: "reports-v1" });
    } finally { await catalog.close(); }
  } finally { api.close(); }
});

test("Catalog reopen closes stale providers and rediscoveries without replaying writes", async () => {
  let loads = 0, closes = 0, invokes = 0;
  const source = { id: "fixture", machine: "fixture-machine", protocol: "mcp" as const, url: "https://example.test/mcp", allow: { inspect: { surface: "cli" as const, effect: "read" as const } } };
  const catalog = new Catalog([source], async () => {
    loads++;
    return {
      actions: [{ name: "inspect", description: "inspect", input: { type: "object", properties: {}, additionalProperties: false }, invoke: async () => { invokes++; return { generation: loads }; } }],
      close: async () => { closes++; },
    };
  });
  await catalog.open();
  const first = catalog.describe("fixture.inspect", "cli");
  expect(await catalog.invoke(first.id, "cli", {}, first.revision)).toEqual({ generation: 1 });
  await catalog.reopen();
  expect(loads).toBe(2);
  expect(closes).toBe(1);
  const second = catalog.describe("fixture.inspect", "cli");
  expect(await catalog.invoke(second.id, "cli", {}, second.revision)).toEqual({ generation: 2 });
  expect(invokes).toBe(2);
  await catalog.close();
  expect(closes).toBe(2);
});

test("Catalog performs one shared read handshake after transport loss and never replays a write", async () => {
  let loads = 0, reads = 0, writes = 0, closes = 0;
  const source = { id: "handshake", machine: "handshake-machine", protocol: "mcp" as const,
    url: "https://example.test/mcp", allow: {
      inspect: { surface: "cli" as const, effect: "read" as const },
      update: { surface: "cli" as const, effect: "write" as const },
    } };
  const catalog = new Catalog([source], async () => {
    loads++;
    const generation = loads;
    return {
      actions: [
        { name: "inspect", description: "inspect", input: { type: "object", properties: {}, additionalProperties: false },
          invoke: async () => { reads++; if (generation === 1) throw new Fault("TRANSPORT_ERROR"); return { generation }; } },
        { name: "update", description: "update", input: { type: "object", properties: {}, additionalProperties: false },
          invoke: async () => { writes++; throw new Fault("TRANSPORT_ERROR"); } },
      ],
      close: async () => { closes++; },
    };
  });
  await catalog.open();
  const read = catalog.describe("handshake.inspect", "cli");
  expect(await catalog.invoke(read.id, "cli", {}, read.revision)).toEqual({ generation: 2 });
  expect(reads).toBe(2);
  expect(catalog.connectionStatus()).toMatchObject({ state: "ready", epoch: 2, open: true });
  const write = catalog.describe("handshake.update", "cli");
  await expect(catalog.invoke(write.id, "cli", {}, write.revision, "approved")).rejects.toMatchObject({ code: "RECONNECT_REQUIRED" });
  expect(writes).toBe(1);
  expect(loads).toBe(3);
  expect(closes).toBe(2);
  await catalog.close();
  expect(closes).toBe(3);
});

test("resource-only and prompt-only MCP sources keep their independent surfaces", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const body = await request.json().catch(() => ({})) as any;
    const reply = (result: any) => Response.json({ id: body.id, jsonrpc: "2.0", result }, {
      headers: { "mcp-session-id": "resources-only" },
    });
    if (body.method === "initialize") return reply({ protocolVersion: "2025-11-25", capabilities: {
      tools: {}, resources: { subscribe: true }, prompts: {},
    } });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list") return reply({ tools: [] });
    if (body.method === "resources/list") return reply({ resources: [
      { uri: "memo://only", name: "only" }, { uri: "memo://hidden", name: "hidden" },
    ] });
    if (body.method === "resources/read") return reply({ contents: [{ uri: body.params.uri, text: "resource-only" }] });
    if (body.method === "resources/subscribe" || body.method === "resources/unsubscribe") return reply({});
    if (body.method === "prompts/list") return reply({ prompts: [
      { name: "summarize", description: "summarize" }, { name: "hidden", description: "hidden" },
    ] });
    if (body.method === "prompts/get") return reply({ messages: [{ role: "user", content: { type: "text", text: "prompt-only" } }] });
    return new Response(null, { status: 404 });
  }});
  const source = { id: "knowledge", machine: "design.app", protocol: "mcp" as const,
    url: `http://127.0.0.1:${server.port}/mcp`, allow: {},
    surfaces: { resources: { surface: "native" as const, allow: ["memo://only"] },
      prompts: { surface: "cli" as const, allow: ["summarize"] } } };
  const catalog = new Catalog([source]);
  try {
    await catalog.open();
    expect(catalog.list("native")).toEqual([]);
    expect(catalog.list("cli")).toEqual([]);
    expect(catalog.resources("native").map(item => item.uri)).toEqual(["memo://only"]);
    expect(catalog.resources("cli")).toEqual([]);
    expect(catalog.prompts("cli").map(item => item.name)).toEqual(["summarize"]);
    expect(catalog.prompts("native")).toEqual([]);
    expect(await catalog.readResource("memo://only", "native")).toMatchObject({ contents: [{ text: "resource-only" }] });
    expect(() => catalog.readResource("memo://only", "cli")).toThrow("RESOURCE_NOT_FOUND");
    expect(await catalog.getPrompt("summarize", {}, "cli")).toMatchObject({ messages: [{ content: { text: "prompt-only" } }] });
    expect(() => catalog.getPrompt("summarize", {}, "native")).toThrow("PROMPT_NOT_FOUND");
    const promptsOnly = new Catalog([{ ...source, surfaces: { prompts: "cli" as const } }]);
    await promptsOnly.open();
    try {
      expect(promptsOnly.resources()).toEqual([]);
      expect(promptsOnly.prompts().map(item => item.name)).toEqual(["summarize", "hidden"]);
      expect(() => promptsOnly.readResource("memo://only")).toThrow("RESOURCE_NOT_FOUND");
    } finally { await promptsOnly.close(); }
    await expect(new Catalog([{ ...source, surfaces: { resources: "native" as const } }],
      async () => ({ actions: [] })).open()).rejects.toMatchObject({ code: "RESOURCE_SURFACE_UNAVAILABLE" });
  } finally {
    await catalog.close();
    server.stop(true);
  }
});

test("Inside MCP processes cancellation notifications while a tool call is pending", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-inside-cancel-"));
  const contract = join(root, "contract");
  mkdirSync(contract, { recursive: true });
  writeFileSync(join(contract, "mcp2cli.mjs"), readFileSync(join(import.meta.dir, "../src/inside-client.mjs"), "utf8"));
  writeFileSync(join(contract, "machine.mjs"), `
export async function request(op, args, { signal } = {}) {
  if (op === "slow.internal") {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5000);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
    });
  }
  if (op === "capability.list") return [{ id: "slow.read", description: "slow", effect: "read", revision: "r1" }];
  if (op === "capability.describe") return { id: args.id, effect: "read", revision: "r1", inputSchema: { type: "object", properties: {}, additionalProperties: false } };
  if (op === "capability.resource.list") return [{ uri: "memo://example", name: "example", mimeType: "text/plain" }];
  if (op === "capability.resource.read") return { contents: [{ uri: args.uri, mimeType: "text/plain", text: "hello" }] };
  if (op === "capability.resource.subscribe" || op === "capability.resource.unsubscribe") return {};
  if (op === "capability.prompt.list") return [{ name: "summarize", description: "Summarize", arguments: [{ name: "text", required: true }] }];
  if (op === "capability.prompt.get") return { description: "Summarize", messages: [{ role: "user", content: { type: "text", text: args.arguments.text } }] };
  return { id: args.id, protocol: "mcp", revision: "r1", status: "returned", data: { content: [{ type: "text", text: "done" }] } };
}
`);
  const child = Bun.spawn([process.execPath, join(contract, "mcp2cli.mjs"), "serve"], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe", env: {
      ...process.env,
      MAO_INSIDE_CHANNEL: "native-test",
      MAO_PERCEPTION_TOOLS: JSON.stringify([{ name: "slow.internal", description: "slow", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } }]),
    }, windowsHide: true,
  });
  try {
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/list", params: {} }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "memo://example" } }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "prompts/list", params: {} }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "summarize", arguments: { text: "hello" } } }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 6, method: "resources/subscribe", params: { uri: "memo://example" } }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "resources/unsubscribe", params: { uri: "memo://example" } }) + "\n");
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "slow.internal", arguments: {} } }) + "\n");
    await new Promise(resolve => setTimeout(resolve, 50));
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 8 } }) + "\n");
    child.stdin!.end();
    const output = await new Response(child.stdout).text();
    await child.exited;
    const replies = output.trim().split("\n").map(line => JSON.parse(line));
    expect(replies.find(item => item.id === 2)).toMatchObject({ result: { resources: [{ uri: "memo://example" }] } });
    expect(replies.find(item => item.id === 3)).toMatchObject({ result: { contents: [{ text: "hello" }] } });
    expect(replies.find(item => item.id === 4)).toMatchObject({ result: { prompts: [{ name: "summarize" }] } });
    expect(replies.find(item => item.id === 5)).toMatchObject({ result: { messages: [{ content: { text: "hello" } }] } });
    expect(replies.find(item => item.id === 8)).toMatchObject({ error: { code: -32800 } });
  } finally {
    child.kill();
    await child.exited.catch(() => {});
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("Foreman MRL projects only the assigned unit and rejects ambiguous, unbounded and missing routes", () => {
  const source = `module routing.
    @input rel unit(id: string).
    rel surface(work: string, source: string, tool: string, route: string).
    rel proposal(provider: string, tool: string, route: string).
    surface("a","design","read","native").
    surface("b","design","read","cli").
    proposal(S,T,R) :- unit(U), surface(U,S,T,R).`;
  expect(foremanProjection({mrl:source},"a")).toEqual({"design.read":"native"});
  expect(foremanProjection({mrl:source},"b")).toEqual({"design.read":"cli"});
  expect(()=>foremanProjection({mrl:source},"missing")).toThrow();
  expect(()=>foremanProjection({mrl:source+'\nsurface("a","design","read","cli").'},"a")).toThrow("AMBIGUOUS_PROJECTION");
  expect(()=>foremanProjection({mrl:source.repeat(300)},"a")).toThrow();
  expect(()=>foremanProjection({mrl:source+'invalid('},"a")).toThrow();
});

test("Foreman MRL can independently route resource and prompt surfaces", () => {
  const source = `module routing.
    @input rel unit(id: string).
    rel route(work: string, source: string, tool: string, surface: string).
    rel proposal(provider: string, tool: string, surface: string).
    route("a", "knowledge", "resource:memo", "native").
    route("a", "knowledge", "prompt:summarize", "cli").
    proposal(S, T, R) :- unit(U), route(U, S, T, R).`;
  expect(foremanProjection({mrl: source}, "a")).toEqual({
    resources: { knowledge: { surface: "native", allow: ["memo"] } },
    prompts: { knowledge: { surface: "cli", allow: ["summarize"] } },
  });
});

import { applicationContract, applicationProvider, type ApplicationRecipe } from "../src/capabilities/application";
import { LocalDesktop,startCrossDesk } from "../src/crossdesk-local";
import type { AppGate } from "../src/capabilities/application-policy";
import type { Provider } from "../src/capabilities/common";

import {canonicalBytes,digestBytes} from "../src/legacy/foundation";

async function appFixture(synchronous:boolean, windows:boolean|"checkbox"=false,write=false,persistent=false) {
  const f=await fixture(synchronous,persistent);
  const counts={probes:0,settings:0,inputs:0,business:0};
  let enabled=false,epoch=1,frame=0,online=false,identity="doc-A",mismatch=false,unknownAfterEnable=false;
  let gate:AppGate="approved", drop=0,disabled=false,receipt="applied",queries=0;
  const inputSchema={type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false};
  const tools=["identity","inspect","history",...(write?["lookup"]:[])].map(name=>({name,description:name,inputSchema,annotations:{readOnlyHint:!write || name!=="history"}}));
  const expected=applicationContract(tools.map(t=>({name:t.name,description:t.name,input:inputSchema,
    binding:{version:"2025-11-25",readOnly:t.annotations.readOnlyHint},invoke:async()=>({})})));
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    if(req.method==="DELETE")return new Response(null,{status:204});
    const q=await req.json() as any;
    if(q.method==="initialize") counts.probes++;
    if (!online || drop>0) {drop=Math.max(0,drop-1);return new Response(null,{status:503});}
    const ok=(result:unknown)=>Response.json({id:q.id,jsonrpc:"2.0",result});
    if(q.method==="initialize")return ok({protocolVersion:"2025-11-25",capabilities:{tools:{}}});
    if(q.method==="notifications/initialized")return new Response(null,{status:202});
    if(q.method==="tools/list")return ok({tools:mismatch?tools.slice(0,2):tools});
    if(q.method==="tools/call"){
      if (q.params.name==="lookup") {
        queries++;
        return ok({content:[],structuredContent:{
          state:receipt==="unknown"?"unknown":"applied",key:q.params.arguments.id,
          identity:{document:receipt==="wrong"?"doc-B":identity},
          requestDigest:digestBytes(canonicalBytes(["history",q.params.arguments])),
          result:{content:[],structuredContent:{order:q.params.arguments.id}},
        }});
      }
      if (q.params.name!=="identity")counts.business++;
      if (write && q.params.name==="history")return new Response(null,{status:503});
      return ok({content:[],structuredContent:{document:identity}});
    }
    return new Response(null,{status:400});
  }});
  const child=windows ? Bun.spawn([process.env.MAO_CROSSDESK_TEST_WINDOW!,...(windows==="checkbox"?["--checkbox"]:[])],
    {stdin:"ignore",stdout:"pipe",stderr:"inherit",windowsHide:true}) : undefined;
  const [hwnd,pid,created]=child?new TextDecoder().decode((await child.stdout.getReader().read()).value).trim().split(" "):[];
  const desktop=new LocalDesktop({enable:async()=>process.env.MAO_CROSSDESK_TEST_HOST ?? "approved",disable(){}},path=>{
    if(child) {
      const pipe=startCrossDesk(path);
      return {...pipe,send:(op,args)=>{
        if(op==="input"||op==="enable_checkbox")counts.inputs++;
        if(windows==="checkbox" && op==="input") throw Error("generic input not permitted");
        return pipe.send(op,op==="bind"?{...args,window:{hwnd:Number(hwnd),pid:Number(pid),created}}:args);
      }};
    }
    return {exited:new Promise(()=>{}),close:async()=>{},send:async op=>{
      if(op==="grant"||op==="pause")epoch++;
      if(op==="input"){enabled=true;counts.inputs++;}
      if(op==="capture")return {ok:true,epoch,width:1,height:1,frame:++frame,format:"bgrx32",pixels:Buffer.from(enabled?[34,150,120,0]:[201,99,18,0]).toString("base64")};
      return {ok:true,epoch};
    }};
  });
  desktop.setRuntimeLifecycleHook(async () => {});
  const recipe:ApplicationRecipe={revision:"sha256:"+"c".repeat(64),contract:expected,
    identity:{name:"identity",input:{id:"current"},expected:{document:"doc-A"}},
    ...(write && {lookup:{name:"lookup",key:"id"}}),
    authorize:async()=>gate,enable:windows==="checkbox"?{type:"enable_checkbox",box:[20,96,140,120]}:{type:"text",text:"enable"},
    inspect:async observation=>{
      counts.settings++;
      if(disabled)return "disabled";
      if(windows==="checkbox") {
        const item=observation.elements.find(entry=>entry.role==="checkbox" && entry.box.join(",")==="20,96,140,120");
        if(!item?.enabled || typeof item.checked!=="boolean")return "unknown";
        if(item.checked) online=true;
        return item.checked?"enabled":"managed_off";
      }
      const pixel=[...observation.input.rgb.slice(0,3)].join(",");
      if(pixel==="120,150,34"){
        online=true;
        if(unknownAfterEnable){unknownAfterEnable=false;return "unknown";}
        return "enabled";
      }
      return pixel==="18,99,201"?"managed_off":"unknown";
    }};
  const applications={desktop:desktop.applicationBinding(),resolve:()=>recipe};
  if(write) f.binding.sources[0].allow.history.effect="write";
  f.binding.sources[0]={...f.binding.sources[0],url:"http://127.0.0.1:"+server.port,argv:undefined,
    application:{mode:"custom",template:"crossdesk_app_mcp",recipeRef:"test",revision:recipe.revision}};
  f.publish();
  const sessions:Array<NonNullable<Awaited<ReturnType<typeof prepareInside>>>>=[];
  const runtimeKinds:string[]=[];
  return {counts,desktop,runtimeKinds,queries:()=>queries,receipt(value:string){receipt=value;},
    unknownNextInspection(){unknownAfterEnable=true;},
    async restart(){
      for(const session of sessions)await session.close();
      sessions.length=0;
      await f.restart();
    },
    async changes(){return f.options.store.db.query<{status:string}>(
      "SELECT status FROM application_changes ORDER BY ordinal").all();},
    async lifecycle(){
      const events = await f.options.store.eventsAfter();
      return events.filter(event => event.type === "application.lifecycle").map(event => event.data as Record<string, unknown>);
    },
    approve(preview:any,id="reviewed") {
      f.binding.approvals.length=0;
      const attempt=f.options.attempt;
      f.binding.approvals.push({id,operation:"inside.history",inputDigest:preview.inputDigest,
        revision:preview.revision,unitRunId:attempt.id,attempt:attempt.attempt});
      f.publish();
    },async open(){
    const session=(await prepareInside({...f.options,applications,runtime:{
      machineId:"producer",
      transition:async()=>({}),
      acquire:async(_machineId,kind,_releaseId,configurationRef)=>{
        runtimeKinds.push(kind);
        return {generation:0,configurationRef:configurationRef!,ready:async()=>{},stop:async()=>{}};
      },
    }}))!;
    sessions.push(session);
    return session;
  },setGate(value:AppGate){gate=value;},userOff(){disabled=true;},connect(){online=true;},
    drift(){mismatch=true;},switchDocument(){identity="doc-B";},disconnect(){online=false;enabled=false;},transient(){drop=1;},
    async close(){
      for(const session of sessions)await session.close();
      await desktop.disable();
      if(child && child.exitCode===null)child.kill();
      if(child)await child.exited;
      server.stop(true);await f.close();
    }};
}

const inspectApp={surface:"cli",id:"inside.history",input:{id:"current"}};

test("application provider closes a registered CrossDesk bridge when handshake fails", async()=>{
  let closeCount=0;
  let registered:Provider|undefined;
  let cleared:string|undefined;
  const action={name:"identity",description:"identity",input:{type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false},
    binding:{readOnly:true},invoke:async()=>{throw new Fault("IDENTITY_FAILED");}};
  const bridge:Provider={actions:[action],close:async()=>{closeCount++;}};
  const recipe:ApplicationRecipe={revision:"sha256:"+"d".repeat(64),contract:applicationContract([action]),
    identity:{name:"identity",input:{id:"current"},expected:{document:"doc-A"}},authorize:async()=>"approved",
    inspect:async()=>"enabled",enable:{type:"enable_checkbox",box:[0,0,1,1]},provider:async()=>bridge};
  const state={surfaceId:"surface",sourceGeneration:"generation",controlDomain:"desktop",authorityEpoch:1};
  const proxy:Provider={actions:[{...action,invoke:async()=>{throw new Fault("IDENTITY_FAILED");}}]};
  const desktop={
    source:()=>state,
    observe:async()=>({input:{width:1,height:1,rgb:new Uint8Array([0,0,0])},sourceSequence:1,sourceGeneration:state.sourceGeneration,independent:true,elements:[]}),
    open:async()=>({read:async()=>({input:{width:1,height:1,rgb:new Uint8Array([0,0,0])},sourceSequence:1,sourceGeneration:state.sourceGeneration,independent:true,elements:[]}),dispatch:async()=>true,close:async()=>{}}),
    operate:async(_generation:string,_epoch:number,work:()=>Promise<unknown>)=>work(),
    registerApplicationProvider:(id:string,provider:Provider)=>{registered=provider; expect(id).toBe("identity");},
    clearApplicationProvider:(id:string)=>{cleared=id;throw new Error("host revoke failed");},
    applicationCatalog:{provider:async(id:string)=>{expect(id).toBe("identity");expect(registered).toBe(bridge);return proxy;},discover:async()=>{throw new Error("unused");},callTool:async()=>({})},
  };
  const source={id:"app",machine:"desktop",protocol:"mcp" as const,allow:{identity:{effect:"read" as const,surface:"cli" as const}},
    application:{mode:"custom" as const,template:"crossdesk_app_mcp" as const,recipeRef:"test",revision:recipe.revision}};
  await expect(applicationProvider(source,{host:{desktop:desktop as any,resolve:()=>recipe},scope:{businessSystemId:"business",operatorId:"operator",machineId:"machine",unitRunId:"run",attempt:1},
    remaining:2,pendingChanges:[],confirmPending:async()=>0,reserve:async()=>async()=>{},active:async()=>{},record:async()=>{}})).rejects.toMatchObject({code:"IDENTITY_FAILED"});
  expect(cleared).toBe("identity");
  expect(closeCount).toBe(1);
  await expect(applicationProvider(source,{host:{desktop:desktop as any,desktopForMachine:()=>undefined,resolve:()=>recipe},scope:{businessSystemId:"business",operatorId:"operator",machineId:"machine",unitRunId:"run",attempt:1},
    remaining:2,pendingChanges:[],confirmPending:async()=>0,reserve:async()=>async()=>{},active:async()=>{},record:async()=>{}})).rejects.toMatchObject({code:"APPLICATION_MACHINE_UNAVAILABLE"});
  await expect(applicationProvider(source,{host:{desktop:{source:()=>undefined} as any,desktopForMachine:()=>desktop as any,resolve:()=>recipe},scope:{businessSystemId:"business",operatorId:"operator",machineId:"machine",unitRunId:"run",attempt:1},
    remaining:2,pendingChanges:[],confirmPending:async()=>0,reserve:async()=>async()=>{},active:async()=>{},record:async()=>{}})).rejects.toMatchObject({code:"IDENTITY_FAILED"});
});

test("managed application MCP reconnects, repairs only reviewed drift and blocks after human takeover",{timeout:30_000},async()=>{
  for(const synchronous of [true,false]){
    const app=await appFixture(synchronous);
    try {
      await app.desktop.enable();
      const session=await app.open();
      expect(app.runtimeKinds).toContain("application_mcp");
      expect(app.counts).toMatchObject({settings:2,inputs:1,probes:3});
      expect(await session.handle("capability.call",inspectApp)).toMatchObject({data:{structuredContent:{document:"doc-A"}}});
      app.transient();
      expect(await session.handle("capability.call",inspectApp)).toMatchObject({status:"returned"});
      expect(app.counts.inputs).toBe(1);
      const tab=app.desktop.tab()!;
      const current=async()=>true;
      const {token}=await app.desktop.claim(tab.accountId,tab.id,current);
      await expect(session.handle("capability.call",inspectApp)).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
      await app.desktop.finishControl(tab.accountId,tab.id,token,"handback",current);
      await expect(session.handle("capability.call",inspectApp)).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
      const revalidated=await app.open();
      app.switchDocument();
      await expect(revalidated.handle("capability.call",inspectApp)).rejects.toMatchObject({code:"APPLICATION_HELD"});
      expect(app.counts.business).toBe(2);
    } finally {await app.close();}
  }
});

test("application MCP refuses human opt-out, missing approval and schema drift without changing settings",{timeout:30_000},async()=>{
  const app=await appFixture(true);
  try{
    await app.desktop.enable();
    for(const gate of ["revoked","disabled","human","unavailable"] as const) {
      app.setGate(gate);
      await expect(app.open()).rejects.toMatchObject({code:"APPLICATION_HELD"});
    }
    app.setGate("approved");
    app.userOff();
    await expect(app.open()).rejects.toMatchObject({code:"APPLICATION_DISABLED"});
    app.connect();
    app.drift();
    await expect(app.open()).rejects.toMatchObject({code:"APPLICATION_SCHEMA_CHANGED"});
    expect(app.counts.inputs).toBe(0);
    expect(app.counts.business).toBe(0);
  }finally{await app.close();}
});

if(process.platform==="win32" && process.env.MAO_CROSSDESK_TEST_WINDOW && process.env.MAO_CROSSDESK_TEST_HOST){
  if(process.env.MAO_CROSSDESK_TEST_CHECKBOX==="1") test("native checkbox state alone verifies a CrossDesk application configuration before MCP production",{timeout:25_000},async()=>{
    const app=await appFixture(true,"checkbox");
    try {
      await app.desktop.enable();
      const session=await app.open();
      expect(await session.handle("capability.call",inspectApp)).toMatchObject({data:{structuredContent:{document:"doc-A"}}});
      expect(app.counts).toEqual({probes:3,settings:2,inputs:1,business:1});
      expect(await app.changes()).toEqual([{status:"confirmed"}]);
    }finally{await app.close();}
  });
  // @optional-acceptance requires the real Windows CrossDesk fixture pair.
  test("a CrossDesk Windows test window gates the real application MCP handshake and direct reads",{timeout:25_000},async()=>{
    const app=await appFixture(true,true);
    try{
      await app.desktop.enable();
      const session=await app.open();
      expect(await session.handle("capability.call",inspectApp)).toMatchObject({status:"returned"});
      expect(app.counts).toEqual({probes:3,settings:2,inputs:1,business:1});
    }finally{await app.close();}
  });
}

test("application repair can switch back from production and the change budget persists across sessions",{timeout:30000},async()=>{
  for(const synchronous of [true,false]) {
    const app=await appFixture(synchronous);
    try {
      await app.desktop.enable();
      const session=await app.open();
      expect(app.counts.inputs).toBe(1);
      app.disconnect();
      expect(await session.handle("capability.call",inspectApp)).toMatchObject({status:"returned"});
      expect(app.counts.inputs).toBe(2);
      app.disconnect();
      await expect(app.open()).rejects.toMatchObject({code:"APPLICATION_REVIEW_REQUIRED"});
      expect(app.counts.inputs).toBe(2);
    }finally{await app.close();}
  }
});

test("external application loop records CrossDesk configuration, MCP production, repair fallback and MCP resume",{timeout:30000},async()=>{
  for(const synchronous of [true,false]) {
    const app=await appFixture(synchronous);
    try {
      // The fixture is a real localhost JSON-RPC MCP service. CrossDesk is the
      // only configuration path, while the steady-state call is MCP-only.
      await app.desktop.enable();
      const first=await app.open();
      expect(await first.handle("capability.call",inspectApp)).toMatchObject({data:{structuredContent:{document:"doc-A"}}});
      expect(app.counts.inputs).toBe(1);
      app.disconnect();
      expect(await first.handle("capability.call",inspectApp)).toMatchObject({status:"returned"});
      expect(app.counts.inputs).toBe(2);
      const resumed=await app.open();
      expect(await resumed.handle("capability.call",inspectApp)).toMatchObject({data:{structuredContent:{document:"doc-A"}}});
      const lifecycle=await app.lifecycle();
      const signals=lifecycle.map(item=>item.signal).filter((value): value is string=>typeof value === "string");
       expect(signals.includes("online")).toBe(true);
       expect(signals.includes("offline")).toBe(true);
       expect(signals.includes("managed_off")).toBe(true);
       expect(signals.includes("verified")).toBe(true);
      expect(lifecycle.some(item=>item.mode === "configure")).toBe(true);
      expect(lifecycle.some(item=>item.mode === "operate")).toBe(true);
      expect((await app.changes()).every(item=>item.status === "confirmed")).toBe(true);
      await resumed.close();
    } finally { await app.close(); }
  }
});

test("a restarted application-MCP supervisor reconciles a pending setting receipt without replay",{timeout:30_000},async()=>{
  for(const synchronous of [true,false]) for(const desiredState of ["enabled","managed_off","human"] as const) {
    const app=await appFixture(synchronous,false,false,true);
    try {
      await app.desktop.enable();
      app.connect();
      const first=await app.open();
      app.disconnect();
      app.unknownNextInspection();
      await expect(first.handle("capability.call",inspectApp)).rejects.toMatchObject({code:"APPLICATION_SETTING_UNKNOWN"});
      expect(app.counts.inputs).toBe(1);
      expect(await app.changes()).toEqual([{status:"pending"}]);
      if(desiredState==="managed_off")app.disconnect();
      if(desiredState==="human")app.setGate("human");
      await app.restart();
      const before=app.desktop.applicationBinding().source();
      if(desiredState==="enabled") {
        const resumed=await app.open();
        expect(app.counts.inputs).toBe(1);
        expect(await app.changes()).toEqual([{status:"confirmed"}]);
        await resumed.close();
      } else {
        await expect(app.open()).rejects.toMatchObject({
          code:desiredState==="human"?"APPLICATION_HELD":"APPLICATION_REVIEW_REQUIRED",
        });
        expect(app.counts.inputs).toBe(1);
        expect(await app.changes()).toEqual([{status:"pending"}]);
      }
      expect(app.desktop.applicationBinding().source()).toEqual(before);
    } finally {await app.close();}
  }
});

test("lost application replies can only read a receipt for the same key document and request",{timeout:30000},async()=>{
  for(const synchronous of [true,false]){
    const app=await appFixture(synchronous,false,true);
    try {
      await app.desktop.enable();
      app.connect();
      const session=await app.open();
      const preview=await session.handle("capability.call",{...inspectApp,dry:true});
      app.approve(preview);
      const firstCall={...inspectApp,apply:true,requestId:"reviewed",revision:(preview as any).revision};
      app.receipt("unknown");
      await expect(session.handle("capability.call",firstCall)).rejects.toMatchObject({code:"EFFECT_UNKNOWN"});
      expect(app.counts.business).toBe(1);
      app.approve(preview,"new-approval-for-same-order");
      const secondCall={...inspectApp,apply:true,requestId:"new-approval-for-same-order",revision:(preview as any).revision};
      app.receipt("wrong");
      const restored=await app.open();
      await expect(restored.handle("capability.call",secondCall)).rejects.toMatchObject({code:"EFFECT_UNKNOWN"});
      app.receipt("applied");
      expect(await restored.handle("capability.call",secondCall)).toMatchObject({data:{structuredContent:{order:"current"}}});
      await expect(restored.handle("capability.call",secondCall)).rejects.toMatchObject({code:"CAPABILITY_ALREADY_RESERVED"});
      expect(app.counts.business).toBe(1);
      expect(app.queries()).toBe(3);
      expect(app.counts.inputs).toBe(0);
    }finally{await app.close();}
  }
});
