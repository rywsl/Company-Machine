import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, readFileSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { managementInventory } from "./management-inventory";

test("maintenance inventory counts a legacy factory without publishing rows or writing to its database", async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-inventory-"));
  try {
    const file = join(root,"factory.db");
    const db = new Database(file,{create:true});
    db.exec("CREATE TABLE unit_runs(status TEXT); INSERT INTO unit_runs VALUES ('running'); CREATE TABLE projects(name TEXT); INSERT INTO projects VALUES ('private-data')");
    db.close();
    const before = readFileSync(file);
    const inventory = await managementInventory(root);
    expect(inventory).toMatchObject({counts:{projects:1,unit_runs:1},running:true,snapshotVerified:false});
    expect(JSON.stringify(inventory)).not.toContain("private-data");
    expect(readFileSync(file).equals(before)).toBe(true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

import { mkdirSync,writeFileSync } from "node:fs";
import { SqliteStore } from "../backend/src/db";
import { MachineGit } from "../backend/src/machine-git";
import { LocalBlobProvider } from "../backend/src/providers";
import { acceptAuthority,freezeAuthority,stageCutover } from "./management-cutover";
import { managementDatabase } from "../backend/src/management-plane";
import { CommandLedger } from "../backend/src/management-command";
import { restoreBackup } from "../backend/src/backup";

test("maintenance rejects a running Machine and unresolved effects even when no unit is marked running",async()=>{
  const tmp=mkdtempSync(join(tmpdir(),"mao-drain-"));
  const root=join(tmp,"source"),path=join(root,"factory.db");
  try {
    mkdirSync(root);
    const db=new Database(path,{create:true});
    try {
      db.exec(`
        CREATE TABLE business_systems(id TEXT);
        CREATE TABLE unit_runs(status TEXT);
        CREATE TABLE machine_attempts(status TEXT);
        INSERT INTO machine_attempts VALUES('running');
        CREATE TABLE management_effects(state TEXT);
        INSERT INTO management_effects VALUES('uncertain'),('reconciling'),('confirmed');
        CREATE TABLE management_authority(id INTEGER,phase TEXT);
        INSERT INTO management_authority VALUES(1,'active');
        CREATE TABLE execution_tasks(state TEXT);
        INSERT INTO execution_tasks VALUES('result_unknown'),('completed');
        CREATE TABLE secret_requests(name TEXT);
        INSERT INTO secret_requests VALUES('not-exported');
        CREATE TABLE approvals(id TEXT);
        INSERT INTO approvals VALUES('private-data');`);
    } finally {db.close();}
    const before=readFileSync(path);
    const report=await managementInventory(root);
    expect(report).toMatchObject({running:false,inventory:{secret_requests:1,approvals:1,execution_tasks:2},
      maintenance:{drained:false,freezeRequired:true,blockers:{runningMachines:1,pendingEffects:2,outstandingTasks:1,runningUnits:0}}});
    expect(JSON.stringify(report)).not.toMatch(/not-exported|private-data/);
    await expect(stageCutover(root,join(tmp,"backup"),join(tmp,"candidate"))).rejects.toMatchObject({code:"MANAGEMENT_DRAIN_REQUIRED"});
    expect(readFileSync(path).equals(before)).toBe(true);
  }finally {rmSync(tmp,{recursive:true,force:true});}
});

test("planned staging cancels only current unsent pushes while a historical restore keeps all results uncertain",{timeout:30000},async()=>{
  const tmp=mkdtempSync(join(tmpdir(),"mao staged proof "));
  const source=join(tmp,"live"),target=join(tmp,"copy"),backup=join(tmp,"checkpoint"),historical=join(tmp,"history");
  const file=join(source,"factory.db");
  try {
    const old=new SqliteStore(file,file);
    const db=managementDatabase(old);
    let original;
    try {
      const ledger=new CommandLedger(db);
      const record=async(requestId:string,kind="git.push")=>
        (await ledger.run({operation:"test",actor:"administrator",scope:"staging",requestId,input:{}},
          async ctx=>({result:await ctx.effect({kind,target:requestId,payload:{}})}))).result;
      await record("unsent");
      await record("unknown","delivery");
      await db.query("UPDATE management_effects SET authority_epoch='previous' WHERE effect_id=?").run(await record("historical"));
      await db.query("UPDATE management_effects SET fence=1 WHERE effect_id=?").run(await record("claimed"));
      original=await freezeAuthority(ledger);
    } finally {await db.close();old.close();}
    const report=await stageCutover(source,backup,target);
    await restoreBackup(backup,historical);
    const states=(root:string)=>{
      const DB=new Database(join(root,"factory.db"),{readonly:true});
      try {
        return Object.fromEntries(DB.query("SELECT target_id,state FROM management_effects").all().map(row=>[row.target_id,row.state]));
      } finally {DB.close();}
    };
    expect(states(source)).toEqual({unsent:"authorized",unknown:"authorized",historical:"authorized",claimed:"authorized"});
    expect(states(target)).toEqual({unsent:"cancelled",unknown:"uncertain",historical:"uncertain",claimed:"uncertain"});
    expect(states(historical)).toEqual({unsent:"uncertain",unknown:"uncertain",historical:"uncertain",claimed:"uncertain"});
    const receipt=join(tmp,"source.json");
    const activate=async(root:string,proof:unknown,dbRoot=target)=>{
      writeFileSync(receipt,"\uFEFF"+JSON.stringify(proof),"utf16le");
      const child=Bun.spawn([process.execPath,"--no-install","--no-env-file",join(import.meta.dir,"management-cutover.ts"),
        "activate",root,receipt,"--old-writer-isolated","--continuity-verified"],{
        cwd:tmp,env:{PATH:process.env.PATH,SYSTEMROOT:process.env.SYSTEMROOT,HOME:tmp,USERPROFILE:tmp,
          FACTORY_ROOT:root,MAO_STORAGE_MODE:"local",BUSINESS_DB_PATH:join(dbRoot,"factory.db")},
        stderr:"pipe",stdout:"pipe",timeout:15_000});
      const [code,stdout,stderr]=await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
      return {code,stdout,stderr};
    };
    // A first-generation report has no local proof and cannot pass as an
    // ordinary maintenance receipt. A mismatched factory root must also fail.
    const legacy=await activate(source,{...report,receipt:original},source);
    expect(legacy.code).not.toBe(0);
    expect(legacy.stderr).toContain("MANAGEMENT_RECOVERY_REQUIRED");
    expect((await activate(join(tmp,"different"),report)).code).not.toBe(0);
    const alias=join(tmp,"alternate location");
    symlinkSync(target,alias,process.platform==="win32"?"junction":"dir");
    const success=await activate(alias,report);
    expect(success.stderr).toBe("");
    expect(success.code).toBe(0);
    expect(JSON.parse(success.stdout).phase).toBe("active");
  } finally {rmSync(tmp,{recursive:true,force:true,maxRetries:5});}
});

test("maintenance rehearses legacy Machine conversion in a frozen copy and rejects altered continuity proofs",{timeout:30000},async()=>{
  const tmp=mkdtempSync(join(tmpdir(),"mao-rehearsal-"));
  const root=join(tmp,"live"),target=join(tmp,"copy"),path=join(root,"factory.db");
  try {
    const old=new SqliteStore(path,path);
    const business=old.createBusinessSystem({name:"business"});
    const unit=old.createBusinessUnit({id:"fixture",name:"machine",businessSystemId:business.id,kind:"machine",status:"ready",metadata:{}});
    const empty=old.createBusinessUnit({id:"empty",name:"empty",businessSystemId:business.id,kind:"machine",status:"ready",metadata:{}});
    const blob=new LocalBlobProvider(join(root,"cas"));
    const git=new MachineGit(root,unit.id,blob,false);
    await git.ensure();
    mkdirSync(join(root,"src"));
    writeFileSync(join(root,"src","index.ts"),"export const x=3;");
    const first=await git.commit({root,container:false},"src","main",null,"initial","operator");
    await new MachineGit(root,empty.id,blob,false).ensure();
    old.db.query("UPDATE business_units SET status='archived' WHERE id=?").run(unit.id);
    const run=old.createBusinessRun(business.id,"manual",{},[],true)!;
    const message=old.addTalkMessage({role:"user",body:"Preserve this queued task"});
    const pending=old.queueForemanMessage(message.id,message.body);
    old.db.query("INSERT INTO machine_development(machine_id,business_system_id,revision,state) VALUES(?,?,1,?)")
      .run(empty.id,business.id,JSON.stringify({editors:[],decisions:[],releases:[]}));
    old.db.exec("CREATE TABLE management_git_destinations(effect_id TEXT PRIMARY KEY,destination_id TEXT,account_hash TEXT); INSERT INTO management_git_destinations VALUES('id','protected','account')");
    old.db.query("INSERT INTO machine_development(machine_id,business_system_id,revision,state) VALUES(?,?,1,?)")
      .run(unit.id,business.id,JSON.stringify({editors:[],decisions:[],releases:[]}));
    old.close();
    const snapshot=readFileSync(path);
    const report=await stageCutover(root,join(tmp,"backup"),target);
    expect(readFileSync(path).equals(snapshot)).toBe(true);
    expect(report.converted).toBe(2);
    expect(report.pending).toHaveLength(0);
    const copy=new SqliteStore(report.dbPath,report.dbPath);
    const db=managementDatabase(copy);
    try {
      const versions=JSON.parse(copy.db.query("SELECT state FROM machine_development WHERE machine_id=?").get(unit.id)!.state).versions;
      expect(versions.refs["refs/heads/main"]).toBe(first.commit);
      expect(copy.db.query("SELECT status FROM business_units WHERE id=?").get(unit.id)?.status).toBe("archived");
      expect(JSON.parse(copy.db.query("SELECT state FROM machine_development WHERE machine_id=?").get(empty.id)!.state).versions.refs).toEqual({});
      expect(copy.getForemanMessage(pending.id)?.status).toBe("queued");
      expect(copy.listRecoverableBusinessRunIds()).toContain(run.id);
      const ledger=new CommandLedger(db);
      const verified={oldWriterIsolated:true,continuityVerified:true};
      expect((await ledger.status()).writer).toBe(false);
      await expect(acceptAuthority(ledger,report.receipt,{...verified,oldWriterIsolated:false})).rejects.toThrow();
      await expect(acceptAuthority(ledger,{...report.receipt,digest:"invalid"},verified)).rejects.toThrow();
      copy.db.exec("UPDATE management_git_destinations SET destination_id='changed'");
      await expect(acceptAuthority(ledger,report.receipt,verified)).rejects.toThrow();
      copy.db.exec("UPDATE management_git_destinations SET destination_id='protected'");
      const staged=new LocalBlobProvider(join(target,"cas"));
      const repository=new MachineGit(target,unit.id,staged,false);
      const emptyRepository=new MachineGit(target,empty.id,staged,false);
      const refuse=async()=>{
        await expect(acceptAuthority(ledger,report.receipt,verified)).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
        expect((await ledger.status()).phase).toBe("frozen");
      };
      const object=join(repository.path,"objects",first.commit.slice(0,2),first.commit.slice(2));
      const corrupt=async(file:string)=>{
        const saved=readFileSync(file);
        expect(saved.byteLength).toBeGreaterThan(0);
        const changed=Buffer.from(saved);
        changed[0]^=1;
        writeFileSync(file,changed);
        await refuse();
        unlinkSync(file);
        await refuse();
        writeFileSync(file,saved);
      };
      await corrupt(object);
      await corrupt(join(repository.path,"refs","heads","main"));
      await corrupt(join(emptyRepository.path,"HEAD"));
      await corrupt(staged.blobPath(versions.objectRoot));
      renameSync(repository.path,join(tmp,"disabled"));
      await refuse();
      await expect(stageCutover(target,join(tmp,"new-checkpoint"),join(tmp,"changed"))).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
      renameSync(join(tmp,"disabled"),repository.path);
      const epoch=await acceptAuthority(ledger,report.receipt,verified);
      expect(epoch.startsWith("stage-")).toBe(false);
      expect(copy.db.query("SELECT * FROM management_fences WHERE lock_id LIKE 'stage:%'").all()).toEqual([]);
      expect((await new CommandLedger(db).status()).epoch).toBe(epoch);
      expect((await ledger.status()).writer).toBe(false);
      await expect(acceptAuthority(ledger,report.receipt,verified)).rejects.toThrow();
      await staged.put(Buffer.from("next release"));
      const owner=new CommandLedger(db);
      const receipt=await freezeAuthority(owner);
      expect(receipt.format).toBe("mao.frozen-authority/1");
      expect(await acceptAuthority(owner,receipt,verified)).not.toBe(epoch);
    }finally{await db.close();copy.close();}
  }finally{rmSync(tmp,{recursive:true,force:true});}
});
