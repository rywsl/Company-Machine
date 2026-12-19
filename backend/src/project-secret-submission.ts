import { actionCommand, cardCommand, InactiveAction, lockAnswer, saveAnswer,
  type ActionContext, type ActionStore, type Answer } from "./human-action-command";
import { type CommandLedger, fingerprint, lockSuffix } from "./management-command";
import type { Event, SecretRequest } from "./models";
import { recoverableOperatorFaultParams } from "./operator-faults";
import { readyAfterWait } from "./permission-wait";
import { ProviderError } from "./provider-errors";
import type { SecretProvider } from "./providers";
import { runProjectSecretValidator } from "./secret-validator";
import { recoveryHolds } from "./unit-recovery";

const otherWaits=new Set(["waiting-foreman-action","SANDBOX_GRANT_UNSUPPORTED",...recoverableOperatorFaultParams,...recoveryHolds]);

// Compatibility SQLite runs can have an older error string. They must still
// wake in the same transaction as secret.available, never through another DB.
async function resumeWaits(ctx:ActionContext,id:string,legacy:boolean) {
  if(!legacy)return ctx.scoped.resumeResourceRuns(id);
  const rows=await ctx.db.query<{id:string;run_id:string;error:string|null;status:string}>(`
    SELECT u.id,u.run_id,u.error,r.status FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
    JOIN business_units b ON b.id=u.unit_id AND b.kind='operator'
    WHERE u.status='waiting_resources' AND u.waiting_foreman_id IS NULL AND r.status NOT IN ('completed','cancelled')
    AND NOT EXISTS (SELECT 1 FROM business_recycle_bin x WHERE x.business_system_id=r.business_system_id)
    AND EXISTS (SELECT 1 FROM unit_secret_requests s WHERE s.unit_run_id=u.id AND s.request_id=?)
    AND NOT EXISTS (SELECT 1 FROM unit_secret_requests s LEFT JOIN secret_requests q
      ON q.id=s.request_id AND q.project_id=b.project_id WHERE s.unit_run_id=u.id AND (q.status IS NULL OR q.status<>'available'))
  `).all(id);
  const runs=new Set<string>();
  for(const row of rows) {
    if(row.error&&otherWaits.has(row.error))continue;
    const result=await ctx.db.query("UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND waiting_foreman_id IS NULL")
      .run(readyAfterWait(row),ctx.scoped.timestamp(),row.id);
    if(result.changes&&row.status!=="paused")runs.add(row.run_id);
  }
  return [...runs];
}

async function lockRequest(ctx:ActionContext,record:SecretRequest,input?:Answer) {
  const lock=lockSuffix(ctx.db);
  const request=await ctx.db.query(`SELECT * FROM secret_requests WHERE id=?${lock}`).get(record.id);
  if(!request||request.status!==record.status||request.name!==record.name||request.project_id!==record.projectId
    ||request.vault_ref!==record.vaultRef||request.updated_at!==record.updatedAt)throw new InactiveAction();
  const project=await ctx.db.query(`SELECT business_system_id FROM projects WHERE id=? AND NOT EXISTS
    (SELECT 1 FROM business_recycle_bin x WHERE x.business_system_id=projects.business_system_id)${lock}`).get(record.projectId);
  if(!project||input?.card.businessSystemId&&input.card.businessSystemId!==project.business_system_id)throw new InactiveAction();
  if(input)await lockAnswer(ctx,input);
}

class VaultFailure extends Error {}

/** An already answered card is read-only. Compare against its historical
 * validation, even after the active credential has been rotated. */
export async function sameSecretAnswer(store:ActionStore,card:Answer["card"],answer:unknown) {
  const value=(answer as {value?:unknown}|undefined)?.value;
  if(typeof value!=="string"||!value||!card.sourceRef)return false;
  const row=await store.db.query(`SELECT verification_digest FROM validator_runs WHERE request_id=? AND status='passed'
    AND (card_id=? OR (card_id IS NULL AND created_at<=?))
    ORDER BY CASE WHEN card_id=? THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 1`)
    .get(card.sourceRef,card.id,card.updatedAt,card.id);
  if(!row)return false;
  const result=await runProjectSecretValidator({name:"",readSecret:async()=>value});
  return result.ok&&result.verificationDigest===row.verification_digest;
}

export async function secretSubmissionResponse(result:Awaited<ReturnType<typeof submitProjectSecret>>,
  response:(data:unknown,status?:number)=>Response, wake:(runIds:string[])=>Promise<void>, notify?:(event:Event)=>void) {
  if(result.status==="conflict")return response({error:"secret request changed while writing"},409);
  if(result.status==="unavailable")return response({error:"secret storage failed"},503);
  if(result.status==="replay")return response(result.card);
  if(notify)for(const event of result.events)notify(event);
  if(result.status==="invalid")return response({code:"SECRET_VALIDATION_FAILED",validator:result.validation.validatorId,
    reason:result.validation.code},422);
  await wake(result.runIds);
  return response(result.card??(notify?{request_id:result.available.id,state:"available"}:result.available));
}

/** The selected card and credentials are never serialized into the command receipt. */
export async function submitProjectSecret(store:ActionStore,ledger:CommandLedger,vault:SecretProvider,record:SecretRequest,
  value:string,input?:Answer) {
  const conflict={status:"conflict" as const};
  if(record.status!=="requested"&&!(input&&record.status==="available"))return conflict;
  if(input) {
    const {card,token}=input;
    const now=store.timestamp();
    if(card.kind!=="secret_request"||card.status!=="claimed"||card.claimToken!==token
      ||card.sourceRef!==record.id||card.payload.request_id!==record.id||card.projectId!==record.projectId
      ||card.expiresAt&&card.expiresAt<=now||card.claimExpiresAt&&card.claimExpiresAt<=now)return conflict;
  }
  const legacy="dbPath" in store;
  const pending=record.status==="requested";
  try {
    const candidate=await runProjectSecretValidator({name:record.name,readSecret:async()=>value});
    const command=input?{...cardCommand(input,"secret.answer"),input:{id:input.card.id,binding:fingerprint([input.token,value])}}
      :{actor:"human",operation:"secret.submit",
      scope:"project:"+fingerprint(record.projectId),requestId:store.uuid(),input:{requestId:record.id}};
    const result=await actionCommand(store,ledger,command,async ctx=>{
      await lockRequest(ctx,record,input);
      let runIds:string[]=[];
      if(pending) {
        // Existing package and connector bindings hold the original reference.
        // Keep it pending until read-back and SQL commit. Never issue a blind
        // delete after rollback: a retry may already own this same slot.
        let validation=candidate;
        if(validation.ok) {
          if(await ctx.scoped.hasProjectSecretReference(record.vaultRef,record.id))throw new InactiveAction();
          try {
            await vault.put(record.vaultRef,value);
            validation=await runProjectSecretValidator({name:record.name,value,readSecret:()=>vault.get(record.vaultRef)});
          } catch {throw new VaultFailure();}
          if(input)await lockAnswer(ctx,input);
        }
        await ctx.scoped.recordSecretValidatorRun({requestId:record.id,cardId:input?.card.id,
          validatorId:validation.validatorId,status:validation.ok?"passed":"failed",
          verificationDigest:validation.verificationDigest,reason:validation.code});
        if(!validation.ok) {
          if(input)await saveAnswer(ctx,input,true);
          return {status:"invalid" as const,validation};
        }
        const at=ctx.scoped.timestamp();
        const updated=await ctx.db.query("UPDATE secret_requests SET status='available',updated_at=? WHERE id=? AND status='requested' AND vault_ref=?")
          .run(at,record.id,record.vaultRef);
        if(!updated.changes)throw new InactiveAction();
        if(legacy)await ctx.db.query("INSERT INTO secret_audit(id,request_id,action,actor,detail,created_at) VALUES(?,?,'available','user','{}',?)")
          .run(store.uuid(),record.id,at);
        runIds=await resumeWaits(ctx,record.id,legacy);
        await ctx.append("secret.available",{id:record.id,projectId:record.projectId,name:record.name,status:"available"});
      } else {
        // A direct submission may have won while this card was still open.
        // Never acknowledge a different value as the one that became active.
        const prior=await ctx.db.query("SELECT verification_digest FROM validator_runs WHERE request_id=? AND status='passed' ORDER BY created_at DESC,id DESC LIMIT 1").get(record.id);
        if(!candidate.ok||!prior||prior.verification_digest!==candidate.verificationDigest)throw new InactiveAction();
      }
      const card=input?await saveAnswer(ctx,input):undefined;
      const available=await ctx.scoped.getSecretRequest(record.id);
      if(available?.status!=="available")throw new InactiveAction();
      return {status:"saved" as const,card,available,runIds};
    });
    if(!result)return conflict;
    if(result.replay&&input) {
      const card=(await store.listHumanActionCards(500)).find(c=>c.id===input.card.id&&c.status==="answered"&&c.claimToken===input.token);
      if(card)return {status:"replay" as const,card};
    }
    if(!result.value)return conflict;
    return {...result.value,events:result.events};
  } catch(error) {
    if(error instanceof VaultFailure)return {status:"unavailable" as const};
    // Legacy embedded callers rely on the original SQLite trigger diagnostics.
    if(legacy&&error instanceof ProviderError&&typeof error.detail.reason==="string")
      throw new Error(error.detail.reason,{cause:error});
    throw error;
  }
}
