import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHttp } from "../src/git-authorization";
import { createGitGateway, loadRepository } from "../src/git-gateway";
import { gitLfsOrigins, parseGitLfsPointer, resolveGitLfs } from "../src/git-lfs";
import { CommandLedger, rejectManagement } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { LocalBlobProvider, type SecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const bytes=Buffer.from("verified content");
const ref={oid:createHash("sha256").update(bytes).digest("hex"),size:bytes.byteLength};
const digest="sha256:"+ref.oid;
const url="https://code.invalid/proj/lib";
const href="https://code.invalid/assets/one";
const external="https://images.invalid:9443";
const action=(href:string,header?:unknown)=>Response.json({objects:[{...ref,actions:{download:{href,header}}}]});
const allow=async()=>{};

async function fixture(http:GitHttp,token=false) {
  const root=await mkdtemp(join(tmpdir(),"mao-lfs-test-"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const values=new Map<string,string>();
  const vault:SecretProvider={kind:"local",status:()=>({kind:"local",mode:"local",available:true}),
    put:async(k,v)=>{values.set(k,v);},delete:async k=>values.delete(k),has:async k=>values.has(k),get:async k=>values.get(k)};
  const ledger=new CommandLedger(db);
  const gateway=await createGitGateway(db,blob,vault,root,ledger,new ResourceManager(ledger,blob),http);
  const post=async(op:string,args:object={})=>{
    const res=await gateway.handle(new Request("http://localhost/api/v1/git/"+op,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({repoId:"lib",requestId:crypto.randomUUID(),...args})}),true);
    expect(res?.status).toBe(200);
  };
  await post("repositories");
  await post("connect",{url,...(token?{login:"token",account:"dev",token:"synthetic"}:{login:"public"})});
  const target=await loadRepository(db,"lib");
  return {blob,root,post,resolve:(authorize=allow,origins?:string[])=>resolveGitLfs(gateway,target,ref,authorize,origins),
    close:async()=>{await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}};
}

test("LFS recognizes only canonical pointers and exact HTTPS origins",()=>{
  const pointer="version https://git-lfs.github.com/spec/v1\noid "+digest+"\nsize "+ref.size+"\n";
  expect(parseGitLfsPointer(Buffer.from(pointer))).toEqual(ref);
  for(const bad of [pointer.trim(),pointer+"\n",pointer+"extra",pointer.replace("https","http"),
    pointer.replace(ref.oid,ref.oid.toUpperCase()),...["-1","01","1.0","9007199254740992"].map(v=>pointer.replace("size "+ref.size,"size "+v))])
    expect(parseGitLfsPointer(Buffer.from(bad))).toBeUndefined();
  expect(gitLfsOrigins(undefined)).toEqual([]);
  expect(gitLfsOrigins([external+"/","https://CODE.invalid:443",external])).toEqual(["https://code.invalid",external]);
  for(const bad of [external,null,["https://*.invalid"],["https://host/path/.."],["https://@host"],
    ["https://u:p@host"],["https://host#"],["https://host?"],["http://host"],["https://host\\evil"],Array(33).fill(external)])
    expect(()=>gitLfsOrigins(bad)).toThrow("GIT_LFS_ORIGIN_FORBIDDEN");
});

test("LFS sends repository credentials only to Batch and verifies the downloaded object",async()=>{
  for(const token of [false,true]){
    const calls:{target:string;init:RequestInit}[]=[];
    const f=await fixture(async(target,init)=>{
      calls.push({target,init});
      return init.method==="POST"?action(href,{Authorization:"Bearer action-only"}):new Response(bytes);
    },token);
    try {
      if(!token)Object.defineProperty(f.blob,"putChunks",{value:undefined});
      expect(await f.resolve()).toEqual({digest,size:ref.size});
      expect(Buffer.from(await f.blob.get(digest)).equals(bytes)).toBe(true);
      expect(calls.map(c=>c.target)).toEqual([url+".git/info/lfs/objects/batch",href]);
      expect(JSON.parse(String(calls[0].init.body))).toEqual({operation:"download",transfers:["basic"],objects:[ref],hash_algo:"sha256"});
      for(const {init} of calls)expect(init).toMatchObject({redirect:"error",credentials:"omit"});
      expect(new Headers(calls[0].init.headers).get("authorization")).toBe(token?"Basic "+Buffer.from("dev:synthetic").toString("base64"):null);
      expect(new Headers(calls[1].init.headers).get("authorization")).toBe("Bearer action-only");
      await f.post("disconnect");
      await expect(f.resolve()).rejects.toThrow("GIT_LOGIN_REQUIRED");
      expect(calls).toHaveLength(2);
    } finally {await f.close();}
  }
});

test("LFS requires explicit external origins and refuses redirects and forwarded headers",async()=>{
  let batch=()=>action(external+"/data?ticket=one");
  let get=()=>new Response(bytes);
  const reads:RequestInit[]=[];
  const f=await fixture(async(_,init)=>{
    if(init.method==="POST")return batch();
    reads.push(init);
    return get();
  },true);
  try {
    await expect(f.resolve()).rejects.toThrow("GIT_LFS_ORIGIN_FORBIDDEN");
    const load=()=>f.resolve(allow,[external]);
    for(const test of [()=>action("https://images.invalid/data"),()=>action("https://name@code.invalid/path"),
      ()=>action("http://code.invalid/path"),()=>action(external,{Authorization:"Bearer synthetic"}),
      ()=>action(href,{Cookie:"x"}),()=>action(href,{Host:"other.invalid"})]){
      batch=test;
      await expect(load()).rejects.toThrow("GIT_LFS_ORIGIN_FORBIDDEN");
    }
    batch=()=>Response.redirect(external);
    await expect(load()).rejects.toThrow("GIT_LFS_INVALID");
    expect(reads).toHaveLength(0);
    batch=()=>action(external+"/data?ticket=one");
    get=()=>Response.redirect(href);
    await expect(load()).rejects.toThrow("GIT_LFS_INVALID");
    get=()=>{throw Error("signed?ticket=secret");};
    await expect(load()).rejects.toThrow(/^GIT_LFS_TRANSFER_FAILED$/);
    get=()=>new Response(bytes);
    expect(await load()).toEqual({digest,size:ref.size});
    expect(reads).toHaveLength(3);
    for(const init of reads) {
      expect(init).toMatchObject({redirect:"error",credentials:"omit",method:"GET"});
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    }
  } finally {await f.close();}
});

test("LFS rejects unrelated Batch replies and incomplete or corrupt content before CAS publication",async()=>{
  let batch=()=>action(href);
  let get=()=>new Response(bytes);
  const f=await fixture(async(_,init)=>init.method==="POST"?batch():get());
  try {
    const obj={...ref,actions:{download:{href}}};
    for(const bad of [{objects:[obj,obj]},{objects:[obj],transfer:"other"},{objects:[obj],hash_algo:"sha512"},
      ...[{oid:"b".repeat(64)},{size:0},{error:{code:404}}].map(extra=>({objects:[{...obj,...extra}]}))]){
      batch=()=>Response.json(bad);
      await expect(f.resolve()).rejects.toThrow("GIT_LFS_INVALID");
    }
    batch=()=>Response.json({padding:"x".repeat(65536)});
    await expect(f.resolve()).rejects.toThrow("GIT_SIZE_LIMIT");
    batch=()=>action(href);
    for(const bad of [()=>new Response(bytes.subarray(1)),()=>new Response(Buffer.alloc(bytes.length)),
      ()=>new Response(Buffer.concat([bytes,bytes])),()=>new Response(bytes,{status:206}),
      ()=>new Response(bytes,{headers:{"content-length":"1"}})]){
      get=bad;
      await expect(f.resolve()).rejects.toThrow("GIT_LFS_INVALID");
    }
    expect(await f.blob.exists(digest)).toBe(false);
    expect((await readdir(join(f.root,"cas"))).filter(x=>x.endsWith(".part"))).toEqual([]);
  } finally {await f.close();}
});

test("LFS rechecks revocation before download, during transfer and before confirmation",async()=>{
  for(const when of ["before","batch","download","publish"]){
    let phase="before",gets=0;
    const f=await fixture(async(_,init)=>{
      if(init.method==="POST"){phase="batch";return action(href);}
      gets++;
      phase="download";
      return new Response(bytes);
    });
    try {
      await expect(f.resolve(async()=>{
        if(phase===when||when==="publish"&&await f.blob.exists(digest))rejectManagement("GIT_REFERENCE_FORBIDDEN");
      })).rejects.toThrow("GIT_REFERENCE_FORBIDDEN");
      expect(gets).toBe(["before","batch"].includes(when)?0:1);
      expect(await f.blob.exists(digest)).toBe(when==="publish");
    } finally {await f.close();}
  }
});
