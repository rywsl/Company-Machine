/** Manual large-object acceptance. Needs three copies of the selected size on the output volume. */
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { digestFile } from "../backend/src/legacy/foundation";
import { LocalBlobProvider } from "../backend/src/providers";
import { ExecutionCache, ExecutionObjects, executionChunkSize } from "../backend/src/execution-transfer";

const count=Number(process.argv[2]??1280);
if (!Number.isSafeInteger(count)||count<20||count>1280) throw new Error("Supply 20 to 1280 chunks (8 MiB each)");
const output=resolve("output");
await mkdir(output,{recursive:true});
const root=await mkdtemp(join(output,"execution-verify-"));
try {
  const blob=new LocalBlobProvider(join(root,"cas"));
  const writer=await open(join(root,"source"),"wx");
  const bytes=Buffer.alloc(executionChunkSize,0x4d);
  const digest=createHash("sha256");
  try {
    for (let i=0;i<count;i++) {
      bytes.writeUInt32LE(i);
      digest.update(bytes);
      await writer.writeFile(bytes);
    }
  } finally { await writer.close(); }
  const id="sha256:"+digest.digest("hex");
  await mkdir(dirname(blob.blobPath(id)),{recursive:true});
  await rename(join(root,"source"),blob.blobPath(id));
  const server=new ExecutionObjects(blob,join(root,"server"));
  const acknowledged=new Set<number>();
  let cutoff=0,resumes=0;
  const disconnected=new Error("simulated connection loss");
  const fetchPart=async (index?:number)=>{
    if(index===undefined) return server.fetch(id);
    if(index>=cutoff) throw disconnected;
    if(acknowledged.has(index)) throw new Error("duplicate transfer: "+index);
    const response=await server.fetch(id,index);
    acknowledged.add(index);
    return response;
  };
  const client=()=>new ExecutionCache(join(root,"node"));
  for(let i=1;i<=10;i++) {
    cutoff=Math.floor(i*count/11);
    try {
      await client().obtain(id,fetchPart);
      throw new Error("incomplete input was published");
    } catch(error) {
      if(error!==disconnected) throw error;
      resumes++;
    }
  }
  cutoff=count;
  const path=await client().obtain(id,fetchPart);
  if(acknowledged.size!==count||await digestFile(path)!==id||await client().obtain(id,fetchPart)!==path) {
    throw new Error("final cache verification failed");
  }
  console.log(JSON.stringify({id,resumes,bytes:count*executionChunkSize,confirmedChunks:acknowledged.size,duplicateChunks:0}));
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
