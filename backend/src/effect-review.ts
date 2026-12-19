import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { type CommandLedger, lockResources, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { recordLineage } from "./management-resources";
import { sanitizePortableText } from "./portable-sanitizer";
import type { BlobProvider } from "./providers";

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
  if(row.operation!=="webhook"||typeof target!=="string"||!target.startsWith("delivery:")||row.target_id!==target||
    specHash!==row.spec_hash||!Number.isSafeInteger(fence)||Number(row.fence)!==fence)
    rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
  const proof=data.evidence as Record<string,unknown>|undefined;
  const input={format:"mao.delivery-review/1",effectId:id,target,specHash,fence,state,
    reference:checked(proof?.reference,512),conclusion:checked(proof?.conclusion,2000)};
  const bytes=canonicalBytes(input);
  const digest=digestBytes(bytes);
  if(await blob.put(bytes,digest)!==digest||digestBytes(await blob.get(digest))!==digest)
    rejectManagement("MANAGEMENT_EVIDENCE_INVALID");
  const evidenceRef="cas://"+digest;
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
