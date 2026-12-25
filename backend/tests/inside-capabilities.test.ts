import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

async function fixture(synchronous: boolean) {
  const api = demo();
  const root = mkdtempSync(join(tmpdir(), "mao-catalog-test-"));
  mkdirSync(join(root,"capabilities"));
  const store = synchronous ? new SqliteStore(":memory:",":memory:") :
    await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"})));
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
  return {api, session, options, binding, publish, async close() {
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

test("host-approved writes reserve before dispatch and unknown effects stay fenced across restarts on both stores", {timeout:30_000}, async () => {
  for (const synchronous of [true,false]) {
    const f = await fixture(synchronous);
    try {
      const {store,attempt} = f.options;
      for (const id of ["demo", "fail"]) {
        const args = {surface:"cli",id:"orders.draft",input:{id,body:{title:"sample"}}};
        const preview = await f.session.handle("capability.call",{...args,dry:true}) as any;
        expect(preview.dispatched).toBe(false);
        await expect(f.session.handle("capability.call",{...args,apply:true,requestId:id})).rejects.toMatchObject({code:"WRITE_REQUIRES_APPROVAL"});
        f.binding.approvals.push({id,operation:args.id,unitRunId:attempt.id,attempt:attempt.attempt,
          inputDigest:preview.inputDigest,revision:preview.revision});
        f.publish();
        if (id==="demo") expect(await f.session.handle("capability.call",args)).toMatchObject({data:{id,draft:"sample"}});
        else await expect(f.session.handle("capability.call",args)).rejects.toMatchObject({code:"EFFECT_UNKNOWN"});
        const next = (await prepareInside(f.options))!;
        try { await expect(next.handle("capability.call",args)).rejects.toMatchObject({code:"CAPABILITY_ALREADY_RESERVED"}); }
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
