import type { ExecutionLedger } from "./execution-ledger";
import type { AsyncBusinessStore } from "./async-db";
import type { NativeGrant, NativeProfile } from "./execution-native";
import { dbNow, fingerprint, lockSuffix } from "./management-command";
import type { AsyncStateDatabase } from "./state-database";

export type HarnessHost = {
  id:string;
  grant:ExecutionLedger["nativeHarnessGrant"];
};

export type HarnessOrigin = {
  hostId:string;
  login?:NativeGrant;
};

async function runningClaims(db:AsyncStateDatabase,host:HarnessHost,profile:NativeProfile) {
  if(profile.role==="worker")return 0;
  const sql=profile.role==="foreman"
    ? "SELECT e.binding FROM async_foreman_execution e JOIN foreman_outbox t ON t.id=e.inbox_id WHERE t.status='claimed'"
    : "SELECT e.binding FROM async_unit_execution e JOIN unit_runs t ON t.id=e.unit_run_id WHERE t.status='running'";
  // MySQL's default consistent read may have taken a snapshot before the
  // previous host owner committed. A locking read sees that completed claim.
  const rows=await db.query<{binding:string}>(sql+(db.dialect==="mysql"?lockSuffix(db):"")).all();
  return rows.filter(row=>{
    const binding=JSON.parse(row.binding);
    return binding.origin?.login && binding.origin.hostId===host.id && binding.profile?.id===profile.id;
  }).length;
}

// A native grant locks the host through claim commit. Ordinary claims carry
// their origin in the execution snapshot. Objective evidence and Registry
// Workers use their existing deadlines and release their slots on turn exit.
export async function reserveNativeLogin(store:AsyncBusinessStore,db:AsyncStateDatabase,profile:NativeProfile,
  scope:string,prior?:HarnessOrigin,lease?:{id:string;until:string}) {
  const host=store.harnessHost;
  if(!host)return;
  const grant=await host.grant(db,profile,scope,prior?.login);
  if(!grant||grant.hostId!==host.id)return;
  const used=await runningClaims(db,host,profile);
  if(used>=grant.limit)return;
  if(profile.role!=="operator") {
    const key=loginKey(host.id,profile);
    const slots=(await store.getPlatformRecord(key,db,true))?.value??{};
    const now=await dbNow(db);
    for(const [id,until] of Object.entries(slots))if(Number(until)<=now)delete slots[id];
    if(used+Object.keys(slots).length>=grant.limit)return;
    if(lease) {
      const until=Date.parse(lease.until);
      if(!Number.isFinite(until)||until<=now)return;
      slots[lease.id]=until;
      await store.setPlatformRecord(key,slots,db);
    }
  }
  return {hostId:host.id,login:grant};
}

function loginKey(hostId:string,profile:NativeProfile) {
  return "objective-login:"+fingerprint([hostId,profile.role,profile.id]);
}

export async function objectiveLogin(store:AsyncBusinessStore,db:AsyncStateDatabase,profile:NativeProfile,scope:string,until:string) {
  const id=store.uuid();
  const origin=await reserveNativeLogin(store,db,profile,scope,undefined,{id,until});
  if(!origin)return;
  const key=loginKey(origin.hostId,profile);
  const valid=async (tx?:AsyncStateDatabase)=>{
    if(!store.harnessHost||!await currentHarnessOrigin(store.harnessHost,{origin,profile},scope,tx))return false;
    const slot=await store.getPlatformRecord(key,tx,!!tx);
    return Number(slot?.value[id])>await dbNow(tx??store.db);
  };
  let timer:ReturnType<typeof setInterval>|undefined;
  return {
    valid,
    watch(stop:()=>void) {
      let checking=false;
      timer=setInterval(async()=>{
        if(checking)return;
        checking=true;
        if(!await valid().catch(()=>false))stop();
        checking=false;
      },15_000);
    },
    release:()=>{
      clearInterval(timer);
      return store.transaction(async tx=>{
        const slot=await store.getPlatformRecord(key,tx,true);
        if(!slot?.value[id])return;
        delete slot.value[id];
        await store.setPlatformRecord(key,slot.value,tx);
      });
    }
  };
}

export type ObjectiveLogin=Awaited<ReturnType<typeof objectiveLogin>>;

export async function currentHarnessOrigin(host:HarnessHost,binding:{origin?:HarnessOrigin;profile?:NativeProfile},scope:string,
  db:AsyncStateDatabase|null=null) {
  const {origin,profile}=binding;
  if(!origin||origin.hostId!==host.id)return false;
  if(!origin.login)return true;
  return !!profile && !!await host.grant(db,profile,scope,origin.login);
}
