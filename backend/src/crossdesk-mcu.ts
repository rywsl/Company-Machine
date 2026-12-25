import { FactoryError } from "./legacy/errors";
import { isAbsolute } from "node:path";
import { canonicalJson } from "./legacy/foundation";
import type { ControlGeometry, DesktopBinding, DesktopObservation, DesktopRuntimeFactory } from "./crossdesk-local";
import type { ExecutionApproval, VerifiedExecutionScope } from "./execution-authority";
import { PerceptionRuntime, type PerceptionRuntimeGrant, type PerceptionRuntimeHost,
  type PerceptionRuntimeOptions, type PerceptionRuntimeSnapshot } from "./perception-runtime";

type Target=NonNullable<ReturnType<DesktopBinding["source"]>>;
type NativeBinding=Parameters<PerceptionRuntimeHost["open"]>[2];
type TargetReview={id:string;revision:number;visible:boolean;enabled:boolean;unique:boolean;unoccluded:boolean;focused:boolean;
  state?:string|number|boolean;effectObserved?:boolean};
type Step={kind:string;target?:string;text?:string;actionId:string;risk:string};
type DispatchContext={signal:AbortSignal;assertCurrent():void};
type InputProof={actionId:string;intentDigest:string;sourceGeneration:string};
export type TextInputPolicy={
  journalPath:string;existing:boolean;
  // Only a trusted application integration may attest focus, identity and the requested effect.
  inspect(frame:DesktopObservation,action?:InputProof):Promise<TargetReview>;
  current(id:string,revision:number):boolean;
  approve(step:Step):boolean;
};
type Driver={
  capabilities:{orderedCapture:true;independentObservation:true;focusDetection?:boolean};
  onInput?(listener:(event:{kind:"takeover"})=>void):()=>void;
  review?(request:{targetId?:string;action?:InputProof}):Promise<object>;
  input?:{
    kind:"desktop";journalPath:string;existing:boolean;maxTargetAgeMs:number;
    policy:{maxSteps:number;maxDeadlineMs:number;supported:["type"];approve(step:Step):"low"|undefined};
    current(step:Step):boolean;
    dispatch(step:Step,context:DispatchContext,before:()=>void):Promise<boolean>;
  };
  read(request:{signal:AbortSignal;targetId?:string}):Promise<Omit<DesktopObservation,"elements">>;
  close():void|Promise<void>;
};
export type CrossDeskConnect=(scope:VerifiedExecutionScope,generation:string,binding:NativeBinding)=>Driver;
type Access=Pick<PerceptionRuntimeGrant,"isolationDomain"|"taskRevision"|"budget"> & {text?:TextInputPolicy};
export type DesktopModel={
  approval?:ExecutionApproval;
  createHost(connect:CrossDeskConnect):PerceptionRuntimeHost;
  authorize(scope:VerifiedExecutionScope,source:Target):Promise<Access|undefined>;
  events:NonNullable<PerceptionRuntimeOptions["events"]>;
};

function revoked():never { throw new FactoryError("PERCEPTION_REVOKED","桌面观察授权已结束"); }

// A native rectangle supplies no object identity, click target, verified label or business effect.
// Preserve model indices. Correlate only unambiguous overlaps and keep structure-only objects.
export function mergeDesktopControls(page:object,controls:ControlGeometry[]) {
  const original=page as {objects?:Array<{box?:number[];role?:string}>};
  if (!Array.isArray(original.objects) || !controls.length) return page;
  const objects:object[]=[...original.objects];
  const visual=original.objects;
  const overlap=(a:number[],b:number[])=>{
    const intersection=Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*
      Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
    return intersection/((a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-intersection);
  };
  const matches=controls.map(c=>visual.slice(0,512).flatMap((o,index)=>
    o.box && o.box.length===4 && overlap(c.box,o.box)>=0.8?[index]:[]));
  for(const [i,control] of controls.entries()) {
    const candidates=matches[i];
    const index=candidates[0];
    const row=visual[index];
    const compatible=row && (!row.role || row.role==="unknown" || row.role===control.role);
    if (compatible && candidates.length===1 && matches.filter(m=>m.includes(index)).length===1) {
      objects[index]={...row,role:control.role,control:{...control},can_act:false};
    } else {
      objects.push({...control,source:"window",can_act:false,...(candidates.length && {conflict:true})});
    }
  }
  // A full MCU page repeats these optional defaults for every unannotated region.
  // Preserve indices, references, role, source and every non-default fact.
  const compact=objects.map(row=>{
    const r=row as {source?:string;sources?:number[];group?:number;inferred?:boolean;interacted?:boolean};
    if(r.source!=="vision" || !Array.isArray(r.sources) || r.sources.length || r.group!==0 ||
       r.inferred!==false || r.interacted!==false) return row;
    const {sources,group,inferred,interacted,...result}=r;
    return result;
  });
  return {...page,objects:compact};
}

function textDriver(driver:Driver,desktop:DesktopBinding,target:Target,access:TextInputPolicy,
  executing:()=>boolean,active:()=>Promise<boolean>,keep:(sample:DesktopObservation)=>void) {
  let stopped=false;
  let input:Awaited<ReturnType<DesktopBinding["open"]>>|undefined;
  let signal:((event:{kind:"takeover"})=>void)|undefined;
  let last:DesktopObservation|undefined,reviewed:TargetReview|undefined;
  let sent:{id:string;target:string;revision:number;sequence:number}|undefined;
  const release=driver.close;
  driver.onInput=listener=>{signal=listener;return ()=>{signal=undefined;};};
  driver.capabilities.focusDetection=true;
  const live=async()=>!stopped && await active() && !stopped;
  driver.read=async request=>{
    if (request.signal.aborted || !await live()) revoked();
    // Keep ordinary observation passive. Claim only while validating an approved plan.
    const validating=executing() && !!request.targetId;
    if (validating && !input) input=await desktop.open(target.sourceGeneration,target.authorityEpoch,live,()=>{
      if (!stopped) {stopped=true;signal?.({kind:"takeover"});}
    });
    const sample=input?await input.read():await desktop.observe(target.sourceGeneration,target.authorityEpoch,live);
    if(request.signal.aborted || !await live()) revoked();
    keep(sample);
    last=sample;
    reviewed=undefined;
    return {input:sample.input,independent:sample.independent,sourceSequence:sample.sourceSequence,
      sourceGeneration:sample.sourceGeneration};
  };
  driver.review=async request=>{
    if(!last || !await live())revoked();
    const info=await access.inspect(last,request.action);
    if(!/^[A-Za-z0-9_.:-]{1,100}$/.test(info.id) || !Number.isSafeInteger(info.revision) || info.revision<1 || !await live())revoked();
    reviewed=info;
    const valid=info.focused && info.visible && info.unique && info.enabled && info.unoccluded;
    const effect=!!request.action && sent?.id===request.action.actionId && info.effectObserved===true &&
      info.id===sent.target && info.revision===sent.revision && last.sourceSequence>sent.sequence && valid &&
      request.action.sourceGeneration===target.sourceGeneration;
    return {
      dependencies:{topologyRevision:1,objectDependencies:[{objectId:info.id,objectRevision:info.revision}],regionDependencies:[]},
      facts:{objects:{[info.id]:{exists:true,visible:info.visible,enabled:info.enabled,unique:info.unique,unoccluded:info.unoccluded}},
        ...(info.focused && {focus:info.id}),...(info.state!==undefined && {states:{[info.id]:{after:info.state}}})},
      targetValidated:request.targetId===info.id && valid,
      ...(effect && {proof:{...request.action,effectObserved:true,evidenceRefs:["frame-"+last.sourceSequence]}}),
    };
  };
  const current=(step:Step)=>{
    const source=desktop.source();
    return !!input && !stopped && !!reviewed && reviewed.focused && reviewed.visible && reviewed.unique && reviewed.enabled &&
      reviewed.unoccluded && step.target===reviewed.id && source?.sourceGeneration===target.sourceGeneration &&
      source.authorityEpoch===target.authorityEpoch && access.current(reviewed.id,reviewed.revision);
  };
  driver.input={kind:"desktop",journalPath:access.journalPath,existing:access.existing,maxTargetAgeMs:3000,
    policy:{maxSteps:1,maxDeadlineMs:10000,supported:["type"],approve:step=>step.kind==="type" && step.risk==="low" &&
      typeof step.text==="string" && step.text.length>0 && step.text.length<=256 && access.approve(step)?"low":undefined},
    current,async dispatch(step,context,before){
      if (!input || !last || !reviewed || !current(step) || !await live() || !step.text) revoked();
      const result=await input.dispatch({type:"text",text:step.text},()=>{
        context.assertCurrent();
        if(context.signal.aborted || !current(step)) revoked();
        before();
      });
      if(result)sent={id:step.actionId,target:reviewed.id,revision:reviewed.revision,sequence:last.sourceSequence};
      return result;
    },
  };
  driver.close=async()=>{stopped=true;await release();await input?.close();};
}

/** The default driver observes only. A text action needs an independent target resolver and approval. */
export function crossDeskMcu(model:DesktopModel):DesktopRuntimeFactory {
  return desktop=>{
    const authorize=async(scope:VerifiedExecutionScope):Promise<PerceptionRuntimeGrant|undefined>=>{
      const source=desktop.source();
      if (!source || scope.kind!=="desktop" || scope.surfaceId!==source.surfaceId) return;
      const access=await model.authorize(scope,source);
      if (!access || desktop.source()?.authorityEpoch!==source.authorityEpoch ||
          desktop.source()?.sourceGeneration!==source.sourceGeneration) return;
      const text=!!model.approval && !!access.text && isAbsolute(access.text.journalPath);
      return {sourceGeneration:source.sourceGeneration,controlDomain:source.controlDomain,authorityEpoch:source.authorityEpoch,
        taskRevision:access.taskRevision,isolationDomain:access.isolationDomain,budget:access.budget,sharingPolicy:"private",
        permissions:{observe:true,pixels:false,input:text,execute:text,persist:text,continuous:false,experience:false,annotate:false}};
    };
    const controls=new Map<string,Map<number,ControlGeometry[]>>();
    const executing=new Set<string>();
    const writers=new Map<string,TextInputPolicy>();
    const native=model.createHost((scope,generation,binding)=>{
      const {leaseId,grant}=binding;
      if (generation!==grant.sourceGeneration || controls.has(leaseId)) revoked();
      const cache=new Map<number,ControlGeometry[]>();
      controls.set(leaseId,cache);
      const keep=(sample:DesktopObservation)=>{
        cache.set(sample.sourceSequence,sample.elements);
        while(cache.size>4)cache.delete(cache.keys().next().value!);
      };
      const driver:Driver={
        capabilities:{orderedCapture:true,independentObservation:true},
        async read(request) {
          const live=async()=>{
            const current=await authorize(scope);
            return !request.signal.aborted && controls.get(leaseId)===cache &&
              !!current && canonicalJson(current)===canonicalJson(grant);
          };
          const {elements,...sample}=await desktop.observe(generation,grant.authorityEpoch,live);
          if (!await live()) revoked();
          cache.set(sample.sourceSequence,elements);
          while(cache.size>4)cache.delete(cache.keys().next().value!);
          return sample;
        },
        close(){controls.delete(leaseId);cache.clear();},
      };
      const policy=writers.get(leaseId),target=desktop.source();
      if(policy && target && target.sourceGeneration===generation && target.authorityEpoch===grant.authorityEpoch) {
        textDriver(driver,desktop,target,policy,()=>executing.has(leaseId),async()=>{
          const current=await authorize(scope);
          return !!current && canonicalJson(current)===canonicalJson(grant);
        },keep);
      }
      return driver;
    });
    const host:PerceptionRuntimeHost={
      async open(scope,generation,binding) {
        if (binding.grant.permissions.input) {
          const source=desktop.source();
          const access=source && await model.authorize(scope,source);
          if(!access?.text || !model.approval || access.taskRevision!==binding.grant.taskRevision)revoked();
          writers.set(binding.leaseId,access.text);
        }
        const session=await native.open(scope,generation,binding).catch(error=>{
          controls.delete(binding.leaseId);
          throw error;
        }).finally(()=>writers.delete(binding.leaseId));
        return {
          capabilities:session.capabilities,
          onEvent:session.onEvent?.bind(session),
          async observe(request,control){
            const observed=await session.observe(request,control);
            const sample=observed.snapshot;
            if(!sample || sample.sourceGeneration!==generation || !sample.sourceSequence ||
                sample.pendingChanges || sample.continuityGap || sample.reusedStructure) return observed;
            const geometry=controls.get(binding.leaseId)?.get(sample.sourceSequence);
            if(!geometry?.length)return observed;
            const snapshot:PerceptionRuntimeSnapshot={...sample,value:{...sample.value,
              page:mergeDesktopControls(sample.value.page,geometry)}};
            return {...observed,snapshot};
          },
          close:()=>session.close(),
          async execute(plan,control){
            if (!binding.grant.permissions.input || executing.has(binding.leaseId)) return {status:"denied"};
            executing.add(binding.leaseId);
            try { return await session.execute(plan,control); }
            finally { executing.delete(binding.leaseId); }
          },
          recover:()=>Promise.resolve({status:"denied"}),
        };
      },
    };
    return new PerceptionRuntime({host,authorize,events:model.events,approval:model.approval});
  };
}
