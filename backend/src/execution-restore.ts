import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { type CommandLedger, lockSuffix, requiredId } from "./management-command";
import { digest, hash, record, requireExecution, type Allocation } from "./execution-model";
import { sanitizePortableText } from "./portable-sanitizer";
import type { BlobProvider } from "./providers";

const pending=(task:Allocation)=>task.state==="result_unknown"&&task.reason==="restore-review";
const reviewKey=(epoch:string,task:Allocation)=>hash(["mao.restore-review/1",epoch,task]);

export async function restoredAllocations(commands:CommandLedger|undefined,tasks:Allocation[]) {
  if(!commands||!tasks.some(pending))return tasks;
  const {epoch,writer}=await commands.status();
  if(!writer)return tasks;
  return tasks.map(task=>pending(task)?{...task,reviewId:reviewKey(epoch,task)}:task);
}

function checked(value:unknown,limit:number) {
  requireExecution(typeof value==="string"&&!!value.trim()&&value.length<=limit&&sanitizePortableText(value)===value,
    "EXECUTION_RESTORE_EVIDENCE_REQUIRED","需要可核对的记录和结论");
  return value.trim();
}

// A historical database can neither attest that an external operation failed
// nor authorize a replay. Review retires the old dispatch, never its evidence.
export async function reviewRestoredAllocation(commands:CommandLedger,blob:BlobProvider,taskId:string,input:Record<string,unknown>) {
  const {outcome,evidence}=input;
  const requestId=requiredId(input.requestId),reviewId=digest(input.reviewId);
  requireExecution(record(evidence)&&(outcome==="applied"||outcome==="not_applied")&&input.stopped===true
    &&Object.keys(input).every(key=>["requestId","reviewId","outcome","stopped","evidence"].includes(key)),
    "EXECUTION_RESTORE_EVIDENCE_REQUIRED","请确认旧执行已停止，并提供核对结果");
  requireExecution((await commands.status()).writer,"EXECUTION_FENCED","当前管理权威不可写");
  const proof={format:"mao.restore-review/1",taskId,reviewId,outcome,stopped:true,
    reference:checked(evidence.reference,512),conclusion:checked(evidence.conclusion,2000)};
  const bytes=canonicalBytes(proof),id=digestBytes(bytes);
  requireExecution(await blob.put(bytes,id)===id&&digestBytes(await blob.get(id))===id,"TRANSFER_CORRUPT","核对凭据无效");
  const evidenceRef="cas://"+id;
  const decision=await commands.run({actor:"administrator",scope:"restore:"+hash(taskId),operation:"execution.restore.review",
    requestId,input:{taskId,reviewId,outcome,evidenceRef}},async({db,epoch,now})=>{
    const row=await db.query<{body:string}>(`SELECT body FROM execution_tasks WHERE task_id=? AND state='result_unknown'${lockSuffix(db)}`).get(taskId);
    const task:Allocation|undefined=row&&JSON.parse(row.body);
    requireExecution(task&&pending(task)&&task.spec.taskId===taskId&&reviewKey(epoch,task)===reviewId
      &&(task.authority?task.authority.taskId===taskId&&task.authority.attempt===task.attempt&&task.authority.authorityEpoch
        &&task.authority.authorityEpoch!==epoch:task.attempt===0),
      "EXECUTION_RESTORE_STALE","恢复记录已变化或缺少原始授权信息");
    const action=outcome==="applied"?"do_not_replay":"rebuild_required";
    const restoreReview={reviewId,outcome,action,evidenceRef,reviewedAt:now};
    const archived={...task,state:"cancelled",reason:"restore-reviewed",hold:false,updatedAt:now,restoreReview};
    // Preserve execution_allocations exactly as observed at the recovery point.
    const updated=await db.query("UPDATE execution_tasks SET state='cancelled',body=? WHERE task_id=? AND state='result_unknown'")
      .run(JSON.stringify(archived),taskId);
    requireExecution(updated.changes,"EXECUTION_RESTORE_STALE","恢复记录已变化");
    return {result:{taskId,state:archived.state,...restoreReview},evidence:restoreReview};
  });
  return {...decision.result,replay:decision.replay};
}
