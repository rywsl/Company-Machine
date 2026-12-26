// @external-acceptance-file
import { test,expect } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import { MachineGit } from "../src/machine-git";
import { GitProjection } from "../src/git-projection";
import { verifyGatewayBundle } from "../src/git-recovery";
import { AsyncBusinessStore } from "../src/async-db";
import { MachineDevelopment,type MachineDevelopmentRecord,type MachineActor } from "../src/machine-development";
import { createGitGateway, loadRepository } from "../src/git-gateway";
import type { GitHttp } from "../src/git-authorization";
import { deliverGitPush } from "../src/git-delivery";
import { arbitrationMailbox } from "../src/foreman-arbitration";
import { createHash } from "node:crypto";
import { randomUuid } from "../src/legacy/foundation";
import { CommandLedger } from "../src/management-command";
import { gitIdleSeconds,gitRequestPath } from "../src/management-plane";
import { ResourceManager } from "../src/management-resources";
import { LocalBlobProvider, type SecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

async function fixture(http?:GitHttp) {
  const root=await mkdtemp(join(tmpdir(),"mao-git-api-"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const vault=new Map<string,string>();
  const secret:SecretProvider={kind:"local",status:()=>({kind:"local",mode:"local",available:true}),
    put:async(k,v)=>{vault.set(k,v);},delete:async k=>vault.delete(k),has:async k=>vault.has(k),get:async k=>vault.get(k)};
  const ledger=new CommandLedger(db);
  const resources=new ResourceManager(ledger,blob);
  const gateway=await createGitGateway(db,blob,secret,root,ledger,resources,http);
  const send=async(op:string,body:Record<string,unknown>={},admin=true):Promise<Record<string,any>>=>{
    const req=new Request("http://localhost/api/v1/git/"+op,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({repoId:"orders",requestId:randomUuid(),...body})});
    const res=(await gateway.handle(req,admin))!;
    return {status:res.status,cookieHeader:res.headers.get("Set-Cookie"),...await res.json() as Record<string,any>};
  };
  return {gateway,root,db,ledger,resources,blob,send,vault,secret,close:async()=>{
    await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }};
}

const pointer=Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:"+"a".repeat(64)+"\nsize 800000000\n");
async function referencedProject(f:Awaited<ReturnType<typeof fixture>>) {
  const {send,gateway,db,blob}=f;
  const publish=async(id:string,make:(git:GitProjection)=>Promise<string>)=>{
    await send("repositories",{repoId:id});
    const repo=await loadRepository(db,id);
    return GitProjection.with(blob,repo,async git=>{
      const oid=await make(git);
      await git.run(["update-ref","refs/heads/main",oid]);
      await gateway.publish(repo,await git.snapshot("push"),"git.receive",randomUuid(),"administrator",async()=>{});
      return oid;
    });
  };
  const child=await publish("library",async git=>{
    const base=await git.exportRevision(new Map([["a.txt",Buffer.from("private")]]),"initial",[],new Map());
    return git.exportRevision(new Map([["a.txt",Buffer.from("private")],["b.txt",Buffer.from("second")]]),"second",[base],new Map());
  });
  const path="vendor/lib";
  const expectedOid=await publish("orders",async git=>{
    const files=new Map([["asset.bin",pointer],[".gitmodules",Buffer.from('[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://unregistered.invalid/group/lib.git\n')]]);
    const link=new Map([[path,child]]);
    const first=await git.exportRevision(files,"external",[],new Map(),link);
    files.set(path,Buffer.from("plain"));
    const next=await git.exportRevision(files,"plain",[first],new Map());
    files.delete(path);
    return git.exportRevision(files,"restored",[next],new Map(),link);
  });
  const resourceId="project:parent";
  const imported=await send("import",{expectedOid,resourceId});
  expect(imported).toMatchObject({status:200,result:{oid:expectedOid}});
  return {resourceId,path,child,expectedOid,workspaceId:imported.result.workspaceId,revisionId:imported.result.revisionId};
}

test("gitlinks and LFS pointers survive type changes, sparse edits and isolated Git history export",{timeout:180_000},async()=>{
  if(!Bun.which("git"))return;
  const f=await fixture(),{send,resources,db,blob,close}=f;
  try {
    const {resourceId,path,child,expectedOid,revisionId,workspaceId}=await referencedProject(f);
    expect((await resources.index(revisionId))[path]).toMatchObject({gitlink:child});
    const source=await resources.files(revisionId);
    expect(source.has(path)).toBe(false);
    expect(pointer.equals(source.get("asset.bin")!)).toBe(true);
    const edited=(await resources.write({requestId:randomUuid(),workspaceId,expectedDraft:revisionId,changes:{"readme":"edited"},submit:false})).result;
    expect((await resources.index(edited.revisionId))[path].gitlink).toBe(child);
    await send("repositories",{repoId:"shared"});
    const out=await send("export",{repoId:"shared",resourceId,expectedOid:null,revisionId:edited.revisionId,
      includeHistory:true,approvedAncestors:[revisionId]});
    expect(out).toMatchObject({status:200,result:{history:"complete",commits:4}});
    const repo=await loadRepository(db,"shared");
    const head=out.result.mapping.oid;
    verifyGatewayBundle(await blob.get(repo.bundleRef!.slice(6)),repo.refs,[expectedOid,head]);
    await GitProjection.with(blob,repo,async git=>{
      expect((await git.ancestry(head)).at(-1)!.parents).toEqual([expectedOid]);
      expect((await git.run(["ls-tree",head,path])).toString()).toBe("160000 commit "+child+"\t"+path+"\n");
      expect(pointer.equals(await git.run(["show",head+":asset.bin"]))).toBe(true);
      expect(await git.run(["cat-file","-e",child],{allowedFailure:true})).toBeUndefined();
    });
    const removed=await resources.write({requestId:randomUuid(),workspaceId,expectedDraft:edited.revisionId,changes:{[path]:null},submit:false});
    expect((await resources.index(removed.result.revisionId))[path]).toBeUndefined();
  } finally {await close();}
});

const readExternal=async(gateway:Awaited<ReturnType<typeof fixture>>["gateway"],body:Record<string,unknown>,admin=true)=>
  (await gateway.handle(new Request("http://localhost/api/v1/git/reference-read",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({repoId:"orders",requestId:randomUuid(),...body})}),admin))!;

test("submodule reads require a live grant for the pinned parent, branch, action and business",{timeout:180_000},async()=>{
  if(!Bun.which("git"))return;
  const f=await fixture(async()=>{throw Error("no implicit external network");}),{send,gateway,db,blob,ledger,close}=f;
  try {
    const {resourceId,path,child,revisionId}=await referencedProject(f);
    const source={resourceId,path,revisionId,scope:"orders"};
    const request={...source,action:"git.submodule.read",oid:child,targetRepoId:"library",targetBranch:"main"};
    const approved={...request,expectedVersion:1};
    const read={...approved,file:"a.txt",requestId:"read-file"};
    expect((await send("reference",source)).result).toEqual({action:request.action,oid:child,version:0,grant:null});
    expect((await send("reference-grant",{...request,expectedVersion:0},false)).status).toBe(403);
    expect((await send("reference-resolve",approved)).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-grant",{...request,expectedVersion:0,url:"https://example.invalid"})).code).toBe("GIT_REFERENCE_INVALID");
    expect((await send("reference-grant",{...request,expectedVersion:0})).result.version).toBe(1);
    expect((await send("reference-grant",{...request,expectedVersion:0})).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-read",read)).code).toBe("GIT_REFERENCE_UNRESOLVED");
    const resolve={...approved,requestId:"resolve-child"};
    const resolved=await send("reference-resolve",resolve);
    expect(resolved).toMatchObject({status:200,result:{kind:"tree",version:1},files:{"a.txt":{size:7},"b.txt":{size:6}}});
    expect((await send("reference-resolve",resolve)).replay).toBe(true);
    for(const override of [{scope:"another"},{targetRepoId:"another"},{targetBranch:"other"},{targetTracking:true},
      {expectedVersion:0},{resourceId:"project:other"},{path:"asset.bin"},{action:"git.push"},{oid:"0".repeat(40)}])
      expect((await send("reference-resolve",{...approved,...override})).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await readExternal(gateway,read,false)).status).toBe(403);
    expect(await (await readExternal(gateway,read)).text()).toBe("private");
    expect(await (await readExternal(gateway,{...read,requestId:"read-second",file:"b.txt"})).text()).toBe("second");
    expect((await send("reference-read",{...read,file:"../a.txt"})).code).toBe("GIT_REFERENCE_INVALID");
    expect((await send("reference-read",{...read,file:"missing.txt"})).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-revoke",{...source,expectedVersion:1})).result.version).toBe(2);
    expect((await send("reference-read",read)).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-resolve",resolve)).code).toBe("GIT_REFERENCE_FORBIDDEN");
    await send("repositories",{repoId:"empty"});
    const empty=await loadRepository(db,"empty");
    await GitProjection.with(blob,empty,async git=>{
      const oid=await git.exportRevision(new Map([["other.txt",Buffer.from("different")]]),"unrelated",[],new Map());
      await git.run(["update-ref","refs/heads/main",oid]);
      await gateway.publish(empty,await git.snapshot("push"),"git.receive",randomUuid(),"administrator",async()=>{});
    });
    const other={...request,targetRepoId:"empty"};
    expect((await send("reference-grant",{...other,expectedVersion:2})).result.version).toBe(3);
    expect((await send("reference-resolve",{...other,expectedVersion:3})).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-grant",{...request,expectedVersion:3})).result.version).toBe(4);
    const epoch=(await ledger.status()).epoch;
    await ledger.freeze(epoch);
    await ledger.activateNewAuthority(epoch,{oldWriterIsolated:true,continuityVerified:true});
    const next=await createGitGateway(db,blob,f.secret,f.root,new CommandLedger(db),f.resources);
    expect((await readExternal(next,{...read,expectedVersion:4})).status).toBe(400);
    expect(await (await readExternal(next,{...read,expectedVersion:4})).json()).toEqual({code:"GIT_REFERENCE_FORBIDDEN"});
  }finally{await close();}
});

test("LFS reads reuse only verified objects for the active target connection and explicit origin policy",{timeout:120_000},async()=>{
  if(!Bun.which("git"))return;
  const payload=Buffer.alloc(8*1024*1024+123).fill(65);
  const size=payload.length,oid=createHash("sha256").update(payload).digest("hex");
  const bytes=Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:"+oid+"\nsize "+size+"\n");
  const calls:string[]=[];
  const f=await fixture(async url=>{
    calls.push(url);
    if(url==="https://objects.invalid/team/lfs.git/info/lfs/objects/batch")
      return Response.json({objects:[{oid,size,actions:{download:{href:"https://objects.invalid/objects/"+oid}}}]});
    if(url==="https://objects.invalid/objects/"+oid)return new Response(payload);
    throw Error("unexpected network");
  });
  const {send,gateway,resources,blob,close}=f;
  try {
    await send("repositories");
    const resourceId="project:parent",path="asset.bin";
    const workspace=(await resources.checkout({requestId:randomUuid(),resourceId})).result;
    const {revisionId}=(await resources.write({requestId:randomUuid(),workspaceId:workspace.workspaceId,expectedDraft:null,
      submit:true,changes:{[path]:bytes.toString(),".lfsconfig":"[lfs]\nurl = https://unregistered.invalid\n"}})).result;
    await send("export",{resourceId,revisionId,expectedOid:null});
    await send("repositories",{repoId:"objects"});
    const connection={repoId:"objects",login:"public",url:"https://objects.invalid/team/lfs.git"};
    const targetConnectionId=(await send("connect",connection)).result.connectionId;
    const source={resourceId,revisionId,path,scope:"accounting"};
    const request={...source,oid,action:"git.lfs.read",targetRepoId:"objects",targetConnectionId};
    expect((await send("reference",source)).result).toMatchObject({oid,size,action:request.action});
    expect((await send("reference-grant",{...request,expectedVersion:0,downloadOrigins:["https://cdn.invalid"]})).result.version).toBe(1);
    expect((await send("reference",source)).result.grant.downloadOrigins).toEqual(["https://cdn.invalid"]);
    const approved={...request,expectedVersion:1};
    expect((await send("reference-resolve",{...approved,downloadOrigins:["https://another.invalid"]})).code).toBe("GIT_REFERENCE_INVALID");
    await blob.put(payload);
    expect((await send("reference-read",approved)).code).toBe("GIT_REFERENCE_UNRESOLVED");
    expect(calls).toHaveLength(0);
    const resolved=await send("reference-resolve",approved);
    expect(resolved).toMatchObject({result:{kind:"lfs",digest:"sha256:"+oid,size}});
    expect(Buffer.from(await (await readExternal(gateway,approved)).arrayBuffer()).equals(payload)).toBe(true);
    expect((await send("reference-resolve",approved)).result).toEqual(resolved.result);
    expect(calls).toHaveLength(2);
    expect((await resources.files(revisionId)).get(path)).toEqual(new Uint8Array(bytes));
    const rotated=(await send("connect",connection)).result.connectionId;
    expect((await send("reference-read",approved)).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-read",{...approved,targetConnectionId:rotated})).code).toBe("GIT_REFERENCE_FORBIDDEN");
    expect((await send("reference-grant",{...approved,targetConnectionId:rotated})).result.version).toBe(2);
    const second={...approved,expectedVersion:2,targetConnectionId:rotated};
    expect((await send("reference-read",second)).code).toBe("GIT_REFERENCE_UNRESOLVED");
    expect((await send("reference-resolve",second)).result.digest).toBe("sha256:"+oid);
    expect(calls).toHaveLength(4);
    const active=(await readExternal(gateway,second)).body!.getReader();
    const first=await active.read();
    expect(first.done).toBe(false);
    await send("reference-revoke",{...source,expectedVersion:2});
    let received=first.value!.length;
    const consume=async()=>{
      for(;;){
        const chunk=await active.read();
        if(chunk.done)return;
        received+=chunk.value.length;
      }
    };
    await expect(consume()).rejects.toHaveProperty("code","GIT_REFERENCE_FORBIDDEN");
    expect(received).toBeLessThan(payload.length);
    expect((await send("reference-read",second)).code).toBe("GIT_REFERENCE_FORBIDDEN");
  }finally{await close();}
});

test("Git repository grants are independently scoped, revocable and separate from remote vault bindings",async()=>{
  const {send,db,vault,gateway,close}=await fixture();
  try {
    expect((await send("repositories",{},false)).status).toBe(403);
    expect((await send("repositories")).status).toBe(200);
    const issued=await send("tokens",{requestId:"grant"});
    expect(issued.token).toMatch(/^mao_git_/);
    expect((await send("tokens",{requestId:"grant"})).token).toBeUndefined();
    const url="http://localhost/git/orders.git/info/refs?service=git-receive-pack";
    const access=()=>gateway.handle(new Request(url,{headers:{authorization:"Bearer "+issued.token}}),true);
    expect((await access())?.status).toBe(401);
    expect((await send("connect",{url:"https://user:secret@example.invalid/a",account:"user",login:"token",token:"fake"})).status).toBe(400);
    const token="synthetic-test-credential";
    const connected=await send("connect",{url:"https://EXAMPLE.invalid/a/Orders.git",account:"a",login:"token",token});
    expect(connected.status).toBe(200);
    expect([...vault.values()]).toEqual([token]);
    const repo=await loadRepository(db,"orders");
    expect(repo.remote?.url).toBe("https://example.invalid/a/Orders.git");
    expect(repo.remote?.write).toBe(false);
    const serialized=JSON.stringify([repo,await db.query("SELECT * FROM management_intents").all()]);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(issued.token);
    expect((await send("disconnect")).status).toBe(200);
    expect(vault.size).toBe(0);
    expect((await send("revoke",{tokenId:issued.result.tokenId})).status).toBe(200);
    expect((await loadRepository(db,"orders")).grants).toEqual([]);
  } finally {await close();}
});

test("Git push preflight leaves no dispatch record and reconciles only provable descendants",async()=>{
  const {send,db,resources,close}=await fixture();
  try {
    const business=await AsyncBusinessStore.open(db);
    await send("repositories");
    await send("connect",{url:"https://example.invalid/org/repo.git",login:"token",account:"owner",token:"synthetic",write:true});
    const before="a".repeat(40),target="b".repeat(40),later="c".repeat(40),other="d".repeat(40);
    await db.query("UPDATE management_git_repositories SET refs_json=? WHERE repo_id=?").run(JSON.stringify({"refs/heads/main":target}),"orders");
    const repo=await loadRepository(db,"orders");
    let remote=other,sends=0,checks=0;
    const claims:unknown[]=[];
    const run=(op:"push"|"reconcile",args:Record<string,unknown>,requestId=randomUuid())=>
      deliverGitPush(resources,repo,repo.remote!,op,requestId,args,async()=>{},{
        observe:async()=>{checks++;return remote;},
        includes:async(a,b)=>a===before && b===target || a===target && b===later,
        send:async()=>{
          sends++;
          claims.push(await db.query("SELECT fence,state FROM management_effects WHERE operation='git.push' AND state='dispatching'").get());
          throw Error("lost reply");
        }
      });
    const data={oid:target,expectedRemoteOid:before};
    await expect(run("push",data)).rejects.toHaveProperty("code","GIT_REF_MOVED");
    await expect(run("push",{...data,expectedRemoteOid:other})).rejects.toHaveProperty("code","GIT_REF_MOVED");
    expect(await db.query("SELECT * FROM management_effects WHERE operation='git.push'").all()).toHaveLength(0);
    expect(sends).toBe(0);
    await expect(run("push",data)).rejects.toHaveProperty("code","GIT_REF_MOVED");
    const cases=await resources.conflicts();
    expect(cases).toHaveLength(1);
    const review=cases[0];
    expect(review.resourceId).toStartWith("git-ref:");
    expect(review.candidates).toHaveLength(2);
    const evidence=await resources.files(review.candidates[0]);
    const details=new TextDecoder().decode(evidence.get("git-ref.json"));
    expect(JSON.parse(details)).toEqual({repository:"orders",branch:"refs/heads/main",expected:before,remote:other,proposed:target});
    expect(details).not.toContain("example.invalid");
    remote=before;
    await expect(run("push",data)).rejects.toHaveProperty("code","GIT_REF_MOVED");
    expect(sends).toBe(0);
    const owner={sessionId:review.sessionId,inboxId:review.inboxId!,claimToken:"arbitrator"};
    expect(await business.claimForemanMessage(owner.inboxId,owner.claimToken)).toBeDefined();
    const mailbox=arbitrationMailbox(owner,async()=>resources,resources.blob);
    const inspect=(candidate:string)=>mailbox({id:randomUuid(),op:"conflict.inspect",args:{candidate}},value=>value);
    const decide=(decision:string)=>mailbox({id:randomUuid(),op:"conflict.resolve",args:{
      expectedGeneration:review.generation,decision,reason:"Review branch history"}},value=>value);
    expect((await inspect(review.candidates[0])).ok).toBe(true);
    expect((await decide("revise")).error).toMatchObject({code:"MANAGEMENT_CANDIDATE_UNREVIEWED"});
    expect((await inspect(review.candidates[1])).ok).toBe(true);
    expect((await decide("adopt")).error).toMatchObject({code:"MANAGEMENT_DECISION_INVALID"});
    expect((await decide("escalate")).ok).toBe(true);
    await expect(run("push",data)).rejects.toHaveProperty("code","GIT_REF_MOVED");
    const {result:claim}=await resources.claim(review.id,"claim");
    const choice={token:claim.token,expectedGeneration:claim.generation};
    await expect(resources.decide(review.id,{...choice,decision:"adopt",candidate:review.candidates[0],requestId:"unsafe"}))
      .rejects.toMatchObject({code:"MANAGEMENT_DECISION_INVALID"});
    await resources.decide(review.id,{...choice,decision:"revise",requestId:"revise"});
    expect(sends).toBe(0);
    const result=await run("push",data);
    expect(result.status).toBe("uncertain");
    const effectId=result.effectId;
    expect(claims).toEqual([{fence:1,state:"dispatching"}]);
    await expect(run("push",{...data,retryCancelled:effectId})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    remote=other;
    await expect(run("push",{...data,expectedRemoteOid:null})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    expect(await resources.conflicts()).toHaveLength(1);
    await expect(run("reconcile",{effectId})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    remote=later;
    expect(await run("reconcile",{effectId},"review")).toMatchObject({oid:target,status:"confirmed"});
    const observed=checks;
    remote=other;
    expect(await run("reconcile",{effectId},"review")).toMatchObject({oid:target,status:"confirmed"});
    expect((await run("push",data)).status).toBe("confirmed");
    expect(checks).toBe(observed);
    expect(sends).toBe(1);
    expect(await db.query("SELECT result_ref FROM management_effects WHERE effect_id=?").get(effectId)).toMatchObject({result_ref:later});
    // A verified continuous migration may cancel a never-claimed legacy intent.
    await db.query("UPDATE management_effects SET state='cancelled',fence=0,result_ref=NULL WHERE effect_id=?").run(effectId);
    expect((await run("push",data)).status).toBe("cancelled");
    remote=before;
    const resumed=await run("push",{...data,retryCancelled:effectId});
    expect(resumed.effectId).not.toBe(effectId);
    expect(sends).toBe(2);
    expect((await run("push",{...data,retryCancelled:effectId})).status).toBe("uncertain");
    expect(sends).toBe(2);
  }finally{await close();}
});

test("uncertain Git pushes survive login rotation and prevent competing sends until the target ref is confirmed",async()=>{
  const {send,db,resources,close}=await fixture();
  try {
    await send("repositories");
    const connection={url:"https://example.invalid/org/repo.git",login:"token",account:"owner",token:"synthetic",write:true};
    await send("connect",connection);
    let sent=0;
    const before="a".repeat(40),target="b".repeat(40),next="c".repeat(40);
    let remote=before;
    const run=async(op:"push"|"reconcile",args:Record<string,unknown>)=>{
      const repo=await loadRepository(db,"orders");
      return deliverGitPush(resources,repo,repo.remote!,op,randomUuid(),args,async()=>{},{
        observe:async()=>remote,includes:async()=>true,send:async(_ref,oid)=>{sent++;remote=oid;throw Error("acknowledgement lost");},
      });
    };
    const update=(oid:string)=>db.query("UPDATE management_git_repositories SET refs_json=? WHERE repo_id=?").run(JSON.stringify({"refs/heads/main":oid}),"orders");
    await update(target);
    const data={oid:target,expectedRemoteOid:before};
    const result=await run("push",data);
    expect(result.status).toBe("uncertain");
    expect(sent).toBe(1);
    await send("disconnect");
    await send("connect",{...connection,token:"rotated"});
    expect(await run("push",data)).toMatchObject({effectId:result.effectId,status:"uncertain",replay:true});
    expect(sent).toBe(1);
    await update(next);
    await expect(run("push",{oid:next,expectedRemoteOid:target})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    await send("connect",{...connection,account:"other"});
    await expect(run("reconcile",{effectId:result.effectId})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    await expect(run("push",{oid:next,expectedRemoteOid:target})).rejects.toHaveProperty("code","GIT_RESULT_UNKNOWN");
    expect(sent).toBe(1);
    await send("connect",{...connection,url:"https://example.invalid/org/repo"});
    expect(await run("reconcile",{effectId:result.effectId})).toMatchObject({status:"confirmed",oid:target});
    expect((await run("push",{oid:next,expectedRemoteOid:target})).status).toBe("uncertain");
    expect(sent).toBe(2);
  } finally {await close();}
});

test("authorized history export preserves internal merge parents and isolates unapproved draft ancestors",{timeout:120_000},async()=>{
  if(!Bun.which("git"))return;
  const {db,resources,send,blob,close}=await fixture();
  try{
    await AsyncBusinessStore.open(db);
    const resourceId="project:internal";
    await send("repositories");
    const open=async()=> (await resources.checkout({requestId:randomUuid(),resourceId})).result.workspaceId;
    const edit=async(workspaceId:string,changes:Record<string,string|null>,submit:boolean,expectedDraft:string|null=null)=>
      (await resources.write({requestId:randomUuid(),workspaceId,expectedDraft,changes,submit})).result;
    const a=await open();
    const privateDraft=await edit(a,{"discarded.txt":"private"},false);
    const initial=await edit(a,{"discarded.txt":null,"name.txt":"base"},true,privateDraft.revisionId);
    const b=await open();
    const left=await edit(a,{"name.txt":"left"},true);
    const right=await edit(b,{"name.txt":"right"},true);
    const conflict=right.conflict!.id;
    const claim=(await resources.claim(conflict,"claim")).result;
    const merged=(await resources.decide(conflict,{decision:"adopt",candidate:right.revisionId,expectedGeneration:claim.generation,
      requestId:"review",token:claim.token})).result.head;
    const request={expectedOid:null,resourceId,revisionId:merged,includeHistory:true};
    expect((await send("export",request)).code).toBe("GIT_ANCESTOR_APPROVAL_REQUIRED");
    expect((await send("export",{...request,approvedAncestors:[right.revisionId]})).code).toBe("GIT_ANCESTOR_APPROVAL_REQUIRED");
    expect((await loadRepository(db,"orders")).bundleRef).toBeNull();
    const snapshot=await send("export",{...request,includeHistory:false,branch:"snapshot"});
    expect(snapshot.result).toMatchObject({history:"snapshot",commits:1});
    const inspect=async(id:string,read:(repo:GitProjection)=>Promise<void>)=>GitProjection.with(blob,await loadRepository(db,id),read);
    await inspect("orders",async git=>{
      expect(await git.ancestry(snapshot.result.mapping.oid)).toHaveLength(1);
      expect((await git.run(["rev-list","--objects","--all"])).toString()).not.toContain("discarded.txt");
    });
    const full=await send("export",{...request,approvedAncestors:[right.revisionId,privateDraft.revisionId]});
    expect(full).toMatchObject({status:200,result:{history:"complete",commits:5}});
    const oid=async(id:string)=>(await db.query("SELECT g.git_oid FROM management_git_mappings g JOIN management_git_history h "+
      "ON h.mapping_id=g.mapping_id WHERE g.repo_id=? AND g.revision_id=?").get("orders",id))!.git_oid;
    await inspect("orders",async git=>{
      const chain=await git.ancestry(full.result.mapping.oid);
      expect(chain).toHaveLength(5);
      expect(chain.at(-1)!.parents).toEqual([await oid(left.revisionId),await oid(right.revisionId)]);
      expect(chain[1].oid).toBe(await oid(initial.revisionId));
      expect((await git.run(["ls-tree","-r","--name-only",chain[1].oid])).toString()).toBe("name.txt\n");
      expect((await git.run(["show",full.result.mapping.oid+":name.txt"])).toString()).toBe("right");
    });
    expect((await send("import",{resourceId,expectedOid:full.result.mapping.oid})).result.revisionId).toBe(merged);
    expect(await resources.history(resourceId)).toHaveLength(5);
  }finally{await close();}
});

test("real Git Smart HTTP round trips refs, merges, bundles and protected revision mappings", {timeout:240_000},async()=>{
  if(!Bun.which("git"))return;
  const {send,gateway,root,db,resources,blob,close}=await fixture();
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request,server) {
    if(gitRequestPath.test(new URL(request.url).pathname))server.timeout(request,gitIdleSeconds);
    return (await gateway.handle(request,false))??new Response(null,{status:404});
  }});
  try {
    expect(gitRequestPath.test("/api/v1/git/fetch")).toBe(true);
    expect(gitRequestPath.test("/api/v1/git/push")).toBe(true);
    expect(gitRequestPath.test("/git/orders.git/git-receive-pack")).toBe(true);
    expect(gitRequestPath.test("/git/orders.git/info/refs")).toBe(true);
    expect(gitRequestPath.test("/api/v1/hosts")).toBe(false);
    await send("repositories");
    const grant=await send("tokens",{write:true});
    const url=new URL("/git/orders.git",server.url).href;
    const env:Record<string,string>={GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",
      GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"http.extraHeader",GIT_CONFIG_VALUE_0:"Authorization: Basic "+Buffer.from("mao:"+grant.token).toString("base64")};
    for(const key of ["PATH","Path","SystemRoot","WINDIR","TEMP","TMP","TMPDIR"])if(process.env[key])env[key]=process.env[key]!;
    const git=async(cwd:string,...args:string[])=>{
      const child=Bun.spawn([resolveGitExecutable(),"-c","core.hooksPath=/dev/null","-c","user.name=Test","-c","user.email=test@factory.invalid",
        "-c","core.autocrlf=false",...args],{cwd,env,stdout:"pipe",stderr:"pipe",stdin:"ignore"});
      const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
      if(code!==0)throw new Error(args[0]+": "+err.replaceAll(grant.token,"[redacted]"));
      return out.trim();
    };
    const project="project:orders";
    const ws=(await resources.checkout({requestId:"checkout",resourceId:project})).result;
    const initial=(await resources.write({requestId:"first",workspaceId:ws.workspaceId,expectedDraft:null,
      changes:{"main.ts":"initial\n","bin":"file","config/old":"old"},submit:true})).result;
    const exportRequest={requestId:"initial-export",revisionId:initial.revisionId,resourceId:project,expectedOid:null};
    const exported=await send("export",exportRequest);
    expect(exported.status).toBe(200);
    const oid=exported.result.mapping.oid;
    await git(root,"clone",url,"work");
    const dir=join(root,"work");
    expect(await git(dir,"rev-parse","HEAD")).toBe(oid);
    await git(dir,"checkout","-b","feature");
    await writeFile(join(dir,"feature.txt"),"feature\n");
    const binary=new Uint8Array([0,255,254,0,3,0,128]);
    await writeFile(join(dir,"binary.dat"),binary);
    await rm(join(dir,"bin"));
    await mkdir(join(dir,"bin"));
    // Keep the POSIX worktree in sync with the executable bit staged below for all platforms.
    await writeFile(join(dir,"bin","launch"),"echo example\n",{mode:0o755});
    await rm(join(dir,"config"),{recursive:true});
    await writeFile(join(dir,"config"),"new file");
    await git(dir,"add","-A");
    await git(dir,"update-index","--chmod=+x","bin/launch");
    const bundled=join(dirname(Bun.which("git")!),"../usr/bin/ssh-keygen.exe");
    const signer=process.platform==="win32"?(existsSync(bundled)?bundled:null):Bun.which("ssh-keygen");
    if(signer) {
      const path=join(root,"ephemeral-signature");
      const generated=Bun.spawn([signer,"-q","-t","ed25519","-N","","-C","fixture@factory.invalid","-f",path],
        {env:{PATH:env.PATH??env.Path??"",SystemRoot:env.SystemRoot??"",USERPROFILE:root,HOME:root,TEMP:root,TMP:root},cwd:root,stdin:"ignore",stdout:"ignore",stderr:"ignore"});
      expect(await generated.exited).toBe(0);
      await git(dir,"-c","gpg.format=ssh","-c","user.signingkey="+path.replaceAll("\\","/"),"commit","-S","-m","Feature");
    } else await git(dir,"commit","-m","Feature");
    const originalCommit=await git(dir,"cat-file","commit","feature");
    if(signer)expect(originalCommit).toContain("gpgsig -----BEGIN SSH SIGNATURE-----");
    await git(dir,"checkout","main");
    await git(dir,"merge","--no-ff","-m","Merge feature","feature");
    await git(dir,"tag","-a","v1.0","-m","Ready");
    await git(dir,"push","--atomic","origin","main","feature","refs/tags/v1.0");
    const head=await git(dir,"rev-parse","HEAD");
    const tag=await git(dir,"rev-parse","refs/tags/v1.0");
    const latest=await loadRepository(db,"orders");
    expect(latest.refs["refs/heads/main"]).toBe(head);
    expect(latest.refs["refs/tags/v1.0"]).toBe(tag);
    // Force the client to send the non-fast-forward request. The receiver
    // refuses it, preserving Git's distinction between atomic and ordinary pushes.
    const rewind="+"+oid+":refs/heads/main";
    const receipts=async()=>Number((await db.query("SELECT COUNT(*) AS n FROM management_intents WHERE operation='git.receive'").get())!.n);
    const accepted=await receipts();
    await expect(git(dir,"push","--atomic","origin",rewind,"HEAD:refs/heads/rejected")).rejects.toThrow();
    await expect(git(dir,"push","origin",rewind)).rejects.toThrow();
    expect(await loadRepository(db,"orders")).toEqual(latest);
    expect(await receipts()).toBe(accepted);
    await expect(git(dir,"push","origin",rewind,"HEAD:refs/heads/partial")).rejects.toThrow();
    const partial=await loadRepository(db,"orders");
    expect(partial.generation).toBe(latest.generation+1);
    expect(partial.refs).toEqual({...latest.refs,"refs/heads/partial":head});
    expect(await receipts()).toBe(accepted+1);
    expect(await send("export",exportRequest)).toMatchObject({replay:true,result:{mapping:{oid}}});
    expect((await send("export",{...exportRequest,requestId:"new-export"})).code).toBe("GIT_REF_MOVED");
    expect((await send("export",{...exportRequest,branch:"another"})).code).toBe("MANAGEMENT_REQUEST_REUSED");
    const bundle=join(root,"history.bundle");
    await writeFile(bundle,await blob.get(latest.bundleRef!.slice(6)));
    await git(dir,"bundle","verify",bundle);
    await git(root,"clone",bundle,"bundle");
    expect(await git(join(root,"bundle"),"rev-parse","main")).toBe(head);
    await git(dir,"fetch","origin");
    const importRequest={branch:"main",expectedOid:head,resourceId:project,requestId:"import-main"};
    // The workspace, every parent revision, its mapping and the tip must share one commit.
    await db.exec("CREATE TRIGGER interrupt_import BEFORE INSERT ON management_git_history BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    expect((await send("import",importRequest)).status).toBeGreaterThanOrEqual(400);
    expect((await resources.history(project)).length).toBe(1);
    expect((await db.query("SELECT id FROM management_workspaces").all()).length).toBe(1);
    await db.exec("DROP TRIGGER interrupt_import");
    const attempts=await Promise.all([send("import",importRequest),send("import",{...importRequest,requestId:"same-commit"})]);
    const imported=attempts[0];
    expect(imported.result.status).toBe("draft");
    expect(attempts[1].result.revisionId).toBe(imported.result.revisionId);
    expect(attempts[1].result.workspaceId).toBe(imported.result.workspaceId);
    expect(attempts.filter(item=>item.result.reused)).toHaveLength(1);
    expect(await db.query("SELECT id FROM management_workspaces").all()).toHaveLength(2);
    const revisions=await resources.history(project);
    const parents=JSON.parse(revisions.find(row=>row.revision_id===imported.result.revisionId)!.parents) as string[];
    const parentOids=await Promise.all(parents.map(async id=>(await db.query(
      "SELECT git_oid FROM management_git_mappings WHERE repo_id=? AND revision_id=?").get("orders",id))!.git_oid));
    expect(parentOids).toEqual([oid,await git(dir,"rev-parse","feature")]);
    const captured=await blob.get(partial.bundleRef!.slice(6));
    expect(()=>verifyGatewayBundle(captured,partial.refs,[head,...parentOids])).not.toThrow();
    expect(()=>verifyGatewayBundle(captured,latest.refs,[head])).toThrow();
    expect(()=>verifyGatewayBundle(captured,partial.refs,[tag])).toThrow();
    expect(await send("import",importRequest)).toMatchObject({replay:true,result:{revisionId:imported.result.revisionId}});
    expect((await send("import",{...importRequest,resourceId:"project:other"})).code).toBe("MANAGEMENT_REQUEST_REUSED");
    const files=await resources.files(imported.result.revisionId);
    expect(new TextDecoder().decode(files.get("feature.txt"))).toBe("feature\n");
    expect(files.get("binary.dat")).toEqual(binary);
    const index=await resources.index(imported.result.revisionId);
    expect(index["bin/launch"].executable).toBe(true);
    expect(Object.keys(index).sort()).toEqual(["bin/launch","binary.dat","config","feature.txt","main.ts"]);
    expect(Object.keys(await resources.index(initial.revisionId)).sort()).toEqual(["bin","config/old","main.ts"]);
    const binaryExport=await send("export",{branch:"review",expectedOid:null,resourceId:project,revisionId:imported.result.revisionId});
    expect(binaryExport.status).toBe(200);
    expect(binaryExport.result.mapping.oid).toBe(head);
    expect(binaryExport.result.history).toBe("complete");
    await git(dir,"fetch","origin");
    expect(await git(dir,"rev-parse","origin/review:binary.dat")).toBe(await git(dir,"rev-parse","main:binary.dat"));
    expect(await git(dir,"ls-tree","origin/review","bin/launch")).toStartWith("100755 blob ");
    expect(await git(dir,"rev-parse","origin/review^{tree}")).toBe(await git(dir,"rev-parse","main^{tree}"));
    expect((await send("repositories",{repoId:"mirror"})).status).toBe(200);
    const copy=await send("export",{repoId:"mirror",resourceId:project,revisionId:imported.result.revisionId,includeHistory:true,expectedOid:null});
    expect(copy).toMatchObject({status:200,result:{history:"complete",mapping:{oid:head}}});
    const mirror=await loadRepository(db,"mirror");
    expect(mirror.refs).toEqual({"refs/heads/main":head});
    await writeFile(join(root,"mirror.bundle"),await blob.get(mirror.bundleRef!.slice(6)));
    await git(root,"clone","mirror.bundle","mirror");
    expect(await git(join(root,"mirror"),"cat-file","commit","main^2")).toBe(originalCommit);
    expect(await git(join(root,"mirror"),"rev-parse","main^1")).toBe(oid);
    expect(await git(join(root,"mirror"),"rev-parse","main^2")).toBe(parentOids[1]);
    expect((await resources.resources())[0].head_id).toBe(initial.revisionId);
    const store=await AsyncBusinessStore.open(db);
    const system=await store.createBusinessSystem({name:"Orders"});
    const foreman:MachineActor={role:"foreman",id:"foreman",businessSystemId:system.id};
    let activated=false;
    const development=new MachineDevelopment({store,root,blob,authority:async()=>gateway.ledger,publish:async()=>({
      imageDigest:"sha256:"+"b".repeat(64),activate:()=>{activated=true;},discard:async()=>{},
    })});
    const {machineId}=await development.execute("machine.dev.create",{name:"Orders"},foreman) as MachineDevelopmentRecord;
    const promote={machineId,systemId:system.id,branch:"main",expectedOid:head,expectedHead:null};
    expect((await send("promote",{...promote,revisionId:imported.result.revisionId})).code).toBe("GIT_RESOURCE_FORBIDDEN");
    const candidate=await send("import",{branch:"main",expectedOid:head,resourceId:"machine:"+machineId});
    const input={...promote,requestId:"promote",revisionId:candidate.result.revisionId};
    const proposal=await send("promote",input);
    expect(proposal.result).toMatchObject({machineId,status:"pending"});
    expect((await send("promote",input)).result).toEqual(proposal.result);
    const pending=(await development.get(machineId))!.state;
    expect(pending.versions!.refs["refs/heads/main"]).toBeUndefined();
    expect(pending.codeChangeRequests).toHaveLength(1);
    const bare=new MachineGit(root,machineId,blob,false);
    expect(await git(root,"--git-dir="+bare.path,"rev-parse",proposal.result.targetCommit+"^{tree}"))
      .toBe(await git(dir,"rev-parse","main^{tree}"));
    const route=await development.execute("machine.dev.request",{machineId,scope:{path:"/orders",onManagementPort:true,access:"machine",publishers:[]},reason:"Configure"},foreman) as MachineDevelopmentRecord;
    await development.execute("machine.dev.decide",{machineId,requestId:route.state.pending!.id,decision:"approve",reason:"Open route"},foreman);
    await expect(development.execute("machine.dev.publish",{machineId,commit:proposal.result.targetCommit},foreman)).rejects.toHaveProperty("code","MACHINE_CODE_APPROVAL");
    expect(activated).toBe(false);
    await development.execute("machine.dev.decide",{machineId,codeRequestId:proposal.result.codeRequestId,decision:"approve",reason:"Reviewed"},foreman);
    expect((await development.get(machineId))!.state.versions!.refs["refs/heads/main"]).toBe(proposal.result.targetCommit);
    await development.execute("machine.dev.publish",{machineId},foreman);
    expect(activated).toBe(true);
    await git(dir,"checkout","-b","follow-up");
    await git(dir,"rm","feature.txt");
    await writeFile(join(dir,"main.ts"),"changed\n");
    await git(dir,"add","main.ts");
    if(process.platform!=="win32")await chmod(join(dir,"bin","launch"),0o644);
    await git(dir,"update-index","--chmod=-x","bin/launch");
    await git(dir,"commit","-m","Small follow-up");
    const changed=await git(dir,"rev-parse","HEAD");
    expect(await git(dir,"ls-tree",changed,"bin/launch")).toStartWith("100644 blob ");
    await git(dir,"push","origin","follow-up");
    await git(dir,"checkout","main");
    const followUp=(await send("import",{branch:"follow-up",expectedOid:changed,resourceId:"machine:"+machineId})).result;
    const unchanged=(await resources.index(followUp.revisionId))["binary.dat"].digest;
    const read=blob.get.bind(blob),reads:string[]=[];
    blob.get=async id=>{reads.push(id);return read(id);};
    try {
      const review=await send("promote",{...promote,branch:"follow-up",expectedOid:changed,
        expectedHead:proposal.result.targetCommit,revisionId:followUp.revisionId});
      expect(review.result).toMatchObject({status:"pending",changedPaths:["bin/launch","feature.txt","main.ts"]});
      expect(reads).not.toContain(unchanged);
      expect((await development.get(machineId))!.state.versions!.refs["refs/heads/main"]).toBe(proposal.result.targetCommit);
      expect(await git(root,"--git-dir="+bare.path,"rev-parse",review.result.targetCommit+"^{tree}"))
        .toBe(await git(dir,"rev-parse","follow-up^{tree}"));
    } finally {blob.get=read;}
    await expect(git(dir,"push","--force","origin",oid+":main")).rejects.toThrow();
    expect((await loadRepository(db,"orders")).refs["refs/heads/main"]).toBe(head);
    await git(dir,"commit","--allow-empty","-m","Advance without changing the files");
    await git(dir,"push","origin","main");
    const advanced=await git(dir,"rev-parse","main");
    expect(await send("import",importRequest)).toMatchObject({replay:true,result:{revisionId:imported.result.revisionId}});
    expect((await send("import",{...importRequest,requestId:"different"})).code).toBe("GIT_REF_MOVED");
    const later=await send("import",{...importRequest,requestId:"new-tip",expectedOid:advanced});
    expect(later.result.revisionId).not.toBe(imported.result.revisionId);
    expect(later.result.treeDigest).toBe(imported.result.treeDigest);
    expect(await resources.history(project)).toHaveLength(revisions.length+1);
    await writeFile(join(dir,".env"),"fixture=true");
    await git(dir,"add",".env");
    await git(dir,"commit","-m","Private file");
    await expect(git(dir,"push","origin","main")).rejects.toThrow();
    expect((await loadRepository(db,"orders")).refs["refs/heads/main"]).toBe(advanced);
    expect((await send("revoke",{tokenId:grant.result.tokenId})).status).toBe(200);
    await expect(git(dir,"fetch","origin")).rejects.toThrow();
    expect(await readFile(join(root,"bundle","main.ts"),"utf8")).toBe("initial\n");
  } finally {await server.stop(true);await close();}
});

test("GitHub App scopes installation tokens to one repository and fences simultaneous refresh and revocation",{timeout:20_000},async()=>{
  const keys=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
  const pem="-----BEGIN PRIVATE KEY-----\n"+Buffer.from(await crypto.subtle.exportKey("pkcs8",keys.privateKey)).toString("base64")+"\n-----END PRIVATE KEY-----";
  let calls=0,valid=false;
  let release!:()=>void,notify!:()=>void;
  const pending=new Promise<void>(resolve=>{notify=resolve;});
  const done=new Promise<void>(resolve=>{release=resolve;});
  const http:GitHttp=async(url,init)=>{
    calls++;
    const token=new Headers(init.headers).get("authorization")!.slice(7);
    const [header,data,sig]=token.split(".");
    const jwt=JSON.parse(Buffer.from(data,"base64url").toString());
    const body=JSON.parse(String(init.body));
    valid=await crypto.subtle.verify("RSASSA-PKCS1-v1_5",keys.publicKey,Buffer.from(sig,"base64url"),Buffer.from(header+"."+data)) &&
      jwt.iss==="app-id" && jwt.exp-jwt.iat<=600 && init.redirect==="error" &&
      url==="https://api.github.com/app/installations/42/access_tokens" && body.repository_ids.length===1 && body.repository_ids[0]===9 &&
      body.permissions.contents==="read";
    notify();
    await done;
    return Response.json({token:"synthetic-installation",expires_at:new Date(Date.now()+3_600_000).toISOString(),
      repositories:[{id:9,full_name:"org/orders"}],permissions:{contents:"read"}});
  };
  const {send,db,close,secret,root,blob,ledger,resources,vault}=await fixture(http);
  try {
    await send("repositories");
    const input={url:"https://github.com/org/orders.git",login:"github-app",account:"org",clientId:"app-id",installationId:42,repositoryId:9,privateKey:pem};
    expect((await send("connect",{...input,url:"https://example.invalid/org/orders.git"})).status).toBe(400);
    expect((await send("connect",input)).status).toBe(200);
    const wrongHost=await createGitGateway(db,blob,secret,join(root,"another"),ledger,resources,http);
    const rejected=await wrongHost.handle(new Request("http://localhost/api/v1/git/authorize",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({repoId:"orders",requestId:"wrong"})}),true);
    expect(rejected?.status).toBe(400);
    expect(calls).toBe(0);
    const first=send("authorize");
    await pending;
    expect((await send("authorize")).code).toBe("GIT_AUTH_BUSY");
    expect((await send("disconnect")).status).toBe(200);
    release();
    expect((await first).code).toBe("GIT_LOGIN_REQUIRED");
    expect(valid).toBe(true);
    expect(calls).toBe(1);
    expect((await loadRepository(db,"orders")).remote).toBeNull();
    expect(vault.size).toBe(0);
    await send("connect",input);
    expect((await send("authorize")).status).toBe("ready");
    expect((await send("authorize")).status).toBe("ready");
    expect(calls).toBe(2);
    const log=JSON.stringify([await loadRepository(db,"orders"),await db.query("SELECT * FROM management_intents").all()]);
    expect(log).not.toContain("PRIVATE KEY");
    expect(log).not.toContain("synthetic-installation");
  } finally {release();await close();}
});

test("GitLab PKCE binds the browser and account, rotates once and stops after an uncertain refresh",async()=>{
  const requests:URLSearchParams[]=[];
  let unavailable=false;
  const {send,db,close,gateway,vault}=await fixture(async(url,opts)=>{
    if(url==="https://gitlab.example.invalid/api/v4/user")return Response.json({username:"dev"});
    if(url!=="https://gitlab.example.invalid/oauth/token" || opts.redirect!=="error")throw Error("Unexpected provider");
    requests.push(new URLSearchParams(String(opts.body)));
    if(unavailable)throw Error("Connection lost");
    return Response.json({scope:"read_user write_repository",token_type:"Bearer",expires_in:7200,
      access_token:"synthetic-access-"+requests.length,refresh_token:"synthetic-refresh-"+requests.length});
  });
  try {
    await send("repositories");
    const issued=await send("connect",{url:"https://gitlab.example.invalid/group/project.git",login:"gitlab-oauth",account:"dev",clientId:"mock",write:true});
    const auth=new URL(issued.authorizeUrl);
    expect(auth.pathname).toBe("/oauth/authorize");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(issued.cookieHeader).toContain("HttpOnly");
    expect(issued.cookie).toBeUndefined();
    const callback=new URL(auth.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state",auth.searchParams.get("state")!);
    callback.searchParams.set("code","test-code");
    const finish=(cookie:string)=>gateway.handle(new Request(callback,{headers:{cookie}}),false);
    expect((await finish("invalid"))?.status).toBe(401);
    expect(requests).toHaveLength(0);
    const cookie=issued.cookieHeader.split(";")[0];
    expect((await finish(cookie))?.status).toBe(204);
    expect((await finish(cookie))?.status).toBe(401);
    expect(requests).toHaveLength(1);
    expect(requests[0].get("code")).toBe("test-code");
    expect(createHash("sha256").update(requests[0].get("code_verifier")!).digest("base64url")).toBe(auth.searchParams.get("code_challenge"));
    const expire=async()=>{
      const remote=(await loadRepository(db,"orders")).remote!;
      remote.auth!.accessExpiry=0;
      await db.query("UPDATE management_git_repositories SET remote_json=? WHERE repo_id=?").run(JSON.stringify(remote),"orders");
    };
    await expire();
    expect((await send("authorize")).status).toBe("ready");
    expect(requests[1].get("grant_type")).toBe("refresh_token");
    expect(requests[1].get("refresh_token")).toBe("synthetic-refresh-1");
    expect(vault.size).toBe(1);
    expect([...vault.values()][0]).toContain("synthetic-refresh-2");
    await expire();
    unavailable=true;
    expect((await send("authorize")).code).toBe("GIT_LOGIN_REQUIRED");
    expect((await send("authorize")).code).toBe("GIT_LOGIN_REQUIRED");
    expect(requests).toHaveLength(3);
    expect((await loadRepository(db,"orders")).remote?.auth?.status).toBe("reauthorize");
    const history=JSON.stringify(await db.query("SELECT * FROM management_intents").all());
    expect(history).not.toContain("synthetic-refresh");
    expect(history).not.toContain("test-code");
  } finally {await close();}
});
