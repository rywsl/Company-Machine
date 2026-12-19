import { test,expect } from "bun:test";
import { generateKeyPairSync,randomBytes } from "node:crypto";
import { mkdir,mkdtemp,realpath,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { viewerWebSocket } from "../src/browser-socket";
import { ExecutionNode } from "../src/execution-node";
import { ExecutionPlane } from "../src/execution-plane";
import { createGitGateway,loadRepository } from "../src/git-gateway";
import { GitProjection } from "../src/git-projection";
import { executeHostGit } from "../src/host-git";
import { gitTarget } from "../src/host-git-protocol";
import type { GitNetwork } from "../src/host-git-pack";
import { randomUuid } from "../src/legacy/foundation";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { LocalBlobProvider,LocalSecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { UnavailableVaultStore } from "../src/vault";
import { OwnerResources } from "../src/owner-resources";
import { capacity,localCapacity } from "../src/execution-model";
import { deployGitEnv } from "../src/host-git-deploy";

const fixtureKey=()=>generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},
  privateKeyEncoding:{type:"pkcs8",format:"pem"}}).privateKey;

test("Deploy Key registration stays local and rotation or cross-repository reuse revokes the approval",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao deploy owner-")),dir=join(root,"git-keys");
  const hostId="fixture-host",scope="orders",repoId="reports";
  const keyPath=join(dir,repoId+".key"),key=fixtureKey();
  const rule={login:"deploy-key",enabled:true,hostId,scope,repoId,account:"fixture",url:"ssh://fixture@example.invalid/team/reports.git",action:"git.fetch",branch:"main"};
  const owner=new OwnerResources(root,hostId,"fixture-secret",{git:executeHostGit});
  const policy=async(more:Record<string,unknown>={})=>Bun.write(join(root,"git.json"),JSON.stringify({reader:rule,...more}));
  try {
    await policy();
    expect(await owner.report()).toHaveLength(0);
    await mkdir(dir,{mode:0o700});
    await writeFile(keyPath,key,{mode:0o600});
    await policy({writer:{...rule,action:"git.push"},invalid:{...rule,keyPath},bad:{...rule,url:"https://example.invalid/team/reports.git"}});
    const entries=await owner.report();
    expect(entries).toHaveLength(2);
    const first=entries[0];
    expect(first.git).toMatchObject({login:"deploy-key",branch:"main",repoId});
    const report=capacity({...localCapacity(),ownerResources:entries});
    expect(report.ownerResources).toEqual(entries);
    for(const privateData of [root,key,"git-keys",rule.url,"example.invalid","PRIVATE KEY"])expect(JSON.stringify(entries)).not.toContain(privateData);
    const claim={kind:"host" as const,service:"git" as const,gitAction:"git.fetch" as const,resourceId:"reader",grantVersion:1,ownerVersion:first.ownerVersion};
    await owner.check(claim,scope);
    const env=deployGitEnv(keyPath);
    expect(env.GIT_SSH_COMMAND).toContain("IdentitiesOnly=yes");
    expect(env.GIT_SSH_COMMAND).toContain("IdentityAgent=none");
    expect(env.GIT_SSH_COMMAND).toContain("StrictHostKeyChecking=yes");
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain(key);
    await writeFile(join(dir,"other.key"),key,{mode:0o600});
    await policy({other:{...rule,repoId:"other",url:"ssh://fixture@example.invalid/team/other.git"}});
    expect(await owner.report()).toHaveLength(0);
    await expect(owner.check(claim,scope)).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await policy();
    await writeFile(keyPath,fixtureKey(),{mode:0o600});
    expect((await owner.report())[0].ownerVersion).not.toBe(first.ownerVersion);
    await expect(owner.check(claim,scope)).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await rm(keyPath);
    expect(await owner.report()).toHaveLength(0);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:4});}
});

test("paired Git host transfers only the approved branch and reconciles a lost push reply after reconnect",{timeout:300_000},()=>pairedTransfer("manager"));
test("paired Deploy Key fetch and push use owner targets and reconcile without transmitting private identity",{timeout:300_000},()=>pairedTransfer("deploy-key"));

async function pairedTransfer(login:"manager"|"deploy-key"){
  const root=await realpath(await mkdtemp(join(tmpdir(),"mao-host-git-"))),folder=join(root,"worker"),bare=join(root,"bare");
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const ledger=new CommandLedger(db);
  const resources=new ResourceManager(ledger,blob);
  const plane=new ExecutionPlane({db,blob,root,mode:"distributed",commands:ledger,authorityEpoch:tx=>ledger.authority(tx)});
  const gateway=await createGitGateway(db,blob,new LocalSecretProvider(new UnavailableVaultStore()),root,ledger,resources,undefined,plane);
  await plane.start();
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:viewerWebSocket,async fetch(request,listener){
    if(new URL(request.url).pathname==="/api/node/v1/socket")return plane.upgrade(request,listener);
    return plane.node(request);
  }});
  const account="git-test-user",repoId="orders",branch="main",scope="biz";
  const deploy=login==="deploy-key",secret=fixtureKey(),keyPath=join(folder,"git-keys",repoId+".key");
  const url=deploy?"ssh://git-test-user@example.invalid/team/orders.git":"https://example.invalid/team/orders.git";
  const send=async(op:string,data:Record<string,unknown>={})=>{
    const request=new Request("http://localhost/api/v1/git/"+op,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({repoId,requestId:randomUuid(),...data})});
    return await (await gateway.handle(request,true))!.json() as Record<string,any>;
  };
  const list=async()=>{
    const response=await gateway.handle(new Request("http://localhost/api/v1/git/repositories"),true);
    return (await response!.json() as any).repositories[0];
  };
  const steps:string[]=[],calls:string[]=[];
  let drop=false;
  const network:GitNetwork=async(git,args,env,signal)=>{
    expect(args).toContain(url);
    if(deploy) {
      expect(env).toEqual(deployGitEnv(keyPath));
      expect(JSON.stringify([args,env])).not.toContain(secret);
    } else {
      expect(env.GIT_CONFIG_VALUE_1).toBe(account);
      expect(env.GCM_INTERACTIVE).toBe("never");
    }
    calls.push(args[0]);
    // The test transport replaces just the approved origin. No credential helper or external service is invoked.
    const output=await git.run(args.map(v=>v===url?bare:v),{signal,env:{GIT_ALLOW_PROTOCOL:"file"}});
    if(drop&&args[0]==="push"){drop=false;throw Error("lost remote reply");}
    return output;
  };
  const makeNode=()=>new ExecutionNode({root:folder,name:"logged-in",address:server.url.origin,services:{
    git:async(input,signal,ctx)=>{
      steps.push(ctx.gitStep!);
      return executeHostGit(input,signal,ctx,undefined,network);
    },
  }});
  let node=makeNode();
  const remoteHead=()=>GitProjection.with(blob,{refs:{},bundleRef:null},async git=>
    (await git.run(["--git-dir="+bare,"rev-parse","refs/heads/main"])).toString().trim());
  try {
    const before=await GitProjection.with(blob,{refs:{},bundleRef:null},async git=>{
      await git.run(["init","--bare","--template=","--initial-branch=main",bare]);
      const object=(await git.run(["hash-object","-w","--stdin"],{input:randomBytes(680000)})).toString().trim();
      const tree=(await git.run(["mktree"],{input:Buffer.from("100644 blob "+object+"\tasset.bin\n")})).toString().trim();
      const id=(await git.run(["-c","user.name=Test","-c","user.email=test@factory.invalid","commit-tree",tree,"-m","initial"])).toString().trim();
      await git.run(["push",bare,id+":refs/heads/main",id+":refs/heads/other"],{env:{GIT_ALLOW_PROTOCOL:"file"}});
      return id;
    });
    await send("repositories");
    const {hostId}=await node.pair((await plane.ledger.invite()).invitation);
    await plane.ledger.hostAction(hostId,"approve");
    const rule={hostId,url,branch,scope,repoId,account,login,enabled:true};
    const policy={reader:{...rule,action:"git.fetch"},writer:{...rule,action:"git.push"}};
    if(deploy) {
      await mkdir(join(folder,"git-keys"),{mode:0o700});
      await writeFile(keyPath,secret,{mode:0o600});
    }
    await Bun.write(join(folder,"git.json"),JSON.stringify(policy));
    await node.start();
    const host=(await plane.ledger.hosts()).find(h=>h.hostId===hostId)!;
    expect(host.capability.ownerResources).toHaveLength(2);
    for(const grant of host.capability.ownerResources!) {
      await plane.ledger.bind({...grant,hostId,kind:"git",expiresAt:Date.now()+300000});
    }
    const repository=await list();
    expect(repository.hostBindings).toHaveLength(2);
    for(const secret of ["ownerVersion",url,account])expect(JSON.stringify(repository)).not.toContain(secret);
    const bind=(resourceId:string)=>({resourceId,scope,expectedVersion:1,branch});
    const connection=deploy?{login}:{login,account,url};
    const read={...connection,hostBinding:bind("reader")};
    const write={...connection,write:true,hostBinding:bind("writer")};
    if(deploy)for(const override of [{url},{account},{keyPath},{privateKey:"invalid"},{token:"no"},{hostBinding:undefined}])
      expect((await send("connect",{...read,...override})).code).toBe("GIT_HOST_GRANT_INVALID");
    for(const invalid of [{write:true},{login:"token",token:"fake",account,url:"https://example.invalid/team/orders.git"},{hostBinding:{...read.hostBinding,scope:"other"}},
      {hostBinding:{...read.hostBinding,branch:"other"}},{hostBinding:{...read.hostBinding,expectedVersion:2}}]){
      expect((await send("connect",{...read,...invalid})).code).toBe("GIT_HOST_GRANT_INVALID");
    }
    expect((await send("connect",read)).result.connectionId).toBeTruthy();
    expect((await list()).remote.hostBinding).toEqual({...read.hostBinding,hostId,action:"git.fetch"});
    const context={root:folder,resourceId:"reader",scope,hostId,repoId,connectionId:"test",gitAction:"git.fetch" as const,
      gitStep:"fetch" as const,authorize:async()=>{}};
    const target=gitTarget(repoId,"git.fetch",login,account,url,"refs/heads/main");
    const direct=(payload:object)=>executeHostGit({operation:"git.fetch",target,...payload},new AbortController().signal,
      context,undefined,network);
    await expect(direct({target:gitTarget(repoId,"git.fetch",login,"another-account",url,"refs/heads/main")})).rejects.toThrow();
    await expect(direct({target:gitTarget(repoId,"git.fetch",login,account,url+"/other","refs/heads/main")})).rejects.toThrow();
    await expect(direct({url})).rejects.toThrow();
    await expect(direct({operation:"git.push"})).rejects.toThrow();
    expect((await send("fetch",{branch:"other"})).code).toBe("GIT_HOST_GRANT_INVALID");
    expect((await send("push",{branch})).code).toBe("GIT_LOGIN_REQUIRED");
    expect(calls).toHaveLength(0);
    const fetched=await send("fetch",{requestId:"one"});
    expect(fetched).toMatchObject({result:{refs:{"refs/remotes/origin/main":before}}});
    expect((await loadRepository(db,repoId)).refs).toEqual({"refs/remotes/origin/main":before});
    expect((await send("fetch",{requestId:"one"})).replay).toBe(true);
    expect(calls).toEqual(["fetch"]);
    expect(steps.filter(s=>s==="download")).toHaveLength(2);
    await plane.ledger.revoke("reader");
    expect((await send("fetch",{requestId:"one"})).code).toBe("GIT_HOST_GRANT_INVALID");
    expect((await list()).hostBindings).toHaveLength(1);
    const resourceId="project:orders";
    const imported=(await send("import",{resourceId,expectedOid:before,tracking:true})).result;
    const exportRef=(revisionId:string,expectedOid:string|null)=>send("export",{resourceId,revisionId,expectedOid,includeHistory:true});
    expect((await exportRef(imported.revisionId,null)).result.mapping.oid).toBe(before);
    let draft=imported.revisionId;
    const advance=async(expectedOid:string,text:string)=>{
      const changed=await resources.write({requestId:randomUuid(),workspaceId:imported.workspaceId,
        expectedDraft:draft,changes:{"extra.txt":text},submit:false});
      draft=changed.result.revisionId;
      return (await exportRef(draft,expectedOid)).result.mapping.oid;
    };
    const next=await advance(before,"second");
    expect((await send("connect",{...write,autoFetchMinutes:2})).code).toBe("GIT_HOST_GRANT_INVALID");
    const {connectionId}=(await send("connect",write)).result;
    expect(connectionId).toBeTruthy();
    const invalid={effectId:"fake",fence:1,expiresAt:Date.now()+120000,epoch:(await ledger.status()).epoch};
    await expect(plane.invoke({resourceId:"writer",scope,requestId:invalid.effectId,expectedVersion:1,
      service:{service:"git",gitAction:"git.push",gitStep:"push",repoId,connectionId,effect:invalid},
      payload:{operation:"git.push",target:gitTarget(repoId,"git.push",login,account,url,"refs/heads/main"),
        oid:next,expectedRemoteOid:before}})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await send("fetch")).code).toBe("GIT_HOST_GRANT_INVALID");
    const push={branch,oid:next,expectedRemoteOid:before};
    expect((await send("push",{...push,branch:"other"})).code).toBe("GIT_HOST_GRANT_INVALID");
    expect(await send("push",push)).toMatchObject({status:"confirmed",oid:next});
    expect(await remoteHead()).toBe(next);
    expect(steps.filter(s=>s==="stage")).toHaveLength(2);
    expect(await send("push",push)).toMatchObject({status:"confirmed",replay:true});
    const third=await advance(next,"third");
    drop=true;
    const last={branch,oid:third,expectedRemoteOid:next};
    const lost=await send("push",last);
    expect(lost.status).toBe("uncertain");
    expect(await remoteHead()).toBe(third);
    await node.close();
    node=makeNode();
    await node.start();
    expect(await send("push",last)).toMatchObject({status:"uncertain",replay:true});
    expect(await send("reconcile",{effectId:lost.effectId})).toMatchObject({status:"confirmed",oid:third});
    const delivered=await db.query("SELECT state FROM management_effects WHERE operation='git.push'").all();
    expect(delivered).toEqual([{state:"confirmed"},{state:"confirmed"}]);
    await plane.ledger.revoke("writer");
    expect((await send("push",last)).code).toBe("GIT_HOST_GRANT_INVALID");
    expect(calls.filter(c=>c==="push")).toHaveLength(2);
    expect(JSON.stringify(await db.query("SELECT body FROM execution_tasks").all())).not.toContain(account);
    if(deploy){
      const persisted=JSON.stringify([await list(),await db.query("SELECT * FROM management_git_repositories").all(),
        await db.query("SELECT * FROM execution_tasks").all(),await db.query("SELECT * FROM execution_hosts").all(),
        await db.query("SELECT * FROM management_intents").all()]);
      for(const item of [keyPath,secret,"PRIVATE KEY","git-keys",url,account])expect(persisted).not.toContain(item);
    }
  } finally {
    await node.close();server.stop(true);await plane.close();await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
}
