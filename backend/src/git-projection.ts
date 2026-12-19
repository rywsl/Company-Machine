import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import { validateFileNames } from "./authored-project-source";
import { gitlinkBytes, patchResourceTree, writeResourceTree } from "./resource-tree";
import { canonicalJson, digestBytes } from "./legacy/foundation";
import { rejectManagement } from "./management-command";
import type { BlobProvider } from "./providers";

const maxBytes = 128 * 1024 * 1024;
export const gitOid = /^[0-9a-f]{40}$/;
export const branchName = (value:unknown) => {
  if (typeof value !== "string" || value.length > 160 || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(value)
    || value.split("/").some(part=>!part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock") || part.includes(".."))) {
    rejectManagement("GIT_REF_INVALID");
  }
  return "refs/heads/" + value;
};

export type Projection = {bundleRef:string|null; refs:Record<string,string>};

export async function limitedBytes(stream:ReadableStream<Uint8Array>|null, limit=maxBytes):Promise<Buffer> {
  if (!stream) return Buffer.alloc(0);
  const reader=stream.getReader();
  const chunks:Uint8Array[]=[];
  let total=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>limit) { await reader.cancel(); rejectManagement("GIT_SIZE_LIMIT"); }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally { reader.releaseLock(); }
}

export type GitEnv = Record<string,string>;
type Run = {signal?:AbortSignal;input?:Uint8Array; env?:GitEnv; allowedFailure?:boolean};
const restrictedPath=/(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.git|\.npmrc|credentials(?:\.json)?|cookies?(?:\.json)?|[^/]+\.(?:pem|key|pfx))$/i;
const secretContent=/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|access_token|api_key|authorization)["']?\s*[:=]\s*["']?[^\s$\x7b]{6}|https?:\/\/[^/\s]+:[^/\s]+@/i;
const forbidden=()=>rejectManagement("GIT_SECRET_FORBIDDEN");

/** A fresh bare repository for one authorized SQL snapshot. Never shared across repositories or requests. */
export class GitProjection {
  private constructor(readonly dir:string, private readonly blob:BlobProvider, readonly base:Projection) {}

  static async with<T>(blob:BlobProvider, base:Projection, use:(git:GitProjection)=>Promise<T>) {
    if (!Bun.which("git")) rejectManagement("GIT_TOOL_REQUIRED");
    const dir=await mkdtemp(join(tmpdir(),"mao-gateway-"));
    try {
      const git=new GitProjection(dir,blob,base);
      await git.run(["init","--bare","--template=","--initial-branch=main","--object-format=sha1","."]);
      if (base.bundleRef) {
        const bytes=await blob.get(base.bundleRef.slice(6));
        if ("cas://"+digestBytes(bytes)!==base.bundleRef) rejectManagement("GIT_OBJECT_MISSING");
        const path=join(dir,"snapshot.bundle");
        await writeFile(path,bytes);
        await git.run(["bundle","unbundle",path]);
        const refs=Object.entries(base.refs).map(([key,id])=>{
          if (!/^(?:refs\/heads|refs\/tags|refs\/remotes\/origin)\/[a-zA-Z0-9_./-]+$/.test(key) || !gitOid.test(id)) rejectManagement("GIT_REF_INVALID");
          return "create "+key+" "+id+"\n";
        });
        await git.run(["update-ref","--stdin"],{input:Buffer.from(refs.join(""))});
      } else if (Object.keys(base.refs).length) rejectManagement("GIT_OBJECT_MISSING");
      return await use(git);
    } finally { await rm(dir,{recursive:true,force:true,maxRetries:4}); }
  }

  async run(args:string[],options:Run={}):Promise<Buffer> {
    const env:GitEnv={ GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",
      GIT_NO_REPLACE_OBJECTS:"1",GIT_ALLOW_PROTOCOL:"https:ssh",GIT_LFS_SKIP_SMUDGE:"1" };
    for(const key of ["PATH","Path","WINDIR","SystemRoot","TEMP","TMP","TMPDIR"]) if(process.env[key])env[key]=process.env[key]!;
    options.signal?.throwIfAborted();
    const child=Bun.spawn([resolveGitExecutable(),"-c","core.hooksPath=/dev/null","-c","core.autocrlf=false",
      "-c","transfer.fsckObjects=true","-c","receive.denyNonFastForwards=true","-c","receive.denyDeletes=true",
      "-c","receive.maxInputSize="+maxBytes,"-c","http.followRedirects=false","-c","credential.useHttpPath=true",
      "-c","submodule.recurse=false","-c","fetch.recurseSubmodules=false",...args],{
      env:{...env,...options.env},cwd:this.dir,stdin:options.input ? Buffer.from(options.input) : "ignore",stdout:"pipe",stderr:"ignore",
    });
    const abort=()=>{if(child.exitCode===null)child.kill();};
    options.signal?.addEventListener("abort",abort,{once:true});
    const timeout=setTimeout(abort,45_000);
    try {
      const data=await limitedBytes(child.stdout);
      if (await child.exited!==0) {
        if(options.allowedFailure)return undefined;
        rejectManagement("GIT_OPERATION_FAILED");
      }
      return data;
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort",abort);
      if(child.exitCode===null)child.kill();
      await child.exited;
    }
  }

  async service(service:"git-receive-pack"|"git-upload-pack", advertise:boolean, input?:Uint8Array) {
    const output=await this.run([service.slice(4),"--stateless-rpc",...(advertise?["--advertise-refs"]:[]),"."],{input});
    if (!advertise) return output;
    const name="# service="+service+"\n";
    return Buffer.concat([Buffer.from((4+name.length).toString(16).padStart(4,"0")+name+"0000"),output]);
  }

  async snapshot(mode:"push"|"fetch"|"export"):Promise<Projection> {
    const listing:string=(await this.run(["for-each-ref","--format=%(refname) %(objectname)"])).toString();
    const refs:Record<string,string>={};
    for (const line of listing.split("\n").filter(Boolean)) {
      const [ref,id]=line.split(" ");
      const name=/^refs\/(heads|tags|remotes\/origin)\/(.+)$/.exec(ref);
      if(!name || !gitOid.test(id))rejectManagement("GIT_REF_INVALID");
      branchName(name[2]);
      const before=this.base.refs[ref];
      if (before!==id) {
        if ((mode==="fetch")!==(name[1]==="remotes/origin") || before && name[1]==="tags") rejectManagement("GIT_REF_PROTECTED");
        if (before && !await this.run(["merge-base","--is-ancestor",before,id],{allowedFailure:true})) rejectManagement("GIT_REF_MOVED");
      }
      refs[ref]=id;
    }
    if(Object.keys(this.base.refs).some(ref=>!refs[ref])) rejectManagement("GIT_REF_PROTECTED");
    if(canonicalJson(refs)===canonicalJson(this.base.refs))return this.base;
    await this.validateHistory();
    const path=join(this.dir,"next.bundle");
    await this.run(["bundle","create",path,"--all"]);
    if ((await stat(path)).size>maxBytes)rejectManagement("GIT_SIZE_LIMIT");
    const bytes=await readFile(path);
    const digest=digestBytes(bytes);
    if(await this.blob.put(bytes,digest)!==digest)rejectManagement("GIT_OBJECT_MISSING");
    return {bundleRef:"cas://"+digest,refs};
  }

  async validateHistory() {
    await this.run(["fsck","--strict","--no-reflogs","--no-dangling"]);
    const list=await this.run(["rev-list","--objects","--no-object-names","--all","--not",...Object.values(this.base.refs)]);
    if(!list.length)return;
    const raw=await this.run(["cat-file","--batch"],{input:list});
    // Check every new reachable blob and every entry in historical trees, including files deleted at the tip.
    for (let at=0;at<raw.length;) {
      const end=raw.indexOf(10,at);
      const [id,kind,length]=raw.toString("ascii",at,end).split(" ");
      const next=end+1+Number(length);
      if (end<at || !gitOid.test(id) || !/^\d+$/.test(length) || raw[next]!==10)rejectManagement("GIT_OBJECT_INVALID");
      const data=raw.subarray(end+1,next);
      if(kind==="tree") {
        for(let pos=0;pos<data.length;) {
          const nul=data.indexOf(0,pos),space=data.indexOf(32,pos);
          if (space<=pos || space>=nul || nul+21>data.length) rejectManagement("GIT_OBJECT_INVALID");
          const name=data.toString("utf8",space+1,nul);
          if(restrictedPath.test(name))forbidden();
          pos=nul+21;
        }
      } else if (secretContent.test(data.toString("utf8")))forbidden();
      at=next+1;
    }
  }

  /** Git supplies topological ordering, including the original order of every merge's parents. */
  async ancestry(id:string) {
    if(!gitOid.test(id))rejectManagement("GIT_REF_INVALID");
    const log:string=(await this.run(["log","--reverse","--topo-order","--format=%H %T %P",id,"--"])).toString("ascii");
    return log.trim().split("\n").map(line=>{
      const [oid,tree,...parents]=line.trim().split(" ");
      if(!gitOid.test(oid)||!gitOid.test(tree)||parents.some(p=>!gitOid.test(p)))rejectManagement("GIT_OBJECT_INVALID");
      return {oid,tree,parents};
    });
  }

  /** Merge content is a diff against parent zero. All parents are independently retained as history. */
  async importTree(id:string,parent?:{oid:string;treeDigest:string}) {
    if(!gitOid.test(id)||parent&&!gitOid.test(parent.oid))rejectManagement("GIT_REF_INVALID");
    const bytes=await this.run(["diff-tree","-r","-z","--no-renames","--no-commit-id","--no-abbrev","--raw",
      ...(parent?[parent.oid]:["--root"]),id,"--"]);
    const fields=new TextDecoder("utf-8",{fatal:true}).decode(bytes).split("\0");
    const entries:Array<{oid:string;path:string}>=[];
    const modes=new Map<string,boolean>(),changes=new Map<string,Uint8Array|null>(),gitlinks=new Map<string,string>();
    for(let i=0;i+1<fields.length;i+=2) {
      const m=/^:\d{6} (100644|100755|160000|000000) [0-9a-f]{40} ([0-9a-f]{40}) ([ADMT])$/.exec(fields[i]);
      if(!m)rejectManagement("GIT_RESOURCE_MODE_UNSUPPORTED");
      const path=fields[i+1];
      validateFileNames([path]);
      if(m[3]==="D"){changes.set(path,null);continue;}
      if(path.split("/").some(part=>restrictedPath.test(part)))forbidden();
      if(m[1]==="160000") {
        gitlinks.set(path,m[2]);
        changes.set(path,gitlinkBytes(m[2]));
        continue;
      }
      modes.set(path,m[1]==="100755");
      entries.push({oid:m[2],path});
    }
    const raw=entries.length?await this.run(["cat-file","--batch"],{input:Buffer.from(entries.map(e=>e.oid+"\n").join(""))}):Buffer.alloc(0);
    let pos=0;
    for(const {oid,path} of entries) {
      const at=raw.indexOf(10,pos);
      const [hash,kind,size]=raw.toString("ascii",pos,at).split(" ");
      const end=at+1+Number(size);
      if(hash!==oid || kind!=="blob" || raw[end]!==10)rejectManagement("GIT_OBJECT_INVALID");
      const data=raw.subarray(at+1,end);
      if(secretContent.test(data.toString("utf8")))forbidden();
      changes.set(path,data);
      pos=end+1;
    }
    if(parent)return patchResourceTree(this.blob,parent.treeDigest,changes,modes,gitlinks);
    return writeResourceTree(this.blob,new Map([...changes].flatMap(([key,value])=>value?[[key,value] as const]:[])),modes,gitlinks);
  }

  /** Transfer only the ancestry explicitly selected for this resource. No source refs are copied. */
  async copyHistory(source:GitProjection,oids:string[]) {
    if(!oids.length||oids.some(id=>!gitOid.test(id)))rejectManagement("GIT_HISTORY_INVALID");
    const pack=await source.run(["pack-objects","--stdout","--revs"],{input:Buffer.from(oids.join("\n")+"\n")});
    await this.run(["index-pack","--stdin","--strict"],{input:pack});
  }

  async exportRevision(files:Map<string,Uint8Array>, revisionId:string, parents:string[], modes:ReadonlyMap<string,boolean>,
    gitlinks:ReadonlyMap<string,string>=new Map()) {
    if(parents.some(id=>!gitOid.test(id)))rejectManagement("GIT_HISTORY_INVALID");
    // A single ephemeral projection can build several revisions. Never inherit the preceding index.
    await this.run(["read-tree","--empty"]);
    const entries:string[]=[];
    for(const [path,oid] of gitlinks) {
      validateFileNames([path]);
      if(files.has(path)||!gitOid.test(oid))rejectManagement("GIT_HISTORY_INVALID");
      entries.push("160000 "+oid+"\t"+path+"\0");
    }
    for(const [path,bytes] of files) {
      const oid=(await this.run(["hash-object","-w","--stdin"],{input:bytes})).toString().trim();
      entries.push((modes.get(path)?"100755 ":"100644 ")+oid+"\t"+path+"\0");
    }
    if(entries.length)await this.run(["update-index","-z","--index-info"],{input:Buffer.from(entries.join(""))});
    const tree=(await this.run(["write-tree"])).toString().trim();
    const oid=(await this.run(["commit-tree",tree,...parents.flatMap(id=>["-p",id]),"-m","MAO revision "+revisionId],{env:{
      GIT_AUTHOR_NAME:"MAO",GIT_AUTHOR_EMAIL:"mao@factory.invalid",GIT_COMMITTER_NAME:"MAO",GIT_COMMITTER_EMAIL:"mao@factory.invalid",
      GIT_AUTHOR_DATE:"@946684800 +0000",GIT_COMMITTER_DATE:"@946684800 +0000",
    }})).toString().trim();
    if(!gitOid.test(oid))rejectManagement("GIT_HISTORY_INVALID");
    return oid as string;
  }
}
