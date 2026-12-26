// @external-acceptance-file
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { assertDatabaseCompatibility, MachineDevelopment, machinePathOwner, parseMachineManifest, type MachineActor, type MachineDevelopmentRecord, type MachineScope } from "../src/machine-development";
import { MachineGit } from "../src/machine-git";
import { digestFile } from "../src/legacy/foundation";
import { readGitBundle,publishedPrefix } from "../src/machine-git-pack";
import { machineRevisionObjects } from "../src/machine-git-store";
import { CommandLedger } from "../src/management-command";
import { patchResourceTree, readResourceTree, resourceTreeIndex, resourceTreeObjects, writeResourceTree } from "../src/resource-tree";
import { rewriteLinkedGitBundle } from "../src/archive-linked-git";
import { LocalBlobProvider, type SecretProvider } from "../src/providers";
import { AsyncBusinessStore } from "../src/async-db";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { exportAsyncBusinessSystem, importAsyncBusinessSystem } from "../src/async-portability";
import { prepareArchiveDocument } from "../src/archive-workflow";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { request as mailboxRequest } from "../src/legacy/factoryctl";
import { operatorMachines } from "../src/operator-machines";
import { openOperatorMailbox } from "../src/platform-contract";
import type { UnitRun } from "../src/models";

test("resource tree replacements require explicit leaf deletes and preserve executable mode across sparse edits", async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-tree-mode-"));
  const blob=new LocalBlobProvider(root);
  const data=new Uint8Array([1,2]),other=new Uint8Array([3]);
  const edits=(...entries:[string,Uint8Array|null][])=>new Map(entries);
  try {
    const first=await writeResourceTree(blob,new Map([["run",data],["keep",other]]),new Map([["run",true]]));
    expect((await resourceTreeIndex(blob,first)).get("run")?.executable).toBe(true);
    const edited=await patchResourceTree(blob,first,edits(["run",other]));
    expect((await resourceTreeIndex(blob,edited)).get("run")?.executable).toBe(true);
    const plain=await patchResourceTree(blob,first,edits(["run",data]),new Map([["run",false]]));
    expect(plain).not.toBe(first);
    expect((await resourceTreeIndex(blob,plain)).get("run")?.executable).toBeUndefined();
    await expect(patchResourceTree(blob,first,edits(["run/a",data]))).rejects.toThrow();
    const folder=await patchResourceTree(blob,first,edits(["run/a",data],["run",null],["run/b",data]));
    await expect(patchResourceTree(blob,folder,edits(["run",data],["run/a",null]))).rejects.toThrow();
    const restored=await patchResourceTree(blob,folder,edits(["run",data],["run/a",null],["run/b",null]),new Map([["run",true]]));
    expect(restored).toBe(first);
    expect((await readResourceTree(blob,folder)).size).toBe(3);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("resource trees reuse immutable files, preserve sparse paths and verify all referenced objects", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-tree-"));
  const store = new LocalBlobProvider(root);
  try {
    const writes: number[] = [], reads: string[] = [];
    const blob = {
      get: async (key: string) => { reads.push(key); return store.get(key); },
      put: async (bytes: string | Uint8Array | ArrayBuffer, key?: string) => {
        if (typeof bytes !== "string") writes.push(bytes.byteLength);
        return store.put(bytes,key);
      },
      head: (key: string) => store.head(key),
    };
    const files = new Map<string,Uint8Array>();
    for (let i = 0; i < 256; i++) files.set("src/" + (i >> 4) + "/" + i + ".txt", new Uint8Array(16 * 1024).fill(i));
    const first = await writeResourceTree(blob, files);
    const old = await resourceTreeIndex(blob, first);
    expect(old.size).toBe(256);
    const delta = Buffer.alloc(16 * 1024);
    delta[0] = 1;
    writes.length = reads.length = 0;
    const next = await patchResourceTree(blob, first, new Map([["src/0/0.txt", delta]]));
    expect(writes.length).toBe(4);
    expect(writes.filter(length => length >= 16384)).toEqual([16384]);
    expect(reads.length).toBe(3);
    expect(await readResourceTree(blob, next, ["src/0/0.txt"])).toEqual(new Map([["src/0/0.txt", new Uint8Array(delta)]]));
    expect(reads).not.toContain(old.get("src/1/16.txt")!.digest);
    files.set("src/0/0.txt", delta);
    expect(await writeResourceTree(blob, new Map([...files].reverse()))).toBe(next);
    const reduced = await patchResourceTree(blob, next, new Map([["src/0/0.txt", null]]));
    expect((await resourceTreeIndex(blob, reduced)).size).toBe(255);
    expect((await readResourceTree(blob, first, ["src/0/0.txt"])).get("src/0/0.txt")![0]).toBe(0);
    const all = await resourceTreeObjects(blob, reduced);
    expect(all.size).toBe(255 + 16 + 2);
    expect(all.has(reduced)).toBe(true);
    expect(all.has(old.get("src/1/16.txt")!.digest)).toBe(true);
    await expect(patchResourceTree(blob, first, new Map([["../escape", delta]]))).rejects.toThrow();
    await expect(patchResourceTree(blob, first, new Map([["src/0/0.TXT", delta]]))).rejects.toThrow();
    await expect(patchResourceTree(blob, first, new Map([["src", null]]))).rejects.toThrow();
    await expect(readResourceTree({ get: async () => delta }, first)).rejects.toHaveProperty("code", "RESOURCE_TREE_INVALID");
    const tampered = old.get("src/0/0.txt")!.digest;
    await expect(readResourceTree({ get: async key => key === tampered ? delta : blob.get(key) },
      first, ["src/0/0.txt"])).rejects.toHaveProperty("code", "RESOURCE_TREE_INVALID");
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("Machine Git keeps mode-only proposals and bidirectional file directory swaps in CAS and bundles",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-git-modes-"));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const git=new MachineGit(root,"work",blob,false);
  const bytes=new TextEncoder().encode("echo ok");
  const original=new Map([["run",bytes],["config/name",bytes]]);
  const swapped=new Map([["run/script",bytes],["config",bytes]]);
  try {
    await git.ensure();
    const base=await git.stageImport(original,"main",null,"Base");
    const executable=await git.stageImport(original,"mode",base.commit,"Mode",new Map([["run",true]]));
    expect(executable.changedPaths).toEqual(["run"]);
    expect(await git.changedPaths(base.commit,executable.commit)).toEqual(["run"]);
    expect((await git.diff(base.commit,executable.commit)).diff).toContain("old mode 100644\nnew mode 100755");
    const replaced=await git.stageImport(swapped,"swap",executable.commit,"Swap",new Map([["run/script",true]]));
    const restored=await git.stageImport(original,"restored",replaced.commit,"Restore");
    expect(restored.rootTreeDigest).toBe(base.rootTreeDigest);
    const imported=new MachineGit(root,"copy",blob,false);
    await imported.ensure(await git.bundle());
    expect(await imported.sourceTree(replaced.commit)).toBe(replaced.rootTreeDigest);
    expect(await imported.sourceTree(executable.commit)).toBe(executable.rootTreeDigest);
    await imported.checkout("mode",{root,container:false},"sparse",["run"]);
    const saved=await imported.commit({root,container:false},"sparse","mode",executable.commit,"Sparse","user");
    expect(saved.changedPaths).toEqual([]);
    expect(saved.rootTreeDigest).toBe(executable.rootTreeDigest);
  }finally{await rm(root,{recursive:true,force:true,maxRetries:4});}
});

test("Bun-only Machine Git preserves history, conflicting drafts and interoperable bundles without git", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-git-bun-"));
  const workspace = { root, container: false };
  const blob = new LocalBlobProvider(join(root,"cas"));
  const local = new MachineGit(root,"machine",blob,false);
  try {
    await local.ensure();
    await mkdir(join(root,"src","sub"), {recursive:true});
    const file = join(root,"src","sub","main.ts");
    await writeFile(file,"export const number = 1;\n" + "// test\n".repeat(300));
    await writeFile(join(root,"src","空白.txt"),"");
    const first = await local.commit(workspace,"src","main",null,"First","dev");
    await local.branch("changes",first.commit);
    await writeFile(file,"export const number = 2;\n" + "// test\n".repeat(300));
    const second = await local.commit(workspace,"src","changes",first.commit,"Next","dev");
    await local.fastForward("main",second.commit,first.commit);
    const draft = await local.commit(workspace,"src","main",first.commit,"Draft","dev");
    expect(draft).toMatchObject({ status:"conflict",head:second.commit });
    expect(await local.changedPaths(first.commit,second.commit)).toEqual(["sub/main.ts"]);
    expect((await local.diff(first.commit,second.commit)).diff).toContain("+export const number = 2;");
    expect((await local.history("main",5)).map(({message})=>message)).toEqual(["Next","First"]);
    expect(await local.listBranches()).toContainEqual({branch:"changes",commit:second.commit});
    await expect(local.bundle(["number = 1"])).rejects.toHaveProperty("code","MACHINE_GIT_SECRET");
    await expect(local.bundle(["changes"])).rejects.toHaveProperty("code","MACHINE_GIT_SECRET");
    const bundle = await local.bundle();
    expect(bundle).toMatch(/^cas:\/\/sha256:/);
    const restored = new MachineGit(root,"restored",blob,false);
    await restored.ensure(bundle);
    expect(await restored.resolve(draft.commit)).toBe(draft.commit);
    await restored.checkout("main",workspace,"restored");
    expect(await readFile(join(root,"restored","sub","main.ts"),"utf8")).toContain("number = 2;");
    const cleaned = await rewriteLinkedGitBundle(blob,bundle!.slice(6),bytes =>
      Buffer.from(Buffer.from(bytes).toString().replace("number = 1","number = 3")));
    const rewritten = new MachineGit(root,"rewritten",blob,false);
    await rewritten.ensure("cas://" + cleaned!.digest);
    const old = await rewritten.snapshot(cleaned!.commits.get(first.commit)!);
    expect(new TextDecoder().decode(old.files.get("sub/main.ts"))).toContain("number = 3;");
    if (Bun.which("git")) {
      const external = new MachineGit(root,"external",blob);
      await external.ensure(bundle);
      expect(await external.head()).toBe(second.commit);
      await expect(external.bundle(["changes"])).rejects.toHaveProperty("code","MACHINE_GIT_SECRET");
      const roundTrip = new MachineGit(root,"round-trip",blob,false);
      await roundTrip.ensure(await external.bundle());
      expect((await roundTrip.snapshot(second.commit)).sourceRef).toBe((await local.snapshot(second.commit)).sourceRef);
    }
    const broken = Buffer.from(await blob.get(bundle!.slice(6)));
    broken[broken.length-1] ^= 1;
    await expect(new MachineGit(root,"invalid",blob,false).ensure("cas://" + await blob.put(broken))).rejects.toHaveProperty("code","MACHINE_GIT_TREE");
  } finally { await rm(root,{recursive:true,force:true,maxRetries:5}); }
});

test("large Machine inputs use verified file transfers and share one immutable CAS object with Git",{timeout:60_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-big-file-"));
  const store=new SqliteStore(":memory:",":memory:");
  const cas=new LocalBlobProvider(join(root,"cas"));
  const uploaded:string[]=[],downloads:string[]=[];
  let corrupt=false;
  const blob={
    put:async(data:string|Uint8Array|ArrayBuffer,digest?:string)=>{
      if(typeof data==="string")uploaded.push(digest!);
      else if(data.byteLength>=8*1024*1024)throw Error("large file buffered");
      return cas.put(data,digest);
    },
    putFile:(path:string)=>cas.putFile(path),
    getFile:async(id:string,path:string)=>{
      downloads.push(id);await cas.getFile(id,path);
      if(corrupt)await writeFile(path,"bad");
    },
    head:(id:string)=>cas.head(id),
    get:async(id:string)=>{
      if(uploaded.includes(id))throw Error("large file read into memory");
      return cas.get(id);
    },
  };
  try {
    const actor:MachineActor={id:"foreman",role:"foreman",businessSystemId:store.createBusinessSystem({name:"Files"}).id};
    const service=new MachineDevelopment({root,store,blob});
    const {machineId}=await service.execute("machine.dev.create",{name:"Source"},actor) as MachineDevelopmentRecord;
    const file=join(root,"src","data.bin"),workspace={root,container:false};
    await mkdir(join(root,"src"));
    await writeFile(join(root,"src","main.ts"),"app");
    const bytes=new Uint8Array(8*1024*1024+17).fill(17);
    await writeFile(file,bytes);
    const before=await digestFile(file);
    const commit=(expectedHead:string|null)=>service.execute("machine.dev.commit",
      {machineId,workspaceDir:"src",message:"data",expectedHead},actor,workspace) as Promise<{commit:string;changedPaths:string[]}>;
    const first=await commit(null);
    expect(uploaded).toEqual([before]);
    await writeFile(join(root,"src","main.ts"),"edit");
    const second=await commit(first.commit);
    expect(second.changedPaths).toEqual(["main.ts"]);
    expect(uploaded).toEqual([before]);
    bytes[bytes.length-1]=3;
    await writeFile(file,bytes);
    const after=await digestFile(file);
    const last=await commit(second.commit);
    expect(last.changedPaths).toEqual(["data.bin"]);
    expect(uploaded).toEqual([before,after]);
    const checkout=(workspaceDir:string)=>service.execute("machine.dev.checkout",{machineId,workspaceDir,paths:["data.bin"]},actor,workspace);
    await checkout("restored");
    expect(await digestFile(join(root,"restored","data.bin"))).toBe(after);
    expect(downloads).toEqual([after]);
    const mirror=new MachineGit(root,machineId,cas,false);
    expect(await mirror.head()).toBe(last.commit);
    await mirror.checkout("main",workspace,"projected",["data.bin"]);
    expect(await digestFile(join(root,"projected","data.bin"))).toBe(after);
    corrupt=true;
    await expect(checkout("broken")).rejects.toHaveProperty("code","MACHINE_GIT_TREE");
    expect(existsSync(join(root,"broken"))).toBe(false);
  } finally {store.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("cold Machine mirrors and sparse diffs never fetch untouched large file bodies during a commit",{timeout:60_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-cold-mirror-")),other=join(root,"cold");
  const store=new SqliteStore(":memory:",":memory:");
  const cas=new LocalBlobProvider(join(root,"cas"));
  const reads:string[]=[];
  const blob={get:(id:string)=>{reads.push(id);return cas.get(id);},head:(id:string)=>cas.head(id),
    put:(bytes:Uint8Array,key?:string)=>cas.put(bytes,key)};
  try {
    const system=store.createBusinessSystem({name:"Cold mirror"});
    const actor:MachineActor={id:"foreman",role:"foreman",businessSystemId:system.id};
    const first=new MachineDevelopment({root,store,blob});
    const second=new MachineDevelopment({root:other,store,blob});
    const {machineId}=await first.execute("machine.dev.create",{name:"build"},actor) as MachineDevelopmentRecord;
    const workspace={root,container:false};
    await mkdir(join(root,"initial","large"),{recursive:true});
    await writeFile(join(root,"initial","main.ts"),"start");
    await writeFile(join(root,"initial","large","binary"),new Uint8Array(9*1024*1024).fill(7));
    const initial=await first.execute("machine.dev.commit",{machineId,workspaceDir:"initial",expectedHead:null,message:"start"},
      actor,workspace) as {commit:string;rootTreeDigest:string};
    const untouched=(await resourceTreeIndex(blob,initial.rootTreeDigest)).get("large/binary")!.digest;
    reads.length=0;
    await second.execute("machine.dev.checkout",{machineId,workspaceDir:"patch",paths:["main.ts"]},actor,workspace);
    await writeFile(join(root,"patch","main.ts"),"next");
    const edit=await second.execute("machine.dev.commit",{machineId,workspaceDir:"patch",expectedHead:initial.commit,message:"edit"},
      actor,workspace) as {commit:string;status:string};
    expect(edit.status).toBe("committed");
    const mirror=new MachineGit(other,machineId,blob,false);
    expect(await mirror.head()).toBeNull();
    const diff=await first.execute("machine.dev.diff",{machineId,from:initial.commit,to:edit.commit},actor) as {diff:string};
    expect(diff.diff).toContain("+next");
    expect(reads).not.toContain(untouched);
    await second.migrateVersions(machineId,actor);
    expect(reads).toContain(untouched);
    expect(await mirror.head()).toBe(edit.commit);
    expect(await mirror.changedPaths(initial.commit,edit.commit)).toEqual(["main.ts"]);
  } finally {store.close();await rm(root,{force:true,recursive:true,maxRetries:3});}
});

test("Bun-only Machine Git persists sparse edits, explicit deletes and competing commits across control nodes", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-sql-trees-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const local = new LocalBlobProvider(join(root, "cas"));
  const payloads: number[] = [];
  const blob = {
    get: (key: string) => local.get(key),
    head: (key: string) => local.head(key),
    put: async (data: string | Uint8Array | ArrayBuffer, key?: string) => {
      if (typeof data !== "string") {
        if (data.byteLength >= 16 * 1024) payloads.push(data.byteLength);
        expect(Buffer.from(data).subarray(0, 4).toString("hex")).not.toBe("504b0304");
      }
      return local.put(data, key);
    },
  };
  try {
    const system = store.createBusinessSystem({ name: "Sparse" });
    const foreman: MachineActor = { role: "foreman", id: "foreman", businessSystemId: system.id };
    const a = new MachineDevelopment({ root, blob, store });
    const b = new MachineDevelopment({ root: join(root, "another"), blob, store });
    const { machineId } = await a.execute("machine.dev.create", { name: "Fixture" }, foreman) as MachineDevelopmentRecord;
    const workspace = { root, container: false };
    await mkdir(join(root, "src"));
    for (let i = 0; i < 256; i++) {
      const name = i === 0 ? "main.ts" : i + ".txt";
      await writeFile(join(root, "src", name), new Uint8Array(16384).fill(i));
    }
    const commit = async (service: MachineDevelopment, workspaceDir: string, expectedHead: string | null, message: string, deletedPaths?: string[]) =>
      service.execute("machine.dev.commit", { machineId, workspaceDir, expectedHead, message, deletedPaths }, foreman, workspace) as
        Promise<{ status: string; commit: string; changedPaths: string[]; rootTreeDigest: string }>;
    const base = await commit(a, "src", null, "Initial");
    await a.execute("machine.dev.checkout", { machineId, paths: ["main.ts"], workspaceDir: "one" }, foreman, workspace);
    expect(existsSync(join(root, "one", "1.txt"))).toBe(false);
    const changed = new Uint8Array(16384);
    changed[0] = 111;
    await writeFile(join(root, "one", "main.ts"), changed);
    payloads.length = 0;
    const second = await commit(a, "one", base.commit, "One byte");
    expect(second.changedPaths).toEqual(["main.ts"]);
    expect(payloads.filter(size => size === 16384)).toEqual([16384]);
    expect((await resourceTreeIndex(blob, second.rootTreeDigest)).size).toBe(256);
    const third = await commit(a, "one", second.commit, "Delete one", ["2.txt"]);
    expect(third.changedPaths).toEqual(["2.txt"]);
    expect((await resourceTreeIndex(blob, third.rootTreeDigest)).size).toBe(255);
    await b.execute("machine.dev.checkout", { machineId, paths: ["1.txt"], workspaceDir: "two" }, foreman, workspace);
    expect(await readFile(join(root, "two", "1.txt"))).toEqual(Buffer.from(new Uint8Array(16384).fill(1)));
    const results = await Promise.all([commit(a,"one",third.commit,"Candidate A"),commit(b,"two",third.commit,"Candidate B")]);
    expect(results.map(r => r.status).sort()).toEqual(["committed","conflict"]);
    const state = (await a.get(machineId))!.state;
    for (const candidate of results) {
      expect(Object.values(state.versions!.refs)).toContain(candidate.commit);
      const history = await b.execute("machine.dev.history", { machineId, ref: candidate.commit }, foreman) as { commits: { commit: string }[] };
      expect(history.commits.map(item => item.commit)).toEqual([candidate.commit, third.commit, second.commit, base.commit]);
    }
    expect((await machineRevisionObjects(blob, state)).has(base.rootTreeDigest)).toBe(true);
    await expect(a.execute("machine.dev.checkout", { machineId, paths:["../secret"], workspaceDir:"forbidden" }, foreman, workspace))
      .rejects.toHaveProperty("code","MACHINE_GIT_WORKSPACE");
  } finally { store.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("Machine Git preserves competing commits, portable branches, history and immutable releases", { timeout: 45_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-dev-test-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(join(root, "cas"));
  const activated: string[] = [];
  const revoked: string[] = [];
  try {
    const system = store.createBusinessSystem({ name: "Orders" });
    const systemId = system.id;
    const subject = store.createBusinessUnit({ id: "operator-orders", businessSystemId: systemId, kind: "operator", name: "Developer", status: "ready", metadata: { operator_role: "developer" } });
    const another = store.createBusinessSystem({ name: "Outside" });
    const foreman: MachineActor = { role: "foreman", id: "foreman-orders", businessSystemId: systemId };
    const operator: MachineActor = { role: "operator", id: subject.id, businessSystemId: systemId };
    const developments = new MachineDevelopment({ root, blob, store, publish: async candidate => ({
      imageDigest: `sha256:${candidate.commit.padEnd(64, "0")}`,
      activate: () => { activated.push(candidate.commit); }, discard: async () => {},
    }), onChange: machineId => { revoked.push(machineId); } });
    const workspace = { root: join(root, "workspace"), container: false };
    const draft = join(workspace.root, "initial");
    await mkdir(draft, { recursive: true });
    await writeFile(join(draft, "main.ts"), 'export const label = "first";\n');
    await writeFile(join(draft, "machine.web.json"), JSON.stringify({ internalPort: 3000, entrypoint: "main.ts", ownership: { default: "foreman", rules: [{ path: "main.ts", owner: "operator", operators: [subject.id] }] } }));
    const record = await developments.execute("machine.dev.create", { systemId, name: "Order application" }, foreman) as MachineDevelopmentRecord;
    const args = { systemId, machineId: record.machineId };
    await expect(developments.execute("machine.dev.status", args, operator)).rejects.toHaveProperty("code", "MACHINE_DEVELOPMENT_FORBIDDEN");
    await expect(developments.execute("machine.dev.status", { ...args, systemId: another.id }, foreman)).rejects.toHaveProperty("code", "MACHINE_DEVELOPMENT_UNAVAILABLE");
    await developments.execute("machine.dev.invite", { ...args, operatorId: subject.id }, foreman);
    const first = await developments.execute("machine.dev.commit", {
      ...args, workspaceDir: "initial", expectedHead: null, message: "Initial source",
    }, foreman, workspace) as { commit: string };
    await developments.execute("machine.dev.checkout", { ...args, workspaceDir: "operator", ref: first.commit }, operator, workspace);
    await mkdir(join(workspace.root, "operator"), { recursive: true });
    await writeFile(join(workspace.root, "operator", "main.ts"), 'export const label = "second";\n');
    const second = await developments.execute("machine.dev.commit", {
      ...args, workspaceDir: "operator", expectedHead: first.commit, message: "Second version",
    }, operator, workspace) as { commit: string; status: string };
    expect(second).toMatchObject({ status: "committed", private: true });
    await writeFile(join(draft, "main.ts"), 'export const label = "third";\n');
    const competing = await developments.execute("machine.dev.commit", {
      ...args, workspaceDir: "initial", expectedHead: first.commit, message: "Competing version",
    }, foreman, workspace) as { commit: string; status: string; head: string };
    expect(competing.status).toBe("committed");
    await developments.execute("machine.dev.branch", { ...args, branch: "competing", from: competing.commit }, foreman);
    const history = await developments.execute("machine.dev.history", args, foreman) as { branches: Array<{ branch: string; commit: string }>; commits: Array<{ commit: string; parents: string[]; message: string }> };
    expect(history.branches).toContainEqual({ branch: "competing", commit: competing.commit });
    expect(history.branches).toContainEqual({ branch: "main", commit: competing.commit });
    expect(history.commits[0]).toMatchObject({ commit: competing.commit, parents: [first.commit], message: "Competing version" });
    const difference = await developments.execute("machine.dev.diff", { ...args, from: first.commit, to: second.commit }, operator) as { diff: string };
    expect(difference.diff).toContain('label = "second"');
    const scope: MachineScope = { path: "/orders", onManagementPort: true, access: "token", publishers: [subject.id],
      postgres: { mode: "managed", resourceId: "orders-db" } };
    const requested = await developments.execute("machine.dev.request", { ...args, scope, reason: "Orders application" }, operator) as MachineDevelopmentRecord;
    const decision = { ...args, requestId: requested.state.pending!.id, decision: "approve", reason: "Allowed business scope" };
    await expect(developments.execute("machine.dev.decide", decision, operator)).rejects.toHaveProperty("code", "MACHINE_DEVELOPMENT_FORBIDDEN");
    await expect(developments.execute("machine.dev.publish", { ...args, commit: first.commit }, operator)).rejects.toHaveProperty("code", "MACHINE_PUBLISH_APPROVAL");
    await developments.execute("machine.dev.decide", decision, foreman);
    await expect(developments.execute("machine.dev.publish", { ...args, scope: { ...scope, access: "machine" } }, operator))
      .rejects.toHaveProperty("code", "MACHINE_PUBLISH_APPROVAL");
    const released = await developments.execute("machine.dev.publish", { ...args, commit: first.commit }, foreman) as MachineDevelopmentRecord;
    await developments.execute("machine.dev.publish", { ...args, commit: second.commit }, foreman);
    expect(activated).toEqual([first.commit, second.commit]);
    const releaseId = released.state.active!.id;
    const rolledBack = await developments.execute("machine.dev.rollback", { ...args, releaseId }, foreman) as MachineDevelopmentRecord;
    expect(rolledBack.state.active?.commit).toBe(first.commit);
    await writeFile(join(workspace.root,"operator","main.ts"),"export const label = 'unshared-private';");
    const privateEdit=await developments.execute("machine.dev.commit",{...args,workspaceDir:"operator",
      expectedHead:second.commit,message:"Private only"},operator,workspace) as {commit:string};
    await writeFile(join(workspace.root,"operator","main.ts"),"export const label = 'unshared-conflict';");
    const conflict=await developments.execute("machine.dev.commit",{...args,workspaceDir:"operator",
      expectedHead:second.commit,message:"Conflict only"},operator,workspace) as {commit:string;status:string};
    expect(conflict.status).toBe("conflict");
    const complete=new MachineGit(root,record.machineId,blob,false);
    await complete.openVersions((await developments.get(record.machineId))!.state);
    const full=readGitBundle(await blob.get((await complete.bundle())!.slice(6)));
    expect(full.refs.get("refs/heads/competing")).toBe(competing.commit);
    for(const id of [privateEdit.commit,conflict.commit])expect(full.objects.has(id)).toBe(true);
    const archive = await developments.archive(record.machineId,["unshared-private","unshared-conflict"]);
    const portable=readGitBundle(await blob.get(archive!.gitBundleRef.slice(6)));
    expect([...portable.refs.keys()].sort()).toEqual(["refs/heads/main",publishedPrefix+first.commit,publishedPrefix+second.commit].sort());
    for(const id of [privateEdit.commit,conflict.commit])expect(portable.objects.has(id)).toBe(false);
    for(const id of [first.commit,second.commit,competing.commit])expect(portable.objects.has(id)).toBe(true);
    for(const obj of portable.objects.values())expect(obj.body.toString()).not.toContain("unshared-");
    const redacted=await rewriteLinkedGitBundle(blob,archive!.gitBundleRef.slice(6),bytes=>
      Buffer.from(Buffer.from(bytes).toString().replace("second","replacement")));
    const rewritten=readGitBundle(await blob.get(redacted!.digest));
    const replaced=redacted!.commits.get(second.commit)!;
    expect(replaced).not.toBe(second.commit);
    expect(rewritten.refs.get(publishedPrefix+replaced)).toBe(replaced);
    expect(archive?.restored).toMatchObject({ imageDigest: `sha256:${first.commit.padEnd(64, "0")}`, scope: { publishers: [] } });
    const restored = new MachineGit(join(root, "imported"), record.machineId, blob);
    await restored.ensure(archive?.gitBundleRef);
    expect(await restored.head("competing")).toBeNull();
    await restored.checkout("main", workspace, "restored");
    expect(await readFile(join(workspace.root, "restored", "main.ts"), "utf8")).toContain('"third"');
    await restored.checkout(second.commit,workspace,"restored-published");
    expect(await readFile(join(workspace.root,"restored-published","main.ts"),"utf8")).toContain('"second"');
    await expect(restored.resolve(privateEdit.commit)).rejects.toHaveProperty("code","MACHINE_GIT_REF");
    const nextShare=readGitBundle(await blob.get((await restored.bundle([],[]))!.slice(6)));
    expect([...nextShare.refs.entries()].sort()).toEqual([...portable.refs.entries()].sort());
    const revokedRecord = await developments.execute("machine.dev.decide", { ...decision, decision: "revoke" }, foreman) as MachineDevelopmentRecord;
    expect(revokedRecord.state.active).toBeUndefined();
    expect(revokedRecord.state.decisions.map(entry => entry.decision)).toEqual(["approve", "revoke"]);
    expect(revoked).toEqual([record.machineId]);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("published PostgreSQL schema changes require bidirectional compatibility", () => {
  const prior = parseMachineManifest({ internalPort: 3000,
    databaseSchema: { version: "v1", reads: ["v2"] } }).databaseSchema;
  const next = parseMachineManifest({ internalPort: 3000, databaseSchema: { version: "v2", reads: ["v1"] } }).databaseSchema;
  expect(() => assertDatabaseCompatibility(prior, next)).not.toThrow();
  expect(() => assertDatabaseCompatibility(next, prior)).not.toThrow();
  expect(() => assertDatabaseCompatibility(next, { version: "v3", reads: ["v2"] })).toThrow();
  expect(() => assertDatabaseCompatibility(next, undefined)).toThrow();
});

test("Machine manifest exposes tools and explicit ownership with Foreman default", () => {
  const manifest = parseMachineManifest({
    internalPort: 3000,
    runtime: "bun",
    entrypoint: "main.ts",
    tools: [{ name: "orders.create", entrypoint: "tools/create.ts", effects: ["write"], productKinds: ["order"] }],
    ownership: { default: "foreman", rules: [{ path: "operator/**", owner: "operator", operators: ["operator-a"] }] },
  });
  expect(manifest.tools?.[0]).toMatchObject({ name: "orders.create", entrypoint: "tools/create.ts" });
  expect(machinePathOwner(manifest, "operator/tool.ts", "operator-a")).toBe("operator");
  expect(machinePathOwner(manifest, "operator/tool.ts", "operator-b")).toBe("foreman");
  expect(machinePathOwner(manifest, "main.ts", "operator-a")).toBe("foreman");
});

test("selected Machine commits ignore other disk edits but approval covers every outstanding draft change",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-explicit-files-"));
  const store=new SqliteStore(":memory:",":memory:");
  const blob=new LocalBlobProvider(join(root,"cas"));
  const system=store.createBusinessSystem({name:"Change selection"});
  const unit=store.createBusinessUnit({id:"editor",kind:"operator",name:"Editor",status:"ready",businessSystemId:system.id,
    metadata:{operator_role:"developer"}});
  const foreman:MachineActor={role:"foreman",id:"foreman",businessSystemId:system.id};
  const operator:MachineActor={role:"operator",id:unit.id,businessSystemId:system.id};
  const development=new MachineDevelopment({root,store,blob});
  const workspace={root,container:false};
  try {
    const {machineId}=await development.execute("machine.dev.create",{name:"Source"},foreman) as MachineDevelopmentRecord;
    const directory=join(root,"src");
    await mkdir(directory);
    const file=(name:string,body:string)=>writeFile(join(directory,name),body);
    const manifest={entrypoint:"main.ts",internalPort:3000,ownership:{default:"foreman",rules:[{path:"app.ts",owner:"operator",operators:[operator.id]}]}};
    await file("machine.web.json",JSON.stringify(manifest));
    await file("main.ts","initial");
    await file("app.ts","first");
    await file("removed.ts","old");
    const args={machineId,workspaceDir:"src",message:"Work"};
    const base=await development.execute("machine.dev.commit",{...args,expectedHead:null},foreman,workspace) as {commit:string};
    await development.execute("machine.dev.invite",{machineId,operatorId:unit.id},foreman);
    const commit=(expectedHead:string,changedPaths:string[],deletedPaths?:string[])=>development.execute("machine.dev.commit",
      {...args,expectedHead,changedPaths,deletedPaths},operator,workspace) as Promise<{commit:string;private:boolean;changedPaths:string[];
        changeRequest?:{id:string;changedPaths:string[]}}>;
    for(const paths of [[],["missing"],["../x"],["main.ts","main.ts"]])
      await expect(commit(base.commit,paths)).rejects.toHaveProperty("code","MACHINE_GIT_WORKSPACE");
    await expect(commit(base.commit,["app.ts"],["app.ts"])).rejects.toHaveProperty("code","MACHINE_GIT_WORKSPACE");
    await expect(commit(base.commit,["app.ts"],["removed.ts"])).rejects.toHaveProperty("code","MACHINE_GIT_WORKSPACE");
    await file("main.ts","pending");
    await file("app.ts","other");
    await file("machine.web.json","invalid");
    await file("unselected.ts","must not be committed");
    const privateEdit=await commit(base.commit,["app.ts"]);
    expect(privateEdit).toMatchObject({private:true,changedPaths:["app.ts"]});
    const requested=await commit(privateEdit.commit,["main.ts"]);
    expect(requested.changeRequest!.changedPaths).toEqual(["main.ts","app.ts"]);
    await rm(join(directory,"removed.ts"));
    const final=await commit(requested.commit,[],["removed.ts"]);
    expect(final.changedPaths).toEqual(["removed.ts"]);
    expect([...final.changeRequest!.changedPaths].sort()).toEqual(["app.ts","main.ts","removed.ts"]);
    expect((await development.get(machineId))!.state.versions!.refs["refs/heads/main"]).toBe(base.commit);
    await development.execute("machine.dev.decide",{machineId,codeRequestId:final.changeRequest!.id,decision:"approve",reason:"OK"},foreman);
    await development.execute("machine.dev.checkout",{machineId,workspaceDir:"approved"},operator,workspace);
    const approved=join(root,"approved");
    expect(await readFile(join(approved,"machine.web.json"),"utf8")).toBe(JSON.stringify(manifest));
    expect(await readFile(join(approved,"app.ts"),"utf8")).toBe("other");
    expect(await readFile(join(approved,"main.ts"),"utf8")).toBe("pending");
    for(const name of ["removed.ts","unselected.ts"])expect(existsSync(join(approved,name))).toBe(false);
  } finally {store.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("Machine configuration tasks persist through the lifecycle API and bind the published release", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-lifecycle-api-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const system = store.createBusinessSystem({ name: "Lifecycle API" });
    const foreman: MachineActor = { role: "foreman", id: "foreman-lifecycle", businessSystemId: system.id };
    const service = new MachineDevelopment({
      root,
      store,
      blob,
      publish: async candidate => ({
        imageDigest: `sha256:${candidate.commit.padEnd(64, "0")}`,
        activate: () => {},
        discard: async () => {},
      }),
    });
    const created = await service.execute("machine.dev.create", { systemId: system.id, name: "Lifecycle Machine" }, foreman) as MachineDevelopmentRecord;
    const args = { systemId: system.id, machineId: created.machineId };
    const workspace = { root: join(root, "workspace"), container: false };
    await mkdir(workspace.root, { recursive: true });
    await writeFile(join(workspace.root, "main.ts"), "export const ready = true;\n");
    await writeFile(join(workspace.root, "machine.web.json"), JSON.stringify({ internalPort: 3000, entrypoint: "main.ts" }));
    const committed = await service.execute("machine.dev.commit", {
      ...args, workspaceDir: ".", expectedHead: null, message: "Lifecycle source",
    }, foreman, workspace) as { commit: string };
    const request = await service.execute("machine.dev.request", {
      ...args, scope: { path: "/lifecycle", onManagementPort: true, access: "machine", publishers: [] }, reason: "Lifecycle release",
    }, foreman) as MachineDevelopmentRecord;
    await service.execute("machine.dev.decide", {
      ...args, requestId: request.state.pending!.id, decision: "approve", reason: "Approved scope",
    }, foreman);
    const now = Date.now();
    const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
    await service.execute("machine.lifecycle.create", {
      ...args, taskId: "config-lifecycle-1", mode: "custom", now: at(0), claimBy: at(10), progressBy: at(20), totalDeadline: at(60),
    }, foreman);
    await expect(service.execute("machine.dev.publish", { ...args, commit: committed.commit }, foreman))
      .rejects.toHaveProperty("code", "MACHINE_CONFIGURATION_REQUIRED");
    await service.execute("machine.lifecycle.transition", { ...args, type: "start", at: at(10) }, foreman);
    await service.execute("machine.lifecycle.transition", { ...args, type: "begin_testing", at: at(20) }, foreman);
    await service.execute("machine.lifecycle.transition", { ...args, type: "approve", revision: committed.commit, at: at(20) }, foreman);
    await service.execute("machine.lifecycle.transition", { ...args, type: "publish", releaseId: "release-lifecycle-1", at: at(20) }, foreman);
    const published = await service.execute("machine.dev.publish", { ...args, commit: committed.commit }, foreman) as MachineDevelopmentRecord;
    expect(published.state.active?.id).toBe("release-lifecycle-1");
    expect(published.state.active?.configurationTaskRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    const inspected = await service.execute("machine.lifecycle.inspect", args, foreman) as { task: { status: string; ref: string; releaseId?: string }; history: unknown[] };
    expect(inspected.task).toMatchObject({ status: "published", releaseId: "release-lifecycle-1" });
    expect(inspected.task.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(inspected.history).toEqual([]);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("local authored Machines migrate into a fenced runtime lifecycle and stop on release", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-local-runtime-lifecycle-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const system = store.createBusinessSystem({ name: "Local runtime" });
    const foreman: MachineActor = { role: "foreman", id: "foreman-local", businessSystemId: system.id };
    const service = new MachineDevelopment({ root, store, blob });
    const created = await service.execute("machine.dev.create", { systemId: system.id, name: "Local Machine" }, foreman) as MachineDevelopmentRecord;
    const sourceRef = `cas://sha256:${"a".repeat(64)}`;
    const first = await service.acquireLocalRuntime(created.machineId, sourceRef, "release-local");
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({ kind: "local", status: "ready", generation: 0 });
    await first.stop();
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({ kind: "local", status: "stopped", generation: 0 });
    const second = await service.acquireLocalRuntime(created.machineId, sourceRef, "release-local");
    expect(second.generation).toBe(1);
    await second.stop();
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({ kind: "local", status: "stopped", generation: 1 });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("capability runtimes migrate legacy Machines, fence generations and keep kinds isolated", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-capability-runtime-lifecycle-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(join(root, "cas"));
  try {
    const system = store.createBusinessSystem({ name: "Capability runtime" });
    const foreman: MachineActor = { role: "foreman", id: "foreman-capability", businessSystemId: system.id };
    const service = new MachineDevelopment({ root, store, blob });
    const created = await service.execute("machine.dev.create", { systemId: system.id, name: "Capability Machine" }, foreman) as MachineDevelopmentRecord;

    const inside = await service.acquireCapabilityRuntime(created.machineId, "inside", "release-inside");
    expect(inside.configurationRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({
      kind: "inside", status: "starting", generation: 0,
    });
    await inside.ready();
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({
      kind: "inside", status: "ready", generation: 0, releaseId: "release-inside",
    });
    await inside.stop();
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({ kind: "inside", status: "stopped", generation: 0 });

    const stale = await service.acquireCapabilityRuntime(created.machineId, "inside", "release-inside");
    const next = await service.acquireCapabilityRuntime(created.machineId, "inside", "release-inside");
    expect(next.generation).toBe(stale.generation + 1);
    await expect(stale.ready()).rejects.toMatchObject({ code: "MACHINE_DEVELOPMENT_CONFLICT" });
    await next.ready();
    await next.stop();
    expect((await service.get(created.machineId))?.state.runtimeLifecycle).toMatchObject({ kind: "inside", status: "stopped", generation: next.generation });

    await expect(service.acquireCapabilityRuntime(created.machineId, "application_mcp")).rejects.toMatchObject({
      code: "MACHINE_RUNTIME_LIFECYCLE_REQUIRED",
    });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("Operator edits to Foreman-owned paths create a request that Foreman can merge", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-code-request-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(join(root, "cas"));
  const system = store.createBusinessSystem({ name: "Code ownership" });
  const operatorUnit = store.createBusinessUnit({ id: "operator-code", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: { operator_role: "developer" } });
  const operator: MachineActor = { role: "operator", id: operatorUnit.id, businessSystemId: system.id };
  const foreman: MachineActor = { role: "foreman", id: "foreman-code", businessSystemId: system.id };
  const service = new MachineDevelopment({ root, blob, store, publish: async () => ({ imageDigest: `sha256:${"a".repeat(64)}`, activate: () => {}, discard: async () => {} }) });
  const workspace = { root: join(root, "workspace"), container: false };
  await mkdir(workspace.root, { recursive: true });
  try {
    const created = await service.execute("machine.dev.create", { name: "Owned Machine" }, foreman) as MachineDevelopmentRecord;
    const args = { machineId: created.machineId, systemId: system.id };
    await writeFile(join(workspace.root, "main.ts"), "export default () => ({ output: 'one' });\n");
    const initial = await service.execute("machine.dev.commit", { ...args, workspaceDir: ".", expectedHead: null, message: "Initial" }, foreman, workspace) as { commit: string };
    await service.execute("machine.dev.invite", { ...args, operatorId: operator.id }, foreman);
    await service.execute("machine.dev.checkout", { ...args, ref: initial.commit, workspaceDir: "operator" }, operator, workspace);
    await writeFile(join(workspace.root, "operator", "main.ts"), "export default () => ({ output: 'two' });\n");
    const draft = await service.execute("machine.dev.commit", { ...args, workspaceDir: "operator", expectedHead: initial.commit, message: "Operator change" }, operator, workspace) as { commit: string; changeRequest?: { id: string; status: string } };
    expect(draft.changeRequest?.status).toBe("pending");
    const scopeRequest=await service.execute("machine.dev.request",{...args,scope:{path:"/app",onManagementPort:true,access:"machine",publishers:[]},reason:"Configure"},foreman) as MachineDevelopmentRecord;
    await service.execute("machine.dev.decide",{...args,requestId:scopeRequest.state.pending!.id,decision:"approve",reason:"Allow route"},foreman);
    await expect(service.execute("machine.dev.publish",{...args,commit:draft.commit},foreman)).rejects.toHaveProperty("code","MACHINE_CODE_APPROVAL");
    await writeFile(join(workspace.root, "operator", "other.ts"), "export {}");
    const next = await service.execute("machine.dev.commit", { ...args, workspaceDir: "operator", expectedHead: draft.commit, message: "More work" }, operator, workspace) as { commit: string; changeRequest: { id: string } };
    expect(next.changeRequest).toMatchObject({ baseCommit: initial.commit, changedPaths: ["other.ts", "main.ts"] });
    const stale = await service.execute("machine.dev.commit", { ...args, workspaceDir: "operator", expectedHead: initial.commit, message: "Stale" }, operator, workspace);
    expect(stale).toMatchObject({ status: "conflict", head: next.commit });
    const approved = await service.execute("machine.dev.decide", { ...args, codeRequestId: next.changeRequest.id, decision: "approve", reason: "Reviewed" }, foreman) as MachineDevelopmentRecord;
    expect(approved.state.codeChangeRequests?.[1]).toMatchObject({ status: "approved", decidedBy: foreman.id });
    await expect(service.execute("machine.dev.decide", { ...args, codeRequestId: draft.changeRequest!.id, decision: "approve", reason: "Outdated" }, foreman))
      .rejects.toHaveProperty("code","MACHINE_DEVELOPMENT_CONFLICT");
    const git = new MachineGit(root, created.machineId, blob);
    expect(await git.head("main")).toBe(next.commit);
    const builtin=new MachineGit(root,created.machineId,blob,false);
    await expect(builtin.fastForward("main",initial.commit,next.commit)).rejects.toHaveProperty("code","MACHINE_GIT_CONFLICT");
    const rejected=await service.execute("machine.dev.commit",{...args,branch:"fresh",expectedHead:initial.commit,workspaceDir:"operator",message:"Older base"},operator,workspace) as {commit:string};
    expect(rejected).toMatchObject({status:"conflict",head:next.commit});
    await expect(service.execute("machine.dev.publish",{...args,commit:rejected.commit},foreman)).rejects.toHaveProperty("code","MACHINE_CODE_APPROVAL");
    expect(await builtin.head("main")).toBe(next.commit);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("Machine publication rechecks authority after preparation and never initializes a missing legacy repository",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-machine-freeze-"));
  const dbPath=join(root,"factory.db");
  const store=new SqliteStore(dbPath,dbPath);
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+dbPath}));
  const ledger=new CommandLedger(db);
  try {
    const system=store.createBusinessSystem({name:"Frozen"});
    const actor:MachineActor={id:"foreman",role:"foreman",businessSystemId:system.id};
    const blob=new LocalBlobProvider(join(root,"cas"));
    let activated=false,discarded=false;
    const service=new MachineDevelopment({store,root,blob,authority:async()=>ledger,publish:async()=>{
      await ledger.freeze((await ledger.status()).epoch);
      return {imageDigest:"sha256:"+"a".repeat(64),activate(){activated=true;},async discard(){discarded=true;}};
    }});
    const {machineId}=await service.execute("machine.dev.create",{name:"Machine"},actor) as MachineDevelopmentRecord;
    await mkdir(join(root,"src"));
    await writeFile(join(root,"src","main.ts"),"export default 1");
    await service.execute("machine.dev.commit",{machineId,workspaceDir:"src",expectedHead:null,message:"Start"},actor,{root,container:false});
    const requested=await service.execute("machine.dev.request",{machineId,scope:{path:"/frozen",onManagementPort:true,access:"machine",publishers:[]},reason:"Start"},actor) as MachineDevelopmentRecord;
    await service.execute("machine.dev.decide",{machineId,requestId:requested.state.pending!.id,decision:"approve",reason:"Review"},actor);
    await expect(service.execute("machine.dev.publish",{machineId},actor)).rejects.toHaveProperty("code","MANAGEMENT_FENCED");
    expect(activated).toBe(false);
    expect(discarded).toBe(true);
    expect((await service.get(machineId))!.state.active).toBeUndefined();
    await expect(new MachineGit(root,"lost",blob,false).openVersions({editors:[],decisions:[],releases:[]})).rejects.toHaveProperty("code","MACHINE_GIT_TREE");
  }finally{await db.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:4});}
});

test("business archive remaps Machine Git and release pins and reinstates no approval", { timeout: 45_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-dev-portable-"));
  const source = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const target = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const secret: SecretProvider = { kind: "local", get: async () => undefined, put: async () => {}, has: async () => false,
    delete: async () => false, status: () => ({ kind: "local", mode: "local", available: true }) };
  const publish = async () => ({ imageDigest: `sha256:${"a".repeat(64)}`, activate: () => {}, discard: async () => {} });
  try {
    const first = await source.createBusinessSystem({ name: "Sources" });
    const foreman: MachineActor = { role: "foreman", id: "foreman", businessSystemId: first.id };
    const developments = new MachineDevelopment({ root, blob, store: source, publish });
    const created = await developments.execute("machine.dev.create", { name: "Blog" }, foreman) as MachineDevelopmentRecord;
    const args = { machineId: created.machineId };
    const workspace = { root: join(root, "workspace"), container: false };
    await mkdir(workspace.root);
    await writeFile(join(workspace.root, "main.ts"), "export const website = 'blog';\n");
    await developments.execute("machine.dev.commit", { ...args, workspaceDir: ".", expectedHead: null, message: "Initial version" }, foreman, workspace);
    const request = await developments.execute("machine.dev.request", { ...args, reason: "Publish blog",
      scope: { path: "/blog", onManagementPort: true, access: "machine", publishers: [] } }, foreman) as MachineDevelopmentRecord;
    await developments.execute("machine.dev.decide", { ...args, reason: "Approve blog", decision: "approve", requestId: request.state.pending!.id }, foreman);
    const published = await developments.execute("machine.dev.publish", args, foreman) as MachineDevelopmentRecord;
    const branch="never-share";
    const sharedHead=published.state.active!.commit;
    await developments.execute("machine.dev.branch",{...args,branch,from:sharedHead},foreman);
    await writeFile(join(workspace.root,"main.ts"),"export const website = 'draft-only';\n");
    const draft=await developments.execute("machine.dev.commit",{...args,branch,expectedHead:sharedHead,workspaceDir:".",message:"Private"},
      foreman,workspace) as {commit:string;rootTreeDigest:string};
    const document = await exportAsyncBusinessSystem(source, first.id, async () => undefined, undefined, undefined, true);
    const portable = await prepareArchiveDocument(document!, { root, blob, store: source, secret }, { includeSensitive: ["*"] });
    const serialized=JSON.stringify(portable);
    for(const value of [branch,draft.commit,draft.rootTreeDigest,"draftBases","privateRevisions"])expect(serialized).not.toContain(value);
    const entry=(portable.continuity as {machineDevelopment:{gitBundleRef:string}[]}).machineDevelopment[0];
    const portableBundle=readGitBundle(await blob.get(entry.gitBundleRef.slice(6)));
    expect(portableBundle.objects.has(draft.commit)).toBe(false);
    const imported = await importAsyncBusinessSystem(target, portable);
    const destination = new MachineDevelopment({ root, blob, store: target, publish });
    const [record] = await destination.list(imported.id);
    expect(record.machineId).not.toBe(created.machineId);
    expect(record.state.active).toBeUndefined();
    expect(record.state.approval).toBeUndefined();
    expect(record.state.restored).toMatchObject({ machineId: record.machineId, businessSystemId: imported.id,
      imageDigest: published.state.active!.imageDigest, commit: published.state.active!.commit });
    const targetForeman = { ...foreman, businessSystemId: imported.id };
    await destination.execute("machine.dev.checkout", { machineId: record.machineId, workspaceDir: "imported" }, targetForeman, workspace);
    expect(await readFile(join(workspace.root, "imported", "main.ts"), "utf8")).toContain("'blog'");
  } finally {
    await source.close();
    await target.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("Foreman and Developer mailboxes share the approval while fencing the workspace and attempt", { timeout: 45_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-dev-mailbox-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const system = store.createBusinessSystem({ name: "Orders" });
  const other = store.createBusinessSystem({ name: "Outside" });
  const unit = store.createBusinessUnit({ id: "orders-dev", businessSystemId: system.id, kind: "operator", name: "Orders developer",
    status: "ready", metadata: { operator_role: "developer" } });
  const devRoot = join(root, "developer");
  const foremanRoot = join(root, "foreman");
  let running = true;
  const requests: string[] = [];
  const service = new MachineDevelopment({ store, root, blob: new LocalBlobProvider(join(root, "cas")),
    notifyForeman: (_record, request, actor) => { requests.push(`${request.id}:${actor.id}`); },
    publish: async () => ({ imageDigest: `sha256:${"c".repeat(64)}`, activate: () => {}, discard: async () => {} }),
  });
  const foreman = openForemanMailbox({ inboxId: "machine-turn", systems: new Set([system.id]), projectSystem: () => undefined,
    machineDevelopment: { service, subjectId: "orders-foreman", active: () => true, workspace: { root: foremanRoot, container: false } },
  }, async () => { throw new Error("Machine mailbox operations do not use the management API"); });
  const attempt = { id: "attempt", runId: "run" } as UnitRun;
  const operator = openOperatorMailbox(undefined, operatorMachines(undefined, store, unit, attempt, "claim", () => running, () => {},
    { service, workspace: { root: devRoot, container: false } }));
  const ask = (ctl: string, op: string, args: Record<string, unknown>) => mailboxRequest(op, { systemId: system.id, ...args }, { ctl, timeoutMs: 10_000 });
  try {
    await mkdir(devRoot);
    await mkdir(foremanRoot);
    await writeFile(join(foremanRoot, "main.ts"), "export const website = 'Foreman';\n");
    const creation = await ask(foreman.root, "machine.dev.create", { name: "Orders page" });
    expect(creation.ok).toBe(true);
    const machineId = (creation.result as MachineDevelopmentRecord).machineId;
    expect(await ask(foreman.root, "machine.dev.commit", { machineId, workspaceDir: ".", expectedHead: null, message: "Initial" })).toMatchObject({ ok: true });
    expect(await ask(foreman.root, "machine.dev.invite", { machineId, operatorId: unit.id })).toMatchObject({ ok: true });
    expect(await ask(operator.root, "machine.dev.checkout", { machineId, workspaceDir: "../invalid" })).toMatchObject({ error: { code: "MACHINE_GIT_WORKSPACE" } });
    expect(await ask(operator.root, "machine.dev.checkout", { machineId, workspaceDir: "orders" })).toMatchObject({ ok: true });
    expect(await readFile(join(devRoot, "orders", "main.ts"), "utf8")).toContain("'Foreman'");
    const askApproval = await ask(operator.root, "machine.dev.request", { machineId, reason: "Open orders",
      scope: { path: "/orders", onManagementPort: true, access: "machine", publishers: [unit.id] } });
    expect(askApproval.ok).toBe(true);
    const requestId = (askApproval.result as MachineDevelopmentRecord).state.pending!.id;
    const decision = { machineId, requestId, decision: "approve", reason: "Accept orders" };
    expect(requests).toEqual([`${requestId}:${unit.id}`]);
    expect(await ask(operator.root, "machine.dev.decide", decision)).toMatchObject({ error: { code: "MACHINE_DEVELOPMENT_FORBIDDEN" } });
    expect(await ask(foreman.root, "machine.dev.decide", { ...decision, systemId: other.id })).toMatchObject({ error: { code: "MACHINE_DEVELOPMENT_FORBIDDEN" } });
    expect(await ask(foreman.root, "machine.dev.decide", decision)).toMatchObject({ ok: true });
    expect(await ask(operator.root,"machine.policy.draft",{machineId,lifecycle:{mode:"default"}}))
      .toMatchObject({error:{code:"MACHINE_DEVELOPMENT_FORBIDDEN"}});
    expect(await ask(foreman.root,"machine.policy.validate",{machineId}))
      .toMatchObject({ok:true,result:{lifecycle:{mode:"default"},mandatory:"/"}});
    expect(await ask(operator.root, "machine.dev.publish", { machineId })).toMatchObject({ error: { code: "MACHINE_PUBLISH_APPROVAL" } });
    expect(await ask(foreman.root, "machine.dev.publish", { machineId })).toMatchObject({ ok: true });
    expect(await ask(foreman.root,"machine.policy.explain",{machineId,frame:{stage:"probe",outcome:"ok"}}))
      .toMatchObject({ok:true,result:{decision:{action:"admit",owner:"supervisor"}}});
    running = false;
    expect(await ask(operator.root, "machine.dev.publish", { machineId })).toMatchObject({ error: { code: "AUTHORED_MACHINE_CALL_ENDED" } });
  } finally {
    await foreman.stop();
    await operator.stop();
    foreman.remove();
    operator.remove();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
