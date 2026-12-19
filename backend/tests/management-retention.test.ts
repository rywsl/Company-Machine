import {test,expect} from "bun:test";
import {existsSync} from "node:fs";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {ManagedDatabase} from "../src/sqlite";
import {LocalBlobProvider} from "../src/providers";
import {canonicalBytes,digestBytes,digestFile} from "../src/legacy/foundation";
import {collectManagementRoots,managementRetention} from "../src/management-retention";
import {writeResourceTree} from "../src/resource-tree";

const hash=(value:unknown)=>digestBytes(canonicalBytes(value));
const asCas=(key:string)=>"cas://"+key;
const encode=(value:string)=>new TextEncoder().encode(value);

test("offline CAS audit pins revisions, archives, grants and checkpoint evidence while retaining every unclassified byte",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-retention-"));
  const database=join(root,"factory.db");
  const db=new ManagedDatabase(database,{create:true});
  const blob=new LocalBlobProvider(join(root,"cas"));
  const put=(data:string)=>blob.put(encode(data));
  try {
    db.exec("CREATE TABLE management_revisions(revision_id TEXT,resource_id TEXT,tree_digest TEXT);" +
      "CREATE TABLE management_refs(resource_id TEXT,head_id TEXT);" +
      "CREATE TABLE management_workspaces(resource_id TEXT,base_id TEXT,draft_id TEXT);" +
      "CREATE TABLE management_git_repositories(bundle_ref TEXT);" +
      "CREATE TABLE management_git_mappings(tree_digest TEXT);" +
      "CREATE TABLE machine_development(state TEXT);" +
      "CREATE TABLE management_intents(operation TEXT,evidence TEXT);" +
      "CREATE TABLE management_releases(release_id TEXT,manifest TEXT);" +
      "CREATE TABLE artifact_file_grants(digest TEXT,size INTEGER);" +
      "CREATE TABLE business_upstream_artifact_files(digest TEXT,size INTEGER);" +
      "CREATE TABLE business_resource_grants(resource_id TEXT);" +
      "CREATE TABLE execution_tasks(body TEXT);" +
      "CREATE TABLE execution_allocations(body TEXT);");
    const revision=async(id:string)=>{
      const digest=await writeResourceTree(blob,new Map([["src/main.ts",encode(id)],["src/shared.ts",encode("shared")]]));
      db.query("INSERT INTO management_revisions VALUES(?,?,?)").run(id,"project:orders",digest);
      return digest;
    };
    const base=await revision("historic");
    await revision("current");
    const draft=await revision("draft");
    db.query("INSERT INTO management_refs VALUES(?,?)").run("project:orders","current");
    db.query("INSERT INTO management_workspaces VALUES(?,?,?)").run("project:orders","historic","draft");
    db.query("INSERT INTO management_git_mappings VALUES(?)").run(base);
    const bundle=await put("current bundle");
    const previous=await put("previous bundle");
    db.query("INSERT INTO management_git_repositories VALUES(?)").run(asCas(bundle));
    db.query("INSERT INTO management_intents VALUES(?,?)").run("git.receive",JSON.stringify({checks:{bundleRef:asCas(previous)}}));
    db.query("INSERT INTO machine_development VALUES(?)").run(JSON.stringify({privateRevisions:[{tree:true,sourceRef:asCas(draft)}],releases:[]}));
    const archive=await put("original machine archive");
    const manifest={format:"mao.run-release/1",machines:[{sourceRef:asCas(archive)}],units:[]};
    db.query("INSERT INTO management_releases VALUES(?,?)").run(hash(manifest),JSON.stringify(manifest));
    const grant=await put("grant");
    db.query("INSERT INTO artifact_file_grants VALUES(?,?)").run(grant,5);
    db.query("INSERT INTO business_upstream_artifact_files VALUES(?,?)").run(grant,5);
    db.query("INSERT INTO business_resource_grants VALUES(?)").run(asCas(grant));
    const spec={taskId:"task",releaseId:"release",inputs:[await put("input")]};
    const stateDigest=await put("checkpoint-state");
    const cp={...spec,completed:1,stateDigest,format:"mao.machine/1",runtimeFingerprint:"runtime",bindingDigest:"binding",
      digest:hash([spec,1,stateDigest,"runtime","binding"])};
    const result=await put("result"),candidate=await put("candidate"),evidence=await put("evidence");
    const stop=await put("stopped"),chunk=await put("confirmed chunk"),pending=hash("unconfirmed");
    const partial=await blob.put(canonicalBytes({digest:hash("future"),size:100,chunks:[pending,chunk]}));
    const sealed=await blob.put(canonicalBytes({digest:result,size:6,chunks:[pending]}));
    db.query("INSERT INTO execution_tasks VALUES(?)").run(JSON.stringify({spec,checkpoint:cp,result,reconciliation:{evidenceRef:asCas(evidence)},
      upload:{manifest:sealed,confirmed:[0],sealed:result}}));
    db.query("INSERT INTO execution_allocations VALUES(?)").run(JSON.stringify({spec,provisionalReceipt:{digest:candidate},
      stopEvidence:asCas(stop),upload:{manifest:partial,confirmed:[1]},
      checkpoint:{...spec,completed:1,format:"mao.verify/1",digest:hash(["task","release",spec.inputs,1,"mao.verify/1"])}}));
    const unknown=await put("unknown");
    const staged=blob.blobPath(unknown)+".part";
    await writeFile(staged,"part");
    const reads:string[]=[];
    const pins=await collectManagementRoots(db,{get:async id=>{reads.push(id);return blob.get(id);}});
    for(const key of [base,draft,bundle,archive,spec.inputs[0],result,stateDigest,candidate,evidence])expect(pins.required.has(key)).toBe(true);
    for(const key of [stop,partial,sealed,chunk])expect(pins.required.has(key)).toBe(true);
    expect(pins.required.has(pending)).toBe(false);
    expect(pins.required.has(cp.digest)).toBe(false);
    expect(reads).not.toContain(result);
    expect(reads).not.toContain(stateDigest);
    expect(reads).not.toContain(bundle);
    db.close();
    const original=await digestFile(database);
    const audit=await managementRetention(root);
    expect(audit.ok).toBe(true);
    expect(audit.unclassified).toEqual({objects:1,bytes:7});
    expect(audit.staging).toEqual({objects:1,bytes:4});
    expect(audit.history).toEqual({objects:1,bytes:15});
    expect(audit.categories.artifact).toEqual({objects:1,bytes:5});
    expect(audit.categories.grant).toEqual({objects:1,bytes:5});
    expect(audit.retained.bytes).toBe(audit.required.bytes+audit.history.bytes+audit.unclassified.bytes);
    expect(await digestFile(database)).toBe(original);
    expect(JSON.stringify(audit)).not.toContain("orders");
    expect(JSON.stringify(audit)).not.toContain(unknown);
    expect(await readFile(staged,"utf8")).toBe("part");
    expect(await readFile(blob.blobPath(unknown),"utf8")).toBe("unknown");
    await rm(blob.blobPath(stateDigest));
    await writeFile(blob.blobPath(result),"tampered");
    const broken=await managementRetention(root);
    expect(broken).toMatchObject({ok:false,missing:1,corrupt:1,policy:"retain-all"});
    expect(await readFile(blob.blobPath(unknown),"utf8")).toBe("unknown");
  } finally {db.close();await rm(root,{recursive:true,force:true,maxRetries:4});}
});

test("CAS audit rejects corrupt tree metadata and dangling heads without deleting objects or creating missing storage",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-retention-invalid-"));
  const db=new ManagedDatabase(join(root,"factory.db"),{create:true});
  try {
    db.exec("CREATE TABLE management_revisions(revision_id TEXT,resource_id TEXT,tree_digest TEXT);" +
      "CREATE TABLE management_conflicts(resource_id TEXT,candidates TEXT);" +
      "CREATE TABLE management_refs(resource_id TEXT,head_id TEXT);");
    db.query("INSERT INTO management_refs VALUES(?,?)").run("project:fixture","missing");
    db.query("INSERT INTO management_conflicts VALUES(?,?)").run("project:fixture",JSON.stringify(["missing"]));
    db.query("INSERT INTO management_conflicts VALUES(?,?)").run("execution:device",JSON.stringify(["task"]));
    const empty=await managementRetention(root);
    expect(empty.issues.dangling_head).toBe(1);
    expect(empty.issues.dangling_conflict).toBe(1);
    expect(empty.retained.objects).toBe(0);
    expect(existsSync(join(root,"cas"))).toBe(false);
    const blob=new LocalBlobProvider(join(root,"cas"));
    const tree=await writeResourceTree(blob,new Map([["main.ts",encode("fixture")]]));
    db.query("INSERT INTO management_revisions VALUES(?,?,?)").run("missing","project:fixture",tree);
    await writeFile(blob.blobPath(tree),"broken");
    await expect(collectManagementRoots(db,blob)).rejects.toHaveProperty("code","RETENTION_INVALID");
    expect(await managementRetention(root)).toMatchObject({ok:false,corrupt:1,issues:{invalid_tree:1},policy:"retain-all"});
    expect(await readFile(blob.blobPath(tree),"utf8")).toBe("broken");
  } finally {db.close();await rm(root,{recursive:true,force:true,maxRetries:4});}
});
