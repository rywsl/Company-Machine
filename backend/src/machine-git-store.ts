import { type MachineDevelopmentState } from "./machine-development-types";
import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumeFileRange } from "./file-chunks";
import { LocalMachineGit } from "./machine-git-local";
import { invalidGit, loose, sha1, validRef, type GitObject } from "./machine-git-pack";
import {
  patchResourceTree, readResourceTree, resourceTreeObjects, writeResourceTree, StoredTreeFile, type TreeContent, type ResourceTreeStore,
} from "./resource-tree";

type Versions = NonNullable<MachineDevelopmentState["versions"]>;
const validOid = /^[0-9a-f]{40}$/;
const key = (kind: GitObject["kind"] | "root", id: string) => {
  if (!validOid.test(id)) invalidGit();
  return kind + "/" + id.slice(0,2) + "/" + id.slice(2);
};
function treeDigest(bytes: Uint8Array) {
  const digest = new TextDecoder().decode(bytes);
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) invalidGit();
  return digest;
}

/** Stage immutable Git bodies and file trees. Only the caller's SQL compare-and-swap publishes the index and refs. */
export class MachineRevisionStore extends LocalMachineGit {
  private readonly disk: LocalMachineGit;
  private readonly stagedObjects = new Map<string, TreeContent>();
  private readonly heads = new Map<string, string>();
  private readonly prior = new Map<string, string>();
  private readonly loaded = new Map<string, Uint8Array>();
  private base?: string;
  private projectionIncomplete=false;

  constructor(path: string, private readonly blob: ResourceTreeStore) {
    super(path);
    this.disk = new LocalMachineGit(path);
  }

  async open(versions: Versions | undefined) {
    if (versions) {
      this.base = versions.objectRoot;
      if (!/^sha256:[a-f0-9]{64}$/.test(this.base)) invalidGit();
      for (const [ref, id] of Object.entries(versions.refs)) {
        if (!validRef(ref) || !validOid.test(id)) invalidGit();
        this.heads.set(ref, id);
      }
    } else {
      // Existing repositories are ingested once, including detached conflict drafts.
      for (const [ref, id] of await this.disk.refs()) this.heads.set(ref, id);
      for (const [id, obj] of await this.disk.reachable(this.heads)) {
        this.stagedObjects.set(key(obj.kind, id), obj.body);
      }
    }
    for (const [ref, id] of this.heads) this.prior.set(ref, id);
  }

  override async refs() { return new Map(this.heads); }

  override async update(ref: string, id: string, expected: string | null) {
    if (!validRef(ref) || !validOid.test(id)) invalidGit();
    if ((this.heads.get(ref) ?? null) !== expected) return false;
    for (const existing of this.heads.keys()) {
      if (existing.startsWith(ref + "/") || ref.startsWith(existing + "/")) invalidGit();
    }
    this.heads.set(ref, id);
    return true;
  }

  private async lookup(path: string) {
    const item = this.stagedObjects.get(path) ?? this.loaded.get(path);
    if(item instanceof StoredTreeFile)return this.blob.get(item.digest);
    if (item || !this.base) return item;
    const persisted = (await readResourceTree(this.blob, this.base, [path])).get(path);
    if (persisted) this.loaded.set(path, persisted);
    return persisted;
  }

  override async object(id: string, kind: GitObject["kind"]): Promise<Buffer> {
    const bytes = await this.lookup(key(kind, id));
    if (!bytes) return invalidGit();
    const body = Buffer.from(bytes);
    if (sha1(loose({ kind, body })) !== id) invalidGit();
    return body;
  }

  override async write(object: GitObject) {
    const id = sha1(loose(object));
    this.stagedObjects.set(key(object.kind, id), object.body);
    return id;
  }

  /** Spool the already-opened workspace handle, never a path reopened by the
   * provider. Both the source tree and the raw Git object refer to one CAS file. */
  async stageFile(input:Awaited<ReturnType<typeof open>>,size:number) {
    const dir=await mkdtemp(join(tmpdir(),"mao-source-object-"));
    const path=join(dir,"body");
    try {
      const git=createHash("sha1").update("blob "+size+"\0");
      const cas=createHash("sha256");
      const out=await open(path,"wx",0o600);
      try {
        const length=await consumeFileRange(input,0,size,async bytes=>{
          git.update(bytes);
          cas.update(bytes);
          await out.writeFile(bytes);
        });
        if(length!==size)invalidGit();
      } finally {await out.close();}
      const file=new StoredTreeFile("sha256:"+cas.digest("hex"),size,git.digest("hex"));
      const previous=await this.blob.head(file.digest);
      if(previous) {
        if(previous.size!==size||previous.digest!==file.digest)invalidGit();
      } else if(await this.blob.put(path,file.digest)!==file.digest)invalidGit();
      // Stage only the immutable body. A local mirror failure cannot revoke
      // the verified CAS write, and no local ref may point to a missing object.
      try {await this.disk.stageLooseFile(path,file);}
      catch {this.projectionIncomplete=true;}
      this.stagedObjects.set(key("blob",file.gitOid),file);
      return file;
    } finally {await rm(dir,{recursive:true,force:true,maxRetries:3});}
  }

  async tree(commit: string) {
    const mapping = key("root", commit);
    const known = await this.lookup(mapping);
    if (known) return treeDigest(known);
    const modes=new Map<string,boolean>();
    const digest = await writeResourceTree(this.blob, await this.files(commit,undefined,modes),modes);
    this.remember(commit, digest);
    return digest;
  }

  remember(commit: string, digest: string) {
    this.stagedObjects.set(key("root", commit), new TextEncoder().encode(digest));
  }

  async seal(): Promise<Versions> {
    const objectRoot = this.base ? await patchResourceTree(this.blob, this.base, this.stagedObjects)
      : await writeResourceTree(this.blob, this.stagedObjects);
    return { objectRoot, refs: Object.fromEntries(this.heads) };
  }

  async retainDraft(state: MachineDevelopmentState, commit: string) {
    if (!state.versions || !this.stagedObjects.has(key("commit", commit))) invalidGit();
    const objectRoot = await patchResourceTree(this.blob, state.versions.objectRoot, this.stagedObjects);
    state.versions = { objectRoot, refs: { ...state.versions.refs, ["refs/mao/drafts/" + commit]: commit } };
  }

  /** A node-local Git mirror is disposable. Mirror publication cannot decide whether a SQL command committed. */
  async project(current?:()=>Promise<boolean>,rebuild=false) {
    if(this.projectionIncomplete&&!rebuild)invalidGit();
    const diskRefs = await this.disk.refs();
    // A cold controller has no parent objects. It can still commit to SQL/CAS.
    // Never create a dangling local ref or download the whole repository on a sparse edit.
    const present=new Set(diskRefs.values());
    let written=false;
    if(rebuild)for(const obj of (await this.reachable(this.heads)).values())await this.disk.write(obj);
    for (const [ref, id] of this.heads) {
      const before = this.prior.get(ref) ?? null;
      const observed = diskRefs.get(ref) ?? null;
      if (observed === id&&!rebuild) continue;
      const lagged=observed!==before && observed!==null;
      if(lagged && (!current || !await current()))continue;
      if(!rebuild&&!present.has(id)) {
        const staged=this.stagedObjects.get(key("commit",id));
        if(staged instanceof StoredTreeFile)invalidGit();
        const dependencies=staged?this.parents(Buffer.from(staged)):[id];
        for(const parent of dependencies)if(!present.has(parent)&&await this.disk.object(parent,"commit").catch(()=>undefined))present.add(parent);
        if(dependencies.some(parent=>!present.has(parent)))continue;
        if(staged&&!written) {
          for (const [path, value] of this.stagedObjects) {
            if(value instanceof StoredTreeFile)continue;
            const kind = path.split("/")[0];
            if (kind === "tree" || kind === "commit" || kind === "blob") await this.disk.write({ kind, body: Buffer.from(value) });
          }
          written=true;
        }
        present.add(id);
      }
      if(observed===id)continue;
      if(!current || await current())await this.disk.update(ref, id, observed);
    }
  }
}

/** Verify every persisted head and every pinned commit against CAS, independent of a disposable bare mirror. */
export async function verifyMachineHistory(blob: Pick<ResourceTreeStore,"get">, state: MachineDevelopmentState) {
  if (!state.versions) return invalidGit();
  const history = new MachineRevisionStore("", { get: id=>blob.get(id), put: invalidGit, head: invalidGit });
  await history.open(state.versions);
  const roots = await history.refs();
  const pin = (id: string) => {
    if (!validOid.test(id)) invalidGit();
    roots.set(id, id);
  };
  for (const release of [...state.releases, state.active, state.restored, ...state.privateRevisions ?? []]) {
    if (release) pin(release.commit);
  }
  for (const request of state.codeChangeRequests ?? []) {
    if (request.baseCommit !== null) pin(request.baseCommit);
    pin(request.targetCommit);
  }
  for (const draft of Object.values(state.draftBases ?? {})) {
    if (draft.sharedBase !== null) pin(draft.sharedBase);
    pin(draft.head);
  }
  await history.reachable(roots);
}

/** Resolve the transitive object set before backup or retention. Tree and body identifiers are bare SHA-256 digests. */
export async function machineRevisionObjects(blob: Pick<ResourceTreeStore, "get">, state: MachineDevelopmentState, sizes?: Map<string,number>) {
  const objects = new Set<string>();
  const roots = new Set<string>();
  if (state.versions) {
    const index = state.versions.objectRoot;
    for (const digest of await resourceTreeObjects(blob, index, sizes)) objects.add(digest);
    for (const value of (await readResourceTree(blob, index, ["root"])).values()) roots.add(treeDigest(value));
  }
  if (state.authoredBaseline) roots.add(state.authoredBaseline.root);
  for (const revision of state.privateRevisions ?? []) {
    if (revision.tree && revision.sourceRef) roots.add(revision.sourceRef.slice(6));
    else if (revision.sourceRef) objects.add(revision.sourceRef.slice(6));
    if (revision.publishedSourceRef) objects.add(revision.publishedSourceRef.slice(6));
  }
  for (const release of [...state.releases, state.active, state.restored]) {
    if (release) objects.add(release.sourceRef.slice(6));
  }
  if (state.gitBundleRef) objects.add(state.gitBundleRef.slice(6));
  if (state.authoredBaseline) objects.add(state.authoredBaseline.sourceRef.slice(6));
  for (const root of roots) for (const digest of await resourceTreeObjects(blob, root, sizes)) objects.add(digest);
  return objects;
}
