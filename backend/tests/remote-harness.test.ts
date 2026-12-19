import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OwnerResources } from "../src/owner-resources";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { EventBus } from "../src/event-bus";
import { ForemanCoordinator } from "../src/foreman";
import { AsyncForemanCoordinator } from "../src/async-coordinators";
import { createForemanConversation } from "../src/foreman-sessions";
import { executeRemoteHarness, type RemoteHarnessRun } from "../src/remote-harness";
import type { OfficialSpawn } from "../src/harness";
import { capacity, localCapacity, ownerMatches, type Binding, type Host } from "../src/execution-model";

test("Operator and Foreman logins require distinct signed scopes and actions",()=>{
  const registration={resourceId:"harness:operator:report",scope:"A",action:"harness.operator",ownerVersion:"sha256:"+"a".repeat(64)};
  const capability=capacity({...localCapacity(),capabilities:["host.harness.1"],ownerResources:[registration]});
  const host={hostId:"h1",local:false,capability} as Host;
  const grant:Binding={...registration,kind:"harness",hostId:"h1",version:1,revoked:false,limit:1,expiresAt:1};
  expect(ownerMatches(host,grant)).toBe(true);
  for(const change of [{action:"harness.chat"},{resourceId:"harness:operator:other"},{scope:"B"},{hostId:"h2"},{ownerVersion:"changed"}])
    expect(ownerMatches(host,{...grant,...change})).toBe(false);
  const disguised=capacity({...capability,ownerResources:[{...registration,action:"harness.chat"}]});
  expect(ownerMatches({...host,capability:disguised},{...grant,action:"harness.chat"})).toBe(false);
});

const sessionId="fs-3fd5fddc-48ee-4421-8b1d-80d61f674245";
const request={role:"foreman",sessionId,turnId:"chat-1",runtime:"claude-code",model:"fixture-model",prompt:"请描述流程",businessSystemId:"A",projectId:"P"};
const resourceId="harness:"+sessionId;
const grant={enabled:true,hostId:"host-A",scope:"A",projectId:"P",runtime:"claude-code",model:"fixture-model",profile:"fixture"};
const result={type:"result",subtype:"success",is_error:false,num_turns:1,result:"已收到",session_id:"local-only"};
function fixture() {
  const root=mkdtempSync(join(tmpdir(),"mao-remote-chat-"));
  const profile=join(root,"harness-profiles","fixture");
  mkdirSync(profile,{recursive:true});
  writeFileSync(join(profile,".credentials.json"),'{"synthetic":true}',{mode:0o600});
  const patch=(value:object)=>writeFileSync(join(root,"harness.json"),JSON.stringify({[resourceId]:value}));
  patch(grant);
  return {root,profile,patch,cleanup:()=>rmSync(root,{recursive:true,force:true,maxRetries:3})};
}

test("worker registers a project-bound Operator and rejects cross-role or cross-project prompts",async()=>{
  const {root,cleanup}=fixture();
  const resourceId="harness:operator:reporter";
  const sessionId="operator:reporter";
  const owner=new OwnerResources(root,grant.hostId,"fixture",{harness:async()=>({})});
  const set=(value:object)=>writeFileSync(join(root,"harness.json"),JSON.stringify({[resourceId]:value}));
  const payload={...request,role:"operator",sessionId};
  const spawn:OfficialSpawn=argv=>{
    expect(argv[argv.indexOf("--tools")+1]).toBe("");
    return {stdout:new Response(JSON.stringify({...result,result:'{"op":"complete"}'})).body!,
      stdin:{write(){},end(){}},exited:Promise.resolve(0),kill(){}};
  };
  const run=(value:unknown)=>executeRemoteHarness(value,new AbortController().signal,{root,resourceId,hostId:grant.hostId,scope:"A",spawn});
  try {
    set({...grant,projectId:undefined});
    expect(await owner.report()).toEqual([]);
    set(grant);
    expect(await owner.report()).toMatchObject([{resourceId,scope:"A",action:"harness.operator"}]);
    expect(await run(payload)).toEqual({text:'{"op":"complete"}'});
    for(const change of [{role:"foreman"},{sessionId:"operator:other"},{businessSystemId:"B"},{projectId:"Q"},{projectId:undefined}])
      await expect(run({...payload,...change})).rejects.toMatchObject({code:"REMOTE_HARNESS_DENIED"});
  } finally {cleanup();}
});

test("node chat requires the exact local login grant and forwards only isolated plain text",async()=>{
  const {root,profile,patch,cleanup}=fixture();
  let count=0,prompt="",directory="",output=result;
  const spawn:OfficialSpawn=(argv,options)=>{
    count++;
    directory=options.cwd!;
    expect(argv[0]).toBe("claude");
    expect(argv).toContain("--safe-mode");
    expect(argv).toContain("--restricted");
    expect(argv[argv.indexOf("--tools")+1]).toBe("");
    expect(argv[argv.indexOf("--model")+1]).toBe(request.model);
    expect(argv).not.toContain(request.prompt);
    expect(options.env.CLAUDE_CONFIG_DIR).toBe(profile);
    expect(options.env.USERPROFILE).toBe(directory);
    expect(options.env.HOME).toBe(directory);
    expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(options.env).not.toHaveProperty("PATH");
    expect(options).not.toHaveProperty("foremanMailbox");
    return {
      stdout:new Response(JSON.stringify(output)).body!,stderr:new Response("do not expose diagnostic text").body!,
      stdin:{write(bytes){prompt=new TextDecoder().decode(bytes);},end(){}},exited:Promise.resolve(0),kill(){},
    };
  };
  const worker={root,scope:"A",hostId:"host-A",resourceId,spawn};
  const run=(overrides:object={},handler:OfficialSpawn=spawn)=>executeRemoteHarness({...request,...overrides},new AbortController().signal,{...worker,spawn:handler});
  try {
    expect(await run()).toEqual({text:result.result});
    expect(prompt).toBe(request.prompt);
    expect(existsSync(directory)).toBe(false);
    for (const invalid of [{model:"other"},{runtime:"codex"},{role:"operator"},{env:{PATH:"bad"}},{argv:["exec"]},
      {sessionId:"arb-"+("a".repeat(64))},{projectId:"Q"},{businessSystemId:"B"},{prompt:"/run"},
      {prompt:"Bearer secret-test"},{prompt:"password=synthetic"},{prompt:'{"access_token":"synthetic"}'},
      {prompt:"-----BEGIN PRIVATE KEY-----"},{prompt:"x".repeat(65537)}])
      await expect(run(invalid)).rejects.toMatchObject({code:"REMOTE_HARNESS_DENIED"});
    for (const change of [{enabled:false},{hostId:"host-B"},{scope:"B"},{profile:"../wrong"},{command:"override"},{profile:"missing"}]) {
      patch({...grant,...change});
      await expect(run()).rejects.toMatchObject({code:"REMOTE_HARNESS_DENIED"});
    }
    expect(count).toBe(1);
    patch(grant);
    output={...result,result:"token=synthetic"};
    await expect(run()).rejects.toMatchObject({code:"REMOTE_HARNESS_UNKNOWN"});
    output=result;
    await expect(run({},(argv,options)=>{patch({...grant,enabled:false});return spawn(argv,options);})).rejects.toMatchObject({code:"REMOTE_HARNESS_UNKNOWN"});
    patch(grant);
    const controller=new AbortController();
    let killed=false;
    const active=executeRemoteHarness(request,controller.signal,{...worker,spawn:()=>{
      return {stdout:new ReadableStream(),stdin:{write(){controller.abort();},end(){}},exited:new Promise(()=>{}),kill(){killed=true;}};
    }});
    await expect(active).rejects.toMatchObject({code:"REMOTE_HARNESS_UNKNOWN"});
    expect(killed).toBe(true);
  } finally {cleanup();}
});

test("bound Foreman chat dispatches after claim without local secrets, tools, native resume or uncertain fallback",async()=>{
  for(const asyncMode of [false,true]){
    const store=asyncMode?await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(
      new BunSqliteStateProvider({dsn:"sqlite://:memory:"}))):new SqliteStore(":memory:",":memory:");
    const business=await store.createBusinessSystem({name:"Scope"});
    const session=await createForemanConversation(store.db,store.timestamp(),"chat",{businessSystemId:business.id});
    let remote=0,local=0,readSecrets=0;
    const hasRemoteHarness=async(id:string)=>id===session;
    const remoteHarness:RemoteHarnessRun=async request=>{
      remote++;
      expect(await store.ownsForemanClaim(request.turnId,request.claimToken)).toBe(true);
      expect(request).toMatchObject({role:"foreman",runtime:"claude-code",model:"fixture-model",sessionId:session,businessSystemId:business.id});
      expect(request).not.toHaveProperty("env");
      expect(request).not.toHaveProperty("credential");
      if (request.prompt==="unknown") throw new Error("token=unsafe-debug-message");
      if (request.prompt==="lost") {
        if ("cancelForemanTurn" in store) store.cancelForemanTurn(request.turnId,"claimed",request.claimToken);
        else await store.cancelForemanMessage(request.turnId);
      }
      return {text:"reply"};
    };
    const options={remoteHarness,hasRemoteHarness,spawn:()=>{local++;throw new Error("local fallback");},
      readSecret:async()=>{readSecrets++;return "synthetic-value";}};
    const coordinator=store instanceof SqliteStore?new ForemanCoordinator({...options,store,events:new EventBus(store)})
      :new AsyncForemanCoordinator({...options,store});
    try {
      await store.saveHarnessProfile({role:"foreman",runtime:"claude-code",mode:"session",baseUrl:"",model:"fixture-model"});
      const dispatch=async(body:string,extra:Record<string,unknown>={})=>{
        const {envelope}=await store.enqueueForemanTalk({body,role:"user",metadata:{business_system_id:business.id,
          foreman_session_id:session,foreman_mode:"default",...extra}});
        await Promise.all([coordinator.dispatch(envelope.id),coordinator.dispatch(envelope.id)]);
        return (await store.getForemanMessage(envelope.id))!;
      };
      expect(await dispatch("hello")).toMatchObject({status:"done",businessStatus:"no_change"});
      for(const metadata of [{foreman_mode:"plan"},{references:["file"]},{foreman_plan_source:"other"},{feedback:"change"}])
        expect((await dispatch("blocked",metadata)).status).toBe("failed");
      expect((await dispatch("api_key=synthetic")).status).toBe("failed");
      expect(remote).toBe(1);
      const failed=await dispatch("unknown");
      expect(failed.status).toBe("failed");
      expect(JSON.stringify(failed)).not.toContain("unsafe-debug-message");
      expect((await dispatch("lost")).status).toBe("cancelled");
      expect(remote).toBe(3);
      expect(local).toBe(0);
      expect(readSecrets).toBe(0);
      const replies=await store.db.query("SELECT role,body FROM business_talk_messages WHERE role='foreman'").all();
      expect(replies).toEqual([{role:"foreman",body:"reply"}]);
    } finally {await coordinator.close();await store.close();}
  }
});
