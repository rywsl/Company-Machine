/** Manual isolated-provider acceptance. Operates only against dedicated test databases. */
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUuid } from "../backend/src/legacy/foundation";

const provider=process.env.MAO_STATE_PROVIDER;
function requireTest(condition:unknown,message:string):asserts condition {
  if(!condition) throw new Error(message);
}
requireTest(provider==="postgres"||provider==="mysql","Set MAO_STATE_PROVIDER to postgres or mysql");
const dsn=process.env[provider==="postgres"?"MAO_POSTGRES_DSN":"MAO_MYSQL_DSN"];
requireTest(dsn&&/^\/mao_execution_ha\d*$/.test(new URL(dsn).pathname)
  &&process.env.MAO_S3_BUCKET==="mao-execution-test"&&process.env.MAO_EXECUTION_FIXTURE==="disposable",
  "Use disposable MAO test databases, object storage and OpenBao");
const argv=process.argv.slice(2);
if(argv[0]==="child") {
  const {startAsyncServer}=await import("../backend/src/async-server");
  const {server,app}=await startAsyncServer({hostname:"127.0.0.1",port:0});
  const key="vault://secret/execution-test/"+argv[2];
  if(argv[1]==="A") await app.storage.secret.put(key,"shared-"+argv[2]);
  requireTest(await app.storage.secret.get(key)==="shared-"+argv[2],"Vault mismatch");
  const dir=process.env.FACTORY_ROOT!;
  await Bun.write(join(dir,"starting"),JSON.stringify({url:server.url.origin}));
  await rename(join(dir,"starting"),join(dir,"ready.json"));
} else {
  const root=await mkdtemp(join(tmpdir(),"mao-cluster-"));
  const token=randomUuid(),csrf=randomUuid(),run=randomUuid();
  const children:Array<ReturnType<typeof Bun.spawn>>=[];
  const controllers:string[]=[];
  const start=async(id:string)=>{
    const state=join(root,id);
    await mkdir(state);
    const proc=Bun.spawn([process.execPath,"--no-install","--no-env-file",import.meta.path,"child",id,run],{
      env:{...process.env,MAO_DEPLOYMENT_MODE:"ha",MAO_ASYNC_SQL:"1",MAO_STORAGE_MODE:"production",
        MAO_BLOB_PROVIDER:"s3",MAO_SECRET_PROVIDER:"openbao",MAO_EXECUTION_HOST_ID:"control-"+id,MAO_TRUST_TLS_PROXY:"1",
        MAO_AUTH_TOKEN:token,MAO_CSRF_TOKEN:csrf,MAO_S3_CACHE_ROOT:join(state,"cache"),MAO_S3_PREFIX:"acceptance/"+run,
        MAO_CONTAINER_RUNTIME:"local",FACTORY_ROOT:state},
      stdin:"ignore",stdout:"ignore",stderr:"inherit",
    });
    children.push(proc);
    for(let i=0;i<1200&&proc.exitCode===null;i++) {
      const file=Bun.file(join(state,"ready.json"));
      if(await file.exists()) {
        controllers.push((await file.json()).url);
        console.log("Control "+id+" ready");
        return;
      }
      await Bun.sleep(100);
    }
    throw new Error("Control "+id+" failed to initialize");
  };
  const call=async(index:number,path:string,data?:unknown)=>{
    const response=await fetch(controllers[index]+"/api/v1/"+path,{redirect:"error",signal:AbortSignal.timeout(30_000),
      method:data?"POST":"GET",headers:{authorization:"Bearer "+token,"x-mao-csrf":csrf,"content-type":"application/json"},
      ...(data&&{body:JSON.stringify(data)})});
    if(!response.ok) throw new Error("Control "+index+" "+path+" returned "+response.status+" "+(await response.text()).slice(0,250));
    requireTest(response.headers.get("content-type")?.includes("application/json"),"Unexpected response to "+path);
    return await response.json();
  };
  try {
    for(const id of ["A","B","C"]) await start(id);
    const {BunSqlStateProvider}=await import("../backend/src/storage-bun-sql");
    const {AsyncProviderStateDatabase}=await import("../backend/src/state-database");
    const {CommandLedger}=await import("../backend/src/management-command");
    const accidental=new CommandLedger(AsyncProviderStateDatabase.from(new BunSqlStateProvider(provider)));
    try {
      const state=await accidental.status();
      requireTest(!state.writer && state.phase==="active","An unguarded process can downgrade HA");
      let entered=false;
      const denied=await accidental.run({scope:"ha",requestId:run,operation:"probe",actor:"fixture",input:{}},
        async()=>{entered=true;return {result:false};}).then(()=>false,error=>error?.code==="MANAGEMENT_FENCED");
      requireTest(denied&&!entered,"An unguarded command reached the database");
    } finally {await accidental.db.close();}
    const hosts=await Promise.all(controllers.map((_,i)=>call(i,"hosts")));
    requireTest(hosts.every(h=>h.items.filter((item:any)=>item.state==="ready").length===3),"Shared hosts missing");
    const key="project:"+run;
    const request={requestId:"open-"+run,resourceId:key};
    const drafts=await Promise.all(controllers.map((_,i)=>call(i,"workspaces",request)));
    const workspaceId=drafts[0].result.workspaceId;
    requireTest(drafts.filter(d=>!d.replay).length===1&&drafts.every(d=>d.result.workspaceId===workspaceId),"Workspace executed twice");
    const update={requestId:"write-"+run,workspaceId,expectedDraft:null,changes:{"version.txt":"v1"},submit:true};
    const commit=await call(0,"revisions",update);
    requireTest(commit.result.status==="committed","Resource not committed");
    // Open all three workspaces before any edit. A shared request key above
    // tests deduplication, distinct sessions here must retain real competition.
    const resourceId="project:contested-"+run;
    const independent=await Promise.all(controllers.map(async(_,i)=>{
      const session=await call(i,"foreman/sessions",{name:"review-"+run+"-"+i});
      requireTest(session.id?.startsWith("fs-"),"Missing Foreman session");
      const sessionId=session.id;
      const draft=await call((i+1)%3,"workspaces",{sessionId,resourceId,requestId:"draft-"+run+"-"+i});
      return {sessionId,workspaceId:draft.result.workspaceId,requestId:"candidate-"+run+"-"+i,
        expectedDraft:null,changes:{"review.txt":"candidate-"+i},submit:true};
    }));
    requireTest(new Set(independent.map(row=>row.workspaceId)).size===3,"Independent workspaces collided");
    const proposals=await Promise.all(independent.map((row,i)=>call(i,"revisions",row)));
    requireTest(proposals.filter(row=>row.result.status==="committed").length===1,"Expected one shared baseline winner");
    const cases=(await call(0,"conflicts")).conflicts.filter((item:any)=>item.resourceId===resourceId);
    requireTest(cases.length===1&&new Set(cases[0].candidates).size===2,"Missing competing revisions");
    const review=cases[0];
    requireTest(review.sessionId?.startsWith("arb-")&&!independent.some(row=>row.sessionId===review.sessionId),
      "Conflict requires an independent session");
    const path="conflicts/"+review.id;
    const claims=await Promise.allSettled(controllers.map((_,i)=>call(i,path+"/claim",{requestId:"claim-"+run+"-"+i})));
    const winners=claims.filter(result=>result.status==="fulfilled");
    requireTest(winners.length===1&&claims.every(r=>r.status==="fulfilled"||
      String(r.reason).includes("409")&&String(r.reason).includes("MANAGEMENT_ALREADY_CLAIMED")),"Unfenced arbitration claim");
    const {token:claim,generation}=winners[0].value.result;
    const decision={requestId:"decide-"+run,decision:"adopt",candidate:review.candidates[0],expectedGeneration:generation,token:claim};
    children[0].kill("SIGKILL");
    await children[0].exited;
    for(const i of [1,2]) {
      const prior=await call(i,"revisions",update);
      requireTest(prior.replay&&prior.result.revisionId===commit.result.revisionId,"Lost committed response");
      const view=await call(i,"revisions/"+prior.result.revisionId+"?path=version.txt");
      requireTest(view.files["version.txt"]==="v1","Lost S3 content");
    }
    const decisions=await Promise.all([1,2].map(i=>call(i,path+"/decide",decision)));
    requireTest(decisions.filter(d=>d.replay).length===1&&decisions.every(d=>d.result.state==="resolved"
      &&d.result.head===decisions[0].result.head),"Arbitration decision was duplicated or lost");
    const accepted=await call(1,"revisions/"+decision.candidate+"?path=review.txt");
    const merged=await call(2,"revisions/"+decisions[0].result.head+"?path=review.txt");
    requireTest(accepted.files["review.txt"]&&merged.files["review.txt"]===accepted.files["review.txt"],
      "Promoted candidate differs from reviewed content");
    const next={requestId:"again-"+run,resourceId:key};
    const resumed=await Promise.all([1,2].map(i=>call(i,"workspaces",next)));
    requireTest(resumed[0].replay!==resumed[1].replay&&resumed[0].result.workspaceId===resumed[1].result.workspaceId,
      "Duplicate decision after process loss");
    const second={...update,requestId:"next-"+run,workspaceId:resumed[0].result.workspaceId,changes:{"version.txt":"v2"}};
    const secondRevision=await call(1,"revisions",second);
    requireTest(secondRevision.result.status==="committed","Post-failover write failed");
    const secondView=await call(2,"revisions/"+secondRevision.result.revisionId+"?path=version.txt");
    requireTest(secondView.files["version.txt"]==="v2","Survivors diverged");
    console.log(JSON.stringify({platform:process.platform,bun:Bun.version,provider,controllers:3,stopped:1,
      unguardedWriterRejected:true,committedReplays:2,postFailureDecisions:1,concurrentSessions:3,retainedCandidates:2,validArbitrators:1,
      replayedArbitrationDecisions:1,verifiedSharedStorage:["SQL","S3","OpenBao"]}));
  } finally {
    for(const child of children) if(child.exitCode===null) child.kill();
    await Promise.allSettled(children.map(child=>child.exited));
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
}
