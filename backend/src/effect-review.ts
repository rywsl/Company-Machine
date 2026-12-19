import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { type CommandLedger, fingerprint, lockResources, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { recordLineage } from "./management-resources";
import { sanitizePortableText } from "./portable-sanitizer";
import type { BlobProvider } from "./providers";
import { browserRoute, hash, type Allocation } from "./execution-model";

function checked(value:unknown,limit:number) {
  if(typeof value!=="string" || !value.trim() || value.length>limit || sanitizePortableText(value)!==value)
    rejectManagement("MANAGEMENT_EVIDENCE_REQUIRED");
  return value.trim();
}

// A human receipt attests to the observed delivery. A Git push has a machine-verifiable
// remote ref and may only be settled by its own repository adapter.
export async function reviewEffect(ledger:CommandLedger,blob:BlobProvider,id:string,data:Record<string,unknown>) {
  const {state,target,specHash,fence}=data;
  if(state!=="confirmed"&&state!=="failed")rejectManagement("MANAGEMENT_DECISION_INVALID");
  const requestId=requiredId(data.requestId);
  const row=await ledger.db.query("SELECT operation,target_id,spec_hash,fence FROM management_effects WHERE effect_id=?").get(id);
  if(!row)rejectManagement("MANAGEMENT_NOT_FOUND");
  const browser=row.operation==="browser.operator.submit";
  const foreman=row.operation==="foreman.restore";
  if(typeof target!=="string"||(browser?browserRoute(target)?.type!=="submit":foreman?!target.startsWith("foreman:"):
    row.operation!=="webhook"||!target.startsWith("delivery:"))||row.target_id!==target||
    specHash!==row.spec_hash||!Number.isSafeInteger(fence)||Number(row.fence)!==fence)
    rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
  const proof=data.evidence as Record<string,unknown>|undefined;
  const input={format:foreman?"mao.foreman-restore-review/1":browser?"mao.browser-review/1":"mao.delivery-review/1",effectId:id,target,specHash,fence,state,
    reference:checked(proof?.reference,512),conclusion:checked(proof?.conclusion,2000)};
  const bytes=canonicalBytes(input);
  const digest=digestBytes(bytes);
  if(await blob.put(bytes,digest)!==digest||digestBytes(await blob.get(digest))!==digest)
    rejectManagement("MANAGEMENT_EVIDENCE_INVALID");
  const evidenceRef="cas://"+digest;
  if(foreman)return ledger.run({requestId,actor:"administrator",scope:target,operation:"foreman.restore.review",input:{id,evidenceRef}},
    async({db,now})=>{
      await lockResources(db,[target]);
      const inbox=target.slice("foreman:".length);
      const turn=await db.query(`SELECT message_id,text,status,business_reason FROM foreman_outbox WHERE id=?${lockSuffix(db)}`).get(inbox);
      if(!turn || fingerprint([turn.message_id,turn.text])!==specHash ||
        !(turn.status==="paused"&&turn.business_reason==="restore-review" || turn.status==="cancelled"))
        rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
      const changed=await db.query(`UPDATE management_effects SET state=?,result_ref=?,updated_at=? WHERE effect_id=?
        AND target_id=? AND operation='foreman.restore' AND spec_hash=? AND fence=? AND state='uncertain'`)
        .run(state,evidenceRef,now,id,target,specHash,fence);
      if(!changed.changes)rejectManagement("MANAGEMENT_EFFECT_NOT_UNCERTAIN");
      if(turn.status==="paused") {
        const at=new Date(now).toISOString();
        if(state==="confirmed")await db.query(`UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,
          business_status='applied',business_reason='restore-confirmed' WHERE id=?`).run(at,at,inbox);
        else await db.query(`UPDATE foreman_outbox SET business_reason='restore-not-applied',last_event_at=? WHERE id=?`).run(at,inbox);
      }
      await recordLineage(db,target,"effect:"+id,"held");
      await recordLineage(db,"effect:"+id,evidenceRef,"reviewed");
      return {result:{effectId:id,state,evidenceRef},evidence:{target,specHash,fence,evidenceRef}};
    });
  if(browser)return ledger.run({requestId,actor:"administrator",scope:target,operation:"browser.operator.review",input:{id,evidenceRef}},
    async({db,now})=>{
      await lockResources(db,[target]);
      const intent=await db.query<{scope_id:string}>(`SELECT i.scope_id FROM management_intents i JOIN management_effects e
        ON i.intent_hash=e.intent_hash WHERE e.effect_id=? AND i.operation='browser.operator.submit'`).get(id);
      if(!intent)rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
      const taskId="host:"+hash([intent.scope_id,target,"browser.operator",id]);
      const task=await db.query<{body:string}>(`SELECT body FROM execution_tasks WHERE task_id=?${lockSuffix(db)}`).get(taskId);
      if(task) {
        const allocation=JSON.parse(task.body) as Allocation;
        const op=allocation.spec.operation;
        if(op.kind!=="host"||op.service!=="browser"||op.effect?.effectId!==id||op.resourceId!==target)
          rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
        if(allocation.hold||!["completed","cancelled","failed","result_unknown","host_bound"].includes(allocation.state))
          rejectManagement("MANAGEMENT_DELIVERY_IN_FLIGHT");
      }
      const changed=await db.query(`UPDATE management_effects SET state=?,result_ref=?,updated_at=? WHERE effect_id=?
        AND target_id=? AND operation='browser.operator.submit' AND spec_hash=? AND fence=? AND state='uncertain'`)
        .run(state,evidenceRef,now,id,target,specHash,fence);
      if(!changed.changes)rejectManagement("MANAGEMENT_EFFECT_NOT_UNCERTAIN");
      if(task)await recordLineage(db,"task:"+taskId,"effect:"+id,"dispatched");
      await recordLineage(db,"effect:"+id,evidenceRef,"reviewed");
      return {result:{effectId:id,state,evidenceRef},evidence:{target,specHash,fence,taskId,evidenceRef}};
    });
  return ledger.run({requestId,actor:"administrator",scope:target,operation:"delivery.review",input:{id,evidenceRef}},
    async ({db,now})=>{
      await lockResources(db,[target]);
      const deliveryId=target.slice("delivery:".length);
      const delivery=await db.query(`SELECT event_id,status,claim_until FROM deliveries WHERE id=?${lockSuffix(db)}`).get(deliveryId);
      if(!delivery || delivery.status==="delivering" && Date.parse(delivery.claim_until)>now)
        rejectManagement("MANAGEMENT_DELIVERY_IN_FLIGHT");
      const changed=await db.query(`UPDATE management_effects SET state=?,result_ref=?,updated_at=? WHERE effect_id=?
        AND target_id=? AND operation='webhook' AND spec_hash=? AND fence=? AND state='uncertain'`)
        .run(state,evidenceRef,now,id,target,specHash,fence);
      if(!changed.changes)rejectManagement("MANAGEMENT_EFFECT_NOT_UNCERTAIN");
      // A negative observation authorizes no new dispatch. The normal explicit retry path
      // must independently check the current subscription, budget and credentials.
      if(delivery.status!=="cancelled" && delivery.status!=="delivered") {
        await db.query(`UPDATE deliveries SET status=?,last_error=?,claim_token=NULL,claim_until=NULL,
          next_attempt_at=NULL,updated_at=? WHERE id=?`).run(state==="confirmed"?"delivered":"failed",
            state==="confirmed"?null:"confirmed_not_applied",new Date(now).toISOString(),deliveryId);
      }
      await recordLineage(db,target,"effect:"+id,"dispatched");
      await recordLineage(db,"effect:"+id,evidenceRef,"reviewed");
      return {result:{effectId:id,state,evidenceRef},evidence:{target,specHash,fence,eventId:delivery.event_id,evidenceRef}};
    });
}
