import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { digest, hash, positive, requireExecution } from "./execution-model";
import { hostGitEnv } from "./git-connections";
import { deployGitEnv,deployIdentity } from "./host-git-deploy";
import { gitOid, GitProjection, type GitEnv } from "./git-projection";
import { gitChunk, gitLimit, gitTarget } from "./host-git-protocol";
import type { approvedGit } from "./host-git";
import type { HostServiceContext } from "./host-service";
import { digestBytes, randomUuid, SystemClock } from "./legacy/foundation";
import { LocalBlobProvider } from "./providers";

export type GitNetwork=(git:GitProjection,args:string[],env:GitEnv,signal:AbortSignal)=>Promise<Buffer>;
type Input=Record<string,unknown>;

async function write(path:string,bytes:Buffer) {
  const tmp=path+"."+randomUuid();
  try {
    await writeFile(tmp,bytes,{flag:"wx",mode:0o600});
    await rename(tmp,path);
  } finally {await rm(tmp,{force:true});}
}
async function read(path:string,max:number) {
  const info=await lstat(path);
  requireExecution(info.isFile()&&info.size<=max&&await realpath(path)===path);
  return readFile(path);
}
async function range(path:string,size:number,start:number,length:number) {
  const info=await lstat(path);
  requireExecution(info.isFile()&&info.size===size&&await realpath(path)===path);
  const file=await open(path,"r");
  try {
    const bytes=Buffer.alloc(length);
    let offset=0;
    while(offset<length) {
      const {bytesRead}=await file.read(bytes,offset,length-offset,start+offset);
      requireExecution(bytesRead>0);
      offset+=bytesRead;
    }
    return bytes.toString("base64");
  } finally {await file.close();}
}
async function prune(dir:string) {
  const now=new SystemClock().now().getTime();
  for(const file of await readdir(dir)) {
    if(!/^[0-9a-f]{64}\.[a-z0-9.-]+$/.test(file))continue;
    const path=join(dir,file);
    const info=await lstat(path).catch(()=>undefined);
    if(info?.isFile()&&info.mtimeMs+3_600_000<now)await rm(path,{force:true});
  }
}

export async function hostTransfer(directory:string,binding:ReturnType<typeof approvedGit>,input:Input,
  signal:AbortSignal,context:HostServiceContext,network:GitNetwork=(git,args,env,signal)=>git.run(args,{env,signal})) {
  const {action,account,login,url,ref,repoId}=binding;
  const {gitStep:step,connectionId,authorize}=context;
  requireExecution(action!=="git.read"&&action===context.gitAction&&repoId&&context.repoId===repoId&&connectionId&&authorize&&step);
  const target=gitTarget(repoId,action,login,account,url,ref);
  requireExecution(input.target===target&&input.operation==="git."+step&&!!context.effect===(step==="push"));
  const fields=Object.keys(input).sort().join(",");
  const dir=join(directory,"git-transfers");
  await mkdir(dir,{mode:0o700,recursive:true});
  requireExecution((await lstat(dir)).isDirectory()&&await realpath(dir)===dir);
  const prefix=(oid:string)=>join(dir,hash([target,connectionId,context.resourceId,context.scope,oid]).slice(7));
  signal.throwIfAborted();
  if(step==="stage"||step==="download") {
    const upload=step==="stage";
    requireExecution(action===(upload?"git.push":"git.fetch")&&fields===(upload?
      "chunk,digest,index,oid,operation,size,target":"digest,index,oid,operation,size,target"));
    const {oid,index}=input;
    const size=positive(input.size,gitLimit),key=digest(input.digest);
    requireExecution(typeof oid==="string"&&gitOid.test(oid)&&typeof index==="number"&&Number.isInteger(index)
      &&index>=0&&index*gitChunk<size);
    const length=Math.min(size-index*gitChunk,gitChunk);
    const base=prefix(oid);
    await authorize();
    if(!upload) {
      // Each task carries one content-addressed chunk. The receiver verifies the whole pack before indexing.
      const chunk=await range(base+"."+key.slice(7)+".pack",size,index*gitChunk,length);
      return {index,digest:key,chunk};
    }
    if(index===0)await prune(dir);
    requireExecution(typeof input.chunk==="string");
    const bytes=Buffer.from(input.chunk,"base64");
    requireExecution(bytes.length===length&&bytes.toString("base64")===input.chunk);
    await write(base+"."+key.slice(7)+"."+index,bytes);
    if(index*gitChunk+length===size)await write(base+".ready",Buffer.from(JSON.stringify({key,size})));
    return {index,digest:key};
  }
  const blob=new LocalBlobProvider(join(directory,"git-cache"));
  return GitProjection.with(blob,{refs:{},bundleRef:null},async git=>{
    const run=async(args:string[])=>{
      await authorize();
      let env:GitEnv;
      if(login==="deploy-key"){
        const key=deployIdentity(directory,repoId);
        requireExecution(binding.identity?.version===key.version);
        env=deployGitEnv(key.path);
      } else env=hostGitEnv(login,account);
      const bytes=await network(git,args,env,signal);
      signal.throwIfAborted();
      return bytes;
    };
    const observe=async()=>{
      const raw=(await run(["ls-remote","--refs",url,ref])).toString().trim();
      if(!raw)return null;
      const [oid,name,...rest]=raw.split("\t");
      requireExecution(!rest.length&&name===ref&&gitOid.test(oid));
      return oid;
    };
    if(step==="observe"||step==="fetch"){
      requireExecution(fields==="operation,target");
      if(step==="observe")return {oid:await observe()};
      requireExecution(action==="git.fetch");
      await prune(dir);
      await run(["fetch","--no-tags","--no-write-fetch-head",url,ref+":"+ref]);
      const oid=(await git.run(["rev-parse","--verify",ref],{signal})).toString().trim();
      requireExecution(gitOid.test(oid));
      await git.validateHistory();
      const bytes=await git.run(["pack-objects","--stdout","--revs"],{signal,input:Buffer.from(oid+"\n")});
      const key=digestBytes(bytes);
      await authorize();
      await write(prefix(oid)+"."+key.slice(7)+".pack",bytes);
      return {oid,digest:key,size:bytes.length};
    }
    const {oid,expectedRemoteOid:prior}=input;
    requireExecution(step==="push"&&action==="git.push"&&context.effect&&fields==="expectedRemoteOid,oid,operation,target"
      &&typeof oid==="string"&&gitOid.test(oid)&&(prior===null||typeof prior==="string"&&gitOid.test(prior)));
    const base=prefix(oid);
    const meta=JSON.parse((await read(base+".ready",512)).toString());
    const key=digest(meta.key),size=positive(meta.size,gitLimit);
    const parts:Buffer[]=[];
    for(let i=0;i*gitChunk<size;i++)parts.push(await read(base+"."+key.slice(7)+"."+i,gitChunk));
    const bytes=Buffer.concat(parts);
    requireExecution(bytes.length===size&&digestBytes(bytes)===key);
    await git.run(["index-pack","--stdin","--strict"],{input:bytes,signal});
    await git.run(["update-ref",ref,oid],{signal});
    await git.validateHistory();
    const actual=await observe();
    if(actual===oid)return {oid};
    requireExecution(actual===prior);
    if(prior)await git.run(["merge-base","--is-ancestor",prior,oid],{signal});
    await run(["push","--porcelain","--force-with-lease="+ref+":"+(prior??""),url,oid+":"+ref]);
    return {oid};
  });
}
