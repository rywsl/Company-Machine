import { expect, test } from "bun:test";
import { localAuthorityGuard } from "../src/management-plane";
import { ManagedDatabase } from "../src/sqlite";
import { CommandLedger, managementSchema } from "../src/management-command";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { acceptAuthority, freezeAuthority } from "../../tools/management-cutover";

const open=()=>AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
const command={scope:"project:ha",operation:"send",requestId:"one",actor:"foreman",input:{revision:2}};
const action={kind:"delivery",target:"order:2",payload:{revision:2}};
const proof={oldWriterIsolated:true,continuityVerified:true};
const probe=async()=>"primary";

test("omitting HA mode cannot authorize management, claim an effect or downgrade a frozen writer",async()=>{
  const db=open();
  try {
    const owner=new CommandLedger(db,probe);
    const {result}=await owner.run(command,async ctx=>({result:await ctx.effect(action)}));
    const unguarded=new CommandLedger(db);
    expect(await unguarded.status()).toMatchObject({phase:"active",writer:false});
    let entered=false;
    await expect(unguarded.run({...command,requestId:"two"},async()=>{entered=true;return {result:1};}))
      .rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    await expect(unguarded.claimEffect(result,action,async()=>{entered=true;}))
      .rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    expect(entered).toBe(false);
    expect((await owner.status()).writer).toBe(true);
    const receipt=await freezeAuthority(owner);
    await expect(acceptAuthority(unguarded,receipt,proof)).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
    expect((await owner.status()).phase).toBe("frozen");
    const after=await acceptAuthority(owner,receipt,proof);
    expect(await new CommandLedger(db).status()).toMatchObject({epoch:after,writer:false});
    const reopened=new CommandLedger(db,probe);
    expect((await reopened.claimEffect(result,action,async()=>{})).epoch).toBe(after);
  } finally {await db.close();}
});

test("HA recovery retains the writer requirement with a missing marker or a legacy incarnation",async()=>{
  const db=open();
  try {
    const owner=new CommandLedger(db,probe);
    const {epoch}=await owner.status();
    await db.exec("UPDATE management_authority SET incarnation='legacy'");
    expect((await new CommandLedger(db).status()).writer).toBe(false);
    await db.query("UPDATE management_authority SET incarnation=?").run(epoch.split(".")[0]);
    await db.exec("DELETE FROM management_fences WHERE lock_id LIKE 'writer:%'");
    expect((await new CommandLedger(db).status()).writer).toBe(false);
    const receipt=await freezeAuthority(owner);
    await expect(acceptAuthority(new CommandLedger(db),receipt,proof)).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
    await acceptAuthority(owner,receipt,proof);
    expect((await new CommandLedger(db,probe).status()).writer).toBe(true);
  } finally {await db.close();}
});

test("a missing authority row cannot silently bootstrap over an existing ledger",async()=>{
  for(const check of [undefined,probe]){
    const db=open();
    try {
      const owner=new CommandLedger(db,check);
      await owner.run(command,async ctx=>({result:await ctx.effect(action)}));
      await db.exec("DELETE FROM management_authority");
      for(const reader of [undefined,probe])
        await expect(new CommandLedger(db,reader).status()).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
      expect(await db.query("SELECT * FROM management_authority").all()).toEqual([]);
      expect(await db.query("SELECT state FROM management_effects").all()).toEqual([{state:"authorized"}]);
    } finally {await db.close();}
  }
});

test("the SQLite compatibility entry refuses lost authority metadata and HA writer fingerprints",()=>{
  const db=new ManagedDatabase(":memory:");
  try {
    for(const sql of managementSchema.slice(1))db.exec(sql);
    db.exec("INSERT INTO management_commands VALUES('prior','intent','input',1)");
    expect(localAuthorityGuard(db)()).toBe(false);
    db.exec(managementSchema[0]);
    expect(db.query("SELECT * FROM management_authority").all()).toEqual([]);
    db.exec("INSERT INTO management_authority VALUES(1,'ha-prior',1,'active',0)");
    expect(localAuthorityGuard(db)()).toBe(false);
    db.exec("UPDATE management_authority SET incarnation='legacy'; INSERT INTO management_fences VALUES('writer:legacy',1)");
    expect(localAuthorityGuard(db)()).toBe(false);
    db.exec("DELETE FROM management_fences");
    const original=localAuthorityGuard(db);
    expect(original()).toBe(true);
    db.exec("UPDATE management_authority SET generation=generation+1");
    expect(original()).toBe(false);
  }finally{db.close();}
});

test("an inconclusive writer probe persists a hold and quarantines already dispatched work",async()=>{
  const db=open();
  try {
    const owner=new CommandLedger(db,probe);
    const {result}=await owner.run(command,async ctx=>({result:await ctx.effect(action)}));
    await owner.claimEffect(result,action,async()=>{});
    const uncertain=new CommandLedger(db,async()=>{throw new Error("identity unavailable");});
    expect(await uncertain.status()).toMatchObject({writer:false,phase:"frozen"});
    expect(await db.query("SELECT state FROM management_effects").get()).toEqual({state:"uncertain"});
    expect((await owner.status()).writer).toBe(false);
    const receipt=await freezeAuthority(owner);
    await expect(acceptAuthority(owner,receipt,{...proof,continuityVerified:false})).rejects.toThrow();
    const recovered=await acceptAuthority(owner,receipt,proof);
    const fresh=new CommandLedger(db,probe);
    expect(await fresh.status()).toMatchObject({writer:true,epoch:recovered});
    await expect(fresh.claimEffect(result,action,async()=>{})).rejects.toMatchObject({code:"MANAGEMENT_EFFECT_NOT_DISPATCHABLE"});
  } finally {await db.close();}
});
