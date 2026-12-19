import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import type { OfficialSpawn } from "../src/harness";
import { createAsyncApp } from "../src/async-server";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { createForemanConversation } from "../src/foreman-sessions";
import { productionArguments } from "../src/production-arguments";
import { architectureSchemaHelp, readBusinessArchitecture } from "../src/production-architecture";
import { inspectDeliveryHistory } from "../src/production-history";
import { captureAuthoredProjectSource } from "../src/authored-project-source";
import { SqliteStore } from "../src/db";

function client(root: string) {
  let index = 0;
  return async (op: string, args: Record<string, unknown>) => {
    const id = "r-" + (++index).toString(16).padStart(32, "0");
    const path = join(root, "requests", id + ".json");
    await Bun.write(path + ".part", JSON.stringify({ id, op, args }));
    renameSync(path + ".part", path);
    const response = join(root, "responses", id + ".json");
    for (let i = 0; i < 300 && !existsSync(response); i++) await new Promise(done => setTimeout(done, 10));
    return JSON.parse(await Bun.file(response).text());
  };
}

function unit(stageKey: string, primaryOperatorId: string, primaryMachineId: string) {
  return { unitId: "unit:" + stageKey, stageKey, name: stageKey, purpose: "capture value", primaryOperatorId, primaryMachineId,
    inputs: [], outputs: [{ portId: "captured", artifactKind: "captured", phaseKey: "capture", schema: {}, acceptance: {} }],
    automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true },
    retryBoundary: "unit", archivePolicy: "retain" };
}

test("named Foreman graph writes retain competing proposals and revalidate catalog changes on both stores",{timeout:45000},async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-graph-coordination-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    const store=await app.store;
    const mailboxes:ReturnType<typeof openForemanMailbox>[]=[];
    const api=async(path:string,body?:object)=>{
      const r=await app.fetch(new Request("http://localhost/api/v1/"+path,body?{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{}));
      return await r.json() as any;
    };
    try {
      const systemId=(await store.createBusinessSystem({name:"Shared factory"})).id;
      for(const kind of ["operator","machine"] as const)
        await store.createBusinessUnit({businessSystemId:systemId,id:kind,name:kind,kind,status:"ready",metadata:{}});
      const chat=async(name:string)=>{
        const sessionId=name==="default"?undefined:await createForemanConversation(store.db,store.timestamp(),name,{businessSystemId:systemId});
        const inboxId=(await store.enqueueForemanTalk({body:name,metadata:{foreman_session_id:sessionId,business_system_id:systemId}})).envelope.id;
        const claimToken="test-"+name;
        expect(await store.claimForemanMessage(inboxId,claimToken)).toBeTruthy();
        const mailbox=openForemanMailbox({inboxId,systems:new Set([systemId]),projectSystem:()=>undefined,
          graphOwner:{sessionId,claimToken},ownsClaim:()=>store.ownsForemanClaim(inboxId,claimToken),canWrite:()=>true},
          async request=>app.fetch(request));
        mailboxes.push(mailbox);
        return {ask:client(mailbox.root),sessionId,mailbox};
      };
      const a=await chat("A"),b=await chat("B");
      const graph=(label:string)=>({nodes:[{id:"operator",type:"operator",label}],edges:[],accountId:"NEVER-RETAIN",password:"NEVER-RETAIN"});
      const submit=(label:string)=>b.ask("business.graph",{systemId,graph:graph(label)});
      expect(await submit("no preview")).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_READ_REQUIRED"}});
      const observe=async()=>Promise.all([a,b].map(({ask})=>ask("business.architecture",{systemId})));
      const [before,other]=await observe();
      expect(before.result.graphBaseRevision).toBe(other.result.graphBaseRevision);
      expect(await a.ask("business.graph",{systemId,graph:graph("accepted")})).toMatchObject({ok:true});
      let first=(await store.listGraphReleases(systemId))!.activeReleaseId;
      expect(first).toBeTruthy();
      expect(await b.ask("business.graph",{systemId,expectedRevision:"invented",graph:graph("bad")})).toMatchObject({
        ok:false,error:{code:"BUSINESS_GRAPH_READ_REQUIRED"}});
      expect((await api("conflicts")).conflicts).toHaveLength(0);
      const rejected=await submit("contender");
      expect(rejected).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
      expect((await submit("contender")).error).toEqual(rejected.error);
      expect(b.mailbox.operationCount).toBe(0);
      const {candidate,conflictId}=rejected.error.detail;
      const cases=(await api("conflicts")).conflicts;
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({id:conflictId,resourceId:"production:"+systemId,generation:1,candidates:[candidate],state:"open"});
      expect(cases[0].sessionId).toStartWith("arb-");
      expect((await store.getForemanMessage(cases[0].inboxId))?.status).toBe("queued");
      const revision=await api("revisions/"+candidate+"?path=proposal.json");
      expect(revision.files["proposal.json"]).toContain("contender");
      expect(JSON.stringify([revision,cases])).not.toContain("NEVER-RETAIN");
      expect(JSON.stringify((await store.db.query("SELECT * FROM management_intents").all()))).not.toContain("contender");
      const resolve=async(id:string,selected:string)=>{
        const {result}=await api("conflicts/"+id+"/claim",{requestId:"claim-"+id});
        const decision=await api("conflicts/"+id+"/decide",{requestId:"adopt-"+id,expectedGeneration:result.generation,
          token:result.token,candidate:selected,decision:"adopt"});
        expect(decision.result).toMatchObject({state:"resolved",head:null});
      };
      await resolve(conflictId,candidate);
      expect((await store.listGraphReleases(systemId))!.activeReleaseId).toBe(first);
      const legacy=await chat("default");
      expect((await legacy.ask("business.units",{systemId})).ok).toBe(true);
      const old=first;
      expect(await a.ask("business.graph",{systemId,graph:graph("published-again")})).toMatchObject({ok:true});
      first=(await store.listGraphReleases(systemId))!.activeReleaseId;
      expect(first).not.toBe(old);
      const oldGraph=await legacy.ask("business.graph",{systemId,graph:graph("legacy")});
      expect(oldGraph).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
      const rollback=await legacy.ask("business.graph.release.rollback",{systemId,releaseId:old});
      expect(rollback).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION",detail:{conflictId:oldGraph.error.detail.conflictId}}});
      expect(rollback.error.detail.candidate).not.toBe(oldGraph.error.detail.candidate);
      await resolve(rollback.error.detail.conflictId,rollback.error.detail.candidate);
      expect((await store.listGraphReleases(systemId))!.activeReleaseId).toBe(first);
      const args={systemId,unitId:"operator"};
      const script=(await legacy.ask("business.script.get",args)).result;
      expect(script.baseRevision).toStartWith("sha256:");
      const scriptApi=async(source:string,expectedRevision:string)=>{
        const r=await app.fetch(new Request("http://localhost/api/v1/business-systems/"+systemId+"/units/operator/script",{
          method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({source,expectedRevision})}));
        return {status:r.status,data:await r.json() as any};
      };
      expect(await a.ask("business.script.update",{...args,source:"const version=1;"})).toMatchObject({ok:true});
      const contender={...args,source:"const version=2; // Bearer synthetic-private"};
      const stale=await scriptApi(contender.source,"forged");
      expect(stale.status).toBe(409);
      expect(stale.data.conflictId).toBeUndefined();
      const scriptConflict=await legacy.ask("business.script.update",contender);
      expect(scriptConflict).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
      expect(await scriptApi(contender.source,script.baseRevision)).toMatchObject({status:409,data:scriptConflict.error.detail});
      expect((await legacy.ask("business.script.update",contender)).error).toEqual(scriptConflict.error);
      const proof=await api("revisions/"+scriptConflict.error.detail.candidate+"?path=proposal.json");
      expect(proof.files["proposal.json"]).toContain("version=2");
      expect(proof.files["proposal.json"]).not.toContain("synthetic-private");
      await resolve(scriptConflict.error.detail.conflictId,scriptConflict.error.detail.candidate);
      expect(await legacy.ask("business.script.get",args)).toMatchObject({ok:true,result:{source:"const version=1;"}});
      expect(await legacy.ask("business.script.update",{...args,source:"const version=3;"})).toMatchObject({ok:true});
      const architecture=(name:string)=>({schemaVersion:"mao.business-architecture/1",revisionId:name,systemId,
        units:[unit("one","operator","machine")],conversions:[],systemInputs:[],systemOutputs:[]});
      const [,view]=await observe();
      await store.updateBusinessUnitMetadata(systemId,"machine",{marker:"new-dependency"});
      const moved=await b.ask("business.graph",{systemId,architecture:architecture("changed"),expectedRevision:view.result.baseRevision});
      expect(moved).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
      expect((await store.listGraphReleases(systemId))!.activeReleaseId).toBe(first);
      await resolve(moved.error.detail.conflictId,moved.error.detail.candidate);
      await observe();
      expect(await a.ask("business.graph",{systemId,architecture:architecture("winner")})).toMatchObject({ok:true});
      expect(await b.ask("business.graph",{systemId,architecture:architecture("other")})).toMatchObject({
        ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
      expect(readBusinessArchitecture((await store.getBusinessSystem(systemId))!)?.revisionId).toBe("winner");
    } finally {
      for(const mailbox of mailboxes){await mailbox.stop();mailbox.remove();}
      await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});
    }
  }
});

test("async named Foreman stores a rejected graph and its review in the original mailbox transaction",{timeout:25000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-graph-turn-"));
  let run:(ask:ReturnType<typeof client>)=>Promise<void>;
  let calls=0;
  let failure:unknown;
  const spawn:OfficialSpawn=async(_args,options)=>{
    if(calls++===0)try{await run(client(options.foremanMailbox!));}catch(error){failure=error;}
    return {stdout:new Response(JSON.stringify({type:"result",result:"checked"})+"\n").body!,kill(){}};
  };
  const app=createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},ensureRuntime:async()=>{},spawn});
  try {
    const store=await app.store;
    await store.saveHarnessProfile({role:"foreman",runtime:"claude-code",model:"fixture",mode:"session",
      baseUrl:"",image:"registry.example/foreman@sha256:"+"a".repeat(64)});
    const systemId=(await store.createBusinessSystem({name:"Atomic graph"})).id;
    await store.createBusinessUnit({id:"machine",kind:"machine",name:"Machine",metadata:{},status:"ready",businessSystemId:systemId});
    const sessionId=await createForemanConversation(store.db,store.timestamp(),"Session",{businessSystemId:systemId});
    const {envelope}=await store.enqueueForemanTalk({body:"Edit",metadata:{foreman_session_id:sessionId,business_system_id:systemId}});
    run=async ask=>{
      expect((await ask("business.architecture",{systemId})).ok).toBe(true);
      await store.updateBusinessUnitMetadata(systemId,"machine",{dependency:"changed"});
      const graph={nodes:[{id:"machine",type:"machine"}],edges:[]};
      expect(await ask("business.graph",{systemId,graph})).toMatchObject({ok:false,error:{code:"BUSINESS_GRAPH_COMPETITION"}});
    };
    await app.recoverQueuedWork();
    for(let i=0;i<700;i++){
      if(["done","failed"].includes((await store.getForemanMessage(envelope.id))?.status??""))break;
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    if(failure)throw failure;
    expect(await store.getForemanMessage(envelope.id)).toMatchObject({status:"done",businessStatus:"no_change"});
    const [item]=await store.db.query("SELECT * FROM management_conflicts WHERE resource_id=?").all("production:"+systemId);
    expect(item.session_id).toStartWith("arb-");
    const [receipt]=await store.db.query("SELECT reply FROM foreman_mailbox_receipts WHERE message_id=?").all(envelope.id);
    expect(JSON.parse(receipt.reply).result).toMatchObject({status:"conflict",conflictId:item.id,candidate:JSON.parse(item.candidates)[0]});
    expect((await store.listGraphReleases(systemId))?.activeReleaseId).toBeNull();
  } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
});

test("Foreman can replace an intake placeholder but cannot republish a primary Machine without its required products", { timeout: 15000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-machine-publication-"));
    let publishMachine!: (ask: ReturnType<typeof client>) => Promise<void>;
    let failure: unknown;
    const spawn: OfficialSpawn = async (_args, options) => {
      try { await publishMachine(client(options.foremanMailbox!)); }
      catch (error) { failure = error; }
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", result: "checked" }) + "\n"));
        controller.close();
      } }), kill() {} };
    };
    const app = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {}, spawn });
    const store = await app.store;
    const { id: systemId } = await store.createBusinessSystem({ name: "Capture" });
    await Bun.write(join(root, "source", "main.ts"), 'export default () => ({ output: {}, products: [{kind: "captured"}] })');
    const snapshot = await captureAuthoredProjectSource(app.storage.blob, root, "source", false);
    if (store instanceof SqliteStore) store.recordIntakeUpload(snapshot.metadata.digest, snapshot.size);
    const project = store instanceof SqliteStore
      ? store.createIntake({ business_system_id: systemId, name: "Capture", portable_sources: [snapshot], skip_default_units: true })
      : await store.createIntake({ businessSystemId: systemId, name: "Capture", authoredSource: snapshot });
    publishMachine = async ask => {
      const publish = (product: string, unitId?: string) => ask("business.machine.publish", {
        systemId, projectId: project.id, sourceId: project.sources[0].id, name: "producer", entrypoint: "main.ts", unitId,
        tools: [{ name: "produce", entrypoint: "main.ts", productKinds: [product] }],
      });
      const invalid = await publish("captured", "machine");
      expect(invalid.ok).toBe(false);
      expect(invalid.error.message).toContain("省略 unitId");
      const created = await publish("captured");
      expect(created.ok).toBe(true);
      const primary = created.result.unitId;
      const architecture = { schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemId,
        units: [unit("capture", "operator", primary)], conversions: [], systemInputs: [], systemOutputs: [] };
      expect(await ask("business.graph", { systemId, architecture })).toMatchObject({
        ok: true, result: { validation: { machineReadiness: [{ ready: true, primaryMachineId: primary }] } },
      });
      const failure = await publish("unrelated", primary);
      expect(failure.ok).toBe(false);
      expect(failure.error.message).toContain("productKinds");
      expect((await store.getBusinessUnit(primary))?.metadata.authoredMachine).toMatchObject({ tools: [{ productKinds: ["captured"] }] });
      expect(await publish("captured", primary)).toMatchObject({ ok: true, result: { unitId: primary } });
    };
    try {
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
        baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      for (const kind of ["machine", "operator"] as const) await store.createBusinessUnit({
        businessSystemId: systemId, id: kind, name: kind, kind, status: "ready", projectId: project.id, metadata: {},
      });
      const { envelope } = await store.enqueueForemanTalk({ body: "publish", role: "system",
        metadata: { business_system_id: systemId, project_id: project.id } });
      if ("foreman" in app) await app.foreman.dispatch(envelope.id);
      else await app.recoverQueuedWork();
      for (let i = 0; i < 500; i++) {
        const item = await store.getForemanMessage(envelope.id);
        if (item?.status === "done" || item?.status === "failed") break;
        await new Promise(done => setTimeout(done, 10));
      }
      if (failure) throw failure;
      expect(await store.getForemanMessage(envelope.id)).toMatchObject({ status: "done", businessStatus: "applied" });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("project intake preserves published input contracts and shadow-controlled graph versions", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-intake-graph-"));
    const local = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const app = local ?? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      for (const kind of ["published", "shadow", "unreleased"]) {
        const unitId = "old-" + kind;
        const inputSchema = { type: "object", properties: { count: { type: "integer" } }, required: ["count"] };
        const graph = { nodes: [{ id: unitId, type: "operator" }], edges: [], inputSchema };
        const system = await store.createBusinessSystem({ name: kind, metadata: kind === "unreleased" ? { graph } : {} });
        await store.createBusinessUnit({ businessSystemId: system.id, name: unitId, id: unitId, kind: "operator", status: "ready", metadata: {} });
        if (kind === "published") {
          const release = await store.changeGraphRelease(system.id, { kind: "apply", graph, publicGraph: graph, updatedBy: "fixture" });
          expect(release.release).toBeDefined();
        } else if (kind === "shadow") {
          const draft = await store.changeGraphRelease(system.id, { kind: "draft", graph, offlineSamples: [{
            unitId, profileId: "operator:claude-code", runtime: "claude-code", model: "fixture-model",
            image: "local/offline@sha256:" + "a".repeat(64), network: "none", task: "offline", outputDigests: ["sha256:" + "b".repeat(64)],
          }] });
          expect(draft.release).toBeDefined();
        }
        const before = await store.listGraphReleases(system.id);
        if ("onboardProject" in store) await store.onboardProject({ name: "Extra", businessSystemId: system.id }, false);
        else store.createIntake({ name: "Extra", business_system_id: system.id });
        expect(await store.listProjects(system.id)).toHaveLength(1);
        expect(await store.listBusinessUnits(system.id)).toHaveLength(3);
        const current = (await store.getBusinessSystem(system.id))!.metadata.graph as typeof graph;
        if (kind !== "shadow") expect(current.inputSchema).toEqual(inputSchema);
        if (kind !== "unreleased") {
          expect(await store.listGraphReleases(system.id)).toEqual(before);
          expect(current.nodes.map(node => node.id)).toEqual([unitId]);
        }
      }
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("both stores open an unpublished graph and its revision together after another project arrives", async () => {
  const { graphForEditing } = await import("../../frontend/src/WorkareaGraphReleases.tsx" as string);
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-first-publication-"));
    const local = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const remote = local ? undefined : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    const app = local ?? remote!;
    try {
      const store = await app.store;
      const { id } = await store.createBusinessSystem({ name: "First publication" });
      const add = async (name: string) => local ? local.store.createIntake({ name, business_system_id: id })
        : (await remote!.store).onboardProject({ name, businessSystemId: id }, false);
      const request = async (path: string, body?: object, status?: number) => {
        const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + id + path, body && {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        }));
        if (status) expect(response.status).toBe(status);
        else expect(response.ok).toBe(true);
        return await response.json() as Record<string, any>;
      };
      const releases = "/graph/releases";
      await add("First");
      const previous = await request(releases);
      expect(previous.baseGraph.nodes).toHaveLength(2);
      await add("Second");
      const list = await request(releases);
      expect(list.activeReleaseId).toBeNull();
      expect(list.baseRevision).not.toBe(previous.baseRevision);
      expect((await request(releases, { graph: previous.baseGraph, expectedRevision: previous.baseRevision }, 409)).code).toBe("GRAPH_RELEASE_STALE");
      const units = await request("/units");
      const graph = graphForEditing(list, units.items ?? units);
      expect(graph.nodes).toHaveLength(4);
      expect(graph.edges).toHaveLength(2);
      expect(graph.nodes.some((node: { label: string }) => node.label === "Second")).toBe(true);
      expect(graphForEditing({ ...list, baseGraph: undefined }, [])).toBeUndefined();
      graph.nodes[0].label = "renamed";
      const draft = await request(releases, { graph, expectedRevision: list.baseRevision }, 201);
      await request(releases + "/" + draft.id + "/publish", {}, 200);
      const active = await request(releases);
      expect(active.baseGraph).toBeUndefined();
      expect(graphForEditing(active, [])).toEqual(draft.graph);
      const run = await request("/runs", { mode: "debug", dispatch: false });
      expect(await store.listUnitRuns(run.id)).toHaveLength(4);

      // Earlier metadata can include non-editor fields and text with a credential or local path.
      graph.nodes[0] = { ...graph.nodes[0], metadata: { password: "hidden" }, label: "token=hidden" };
      graph.edges[0].condition = "file:///hidden";
      await store.db.query("UPDATE business_systems SET metadata=? WHERE id=?")
        .run(JSON.stringify({ graph: { ...graph, inputs: [{ key: "hidden" }] } }), id);
      const safe = (await request(releases)).baseGraph;
      expect(JSON.stringify(safe)).not.toContain("hidden");
      expect(safe.nodes[0].metadata).toBeUndefined();
      expect(safe.inputs).toBeUndefined();
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("both stores bind ordinary runs only to their own matching published graph", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-ordinary-publication-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const request = async (path: string, body?: object) => {
        const response = await app.fetch(new Request("http://localhost/api/v1/business-systems" + path, body && {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        }));
        expect(response.ok).toBe(true);
        return await response.json() as Record<string, any>;
      };
      const system = await request("", { name: "Copied", metadata: { graphReleaseId: "missing", label: "keep" } });
      expect(system.metadata).toEqual({ label: "keep" });
      const path = "/" + system.id;
      const graph = { nodes: [{ id: "stage", type: "operator" }], edges: [] };
      await store.createBusinessUnit({ id: "stage", name: "Stage", kind: "operator", businessSystemId: system.id, status: "ready", metadata: {} });
      const launch = () => request(path + "/runs", { dispatch: false, mode: "debug", metadata: { graphReleaseId: "untrusted" } });
      expect((await launch()).metadata.graphReleaseId).toBeUndefined();

      await request(path + "/graph", { graph });
      const published = (await request(path + "/graph/releases")).activeReleaseId;
      expect(published).toBeTruthy();
      const original = await launch();
      expect(original.metadata.graphReleaseId).toBe(published);
      const draft = await request(path + "/graph/releases", { graph });
      const other = await store.createBusinessSystem({ name: "Other" });
      // Simulate earlier databases containing stale metadata, including an exact graph owned by another system.
      const replace = async (graphReleaseId: string, current: object) => {
        await store.db.query("UPDATE business_systems SET metadata=? WHERE id=?")
          .run(JSON.stringify({ graph: current, graphReleaseId }), system.id);
      };
      const checkIgnored = async () => {
        expect((await request(path + "/graph/releases")).activeReleaseId).toBeNull();
        expect((await request(path)).metadata.graphReleaseId).toBeUndefined();
        expect((await store.listBusinessSystems()).find(row => row.id === system.id)?.metadata.graphReleaseId).toBeUndefined();
        const run = await launch();
        expect(run.status).toBe("queued");
        expect(run.metadata.graphReleaseId).toBeUndefined();
      };
      await replace("missing", graph);
      await checkIgnored();
      await replace(draft.id, graph);
      await checkIgnored();
      await replace(published, { ...graph, inputs: [{ key: "order", type: "integer" }] });
      await checkIgnored();
      await replace(published, { edges: [], nodes: graph.nodes });
      expect((await launch()).metadata.graphReleaseId).toBe(published);
      await store.db.query("UPDATE business_graph_releases SET business_system_id=? WHERE id=?").run(other.id, published);
      await checkIgnored();
      const list = await request(path + "/graph/releases");
      const next = await request(path + "/graph/releases", { graph, expectedRevision: list.baseRevision });
      expect(next.baseRevision).toBe(list.baseRevision);
      expect((await store.getBusinessRun(original.id))?.metadata.graphReleaseId).toBe(published);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("both stores bind runs to the declared architecture and reject stale graph editors", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-graph-authority-"));
    const local = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const app = local ?? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id: systemId } = await store.createBusinessSystem({ name: "graph scope" });
      const base = "http://localhost/api/v1/business-systems/" + systemId;
      const request = async (path: string, body?: object) => {
        const response = await app.fetch(new Request(base + path, body && {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        }));
        return { status: response.status, data: await response.json() as Record<string, any> };
      };
      const releases = "/graph/releases";
      const graph = { nodes: [{ id: "a", type: "operator" }, { id: "b", type: "operator" }], edges: [] };
      const project = "createProject" in store ? await store.createProject({ businessSystemId: systemId, name: "graph" })
        : store.createIntake({ business_system_id: systemId, name: "graph", skip_default_units: true });
      const machineRef = "cas://sha256:" + "a".repeat(64);
      for (const id of ["a", "b", "m"]) await store.createBusinessUnit({
        businessSystemId: systemId, name: id, id, kind: id === "m" ? "machine" : "operator", status: "ready", projectId: project.id, metadata: {},
        ...(id === "m" && { machineRef, metadata: { authoredMachine: { sourceRef: machineRef, entrypoint: "produce.ts", access: "system" } } }),
      });
      const firstRevision = (await request(releases)).data.baseRevision;
      expect(firstRevision).toMatch(/^[a-f0-9]{64}$/);
      expect((await request("/graph", { graph, expectedRevision: firstRevision })).status).toBe(200);
      const initial = (await request(releases)).data;
      expect(initial.canEdit).toBe(true);
      const expectedRevision = initial.baseRevision;
      const candidate = { nodes: graph.nodes.slice(0, 1), edges: [] };
      const draft = await request(releases, { graph: candidate, expectedRevision });
      expect(draft).toMatchObject({ status: 201, data: { baseRevision: expectedRevision } });
      expect((await request(releases + "/" + draft.data.id + "/publish", {})).status).toBe(200);
      for (const path of [releases, "/graph", releases + "/" + initial.activeReleaseId + "/rollback"]) {
        expect(await request(path, { graph, expectedRevision })).toMatchObject({ status: 409, data: { code: "GRAPH_RELEASE_STALE" } });
      }
      const priorDraft = await request(releases, { graph, offlineSamples: [{
        unitId: "a", profileId: "operator:claude-code", runtime: "claude-code", model: "fixture-model",
        image: "local/offline@sha256:" + "a".repeat(64), network: "none", task: "offline", outputDigests: ["sha256:" + "b".repeat(64)],
      }] });
      expect(priorDraft.status).toBe(201);
      const claim = await store.claimGraphOfflineShadow(systemId, priorDraft.data.id);
      if (!claim.plan) throw new Error("expected an offline plan");
      const architecture = { schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemId,
        units: [unit("first", "a", "m"), unit("second", "b", "m")], conversions: [], systemInputs: [], systemOutputs: [] };
      const declared = await request("/graph", { architecture });
      expect(declared.status).toBe(200);
      const late = await store.saveGraphOfflineShadow(systemId, priorDraft.data.id, claim.attemptId, {
        digest: claim.plan.digest, state: "passed", cases: [],
      });
      expect(Boolean(late)).toBe(false);
      const list = (await request(releases)).data;
      expect(list.canEdit).toBe(false);
      expect(list.activeReleaseId).not.toBe(draft.data.id);
      const active = list.items.find((entry: { id: string }) => entry.id === list.activeReleaseId);
      expect(active.graph.productionArchitecture.revisionId).toBe("v1");
      expect(active.graph.nodes).toEqual((await request("/graph")).data.nodes);
      for (const path of [releases, "/graph", releases + "/" + priorDraft.data.id + "/publish",
        releases + "/" + draft.data.id + "/rollback", releases + "/" + priorDraft.data.id + "/shadow"]) {
        expect(await request(path, { graph: candidate })).toMatchObject({ status: 409, data: { code: "GRAPH_MANAGED_BY_ARCHITECTURE" } });
      }
      const run = (await request("/runs", {})).data;
      expect(run.metadata.graphReleaseId).toBe(active.id);
      expect((await store.listUnitRuns(run.id)).map(u => u.unitId).sort()).toEqual(["a", "b"]);
      const updated = await request("/graph", { architecture: { ...architecture, revisionId: "v2", units: architecture.units.slice(0, 1) },
        expectedRevision: declared.data.baseRevision });
      expect(updated.status).toBe(200);
      const nextId = (await request(releases)).data.activeReleaseId;
      expect(nextId).not.toBe(active.id);
      const next = (await request("/runs", {})).data;
      expect(next.metadata.graphReleaseId).toBe(nextId);
      expect((await store.listUnitRuns(next.id)).map(u => u.unitId)).toEqual(["a"]);
      expect((await store.getBusinessRun(run.id))?.metadata.graphReleaseId).toBe(active.id);
      expect((await store.listUnitRuns(run.id)).map(u => u.unitId).sort()).toEqual(["a", "b"]);
      // A migrated pre-contract run may only use its own frozen publication.
      await store.db.query("UPDATE unit_runs SET production_contract=NULL WHERE run_id=?").run(next.id);
      expect(await inspectDeliveryHistory(store, systemId)).toMatchObject([{ runId: next.id, reason: "recoverable" }]);
      // Legacy data could still point to an unrelated graph after an architecture change.
      await store.updateBusinessSystemMetadata(systemId, { productionArchitecture: architecture });
      expect((await request(releases)).data.activeReleaseId).toBeNull();
      const historical = (await request("/runs", {})).data;
      expect(historical.metadata.graphReleaseId).toBeUndefined();
      expect((await store.listUnitRuns(historical.id)).map(u => u.unitId).sort()).toEqual(["a", "b"]);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("manual port checks reject unusable forms and preserve unchanged historical material inputs", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const { id } = app.store.createBusinessSystem({ name: "Inputs" });
    const { example } = architectureSchemaHelp();
    const stage = { ...example.units[0], systemId: id };
    for (const kind of ["operator", "machine"] as const) app.store.createBusinessUnit({
      businessSystemId: id, id: kind === "operator" ? stage.primaryOperatorId : stage.primaryMachineId,
      name: kind, kind, status: "ready", metadata: {},
    });
    const preview = (architecture: object) => app.store.applyProductionSetup({ action: "validate", systemId: id, input: { architecture } });
    const original = { ...example, systemId: id, units: [stage] };
    const parameter = example.systemInputs[0];
    expect(preview(original).body).toMatchObject({ valid: true, parameters: [{ key: "inputText", required: true }] });
    for (const schema of [{ type: "string", enum: [] }, { type: "string", enum: [""] },
      { type: "string", maxLength: 0 }, { type: "integer", minimum: 1.2, maximum: 1.4 }, { type: "array" }]) {
      expect(preview({ ...original, systemInputs: [{ ...parameter, schema }],
        units: [{ ...stage, inputs: [{ ...stage.inputs[0], schema }] }] }).body)
        .toMatchObject({ valid: false, field: "systemInputs[0].schema" });
    }
    expect(preview({ ...original, systemInputs: [{ ...parameter, required: false }] }).body)
      .toMatchObject({ valid: false, field: "systemInputs[0].required" });
    const manual = { ...parameter, required: false };
    expect(preview({ ...original, systemInputs: [], units: [{ ...stage, inputs: [manual] }] }).body)
      .toMatchObject({ valid: false, field: "units[0].inputs[0]" });
    const source = { portId: "doc", materialKind: "document", schema: { type: "object" } };
    const legacy = { ...original, units: [{ ...stage, inputs: [source] }], systemInputs: [source] };
    expect(preview(legacy).body).toMatchObject({ valid: false, field: "systemInputs[0].schema" });
    app.store.updateBusinessSystemMetadata(id, { productionArchitecture: legacy });
    expect(preview({ ...legacy, units: [{ ...legacy.units[0], name: "Renamed" }] }).body)
      .toMatchObject({ valid: true, parameters: [], materialInputs: [{ portId: "doc", required: true }] });
    expect(preview({ ...legacy, systemInputs: [{ ...source, inputMode: "manual" }] }).body)
      .toMatchObject({ valid: false, field: "systemInputs[0].schema" });
  } finally {
    await app.shutdown();
  }
});

test("Foreman previews and publishes the same manual fields and cannot silently drop an input", { timeout: 20000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-setup-inputs-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    const store = await app.store;
    const { id: systemId } = await store.createBusinessSystem({ name: "Topic collection" });
    let status = 0;
    const mailbox = openForemanMailbox({ inboxId: "manual-inputs", systems: new Set([systemId]), projectSystem: () => undefined,
      ownsClaim: () => true, canWrite: () => true }, async request => {
      const response = await app.fetch(request);
      status = response.status;
      return response;
    });
    try {
      for (const kind of ["operator", "machine"] as const) await store.createBusinessUnit({
        businessSystemId: systemId, id: kind, name: kind, kind, status: "ready", metadata: {},
      });
      const ask = client(mailbox.root);
      const topic = { type: "string", title: "主题", minLength: 1 };
      const source = { portId: "source", materialKind: "source.document", required: true, schema: { type: "object" } };
      const graph = (properties: object) => {
        const input = { portId: "topic", materialKind: "search.topic", required: true,
          schema: { type: "object", properties, required: ["topic"] } };
        return { schemaVersion: "mao.business-architecture/1", revisionId: "collect", systemId,
          units: [{ ...unit("collect", "operator", "machine"), inputs: [input, source] }],
          conversions: [], systemInputs: [input, { ...source, inputMode: "material" }], systemOutputs: [] };
      };
      const invalid = graph({ topic, limit: { type: "integer" } });
      const validate = (architecture: object) => ask("business.architecture.validate", { systemId, architecture });
      const publish = (architecture: object, expectedRevision: string) => ask("business.graph", { systemId, architecture, expectedRevision });
      const rejected = await validate(invalid);
      expect(status).toBe(200);
      expect(rejected).toMatchObject({ ok: true, result: { valid: false, field: "systemInputs[0].schema" } });
      expect(rejected.result.hint).toContain("inputMode");
      const failure = { ok: false, error: { code: "BUSINESS_ARCHITECTURE_INVALID" } };
      expect(await publish(invalid, rejected.result.baseRevision)).toMatchObject(failure);
      expect(readBusinessArchitecture((await store.getBusinessSystem(systemId))!)).toBeUndefined();
      expect((await store.listGraphReleases(systemId))?.items).toHaveLength(0);
      expect(mailbox.operationCount).toBe(0);

      const architecture = graph({ topic });
      const preview = await validate(architecture);
      expect(preview).toMatchObject({ ok: true, result: { valid: true } });
      const saved = await publish(architecture, preview.result.baseRevision);
      expect(saved).toMatchObject({ ok: true, result: { idempotent: false } });
      const read = await ask("business.run.parameters", { systemId });
      for (const receipt of [preview, saved, read]) {
        expect(receipt).toMatchObject({ ok: true, result: {
          parameters: [{ key: "topic", label: "主题", type: "string", required: true, minLength: 1 }],
          materialInputs: [{ portId: "source", materialKind: "source.document", required: true }],
        } });
      }
      const before = await store.listGraphReleases(systemId);
      expect(await publish(invalid, saved.result.baseRevision)).toMatchObject(failure);
      expect(await store.listGraphReleases(systemId)).toEqual(before);
      expect((await ask("business.run.parameters", { systemId })).result).toEqual(read.result);
      expect(mailbox.operationCount).toBe(1);
    } finally {
      await mailbox.stop();
      mailbox.remove();
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("sync Foreman reserves and commits dependent stages atomically", { timeout: 20000 }, () => scenario("sync"));
test("async Foreman reserves and commits dependent stages atomically", { timeout: 20000 }, () => scenario("async"));

async function scenario(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-setup-"));
  const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
  const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } }) : undefined;
  const app = sync ?? asyncApp!;
  const store = await app.store;
  const { id: systemId } = await store.createBusinessSystem({ name: "test" });
  const intake = async (name: string) => sync ? sync.store.createIntake({ name, business_system_id: systemId })
    : (await (await asyncApp!.store).onboardProject({ name, businessSystemId: systemId }, false))!.project;
  const project = await intake("local");
  const other = await intake("other");
  const { envelope: origin } = await store.enqueueForemanTalk({ role: "system", body: "set up project",
    metadata: { business_system_id: systemId, project_id: project.id } });
  await store.claimForemanMessage(origin.id, "setup-claim");
  let writable = false;
  const mailbox = openForemanMailbox({ projectId: project.id, systems: new Set([systemId]), inboxId: origin.id,
    projectSystem: id => id === project.id ? systemId : undefined, canWrite: () => writable, ownsClaim: () => true },
    async request => app.fetch(request));
  const ask = client(mailbox.root);
  const post = (endpoint: string, body: object) => app.fetch(new Request("http://localhost/api/v1/business-systems/" + systemId + "/" + endpoint, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  try {
    const units = await store.listBusinessUnits(systemId);
    const operator = units.find(u => u.projectId === project.id && u.kind === "operator")!;
    const machine = units.find(u => u.projectId === project.id && u.kind === "machine")!;
    const conversionUnit = (stage: string, operatorId: string, machineId: string) => ({
      ...unit(stage, operatorId, machineId), purpose: "convert input",
      outputs: [{ portId: "result", artifactKind: "result", phaseKey: "result", schema: {}, acceptance: {} }],
    });
    const foreign = conversionUnit("outside", units.find(u => u.projectId === other.id && u.kind === "operator")!.id,
      units.find(u => u.projectId === other.id && u.kind === "machine")!.id);
    const first = conversionUnit("convert", operator.id, machine.id);
    const basic = { schemaVersion: "mao.business-architecture/1", systemId, revisionId: "r1", units: [first], conversions: [], systemInputs: [], systemOutputs: [] };
    const validate = (architecture: object) => ask("business.architecture.validate", { systemId, architecture });
    const reserve = (stageKey: string) => ask("business.operator.ensure", { systemId, stageKey, name: stageKey });
    expect(await reserve("review")).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect(await validate({ ...basic, units: [{ ...first, primaryOperatorId: "missing" }] })).toMatchObject({
      ok: true, result: { valid: false, errors: ["primary operator is invalid: missing"], field: "units[0].primaryOperatorId", nextAction: "business.units" },
    });
    expect(await validate(basic)).toMatchObject({ ok: true, result: { valid: true, machineReadiness: [
      { ready: false, reason: "primary-machine-unavailable", primaryMachineId: machine.id, required: ["result"] },
    ] } });
    expect(await validate({})).toMatchObject({ ok: false, error: { detail: { field: "architecture" } } });
    expect(mailbox.operationCount).toBe(0);
    writable = true;
    expect((await post("production-units", foreign)).status).toBe(201);
    expect(await reserve("outside")).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    const review = () => ask("business.operator.ensure", { systemId, stageKey: "outside", name: "Do not forward", requestSystemReview: true });
    const requested = await review();
    expect(requested).toMatchObject({ ok: true, result: { status: "pending_review", idempotent: false } });
    const reviewId = requested.result.reviewId;
    expect(await review()).toMatchObject({ ok: true, result: { reviewId, idempotent: true } });
    expect((await store.getForemanMessage(reviewId))?.text).not.toContain("Do not forward");
    await store.claimForemanMessage(reviewId, "review-claim");
    if (sync) sync.store.finishForemanTurn(reviewId, { businessStatus: "no_change", claimToken: "review-claim" });
    else await (await asyncApp!.store).replyForemanMessage(reviewId, "private review", {}, "review-claim", "no_change");
    expect((await store.getForemanMessage(origin.id))?.text).toContain("no_change");
    expect((await store.getForemanMessage(origin.id))?.text).not.toContain("private review");
    expect(await review()).toMatchObject({ ok: true, result: { reviewId, status: "review_completed", idempotent: true } });
    expect(await reserve("convert")).toMatchObject({ ok: true, result: { unitId: operator.id } });
    const reservations = await Promise.all([reserve("review"), reserve("review")]);
    expect(reservations[0]).toMatchObject({ ok: true, result: { reserved: true, missing: ["architecture", "scriptOrHarness"] } });
    const reviewOperatorId = reservations[0].result.unitId;
    expect(reservations[1].result.unitId).toBe(reviewOperatorId);
    expect(await store.getBusinessUnit(reviewOperatorId)).toBeUndefined();
    const second = { ...conversionUnit("review", reviewOperatorId, machine.id), inputs: [{ portId: "source", materialKind: "result", schema: {}, required: true }] };
    expect(await ask("business.unit.declare", { systemId, ...second })).toMatchObject({
      ok: false, error: { detail: { nextAction: "business.graph", missingInputs: [{ targetPortId: "source" }] } },
    });
    expect(await store.getBusinessUnit(reviewOperatorId)).toBeUndefined();
    const edge = productionArguments["business.conversion.register"];
    const { systemId: _unused, ...conversion } = edge;
    const architecture = { ...basic, units: [first, second], conversions: [conversion] };
    const check = await validate(architecture);
    expect(check).toMatchObject({ ok: true, result: { valid: true } });
    const commit = (expectedRevision: string) => ask("business.graph", { systemId, architecture, expectedRevision });
    expect(await commit("stale")).toMatchObject({ ok: false, error: { code: "BUSINESS_ARCHITECTURE_REVISION_CONFLICT" } });
    expect(mailbox.operationCount).toBe(0);
    await store.db.query("CREATE TRIGGER block_architecture BEFORE UPDATE OF metadata ON business_systems BEGIN SELECT RAISE(ABORT, 'setup rollback'); END").run();
    try {
      await store.applyProductionSetup({ action: "graph", systemId, projectId: project.id,
        input: { architecture, expectedRevision: check.result.baseRevision } });
      throw new Error("expected rollback");
    } catch (error) {
      expect(sync ? String(error) : (error as { detail: { reason: string } }).detail.reason).toContain("setup rollback");
    } finally {
      await store.db.query("DROP TRIGGER block_architecture").run();
    }
    expect(await store.getBusinessUnit(reviewOperatorId)).toBeUndefined();
    expect((await store.getBusinessUnit(operator.id))?.metadata.productionUnitId).toBeUndefined();
    const result = await commit(check.result.baseRevision);
    expect(result).toMatchObject({ ok: true, result: { idempotent: false } });
    expect((await store.getBusinessUnit(reviewOperatorId))?.metadata).toMatchObject({ source: "production", productionUnitId: "unit:review" });
    const read = await ask("business.architecture", { systemId });
    expect(read.result.baseRevision).toBe(result.result.baseRevision);
    expect(read.result.architecture.units.length).toBe(2);
    expect(JSON.stringify(read)).not.toContain("outside");
    expect(readBusinessArchitecture((await store.getBusinessSystem(systemId))!)?.units.length).toBe(3);
    expect(await commit(check.result.baseRevision)).toMatchObject({ ok: false, error: { code: "BUSINESS_ARCHITECTURE_REVISION_CONFLICT" } });
    expect(await ask("business.unit.declare", { ...first, systemId })).toMatchObject({ ok: true, result: { idempotent: true, unit: { unitId: first.unitId } } });
    expect(await ask("business.conversion.register", { ...edge, systemId })).toMatchObject({ ok: true, result: { idempotent: true } });
    expect(await store.listBusinessConversions(systemId)).toHaveLength(0);
    expect(mailbox.operationCount).toBe(1);
    const debug = async () => sync
      ? sync.store.createBusinessRun(systemId, "foreman", {}, [], false, {}, { mode: "debug" }, { mailboxProjectId: project.id })
      : (await asyncApp!.store).createBusinessRun({ businessSystemId: systemId, trigger: "foreman", factory: { mode: "debug" }, mailboxProjectId: project.id });
    await expect(debug()).rejects.toThrow("FACTORY_LINE_SCOPE_REQUIRED");
    expect(await store.listBusinessRuns(systemId)).toHaveLength(0);
    expect(await ask("business.script.update", { systemId, unitId: reviewOperatorId, source: "console.log('review')" })).toMatchObject({ ok: true });
    expect(await reserve("review")).toMatchObject({ ok: true, result: { ready: false, missing: ["primaryMachine"],
      machineReadiness: [{ primaryMachineId: machine.id, reason: "primary-machine-unavailable" }] } });
    const sourceRef = "cas://sha256:" + "a".repeat(64);
    await store.db.query("UPDATE business_units SET status='ready',machine_ref=?,metadata=? WHERE id=?").run(sourceRef,
      JSON.stringify({ ...(await store.getBusinessUnit(machine.id))!.metadata, authoredMachine: {
        sourceRef, entrypoint: "main.ts", access: "system", tools: [{ name: "convert", entrypoint: "main.ts", productKinds: ["result"] }],
      } }), machine.id);
    expect(await reserve("review")).toMatchObject({ ok: true, result: { ready: true, missing: [], unitId: reviewOperatorId } });
    expect((await post("conversions", { ...edge, systemId })).status).toBe(200);
    const material = { ...productionArguments["business.material.register"], projectId: project.id };
    const outside = await post("materials", { ...material, projectId: other.id, ref: "material://outside" });
    expect(outside.status).toBe(201);
    expect(await ask("business.material.register", { ...material, inputs: ["material://outside"] })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect(JSON.stringify(await ask("business.materials", { systemId }))).not.toContain("material://outside");
    expect(await ask("business.material.register", material)).toMatchObject({ ok: true, result: { ref: material.ref } });
    expect((await post("materials", material)).status).toBe(201);
    for (const ref of ["C:\\local\\file", "../data", "/root/x", "file:///secret", 1]) {
      expect(await ask("business.material.register", { ...material, ref })).toMatchObject({ ok: false, error: { detail: { field: "ref" } } });
      expect((await post("materials", { ...material, ref })).status).toBe(400);
    }
    expect(await ask("business.artifact.record", material)).toMatchObject({ ok: false, error: { detail: { field: "unitId" } } });
    expect(await ask("business.artifact.record", { ...material, unitId: foreign.unitId })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect(await ask("business.artifact.record", { ...productionArguments["business.artifact.record"], projectId: project.id })).toMatchObject({ ok: true });
    expect(await ask("business.conversion.register", { ...edge, systemId, materialKind: null })).toMatchObject({ ok: false, error: { detail: { field: "materialKind" } } });
    expect((await post("conversions", { architecture: { ...conversion, materialKind: null } })).status).toBe(400);
    const cross = { ...architecture, units: [foreign, first, second],
      conversions: [conversion, { ...conversion, sourceUnitId: foreign.unitId }] };
    const full = await post("graph", { architecture: cross, expectedRevision: read.result.baseRevision });
    expect(full.status).toBe(200);
    const projected = await ask("business.architecture", { systemId });
    expect(JSON.stringify(projected)).not.toContain("outside");
    const changed = { ...architecture, units: [{ ...first, name: "renamed" }, second] };
    expect(await ask("business.graph", { systemId, architecture: changed, expectedRevision: projected.result.baseRevision })).toMatchObject({ ok: true });
    const stored = readBusinessArchitecture((await store.getBusinessSystem(systemId))!)!;
    expect(stored.conversions).toHaveLength(2);
    expect(stored.units.find(u => u.stageKey === "outside")?.primaryOperatorId).toBe(foreign.primaryOperatorId);
    const latest = await ask("business.architecture", { systemId });
    expect(await ask("business.graph", { systemId, architecture: basic, expectedRevision: latest.result.baseRevision }))
      .toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect((await post("graph", { architecture, expectedRevision: latest.result.baseRevision })).status).toBe(200);
    expect(await ask("business.script.update", { systemId, unitId: operator.id, source: "console.log('convert')" })).toMatchObject({ ok: true });
    const run = await debug();
    expect((await store.listUnitRuns(run!.id)).map(u => u.unitId).sort()).toEqual([operator.id, reviewOperatorId].sort());
  } finally {
    await mailbox.stop();
    mailbox.remove();
    if (sync) sync.stop();
    else await asyncApp!.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

test("project intake only reports a business change after the architecture commits", { timeout: 30000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-intake-architecture-"));
    const receipts: any[] = [];
    let systemId = "";
    let commit = false;
    const spawn: OfficialSpawn = async (_args, options) => {
      const ask = client(options.foremanMailbox!);
      const rows = await ask("business.units", { systemId });
      const op = rows.result.find((u: any) => u.kind === "operator");
      const machine = rows.result.find((u: any) => u.kind === "machine");
      const stage = unit("first", op.id, machine.id);
      const architecture = { schemaVersion: "mao.business-architecture/1", systemId, revisionId: "intake", units: [stage],
        conversions: [], systemInputs: [], systemOutputs: [] };
      const verify = (architecture: object) => ask("business.architecture.validate", { systemId, architecture });
      receipts.push(await verify({ ...architecture, units: [{ ...stage, primaryOperatorId: "missing" }] }));
      receipts.push(await verify(architecture));
      if (commit) {
        const reserve = async (stageKey: string) => ask("business.operator.ensure", { systemId, stageKey, name: stageKey });
        receipts.push(await reserve("first"));
        const reserved = await reserve("second");
        receipts.push(reserved);
        const second = unit("second", reserved.result?.unitId, machine.id);
        const candidate = { ...architecture, units: [stage, second] };
        const preview = await verify(candidate);
        receipts.push(preview);
        receipts.push(await ask("business.graph", { systemId, architecture: candidate, expectedRevision: preview.result?.baseRevision }));
      }
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", result: "checked" }) + "\n"));
        controller.close();
      } }), kill() {} };
    };
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {}, spawn }) : undefined;
    const app = sync ?? asyncApp!;
    const store = await app.store;
    try {
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
        baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      systemId = (await store.createBusinessSystem({ name: "intake" })).id;
      const intake = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ business_system_id: systemId, name: "new project", requirements: "set up stages" }),
      }));
      expect(intake.status).toBe(201);
      const { foreman_inbox_id, project_id } = await intake.json() as { foreman_inbox_id: string; project_id: string };
      const dispatch = async (id: string) => {
        if (sync) await sync.foreman.dispatch(id);
        else await asyncApp!.recoverQueuedWork();
        for (let i = 0; i < 700; i++) {
          const message = await store.getForemanMessage(id);
          if (message?.status === "done" || message?.status === "failed") return message;
          await new Promise(done => setTimeout(done, 10));
        }
        throw new Error("fixture Foreman did not finish");
      };
      expect(await dispatch(foreman_inbox_id)).toMatchObject({ status: "done", businessStatus: "no_change" });
      expect(receipts).toMatchObject([{ ok: true, result: { valid: false } }, { ok: true, result: { valid: true } }]);
      commit = true;
      const { envelope } = await store.enqueueForemanTalk({ body: "commit architecture", role: "system",
        metadata: { business_system_id: systemId, project_id } });
      const done = await dispatch(envelope.id);
      expect(receipts.filter(reply => !reply.ok)).toEqual([]);
      expect(done).toMatchObject({ status: "done", businessStatus: "applied" });
      expect(readBusinessArchitecture((await store.getBusinessSystem(systemId))!)?.units).toHaveLength(2);
    } finally {
      if (sync) sync.stop();
      else await asyncApp!.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
