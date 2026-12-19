import type { Database } from "bun:sqlite";
import type { ManagedDatabase } from "./sqlite";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import { fingerprint, managementSchema } from "./management-command";
import { insertReview, recoveryReview, unitRecoverySchema } from "./unit-recovery";

// Use the same drain check for the read-only report and the staged copy.
// Never expose parameter values, payloads or identifiers in this summary.
export function maintenanceDrain(db:Database,known:ReadonlySet<string>) {
  const count=(table:string,sql:string)=>known.has(table)?Number(db.query<{n:number}>(sql).get()!.n):0;
  const blockers={
    runningBusinesses:count("business_runs","SELECT COUNT(*) AS n FROM business_runs WHERE status='running'"),
    runningUnits:count("unit_runs","SELECT COUNT(*) AS n FROM unit_runs WHERE status='running'"),
    runningMachines:count("machine_attempts","SELECT COUNT(*) AS n FROM machine_attempts WHERE status='running'"),
    foremanClaims:count("foreman_outbox","SELECT COUNT(*) AS n FROM foreman_outbox WHERE status IN ('claimed','processing')"),
    delivering:count("deliveries","SELECT COUNT(*) AS n FROM deliveries WHERE status='delivering'"),
    pendingEffects:count("management_effects","SELECT COUNT(*) AS n FROM management_effects WHERE state IN ('dispatching','uncertain','reconciling')"),
    outstandingTasks:count("execution_tasks","SELECT COUNT(*) AS n FROM execution_tasks WHERE state NOT IN ('completed','cancelled','failed')"),
  };
  const freezeRequired=known.has("management_authority")&&
    !db.query("SELECT 1 FROM management_authority WHERE id=1 AND phase='frozen'").get();
  return {blockers,freezeRequired,drained:!Object.values(blockers).some(Boolean)};
}

// A snapshot proves nothing about work performed between its creation and
// disaster recovery. Register uncertainty even for work that was still queued.
export function holdRestoredWork(db:ManagedDatabase,known:Set<string>,at:string) {
  const units=known.has("unit_runs")?db.query<{id:string;run_id:string;attempt:number;status:string;error:string|null}>(`SELECT u.id,u.run_id,u.attempt,u.status,u.error
    FROM unit_runs u JOIN business_runs b ON u.run_id=b.id WHERE b.status NOT IN ('completed','cancelled')
    AND (u.status IN ('queued','running','paused') OR (u.status='waiting_resources' AND
      COALESCE(u.error,'') NOT IN ('UNIT_HOST_BOUND','UNIT_RESULT_UNKNOWN')))`).all():[];
  const messages=known.has("foreman_outbox")?db.query<{id:string;message_id:string;text:string}>(`SELECT id,message_id,text
    FROM foreman_outbox WHERE status IN ('queued','claimed','processing')
      OR (status='paused' AND business_reason='restore-not-applied')`).all():[];
  const deliveries=known.has("deliveries")?db.query<{id:string;subscription_id:string;event_id:string;payload:string}>(`SELECT id,subscription_id,event_id,payload
    FROM deliveries WHERE status IN ('queued','delivering') OR (status='failed' AND last_error='confirmed_not_applied')`).all():[];
  // The async projector may still be behind the event log at backup time.
  // Preserve that work, but never infer a new dispatch right from the lag.
  let backlog=false;
  if(known.has("delivery_webhooks")&&known.has("business_events")&&known.has("business_sequences")
    &&db.query("SELECT 1 FROM delivery_webhooks LIMIT 1").get()) {
    const last=Number(db.query("SELECT MAX(seq) AS seq FROM business_events").get()?.seq??0);
    const cursor=Number(db.query("SELECT value FROM business_sequences WHERE name='delivery_event_cursor'").get()?.value??0);
    backlog=last>cursor;
    if(backlog)db.query(`INSERT INTO business_sequences(name,value) VALUES ('restore_delivery_through',?)
      ON CONFLICT(name) DO UPDATE SET value=excluded.value`).run(last);
  }
  if(!backlog&&!units.length&&!messages.length&&!deliveries.length)return;
  for(const sql of managementSchema)db.exec(sql);
  const time=Date.parse(at);
  if(!known.has("management_authority"))
    db.query("INSERT INTO management_authority(id,incarnation,generation,phase,changed_at) VALUES(1,?,1,'frozen',?)").run(randomUuid(),time);
  const owner=db.query<{incarnation:string;generation:number}>("SELECT incarnation,generation FROM management_authority WHERE id=1 AND phase='frozen'").get();
  if(!owner)throw new Error("MANAGEMENT_RECOVERY_REQUIRED");
  const epoch=owner.incarnation+"."+owner.generation;
  const pending=(operation:string,target:string,spec:unknown)=>{
    if(db.query("SELECT 1 FROM management_effects WHERE operation=? AND target_id=? AND state='uncertain'").get(operation,target))return;
    const intent=fingerprint(["restore",epoch,operation,target]);
    const effect=fingerprint([intent,operation,target]);
    const digest=fingerprint(spec);
    db.query(`INSERT INTO management_intents(intent_hash,input_hash,scope_id,operation,actor_id,authority_epoch,evidence,outcome,recorded_at)
      VALUES(?,?,?,'restore.hold','maintenance',?,?,?,?)`)
      .run(intent,digest,target,epoch,canonicalJson({effects:[effect]}),canonicalJson({state:"uncertain"}),time);
    db.query(`INSERT INTO management_effects(effect_id,intent_hash,operation,target_id,spec_hash,state,fence,authority_epoch,updated_at)
      VALUES(?,?,?,?,?,'uncertain',0,?,?)`).run(effect,intent,operation,target,digest,epoch,time);
  };
  if(units.length) {
    db.exec(unitRecoverySchema);
    // Restored factories retain prior waits so a receipt cannot silently grant
    // a missing credential, answer a question or resume a paused business.
    const columns=db.query<{name:string}>("PRAGMA table_info(unit_recovery_reviews)").all();
    if(!columns.some(column=>column.name==="restore_state"))db.exec("ALTER TABLE unit_recovery_reviews ADD COLUMN restore_state TEXT");
  }
  for(const unit of units) {
    db.query(`UPDATE unit_runs SET status='waiting_resources',session_id=NULL,error='UNIT_RESULT_UNKNOWN',updated_at=? WHERE id=?`).run(at,unit.id);
    const review=recoveryReview(unit.id,unit.run_id,unit.attempt,"UNIT_RESULT_UNKNOWN",at);
    db.query(insertReview).run(...review.args);
    db.query("UPDATE unit_recovery_reviews SET restore_state=? WHERE id=?")
      .run(canonicalJson({status:unit.status,error:unit.error}),review.event.reviewId);
  }
  if(messages.length) {
    const columns=db.query<{name:string}>("PRAGMA table_info(foreman_outbox)").all();
    if(columns.some(col=>col.name==="claim_token"))db.exec("UPDATE foreman_outbox SET claim_token=NULL WHERE status IN ('queued','claimed','processing')");
    db.query(`UPDATE foreman_outbox SET status='paused',claimed_at=NULL,last_event_at=?,business_reason='restore-review'
      WHERE status IN ('queued','claimed','processing') OR (status='paused' AND business_reason='restore-not-applied')`).run(at);
    for(const message of messages)pending("foreman.restore","foreman:"+message.id,[message.message_id,message.text]);
  }
  if(deliveries.length) {
    db.query(`UPDATE deliveries SET status='failed',last_error='restore-review',claim_token=NULL,claim_until=NULL,next_attempt_at=NULL,
      updated_at=? WHERE status IN ('queued','delivering') OR (status='failed' AND last_error='confirmed_not_applied')`).run(at);
    for(const delivery of deliveries)pending("webhook","delivery:"+delivery.id,[delivery.subscription_id,delivery.event_id,delivery.payload]);
  }
}
