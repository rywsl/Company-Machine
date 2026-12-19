import {expect,test} from "bun:test";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {viewerWebSocket} from "../src/browser-socket";
import {TransferBudget,transferBackoff} from "../src/execution-bandwidth";
import {ExecutionNode} from "../src/execution-node";
import {ExecutionPlane} from "../src/execution-plane";
import {ChunkSlots,ExecutionCache,ExecutionObjects} from "../src/execution-transfer";
import {digestBytes,digestFile,FakeClock,SystemClock} from "../src/legacy/foundation";
import {LocalBlobProvider} from "../src/providers";
import {AsyncProviderStateDatabase} from "../src/state-database";
import {BunSqliteStateProvider} from "../src/storage-bun-sql";

const MiB=1024*1024;
const slice=MiB/16;
function virtual(auto=false){
  const clock=new FakeClock();
  let tick:(()=>void)|undefined;
  const budget=new TransferBudget(MiB,clock,(seconds,wake)=>{
    expect(tick).toBeUndefined();
    const next=()=>{if(tick===next){tick=undefined;clock.advance(seconds);wake();}};
    tick=next;
    if(auto)queueMicrotask(next);
    return ()=>{if(tick===next)tick=undefined;};
  });
  return {clock,budget,tick:()=>tick!(),waiting:()=>!!tick};
}

test("node bandwidth uses one bounded FIFO and cancels pending work without holding tokens",async()=>{
  expect(TransferBudget.configured(undefined)).toBeUndefined();
  expect(new ChunkSlots().budget).toBeUndefined();
  for(const invalid of [""," ","0","-1","0.1","2x","1e3","Infinity","9007199254740992"])
    expect(()=>TransferBudget.configured(invalid)).toThrow();
  expect(TransferBudget.configured("1")?.slice).toBe(slice);
  expect(TransferBudget.configured("1000")?.slice).toBe(256*1024);
  const {budget,clock,tick,waiting}=virtual();
  const interrupted=new AbortController(),queued=new AbortController();
  const head=budget.take(slice,interrupted.signal);
  const upload=budget.take(slice/2);
  const other=budget.take(slice,queued.signal);
  const download=budget.take(slice);
  const cancelled=Promise.allSettled([other,head]);
  queued.abort(new Error("queued"));
  interrupted.abort(new Error("head"));
  expect((await cancelled).map(row=>row.status==="rejected"&&row.reason.message)).toEqual(["queued","head"]);
  tick();
  await upload;
  expect(clock.monotonic()).toBe(1/32);
  tick();
  await download;
  expect(clock.monotonic()).toBe(3/32);
  expect(waiting()).toBe(false);
  clock.advance(100);
  await budget.take(slice);
  const next=budget.take(slice);
  expect(waiting()).toBe(true);
  tick();
  await next;
  expect(clock.monotonic()).toBe(100+5/32);
  const controller=new AbortController();
  const delay=transferBackoff(10,controller.signal);
  controller.abort(new Error("stop"));
  await expect(delay).rejects.toThrow("stop");
});

test("paced downloads and upload streams pay for every retry and skip verified cache hits",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-budget-"));
  try {
    const {budget,clock}=virtual(true);
    const cache=new ExecutionCache(join(root,"cache"),MiB,new ChunkSlots(budget));
    const blob=new LocalBlobProvider(join(root,"cas"));
    const source=new ExecutionObjects(blob,root);
    const bytes=new Uint8Array(3*slice).fill(23);
    const id=await blob.put(bytes);
    const ranges:string[]=[];
    const request=async(index?:number,range?:string)=>{
      if(index!==undefined) {
        ranges.push(range!);
        if(ranges.length===2)throw new Error("interrupted");
      }
      return source.fetch(id,index,range);
    };
    await expect(cache.obtain(id,request)).rejects.toThrow("interrupted");
    expect(clock.monotonic()).toBe(2/16);
    const sent=budget.body(bytes,new AbortController().signal).getReader();
    const upload=async()=>{
      for(let i=0;i<3;i++)expect((await sent.read()).value?.length).toBe(slice);
      expect((await sent.read()).done).toBe(true);
    };
    const [file]=await Promise.all([cache.obtain(id,request),upload()]);
    expect(await digestFile(file)).toBe(id);
    expect(clock.monotonic()).toBe(8/16);
    expect(ranges).toEqual(["bytes=0-65535","bytes=65536-131071","bytes=0-65535","bytes=65536-131071","bytes=131072-196607"]);
    expect(await cache.obtain(id,request)).toBe(file);
    expect(clock.monotonic()).toBe(8/16);
    expect(ranges).toHaveLength(5);
    const second=await blob.put(new Uint8Array(slice).fill(42));
    await expect(cache.obtain(second,index=>source.fetch(second,index))).rejects.toHaveProperty("code","TRANSFER_CORRUPT");
    expect(clock.monotonic()).toBe(9/16);
    const retry=budget.body(bytes,new AbortController().signal);
    expect((await new Response(retry).arrayBuffer()).byteLength).toBe(bytes.length);
    expect(clock.monotonic()).toBe(12/16);
  }finally{await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("a paired worker paces HTTP snapshot uploads and ranged downloads while preserving confirmed blocks",{timeout:45_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-paced-node-"));
  const path=join(root,"input.bin");
  const bytes=new Uint8Array(8*slice).fill(37);
  await writeFile(path,bytes);
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const plane=new ExecutionPlane({db,blob,root,mode:"distributed"});
  await plane.start();
  const clock=new SystemClock();
  const ranges:string[]=[],uploads:number[]=[];
  let chunks=0,prepares=0;
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:viewerWebSocket,async fetch(request,listener){
    const route=new URL(request.url).pathname;
    if(route.endsWith("/socket"))return plane.upgrade(request,listener);
    if(route.endsWith("/uploads/prepare"))prepares++;
    if(route.endsWith("/uploads/0")) {
      const observed=request.body!.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
        transform(data,controller){uploads.push(clock.monotonic());controller.enqueue(data);},
      }));
      const reply=await plane.node(new Request(request,{body:observed}));
      if(reply.ok&&++chunks===1)return new Response(null,{status:503});
      return reply;
    }
    if(route.includes("/objects/")&&route.endsWith("/0")) {
      ranges.push(request.headers.get("range")??"");
      if(ranges.length===2)return new Response(null,{status:503});
    }
    return plane.node(request);
  }});
  const prior=process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND;
  const node=(()=>{
    process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND="1";
    try {return new ExecutionNode({address:server.url.origin,root:join(root,"node"),files:{dataset:{path,scope:"test"}}});}
    finally {
      if(prior===undefined)delete process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND;
      else process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND=prior;
    }
  })();
  const admin=async(route:string,data:object)=>{
    const res=await plane.admin(new Request(new URL("/api/v1/"+route,server.url),{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify(data)}));
    if(!res?.ok)throw Error("admin "+route+" "+await res?.text());
    return await res.json() as Record<string,any>;
  };
  const wait=async(id:string)=>{
    for(let i=0;i<500;i++){
      const current=await plane.ledger.task(id);
      if(current?.state==="completed"||current?.state==="failed")return current;
      await clock.sleep(0.03);
    }
  };
  try {
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    await node.start();
    const digest=digestBytes(bytes);
    const grant=await admin("resource-bindings",{kind:"directory",hostId,resourceId:"dataset",scope:"test",action:"cas.snapshot",
      expiresAt:clock.now().getTime()+300000});
    await admin("allocations",{operation:"snapshot",hostId,resourceId:"dataset",scope:"test",expectedVersion:grant.version,
      taskId:"upload",releaseId:"test",digest,size:bytes.length});
    expect(await wait("snapshot:upload")).toMatchObject({state:"completed",attempt:1,upload:{sealed:digest,confirmed:[0]}});
    expect(chunks).toBe(1);
    expect(prepares).toBe(2);
    expect(uploads.at(-1)!-uploads[0]).toBeGreaterThan(0.25);
    expect(await digestFile(blob.blobPath(digest))).toBe(digest);
    for(const taskId of ["cold","warm"]) {
      await admin("allocations",{taskId,scope:"test",releaseId:"test",inputs:[digest],requirements:{hostId}});
      expect(await wait("verify:"+taskId)).toMatchObject({state:"completed",attempt:1});
      expect(ranges).toHaveLength(10);
      expect(ranges.slice(0,3)).toEqual(["bytes=0-65535","bytes=65536-131071","bytes=0-65535"]);
    }
  }finally{await node.close();server.stop(true);await plane.close();await db.close();await rm(root,{recursive:true,force:true,maxRetries:4});}
});
