import { test,expect } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import { createGitGateway, loadRepository } from "../src/git-gateway";
import { randomUuid } from "../src/legacy/foundation";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { LocalBlobProvider, type SecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

async function fixture() {
  const root=await mkdtemp(join(tmpdir(),"mao-git-api-"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const vault=new Map<string,string>();
  const secret:SecretProvider={kind:"local",status:()=>({kind:"local",mode:"local",available:true}),
    put:async(k,v)=>{vault.set(k,v);},delete:async k=>vault.delete(k),has:async k=>vault.has(k),get:async k=>vault.get(k)};
  const ledger=new CommandLedger(db);
  const resources=new ResourceManager(ledger,blob);
  const gateway=await createGitGateway(db,blob,secret,root,ledger,resources);
  const send=async(op:string,body:Record<string,unknown>={},admin=true):Promise<Record<string,any>>=>{
    const req=new Request("http://localhost/api/v1/git/"+op,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({repoId:"orders",requestId:randomUuid(),...body})});
    const res=(await gateway.handle(req,admin))!;
    return {status:res.status,...await res.json() as Record<string,any>};
  };
  return {gateway,root,db,ledger,resources,blob,send,vault,close:async()=>{
    await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }};
}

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

test("real Git Smart HTTP round trips refs, merges, bundles and protected revision mappings", {timeout:240_000},async()=>{
  if(!Bun.which("git"))return;
  const {send,gateway,root,db,resources,blob,close}=await fixture();
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request,server) {
    server.timeout(request,120);
    return (await gateway.handle(request,false))??new Response(null,{status:404});
  }});
  try {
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
    const initial=(await resources.write({requestId:"first",workspaceId:ws.workspaceId,expectedDraft:null,changes:{"main.ts":"initial\n"},submit:true})).result;
    const exported=await send("export",{revisionId:initial.revisionId,resourceId:project,expectedOid:null});
    expect(exported.status).toBe(200);
    const oid=exported.result.mapping.oid;
    await git(root,"clone",url,"work");
    const dir=join(root,"work");
    expect(await git(dir,"rev-parse","HEAD")).toBe(oid);
    await git(dir,"checkout","-b","feature");
    await writeFile(join(dir,"feature.txt"),"feature\n");
    const binary=new Uint8Array([0,255,254,0,3,0,128]);
    await writeFile(join(dir,"binary.dat"),binary);
    await git(dir,"add","feature.txt","binary.dat");
    await git(dir,"commit","-m","Feature");
    await git(dir,"checkout","main");
    await git(dir,"merge","--no-ff","-m","Merge feature","feature");
    await git(dir,"tag","-a","v1.0","-m","Ready");
    await git(dir,"push","--atomic","origin","main","feature","refs/tags/v1.0");
    const head=await git(dir,"rev-parse","HEAD");
    const tag=await git(dir,"rev-parse","refs/tags/v1.0");
    const latest=await loadRepository(db,"orders");
    expect(latest.refs["refs/heads/main"]).toBe(head);
    expect(latest.refs["refs/tags/v1.0"]).toBe(tag);
    const bundle=join(root,"history.bundle");
    await writeFile(bundle,await blob.get(latest.bundleRef!.slice(6)));
    await git(dir,"bundle","verify",bundle);
    await git(root,"clone",bundle,"bundle");
    expect(await git(join(root,"bundle"),"rev-parse","main")).toBe(head);
    await git(dir,"fetch","origin");
    const imported=await send("import",{branch:"main",expectedOid:head,resourceId:project});
    expect(imported.result.status).toBe("draft");
    const files=await resources.files(imported.result.revisionId);
    expect(new TextDecoder().decode(files.get("feature.txt"))).toBe("feature\n");
    expect(files.get("binary.dat")).toEqual(binary);
    const binaryExport=await send("export",{branch:"review",expectedOid:null,resourceId:project,revisionId:imported.result.revisionId});
    expect(binaryExport.status).toBe(200);
    await git(dir,"fetch","origin");
    expect(await git(dir,"rev-parse","origin/review:binary.dat")).toBe(await git(dir,"rev-parse","main:binary.dat"));
    expect((await resources.resources())[0].head_id).toBe(initial.revisionId);
    await expect(git(dir,"push","--force","origin",oid+":main")).rejects.toThrow();
    expect((await loadRepository(db,"orders")).refs["refs/heads/main"]).toBe(head);
    await writeFile(join(dir,".env"),"fixture=true");
    await git(dir,"add",".env");
    await git(dir,"commit","-m","Private file");
    await expect(git(dir,"push","origin","main")).rejects.toThrow();
    expect((await loadRepository(db,"orders")).refs["refs/heads/main"]).toBe(head);
    expect((await send("revoke",{tokenId:grant.result.tokenId})).status).toBe(200);
    await expect(git(dir,"fetch","origin")).rejects.toThrow();
    expect(await readFile(join(root,"bundle","main.ts"),"utf8")).toBe("initial\n");
  } finally {await server.stop(true);await close();}
});
