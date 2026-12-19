import type { ExecutionLedger } from "./execution-ledger";
import type { NativeGrant, NativeProfile } from "./execution-native";
import { lockSuffix } from "./management-command";
import type { AsyncStateDatabase } from "./state-database";

export type HarnessHost = {
  id:string;
  grant:ExecutionLedger["nativeHarnessGrant"];
};

export type HarnessOrigin = {
  hostId:string;
  login?:NativeGrant;
};

// The native authorization locks this host until the enclosing claim commits.
// Count existing claimants here, so a crash cannot leak a separate slot row.
export async function reserveNativeLogin(db:AsyncStateDatabase,host:HarnessHost,profile:NativeProfile,
  scope:string,prior?:HarnessOrigin) {
  const grant=await host.grant(db,profile,scope,prior?.login);
  if(!grant||grant.hostId!==host.id)return;
  const sql=profile.role==="foreman"
    ? "SELECT e.binding FROM async_foreman_execution e JOIN foreman_outbox t ON t.id=e.inbox_id WHERE t.status='claimed'"
    : "SELECT e.binding FROM async_unit_execution e JOIN unit_runs t ON t.id=e.unit_run_id WHERE t.status='running'";
  // MySQL's default consistent read may have taken a snapshot before the
  // previous host owner committed. A locking read sees that completed claim.
  const rows=await db.query<{binding:string}>(sql+(db.dialect==="mysql"?lockSuffix(db):"")).all();
  const used=rows.filter(row=>{
    const binding=JSON.parse(row.binding);
    return binding.origin?.login && binding.origin.hostId===host.id && binding.profile?.id===profile.id;
  }).length;
  if(used>=grant.limit)return;
  return {hostId:host.id,login:grant};
}

export async function currentHarnessOrigin(host:HarnessHost,binding:{origin?:HarnessOrigin;profile?:NativeProfile},scope:string,
  db:AsyncStateDatabase|null=null) {
  const {origin,profile}=binding;
  if(!origin||origin.hostId!==host.id)return false;
  if(!origin.login)return true;
  return !!profile && !!await host.grant(db,profile,scope,origin.login);
}
