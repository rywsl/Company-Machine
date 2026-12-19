import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import { SystemClock, randomUuid } from "./legacy/foundation";
import { machineFailure } from "./machine-development-types";
import { directoryPatch, StoredTreeFile, type TreeContent } from "./resource-tree";
import { writeArchiveStream } from "./business-archive-files";
import { deflate, gitBundle, invalidGit, loose, publishedPrefix, readGitBundle, sha1, unpackGit, validRef, type GitObject, type GitObjects } from "./machine-git-pack";

const oid = /^[a-f0-9]{40}$/;
function commitData(body: Buffer) {
  const raw = body.toString("utf8") as string;
  const end = raw.indexOf("\n\n");
  const headers = raw.slice(0,end);
  const tree = /^tree ([a-f0-9]{40})\n/.exec(headers)?.[1];
  const author = /^author (.+) <[^>]*> (\d+) [+-]\d{4}$/m.exec(headers);
  if (!author || !tree || end < 0) invalidGit();
  const parents = Array.from(headers.matchAll(/^parent (.*)$/gm), m => m[1]);
  if (parents.some(id => !oid.test(id))) invalidGit();
  return { tree, parents, author: author[1], date: new Date(Number(author[2])*1000).toISOString(), message: raw.slice(end+2).split("\n")[0] };
}

type TreeEntry = { kind: "tree" | "blob"; id: string; mode: string };
function treeEntries(bytes: Buffer) {
  const entries = new Map<string,TreeEntry>();
  for (let at = 0; at < bytes.length;) {
    const space = bytes.indexOf(32,at);
    const end = bytes.indexOf(0,at);
    if (space <= at || end <= space+1 || end+21 > bytes.length) invalidGit();
    const mode = bytes.toString("ascii",at,space);
    const name = bytes.toString("utf8",space+1,end);
    if (!["40000","100644","100755"].includes(mode) || /[\\/\0]/.test(name)
      || [".","..",".git"].includes(name.toLowerCase()) || entries.has(name)) invalidGit();
    entries.set(name,{kind:mode === "40000" ? "tree" : "blob",id:bytes.toString("hex",end+1,end+21), mode});
    at = end+21;
  }
  return entries;
}

/** Bare SHA-1 repositories shared with Git. This implementation handles the
 * ordinary file trees and local branch updates used by Machine development. */
export class LocalMachineGit {
  private packed?: GitObjects;
  constructor(private readonly root: string) {}

  async init(bundle?: Uint8Array) {
    for (const dir of ["objects", "refs/heads"]) await mkdir(join(this.root, dir), {recursive:true});
    await writeFile(join(this.root,"HEAD"),"ref: refs/heads/main\n","utf8");
    await writeFile(join(this.root,"config"),"[core]\n\tbare = true\n\trepositoryformatversion = 0\n","utf8");
    if (bundle) {
      const { refs, objects } = readGitBundle(bundle);
      const validated = await this.reachable(refs, objects);
      for (const obj of validated.values()) await this.write(obj);
      for (const [ref,id] of refs) if (!await this.update(ref,id,null)) invalidGit();
    }
  }

  async refs() {
    const result = new Map<string,string>();
    const packed = join(this.root,"packed-refs");
    if (existsSync(packed)) {
      for (const line of (await readFile(packed,"utf8")).split("\n")) {
        const [id,ref] = line.split(" ");
        if (oid.test(id) && ref && validRef(ref)) result.set(ref,id);
      }
    }
    const visit = async (parent:string) => {
      for (const item of await readdir(join(this.root,parent),{withFileTypes:true})) {
        const ref = parent + "/" + item.name;
        if (item.isDirectory()) await visit(ref);
        if (item.isFile() && validRef(ref)) {
          const id = (await readFile(join(this.root,ref),"utf8")).trim();
          if (!oid.test(id)) invalidGit();
          result.set(ref,id);
        }
      }
    };
    await visit("refs");
    return result;
  }

  async update(ref:string, id:string, expected:string|null) {
    if (!validRef(ref) || !oid.test(id)) invalidGit();
    const path = join(this.root,ref);
    const lock = path + ".lock";
    await mkdir(dirname(path),{recursive:true});
    try { await writeFile(lock,id+"\n",{flag:"wx",encoding:"utf8"}); }
    catch (error) { if ((error as {code?:string}).code === "EEXIST") return false; throw error; }
    let moved = false;
    try {
      if (((await this.refs()).get(ref) ?? null) !== expected) return false;
      await rename(lock,path);
      moved = true;
      return true;
    } finally { if (!moved) await rm(lock,{force:true}); }
  }

  async write(object: GitObject): Promise<string> {
    const raw = loose(object);
    const id = sha1(raw);
    const path = join(this.root,"objects",id.slice(0,2),id.slice(2));
    if (!existsSync(path)) {
      await mkdir(dirname(path), {recursive:true});
      const temp = path + "." + randomUuid();
      await writeFile(temp,deflate(raw),{mode:0o600});
      try { await rename(temp,path); }
      finally { await rm(temp,{force:true}); }
    }
    return id;
  }

  async object(id:string, kind:GitObject["kind"]): Promise<Buffer> {
    if (!oid.test(id)) invalidGit();
    const path = join(this.root,"objects",id.slice(0,2),id.slice(2));
    if (existsSync(path)) {
      const raw = inflateSync(await readFile(path),{maxOutputLength:512*1024*1024});
      const at = raw.indexOf(0);
      const body = raw.subarray(at+1);
      if (at < 0 || raw.toString("ascii",0,at) !== kind + " " + body.length || sha1(raw) !== id) invalidGit();
      return body;
    }
    if (!this.packed) {
      const pack = join(this.root,"objects/pack");
      this.packed = new Map();
      if (existsSync(pack)) for (const file of await readdir(pack)) {
        if (!/^pack-[0-9a-f]{40}\.pack$/.test(file)) continue;
        for (const [hash,obj] of unpackGit(await readFile(join(pack,file)))) this.packed.set(hash,obj);
      }
    }
    const obj = this.packed.get(id);
    if (obj?.kind !== kind) invalidGit();
    return obj.body;
  }

  async stageLooseFile(source:string,file:StoredTreeFile) {
    const path=join(this.root,"objects",file.gitOid.slice(0,2),file.gitOid.slice(2));
    if(existsSync(path))return;
    const tmp=path+"."+randomUuid();
    try {
      const raw=Bun.file(source).stream().pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>,BufferSource>({
        start(controller){controller.enqueue(Buffer.from("blob "+file.size+"\0"));}
      }));
      await writeArchiveStream(tmp,raw.pipeThrough(new CompressionStream("deflate")));
      await chmod(tmp,0o600);
      await rename(tmp,path);
    } finally {await rm(tmp,{force:true});}
  }

  async commit(files: ReadonlyMap<string,TreeContent|null>, parent:string|null, message:string, actor:string, modes?:ReadonlyMap<string,boolean>) {
    const root=directoryPatch(files,modes);
    const writeTree = async (tree:typeof root, previous?:string):Promise<string|undefined> => {
      const entries = previous ? treeEntries(await this.object(previous,"tree")) : new Map<string,TreeEntry>();
      for (const [name,{file,children,executable}] of tree) {
        if(file===null) {
          if(entries.get(name)?.kind!=="blob")invalidGit();
          entries.delete(name);
        }
        if (children) {
          const prior=entries.get(name);
          if (prior && prior.kind !== "tree") invalidGit();
          const id = await writeTree(children,prior?.id);
          if (id) entries.set(name,{ kind:"tree",id,mode:"40000" });
          else entries.delete(name);
        }
        if(file) {
          const prior=entries.get(name);
          if (prior?.kind === "tree") invalidGit();
          const id = file instanceof StoredTreeFile ? file.gitOid : await this.write({kind:"blob",body:Buffer.from(file)});
          const mode=executable===undefined ? prior?.mode??"100644" : executable?"100755":"100644";
          entries.set(name,{kind:"blob",id,mode});
        }
      }
      if (!entries.size) return;
      const sorted = [...entries].map(([name,entry])=>({name,entry,key:Buffer.from(name+(entry.kind === "tree" ? "/" : ""))}))
        .sort((a,b)=>a.key.compare(b.key));
      const chunks:Buffer[] = [];
      for (const {name,entry} of sorted) {
        chunks.push(Buffer.from(entry.mode+" "+name+"\0"),Buffer.from(entry.id,"hex"));
      }
      return this.write({kind:"tree",body:Buffer.concat(chunks)});
    };
    const tree = await writeTree(root, parent ? commitData(await this.object(parent,"commit")).tree : undefined);
    if (!tree) invalidGit();
    const stamp = Math.floor(new SystemClock().now().getTime()/1000);
    const author = actor.replace(/[<>\r\n\0]/g,"") + " <machine@factory.invalid> " + stamp + " +0000";
    const body = ["tree "+tree,...(parent ? ["parent "+parent] : []),"author "+author,"committer "+author,"",message,""].join("\n");
    return this.write({kind:"commit",body:Buffer.from(body)});
  }

  async files(commit:string, paths?: readonly string[], modes?:Map<string,boolean>) {
    const files = new Map<string,Uint8Array>();
    const visit = async (tree:string, prefix:string, depth:number) => {
      if (depth > 64) invalidGit();
      for (const [name,{kind,id,mode}] of treeEntries(await this.object(tree,"tree"))) {
        const path = prefix + name;
        if (paths && !paths.some(p => p === path || path.startsWith(p + "/") || (kind === "tree" && p.startsWith(path + "/")))) continue;
        if (kind === "tree") await visit(id,prefix+name+"/",depth+1);
        else {
          files.set(path,await this.object(id,"blob"));
          modes?.set(path,mode==="100755");
        }
      }
    };
    await visit(commitData(await this.object(commit,"commit")).tree,"",0);
    return files;
  }

  async hasAncestor(ancestor:string, head:string) {
    const pending=[head], seen=new Set<string>();
    while(pending.length) {
      const id=pending.pop()!;
      if(id===ancestor)return true;
      if(seen.has(id))continue;
      seen.add(id);
      pending.push(...commitData(await this.object(id,"commit")).parents);
    }
    return false;
  }

  protected parents(body:Buffer) {return commitData(body).parents;}

  async history(head:string,limit:number) {
    const queue = [head], seen = new Set<string>();
    const rows = [];
    while (queue.length && rows.length < limit) {
      const commit = queue.shift()!;
      if (seen.has(commit)) continue;
      seen.add(commit);
      const {parents,author,date,message} = commitData(await this.object(commit,"commit"));
      rows.push({commit,parents,author,date,message});
      queue.push(...parents);
    }
    return rows;
  }

  async changes(before:string|undefined,after:string) {
    const changed=new Map<string,{left?:TreeEntry;right?:TreeEntry}>();
    const entries=async(id?:string)=>id?treeEntries(await this.object(id,"tree")):new Map<string,TreeEntry>();
    const visit=async(a:string|undefined,b:string|undefined,prefix:string,depth:number)=>{
      if(a===b)return;
      if(depth>64)invalidGit();
      const prior=await entries(a),next=await entries(b);
      for(const name of new Set([...prior.keys(),...next.keys()])) {
        const l=prior.get(name),r=next.get(name);
        if(l?.id===r?.id&&l?.mode===r?.mode)continue;
        const path=prefix+name;
        const left=l?.kind==="blob"?l:undefined,right=r?.kind==="blob"?r:undefined;
        if(left||right)changed.set(path,{left,right});
        if(l?.kind==="tree"||r?.kind==="tree")await visit(l?.kind==="tree"?l.id:undefined,r?.kind==="tree"?r.id:undefined,path+"/",depth+1);
      }
    };
    const tree=async(id:string)=>commitData(await this.object(id,"commit")).tree;
    await visit(before?await tree(before):undefined,await tree(after),"",0);
    const paths=[...changed.keys()].sort();
    const lines=async(entry?:TreeEntry)=>entry?(await this.object(entry.id,"blob")).toString("utf8").split("\n"):[];
    return {paths,diff:async()=>{
      const patches:string[]=[];
      for(const path of paths) {
        const {left,right}=changed.get(path)!;
        const patch=left&&right&&left.mode!==right.mode?["old mode "+left.mode,"new mode "+right.mode]:[];
        if(left?.id!==right?.id) {
          const a=await lines(left),b=await lines(right);
          patch.push("--- "+(left?"a/"+path:"/dev/null"),"+++ "+(right?"b/"+path:"/dev/null"),"@@ -1,"+a.length+" +1,"+b.length+" @@");
          for(const line of a)patch.push("-"+line);
          for(const line of b)patch.push("+"+line);
        } else patch.unshift("diff --git a/"+path+" b/"+path);
        patches.push(patch.join("\n"));
      }
      return patches.join("\n");
    }};
  }

  async reachable(refs:Map<string,string>, source?:GitObjects) {
    const pending:Array<{id:string;kind:GitObject["kind"]}> = [...refs.values()].map(id=>({id,kind:"commit"}));
    const objects:GitObjects = new Map();
    while (pending.length) {
      const {id,kind} = pending.pop()!;
      if (objects.get(id)?.kind === kind) continue;
      if (source && source.get(id)?.kind !== kind) invalidGit();
      const body = source ? source.get(id)!.body : await this.object(id,kind);
      objects.set(id,{kind,body});
      if (kind === "commit") {
        const {tree,parents} = commitData(body);
        pending.push({id:tree,kind:"tree"});
        for (const parent of parents) pending.push({id:parent,kind:"commit"});
      } else if (kind === "tree") {
        for (const entry of treeEntries(body).values()) pending.push(entry);
      }
    }
    return objects;
  }

  async bundle(secrets:readonly string[],published?:readonly string[]) {
    const refs = await this.refs();
    if(published) {
      // Never seed a portable pack with all objects, or filter refs after packing.
      // Preserve release tips from earlier imports, including detached releases.
      for(const [ref,id] of refs) {
        if(ref!=="refs/heads/main"&&ref!==publishedPrefix+id)refs.delete(ref);
      }
      for(const id of published){
        if(!oid.test(id))invalidGit();
        refs.set(publishedPrefix+id,id);
      }
    }
    if (!refs.size) return;
    for (const ref of refs.keys()) {
      if (ref.startsWith("refs/heads/") && secrets.some(value=>value && ref.slice("refs/heads/".length).includes(value))) {
        machineFailure("MACHINE_GIT_SECRET","Machine Git 分支名称包含已登记的密钥，无法导出");
      }
    }
    const objects = await this.reachable(refs);
    for (const {body} of objects.values()) {
      if (secrets.some(value=>value && body.includes(value))) machineFailure("MACHINE_GIT_SECRET","Machine Git 历史包含已登记的密钥，无法导出");
    }
    return gitBundle(refs,objects);
  }
}
