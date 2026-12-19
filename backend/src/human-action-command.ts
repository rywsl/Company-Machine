import { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { requeueForemanSql } from "./foreman-action-retry";
import type { HumanActionCard } from "./human-action-cards";
import { FactoryError } from "./legacy/errors";
import { type Command, type CommandContext, type CommandLedger, dbNow, fingerprint, lockSuffix } from "./management-command";
import type { Event } from "./models";
import type { AsyncStateDatabase } from "./state-database";

export type ActionStore = SqliteStore | AsyncBusinessStore;
export type Answer = {card:HumanActionCard; token:string; by:string; answer:Record<string,unknown>};
export type ActionContext = CommandContext & {
  scoped:AsyncBusinessStore;
  append(type:string,data:Record<string,unknown>):Promise<void>;
};

export class InactiveAction extends Error {}

/** Only the opaque request digest and the decision ID go in the command
 * ledger. Card answers, event bodies and claim tokens stay in their own tables. */
export async function actionCommand<T>(store:ActionStore,ledger:CommandLedger,command:Command,
  work:(context:ActionContext)=>Promise<T>) {
  const events:Event[]=[];
  let value:T|undefined;
  const apply=(transaction?:AsyncStateDatabase)=>ledger.run(command,async ctx=>{
    const scoped=new AsyncBusinessStore(ctx.db,{clock:store.clock,uuid:store.uuid});
    const append=async(type:string,data:Record<string,unknown>)=>{
      const writer="dbPath" in store?scoped:store;
      events.push(await writer.appendEventInTransaction(ctx.db,type,data));
    };
    value=await work({...ctx,scoped,append});
    return {result:{committed:true}};
  },undefined,transaction);
  try {
    const receipt="dbPath" in store?await apply():await store.transaction(apply);
    return {events,value,replay:receipt.replay};
  } catch(error) {
    if(error instanceof InactiveAction || error instanceof FactoryError &&
      ["MANAGEMENT_REQUEST_REUSED","MANAGEMENT_INTENT_REUSED"].includes(error.code))return;
    throw error;
  }
}

export function cardCommand(input:Answer,operation:string):Command {
  const {card,token,answer}=input;
  return {scope:"human-action:"+fingerprint(card.id),actor:"human",operation,
    requestId:fingerprint([card.id,token]),input:{id:card.id,answer}};
}

export async function lockAnswer(ctx:ActionContext,input:Answer) {
  const {card,token}=input;
  const row=await ctx.db.query(`SELECT * FROM human_action_cards WHERE id=? AND kind=? AND status='claimed'
    AND claim_token=?${lockSuffix(ctx.db)}`).get(card.id,card.kind,token);
  const at=ctx.db.dialect==="sqlite"?ctx.scoped.timestamp():new Date(await dbNow(ctx.db)).toISOString();
  if(!row || (row.project_id??undefined)!==card.projectId || (row.business_system_id??undefined)!==card.businessSystemId
    || (row.source_ref??undefined)!==card.sourceRef || row.idempotency_key!==card.idempotencyKey
    || row.expires_at&&row.expires_at<=at || row.claim_expires_at&&row.claim_expires_at<=at
    || fingerprint(JSON.parse(row.payload))!==fingerprint(card.payload))throw new InactiveAction();
}

export async function saveAnswer(ctx:ActionContext,input:Answer,reopen=false) {
  const {card,token,answer,by}=input;
  const result=reopen?await ctx.scoped.deferHumanActionCard(card.id,token,by)
    :await ctx.scoped.answerHumanActionCard(card.id,token,answer,by,{requireClaim:true});
  if(!result)throw new InactiveAction();
  await ctx.append("human-action.updated",{id:card.id,kind:card.kind,status:result.status,
    businessSystemId:card.businessSystemId,projectId:card.projectId});
  return result;
}

export async function retryFailedTurn(store:ActionStore,ledger:CommandLedger,input:Answer) {
  const {card,by}=input;
  const id=card.sourceRef;
  if(!id||card.kind!=="foreman_failed"||card.payload.inbox_id!==id)return;
  const result=await actionCommand(store,ledger,cardCommand(input,"foreman.retry"),async ctx=>{
    const row=await ctx.db.query(`SELECT claim_token FROM foreman_outbox WHERE id=? AND status='failed'${lockSuffix(ctx.db)}`).get(id);
    if(!row)throw new InactiveAction();
    // A later failure of the same inbox produces a different human action.
    // Expiration may also reissue the same action with a fresh card ID.
    const key="foreman-failed:"+id+":"+row.claim_token;
    if(row.claim_token&&card.idempotencyKey!==key&&!card.idempotencyKey.startsWith(key+":expiry:"))throw new InactiveAction();
    await lockAnswer(ctx,input);
    const at=ctx.scoped.timestamp();
    const changed=await ctx.db.query(requeueForemanSql).run(at,at,"retry requested by "+by,id,"failed");
    if(!changed.changes)throw new InactiveAction();
    const envelope=await ctx.scoped.getForemanMessage(id);
    await ctx.append("foreman.message.requeued",{...envelope,inboxId:id,reason:"HUMAN_RETRY",by});
    return saveAnswer(ctx,input);
  });
  if(!result)return;
  const saved=result.value??(await store.listHumanActionCards(500)).find(other=>other.id===card.id
    &&other.claimToken===input.token&&other.status==="answered"&&other.answer?.action===input.answer.action);
  if(saved)return {...result,card:saved};
}
