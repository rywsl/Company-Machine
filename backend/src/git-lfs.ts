import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitGateway, Repository } from "./git-gateway";
import { limitedBytes } from "./git-projection";
import { SystemClock } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import { rejectManagement } from "./management-command";
import type { BlobProvider } from "./providers";

type Pointer={oid:string;size:number};
const invalid=():never=>rejectManagement("GIT_LFS_INVALID");
const denied=():never=>rejectManagement("GIT_LFS_ORIGIN_FORBIDDEN");
const validSize=(size:number)=>Number.isSafeInteger(size)&&size>=0;

// Preserve the source blob. Recognize only the canonical basic v1 form.
export function parseGitLfsPointer(bytes:Uint8Array):Pointer|undefined {
  if(bytes.byteLength>1024)return;
  const match=/^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize (0|[1-9][0-9]*)\n$/.exec(Buffer.from(bytes).toString("utf8"));
  if(match&&validSize(Number(match[2])))return {oid:match[1],size:Number(match[2])};
}

function https(raw:unknown) {
  if(typeof raw!=="string"||raw.length>8192||!/^(?:https):\/\/[^/?#@\\*\s]+(?:[/?]|$)/i.test(raw)
    ||/[\x00-\x20\x7f\\#]/.test(raw))return denied();
  let url:URL;
  try {url=new URL(raw);} catch {return denied();}
  if(!url.hostname||url.username||url.password||url.hostname.includes("*")||url.protocol!=="https:")return denied();
  return url;
}

export function gitLfsOrigins(value:unknown):string[] {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>32)return denied();
  return [...new Set(value.map(raw=>{
    if(typeof raw!=="string"||!/^https:\/\/[^/?#]+\/?$/i.test(raw))return denied();
    return https(raw).origin;
  }))].sort();
}

async function downloadAction(batch:Response,ref:Pointer,origin:string,others:string[]) {
  const mime=batch.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if(batch.status!==200||batch.redirected||!["application/vnd.git-lfs+json","application/json"].includes(mime??"")){
    await batch.body?.cancel();
    return invalid();
  }
  const body=JSON.parse((await limitedBytes(batch.body,64*1024)).toString("utf8"));
  if(!Array.isArray(body?.objects)||body.objects.length!==1||body.error!==undefined
    ||body.transfer!==undefined&&body.transfer!=="basic"||body.hash_algo!==undefined&&body.hash_algo!=="sha256")return invalid();
  const item=body.objects[0];
  if(item?.oid!==ref.oid||item.size!==ref.size||item.error!==undefined)return invalid();
  const action=item.actions?.download;
  const url=https(action?.href);
  const local=url.origin===origin;
  if(!local&&!others.includes(url.origin))return denied();
  // Never inherit the Batch credentials. Only a same-origin action may supply
  // its own Authorization header. External object stores must use signed URLs.
  const headers=new Headers({"accept-encoding":"identity"});
  if(action.header!==undefined) {
    if(!action.header||typeof action.header!=="object"||Array.isArray(action.header))return denied();
    for(const [key,value] of Object.entries(action.header)) {
      if(!local||key.toLowerCase()!=="authorization"||headers.has(key)
        ||typeof value!=="string"||!/^[\x20-\x7e]{1,8192}$/.test(value))return denied();
      headers.set(key,value);
    }
  }
  return {url:url.href,headers};
}

async function store(blob:BlobProvider,chunks:AsyncIterable<Uint8Array>,digest:string) {
  if(blob.putChunks)return blob.putChunks(chunks,digest);
  const dir=await mkdtemp(join(tmpdir(),"mao-lfs-"));
  try {
    const file=join(dir,"content");
    const writer=await open(file,"wx",0o600);
    try {for await(const chunk of chunks)await writer.writeFile(chunk);}
    finally {await writer.close();}
    return await blob.put(file,digest);
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3});}
}

export async function resolveGitLfs(gateway:GitGateway,target:Repository,ref:Pointer,
  authorize:()=>Promise<void>,downloadOrigins?:string[]) {
  if(!/^[a-f0-9]{64}$/.test(ref.oid)||!validSize(ref.size))return invalid();
  const origin=https(target.remote?.url).origin;
  const others=gitLfsOrigins(downloadOrigins);
  try {
    await authorize();
    const batch=await gateway.lfsBatch(target,ref,authorize);
    const {url,headers}=await downloadAction(batch,ref,origin,others);
    const request=gateway.http??((url:string,init:RequestInit)=>fetch(url,init));
    await authorize();
    const response=await request(url,{method:"GET",credentials:"omit",redirect:"error",headers,signal:AbortSignal.timeout(30*60_000)});
    const digest="sha256:"+ref.oid;
    const length=response.headers.get("content-length");
    const encoding=response.headers.get("content-encoding");
    async function* verified() {
      const hash=createHash("sha256");
      const clock=new SystemClock();
      let size=0,next=0,checkAt=0;
      const reader=response.body?.getReader();
      try {
        while(reader) {
          const {done,value}=await reader.read();
          if(done)break;
          size+=value.byteLength;
          if(size>ref.size)return invalid();
          if(size>=next||clock.now().getTime()>=checkAt){
            await authorize();
            next=size+8*1024*1024;
            checkAt=clock.now().getTime()+15_000;
          }
          hash.update(value);
          yield value;
        }
        if(size!==ref.size||hash.digest("hex")!==ref.oid)return invalid();
        await authorize();
      } finally {reader?.releaseLock();}
    }
    try {
      if(response.status!==200||response.redirected||length!==null&&length!==String(ref.size)
        ||encoding&&encoding!=="identity"||response.headers.has("content-range"))return invalid();
      if(await store(gateway.blob,verified(),digest)!==digest)return invalid();
    } finally {await response.body?.cancel().catch(()=>{});}
    await authorize();
    return {digest,size:ref.size};
  } catch(error) {
    if(error instanceof FactoryError)throw error;
    // Fetch exceptions may contain a signed URL or provider diagnostics.
    return rejectManagement("GIT_LFS_TRANSFER_FAILED");
  }
}
