import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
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
import { acceptAuthority,stageCutover } from "./management-cutover";
import { managementDatabase } from "../backend/src/management-plane";
import { CommandLedger } from "../backend/src/management-command";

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
      const epoch=await acceptAuthority(ledger,report.receipt,verified);
      expect((await new CommandLedger(db).status()).epoch).toBe(epoch);
      expect((await ledger.status()).writer).toBe(false);
      await expect(acceptAuthority(ledger,report.receipt,verified)).rejects.toThrow();
    }finally{await db.close();copy.close();}
  }finally{rmSync(tmp,{recursive:true,force:true});}
});
