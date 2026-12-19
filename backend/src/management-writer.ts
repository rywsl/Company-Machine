import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { AsyncStateDatabase as DB } from "./state-database";

type Writer = { identity:string; writable:number|string };
export type SqlWriterProbe = (tx:DB)=>Promise<string|undefined>;

// Sample the same SQL connection as the protected write. A DNS name or proxy
// endpoint can stay constant when it starts routing traffic to a different writer.
export async function sqlWriterIdentity(tx:DB) {
  const row=tx.dialect==="postgres"
    ? await tx.query<Writer>(`SELECT CONCAT_WS('|',current_database(),inet_server_addr()::text,inet_server_port()::text,
        EXTRACT(EPOCH FROM pg_postmaster_start_time())::text) AS identity,
        CASE WHEN NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off' THEN 1 ELSE 0 END AS writable`).get()
    : tx.dialect==="mysql" ? await tx.query<Writer>(`SELECT CONCAT(@@global.server_uuid,'|',DATABASE()) AS identity,
        IF(@@global.read_only=0 AND @@global.super_read_only=0,1,0) AS writable`).get() : null;
  if(!row?.identity || Number(row.writable)!==1) return;
  return digestBytes(canonicalBytes([tx.dialect,row.identity]));
}

// This namespace cannot collide with ordinary sha256: resource locks. It is
// covered by the existing whole-database cutover receipt, including the epoch.
const marker=(epoch:string,identity:string)=>"writer:"+digestBytes(canonicalBytes([epoch,identity])).slice(7);
// The prefix survives accidental loss of the fingerprint. Older HA installations
// have an ordinary UUID and can still be recognized by their writer marker.
export async function requiresSqlWriter(tx:DB,incarnation:string) {
  return incarnation.startsWith("ha-") ||
    !!await tx.query("SELECT 1 FROM management_fences WHERE lock_id LIKE 'writer:%' LIMIT 1").get();
}

export async function registerSqlWriter(tx:DB,epoch:string,probe:SqlWriterProbe) {
  const identity=await probe(tx);
  if(!identity) throw new FactoryError("MANAGEMENT_RECOVERY_REQUIRED","当前数据库没有可确认的写端");
  // The singleton authority is exclusively locked by bootstrap or activation.
  await tx.query("DELETE FROM management_fences WHERE lock_id LIKE 'writer:%'").run();
  await tx.query("INSERT INTO management_fences(lock_id,generation) VALUES(?,1)").run(marker(epoch,identity));
}

export async function matchesSqlWriter(tx:DB,epoch:string,probe:SqlWriterProbe) {
  const identity=await probe(tx);
  if(!identity)return false;
  const rows=await tx.query<{lock_id:string}>("SELECT lock_id FROM management_fences WHERE lock_id LIKE 'writer:%'").all();
  return rows.length===1 && rows[0].lock_id===marker(epoch,identity);
}
