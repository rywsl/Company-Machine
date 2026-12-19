import {expect,test} from "bun:test";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createApp} from "../src/server";
import {createAsyncApp} from "../src/async-server";
import {SqliteStore} from "../src/db";
import {AsyncBusinessStore} from "../src/async-db";
import {fenceAsyncWrites,AsyncProviderStateDatabase} from "../src/state-database";
import {BunSqliteStateProvider} from "../src/storage-bun-sql";
import {ProviderError} from "../src/provider-errors";

test("concurrent legacy SQLite writers wait for admission but never retry an entered callback",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-legacy-writers-"));
  const open=()=>AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+join(root,"factory.db")}));
  const first=open(),second=open();
  try{
    await first.exec("CREATE TABLE management_authority(id INTEGER PRIMARY KEY)");
    await first.exec("CREATE TABLE writes(id INTEGER PRIMARY KEY)");
    let guards=0,callbacks=0;
    const guarded=fenceAsyncWrites(second,async()=>{guards++;});
    let signal!:()=>void;
    const held=new Promise<void>(resolve=>{signal=resolve;});
    const owner=first.transaction(async tx=>{
      await tx.exec("INSERT INTO writes VALUES(1)");
      signal();
      await new Promise<void>(resolve=>setTimeout(resolve,35));
    });
    await held;
    await Promise.all([owner,guarded.transaction(async tx=>{
      callbacks++;
      await tx.exec("INSERT INTO writes VALUES(2)");
    })]);
    const busy=new ProviderError("PROVIDER_UNAVAILABLE","sqlite",{reason:"database is locked"});
    await expect(guarded.transaction(async tx=>{
      callbacks++;
      await tx.exec("INSERT INTO writes VALUES(3)");
      throw busy;
    })).rejects.toBe(busy);
    expect(guards).toBe(2);
    expect(callbacks).toBe(2);
    expect(await first.query("SELECT id FROM writes ORDER BY id").all()).toEqual([{id:1},{id:2}]);
  }finally{
    await second.close();
    await first.close();
    rmSync(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("legacy stores reject already claimed Foreman callbacks after freeze and activation while preserving reads",{timeout:30000},async()=>{
  for(const memory of [true,false])for(const asyncMode of [false,true]){
    const root=mkdtempSync(join(tmpdir(),"mao-legacy-ownership-"));
    const path=memory?":memory:":join(root,"factory.db");
    const app=asyncMode
      ?createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://"+path},dispatchers:{}})
      :createApp({dbPath:path,legacyPath:path,storageRoot:root,dispatchWork:false});
    try{
      const store=await app.store;
      if("legacy" in app)await app.legacy;
      const {ledger}=await app.management.start();
      const {epoch}=await ledger.status();
      const {envelope:{id}}=await store.enqueueForemanTalk({role:"user",body:"Claim before maintenance",metadata:{}});
      expect(await store.claimForemanMessage(id,"token")).toBeDefined();
      expect(await store.ownsForemanClaim(id,"token")).toBe(true);
      expect(await store.touchForemanClaim(id,"token")).toBe(true);
      const pending=store.db.query("UPDATE foreman_outbox SET text=? WHERE id=?");
      const reject=async(work:()=>unknown)=>expect(Promise.resolve().then(work)).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
      const verify=async()=>{
        expect(await store.ownsForemanClaim(id,"token")).toBe(false);
        await reject(()=>store.touchForemanClaim(id,"token"));
        await reject(()=>store.completeForemanMessage(id,"token"));
        await reject(()=>pending.run("stale",id));
        await reject(()=>store.db.query("UPDATE foreman_outbox SET text=? WHERE id=? RETURNING id").get("stale",id));
        await reject(()=>store.db.exec("UPDATE foreman_outbox SET text='stale'"));
        if(store instanceof AsyncBusinessStore){
          let called=false;
          await reject(()=>store.applyForemanMailboxWrite(id,"token",{id:"retry",digest:"hash"},async()=>{
            called=true;
            throw Error("A fenced callback cannot enter its side-effect boundary");
          }));
          expect(called).toBe(false);
          expect((await store.businessRunWindow("none",undefined,{limit:5,pinned:"old"},true)).items).toEqual([]);
        } else {
          expect(store instanceof SqliteStore).toBe(true);
          expect(store.businessRunWindow("none",undefined,{limit:5,pinned:"old"}).items).toEqual([]);
        }
        expect((await store.projectAssetWindow(["none"],1)).records).toEqual([]);
        expect((await store.getForemanMessage(id))?.status).toBe("claimed");
        expect((await store.db.query("SELECT text FROM foreman_outbox WHERE id=?").get(id))?.text).toBe("Claim before maintenance");
      };
      await ledger.freeze(epoch);
      await verify();
      await ledger.activateNewAuthority(epoch,{oldWriterIsolated:true,continuityVerified:true});
      await verify();
    }finally{await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:4});}
  }
});

test("one execution authority check covers composed writes without replay or nested provider transactions",async()=>{
  const raw=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  try{
    await raw.exec("CREATE TABLE management_authority(id INTEGER PRIMARY KEY)");
    await raw.exec("INSERT INTO management_authority VALUES(1)");
    let checks=0;
    const guarded=fenceAsyncWrites(raw,async tx=>{
      checks++;
      expect(await tx.query("SELECT id FROM management_authority").get()).toMatchObject({id:1});
    });
    await guarded.transaction(async tx=>{
      await tx.exec("CREATE TABLE events(id INTEGER PRIMARY KEY)");
      await tx.transaction(async nested=>{
        await nested.query("INSERT INTO events(id) VALUES(?)").run(1);
        await nested.query("UPDATE events SET id=2 WHERE id=1").run();
      });
    });
    expect(await guarded.query("SELECT id FROM events").get()).toMatchObject({id:2});
    expect(checks).toBe(1);
  }finally{await raw.close();}
});
