/** Opt-in isolated HTTP/WSS acceptance. No credentials or production storage are used. */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { digestFile } from "../backend/src/legacy/foundation";
import { LocalBlobProvider } from "../backend/src/providers";
import { ExecutionPlane } from "../backend/src/execution-plane";
import { ExecutionNode } from "../backend/src/execution-node";
import { executionChunkSize } from "../backend/src/execution-transfer";
import { viewerWebSocket } from "../backend/src/browser-socket";
import { AsyncProviderStateDatabase } from "../backend/src/state-database";
import { BunSqliteStateProvider } from "../backend/src/storage-bun-sql";

const count=Number(process.argv[2]);
if(!Number.isSafeInteger(count)||count<44||count>1280) throw new Error("Supply 44 to 1280 chunks (8 MiB each)");
const size=count*executionChunkSize;
const output=resolve("output");
await mkdir(output,{recursive:true});
const stats=await statfs(output);
if(stats.bavail*stats.bsize<4*size+2*1024**3) throw new Error("Allow four copies of the test file plus 2 GiB on the output volume");

const root=await mkdtemp(join(output,"execution-upload-"));
const path=join(root,"dataset");
const started=Date.now();
const log=(event:object)=>console.log(JSON.stringify({seconds:Math.round((Date.now()-started)/1000),...event}));
async function fixture() {
  const writer=await open(path,"wx",0o600);
  const block=Buffer.alloc(executionChunkSize,77);
  const full=createHash("sha256");
  try {
    for(let i=0;i<count;i++) {
      block.writeUInt32LE(i);
      full.update(block);
      await writer.writeFile(block);
    }
  } finally {await writer.close();}
  return "sha256:"+full.digest("hex");
}

async function exercise(plane:ExecutionPlane,blob:LocalBlobProvider,digest:string) {
  const confirmed=new Set<number>();
  let dropped=0,duplicates=0,prepared=0,seals=0;
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:{...viewerWebSocket,maxPayloadLength:256*1024},
    async fetch(request,listener) {
      const {pathname}=new URL(request.url);
      if(pathname==="/api/node/v1/socket") return plane.upgrade(request,listener);
      if(!pathname.startsWith("/api/node/v1/")) return new Response(null,{status:404});
      const response=await plane.node(request,()=>listener.timeout(request,0));
      if(!response.ok) return response;
      if(pathname.endsWith("/prepare")) prepared++;
      if(pathname.endsWith("/seal")) seals++;
      const part=/\/uploads\/(\d+)$/.exec(pathname);
      if(part) {
        const index=Number(part[1]);
        if(confirmed.has(index)) duplicates++;
        confirmed.add(index);
        // Lose the reply only after SQL has durably acknowledged a verified CAS chunk.
        if(confirmed.size%Math.floor(count/11)===0&&dropped<10) {
          dropped++;
          log({confirmed:confirmed.size,dropped,duplicates});
          return new Response(null,{status:503});
        }
      }
      return response;
    }});
  const admin=async(route:string,data:object)=>{
    const response=await plane.admin(new Request(new URL("/api/v1/"+route,server.url),{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}));
    if(!response?.ok) throw new Error("Test setup failed: "+route);
    return response.json();
  };
  const node=new ExecutionNode({root:join(root,"node"),address:server.url.origin,files:{dataset:{scope:"test",path}}});
  try {
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    await node.start();
    const grant=await admin("resource-bindings",{kind:"directory",hostId,resourceId:"dataset",scope:"test",action:"cas.snapshot",
      expiresAt:Date.now()+1800000});
    await admin("allocations",{operation:"snapshot",hostId,resourceId:"dataset",scope:"test",expectedVersion:grant.version,
      taskId:"upload",releaseId:"test",digest,size});
    for(let i=0;i<2000;i++) {
      await new Promise(resolve=>setTimeout(resolve,500));
      const task=await plane.ledger.task("snapshot:upload");
      if(!task||["host_bound","failed","cancelled"].includes(task.state)) throw new Error("Snapshot stopped: "+task?.state);
      if(task.state!=="completed") continue;
      const stored=await digestFile(blob.blobPath(digest));
      if(stored!==digest||task.upload?.sealed!==digest||task.upload.confirmed.length!==count
        ||confirmed.size!==count||duplicates||dropped!==10||prepared!==11||seals!==1||task.attempt!==1) {
        throw new Error("Snapshot verification failed");
      }
      log({digest,size,confirmed:confirmed.size,duplicates,dropped,prepared,seals,attempt:task.attempt,passed:true});
      return;
    }
    throw new Error("Snapshot timed out");
  } finally {
    await node.close();
    await server.stop(true);
  }
}

try {
  const digest=await fixture();
  log({digest,size});
  const blob=new LocalBlobProvider(join(root,"cas"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  try {
    const plane=new ExecutionPlane({db,blob,root,mode:"distributed"});
    try {
      await plane.start();
      await exercise(plane,blob,digest);
    } finally {await plane.close();}
  } finally {await db.close();}
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
