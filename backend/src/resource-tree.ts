import { validateFileNames } from "./authored-project-source";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { BlobProvider } from "./providers";

export type ResourceTreeStore = Pick<BlobProvider, "put" | "get" | "head">;
type Reader = Pick<BlobProvider, "get">;
export type TreeFile = { digest: string; size: number; executable?: true; gitlink?:string };
// A gitlink seals the external commit name only. The child checkout must never
// become a file or a directory in the parent's immutable tree.
export function gitlinkBytes(oid:string) {
  if(!/^[0-9a-f]{40}$/.test(oid)||/^0+$/.test(oid))invalid();
  return Buffer.from("160000 "+oid+"\n");
}
/** A file already sealed by the Machine workspace reader. Never accept a digest
 * supplied by the caller as a substitute for uploading the selected file. */
export class StoredTreeFile {
  constructor(readonly digest:string,readonly size:number,readonly gitOid:string) {
    if(!validDigest.test(digest)||!Number.isSafeInteger(size)||size<0||!/^[0-9a-f]{40}$/.test(gitOid))invalid();
  }
}
export type TreeContent=Uint8Array|StoredTreeFile;
type Entry = { name: string; digest: string } & ({ kind: "tree" } | ({ kind: "file" } & TreeFile));
const format = "mao.resource-tree/1";
const validDigest = /^sha256:[0-9a-f]{64}$/;
const invalid = (): never => { throw new FactoryError("RESOURCE_TREE_INVALID", "资源目录或文件校验失败"); };

async function checked(blob: Reader, digest: string) {
  if (!validDigest.test(digest)) invalid();
  const bytes = await blob.get(digest);
  if (digestBytes(bytes) !== digest) invalid();
  return bytes;
}

async function directory(blob: Reader, digest: string): Promise<Entry[]> {
  const bytes = await checked(blob, digest);
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return invalid(); }
  if (value?.format !== format || !Array.isArray(value.entries)) return invalid();
  let previous = "";
  for (const entry of value.entries) {
    if (typeof entry?.name !== "string" || entry.name.includes("/") || entry.name <= previous
      || typeof entry.digest !== "string" || !validDigest.test(entry.digest)
      || (entry.executable !== undefined && (entry.kind!=="file" || entry.executable!==true))
      || (entry.kind !== "tree" && !(entry.kind === "file" && Number.isSafeInteger(entry.size) && entry.size >= 0))) invalid();
    if(entry.gitlink!==undefined) {
      if(entry.kind!=="file"||entry.executable||typeof entry.gitlink!=="string")invalid();
      const ref=gitlinkBytes(entry.gitlink);
      if(entry.digest!==digestBytes(ref)||entry.size!==ref.length)invalid();
    }
    previous = entry.name;
  }
  if (value.entries.length) validateFileNames(value.entries.map((entry: Entry) => entry.name));
  return value.entries;
}

// Authorize the root before traversing. Directory and file contents are never trusted by digest alone.
async function walk(blob: Reader, root: string, paths?: readonly string[], objects?: Set<string>) {
  if (paths !== undefined) for (const path of paths) validateFileNames([path]);
  const files = new Map<string, TreeFile>();
  async function visit(digest: string, prefix: string, depth: number) {
    if (depth > 64) invalid();
    objects?.add(digest);
    for (const entry of await directory(blob, digest)) {
      const path = prefix + entry.name;
      if (paths && !paths.some(p => path === p || path.startsWith(p + "/") || (entry.kind === "tree" && p.startsWith(path + "/")))) continue;
      if (entry.kind === "tree") await visit(entry.digest, path + "/", depth + 1);
      else {
        objects?.add(entry.digest);
        files.set(path, { digest: entry.digest, size: entry.size, ...(entry.executable && {executable:true}),
          ...(entry.gitlink && {gitlink:entry.gitlink}) });
      }
    }
  }
  await visit(root, "", 1);
  return files;
}

export function resourceTreeIndex(blob: Reader, root: string, paths?:readonly string[]) {
  return walk(blob, root, paths);
}

export async function resourceTreeObjects(blob: Reader, root: string, sizes?: Map<string,number>) {
  const objects = new Set<string>();
  const files=await walk(blob, root, undefined, objects);
  if (sizes) for (const file of files.values()) {
    const previous=sizes.get(file.digest);
    if (previous!==undefined && previous!==file.size)invalid();
    sizes.set(file.digest,file.size);
  }
  return objects;
}

export async function readResourceTree(blob: Reader, root: string, paths?: readonly string[], modes?: Map<string,boolean>,gitlinks?:Map<string,string>) {
  const files = new Map<string, Uint8Array>();
  for (const [path, entry] of await walk(blob, root, paths)) {
    const bytes = await checked(blob, entry.digest);
    if (bytes.byteLength !== entry.size) invalid();
    if(entry.gitlink){
      if(!gitlinks)return invalid();
      gitlinks.set(path,entry.gitlink);
      continue;
    }
    files.set(path, bytes);
    modes?.set(path, Boolean(entry.executable));
  }
  return files;
}

async function persist(blob: ResourceTreeStore, bytes: Uint8Array) {
  const digest = digestBytes(bytes);
  const existing = await blob.head(digest);
  if (existing) {
    if (existing.size !== bytes.byteLength || existing.digest !== digest) invalid();
  } else if (await blob.put(bytes, digest) !== digest) invalid();
  return digest;
}

type Change = { file?: TreeContent|null; executable?: boolean; children?: DirectoryPatch;gitlink?:string };
type DirectoryPatch = Map<string, Change>;

/** Both Git and CAS apply an explicit file deletion before its children, and a replacement
 * file after its children. A directory can disappear only when every old leaf is gone. */
export function directoryPatch(changes: ReadonlyMap<string,TreeContent|null>, modes?:ReadonlyMap<string,boolean>,gitlinks?:ReadonlyMap<string,string>) {
  const root: DirectoryPatch = new Map();
  for (const [path, content] of changes) {
    validateFileNames([path]);
    const parts = path.split("/");
    let branch = root;
    for (const [i,name] of parts.entries()) {
      const change: Change=branch.get(name)??{};
      branch.set(name,change);
      if(i+1<parts.length)branch=change.children??=new Map();
      else {
        const executable=modes?.get(path);
        if(content!==null && !(content instanceof Uint8Array||content instanceof StoredTreeFile) || executable!==undefined && typeof executable!=="boolean")invalid();
        const gitlink=gitlinks?.get(path);
        if(gitlink!==undefined) {
          if(executable||!(content instanceof Uint8Array)||!gitlinkBytes(gitlink).equals(content))invalid();
          change.gitlink=gitlink;
        }
        change.file=content;
        change.executable=executable;
      }
    }
  }
  return root;
}

/** Only descend into changed directories. Omitted paths and unspecified file modes are inherited. */
async function apply(blob: ResourceTreeStore, base: string | undefined, root: DirectoryPatch) {
  async function change(previous: string | undefined, patch: DirectoryPatch, top: boolean): Promise<string | undefined> {
    const entries = new Map<string, Entry>();
    if (previous) for (const entry of await directory(blob, previous)) entries.set(entry.name, entry);
    for (const [name, {file,children,executable,gitlink}] of patch) {
      if(file===null) {
        if(entries.get(name)?.kind!=="file")invalid();
        entries.delete(name);
      }
      if (children) {
        const old=entries.get(name);
        if (old && old.kind !== "tree") invalid();
        const digest = await change(old?.digest, children, false);
        if (digest) entries.set(name, { kind: "tree", name, digest });
        else entries.delete(name);
      }
      if (file) {
        const old=entries.get(name);
        if (old?.kind === "tree") return invalid();
        const mode=executable??Boolean(old?.executable);
        const stored=file instanceof StoredTreeFile;
        const digest=stored?file.digest:old?.digest===digestBytes(file)?old.digest:await persist(blob,file);
        const size=stored?file.size:file.byteLength;
        entries.set(name, {kind:"file",name,digest,size,...(gitlink?{gitlink}:mode?{executable:true}:{})});
      }
    }
    if (!entries.size && !top) return undefined;
    if (entries.size) validateFileNames(entries.keys());
    const sorted = [...entries.values()].sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const bytes = canonicalBytes({ format, entries: sorted });
    return previous && digestBytes(bytes) === previous ? previous : persist(blob, bytes);
  }
  return (await change(base, root, true))!;
}

export async function writeResourceTree(blob: ResourceTreeStore, files: ReadonlyMap<string, TreeContent>, modes?:ReadonlyMap<string,boolean>,gitlinks?:ReadonlyMap<string,string>) {
  return apply(blob, undefined, directoryPatch(files,modes,gitlinks));
}

export async function patchResourceTree(blob: ResourceTreeStore, baseDigest: string, changes: ReadonlyMap<string, TreeContent | null>, modes?:ReadonlyMap<string,boolean>,gitlinks?:ReadonlyMap<string,string>) {
  if (!validDigest.test(baseDigest)) return invalid();
  return apply(blob, baseDigest, directoryPatch(changes,modes,gitlinks));
}
