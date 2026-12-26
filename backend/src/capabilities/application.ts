import { checkboxState,type CheckboxEnable,type DesktopApplicationBinding,type LocalDesktop } from "../crossdesk-local";
import type { BrowserInput } from "../managed-browser";
import { canonicalBytes, digestBytes } from "../legacy/foundation";
import { check, Fault, obj, own, safeName, timed, validate, type Action, type Obj, type Provider, type Source } from "./common";
import { applicationPolicy, type AppGate, type AppSignal } from "./application-policy";
import { mcp } from "./mcp";
import type { Mcp2CliCatalogBridge } from "../mcp2cli-ledger";

type Desktop=ReturnType<LocalDesktop["applicationBinding"]>;
type Scope={businessSystemId:string;operatorId:string;machineId:string;unitRunId:string;attempt:number};
type Target=NonNullable<ReturnType<Desktop["source"]>>;
type Observation=Awaited<ReturnType<Awaited<ReturnType<Desktop["open"]>>["read"]>>;
export type ApplicationRecipe={
  // The host binds a reviewed recipe to the application, document, deployment and tool signatures.
  revision:string; contract:string; identity:{name:string;input:Obj;expected:Obj};
  authorize:(step:"operate"|"inspect"|"configure",target:Target)=>Promise<AppGate>;
  inspect:(frame:Observation)=>Promise<"enabled"|"managed_off"|"unknown"|"disabled">;
  enable: BrowserInput|CheckboxEnable;
  // The named read-only tool must return a receipt bound to the exact approved input.
  lookup?:{name:string;key:string};
  /** Resolve a reviewed application MCP catalog through the CrossDesk host pipe. */
  crossdeskApplicationId?: string;
  /** Optional trusted provider used to populate the CrossDesk host bridge. */
  provider?:()=>Promise<Provider>;
};
export type ApplicationResolver=(scope:Scope,source:Readonly<Source>)=>ApplicationRecipe|undefined;
export type ApplicationHost={desktop:Desktop;resolve:ApplicationResolver;desktopForMachine?:(machineId:string)=>DesktopApplicationBinding|undefined};
type Context={remaining:number;pendingChanges:string[];confirmPending:(ids:string[])=>Promise<number>;
  reserve:(remaining:number)=>Promise<()=>Promise<void>>;host:ApplicationHost;scope:Scope;active:()=>Promise<void>;record:(data:Obj)=>Promise<void>;
  execution?:{bridge:Mcp2CliCatalogBridge;owner:string}};
const hash=(v:unknown)=>digestBytes(canonicalBytes(v));
const offline=(cause:unknown)=>cause instanceof Fault &&
  (["MCP_EOF","TIMEOUT","TRANSPORT_ERROR"].includes(cause.code) || cause.code==="HTTP_ERROR" && ["502","503","504"].includes(cause.detail??""));

export function applicationContract(actions:Action[]) {
  return hash(actions.map(a=>[a.name,a.input,JSON.parse(JSON.stringify(a.binding??null))])
    .sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0));
}

// Serialize repair and production for one authenticated desktop across independently opened catalogs.
const lanes=new WeakMap<Desktop,Promise<void>>();
function exclusive<T>(desktop:Desktop,fn:()=>Promise<T>) {
  const work=(lanes.get(desktop)??Promise.resolve()).then(fn);
  lanes.set(desktop,work.then(()=>{},()=>{}));
  return work;
}

export async function applicationProvider(source:Source,context:Context):Promise<Provider> {
  const {host,scope,active,record}=context;
  const selectedDesktop=host.desktopForMachine ? host.desktopForMachine(source.machine) : host.desktop;
  if (!selectedDesktop) throw new Fault("APPLICATION_MACHINE_UNAVAILABLE");
  const desktop=selectedDesktop;
  const plan=source.application;
  const recipe=host.resolve(scope,source);
  const original=desktop.source();
  check(plan && recipe && recipe.revision===plan.revision && original && safeName(recipe.identity.name)
    && /^sha256:[a-f0-9]{64}$/.test(recipe.contract),"APPLICATION_NOT_APPROVED");
  const probe=structuredClone(recipe.identity);
  const approved=hash([recipe.revision,recipe.contract,probe,recipe.lookup??null,recipe.enable,recipe.crossdeskApplicationId??null]);
  const enable=structuredClone(recipe.enable);
  function verifySetting(observation:Observation,expected:boolean) {
    if (enable.type==="enable_checkbox")
      check(checkboxState(observation.elements,enable.box)===expected,"APPLICATION_SETTING_UNKNOWN");
  }
  check(!own(source.allow,probe.name) || source.allow[probe.name].effect==="read","APPLICATION_PROBE_INVALID");
  const local:Source={...source,allow:{...source.allow,[probe.name]:{effect:"read",surface:"cli"}}};
  const lookup=recipe.lookup && {...recipe.lookup};
  if (lookup) {
    check(safeName(lookup.name) && safeName(lookup.key) && !own(source.allow,lookup.name) && lookup.name!==probe.name,
      "APPLICATION_LOOKUP_INVALID");
    local.allow[lookup.name]={effect:"read",surface:"cli"};
  }
  let epoch=original.authorityEpoch;
  let current:Provider|undefined;
  let closed=false;
  let registeredCrossdeskApplicationId:string|undefined;
  let registeredBridge:Provider|undefined;
  const closedProviders=new WeakSet<object>();
  const closeProvider=async(provider?:Provider)=>{
    if (!provider || closedProviders.has(provider)) return;
    closedProviders.add(provider);
    try { await provider.close?.(); } catch { /* cleanup must not mask the primary failure */ }
  };
  const clearRegisteredProvider=async()=>{
    const bridge=registeredBridge;
    const applicationId=registeredCrossdeskApplicationId;
    registeredBridge=undefined;
    registeredCrossdeskApplicationId=undefined;
    if (applicationId && desktop.clearApplicationProvider) {
      try { desktop.clearApplicationProvider(applicationId); } catch { /* cleanup must not mask the primary failure */ }
    }
    await closeProvider(bridge);
  };
  // Persist the slot before input. A lost setting receipt blocks further configuration.
  let remaining=context.remaining;
  let pendingChanges=[...context.pendingChanges];
  let confirm:(()=>Promise<void>)|undefined;
  async function gate(step:"operate"|"inspect"|"configure"):Promise<AppGate> {
    await active();
    const target=desktop.source();
    if (closed || !target || target.sourceGeneration!==original!.sourceGeneration ||
        epoch!==target.authorityEpoch) return "unavailable";
    const live=host.resolve(scope,source);
    if (!live || hash([live.revision,live.contract,live.identity,live.lookup??null,live.enable,live.crossdeskApplicationId??null])!==approved) return "revoked";
    const result=await timed(live.authorize(step,target),4000);
    const after=desktop.source();
    return !closed && after?.sourceGeneration===target.sourceGeneration && after.authorityEpoch===epoch ? result : "unavailable";
  }
  async function decide(signal:AppSignal,step:"operate"|"inspect"|"configure"="operate") {
    const visibility=await gate(step);
    const decision=applicationPolicy.decide(visibility,signal,remaining);
    await record({...decision,signal,gate:visibility,policy:applicationPolicy.revision,source:source.id,
      recipe:plan!.revision,domain:original!.controlDomain,mode:step,remaining});
    check(decision.action!=="hold","APPLICATION_HELD");
    check(decision.action!=="escalate","APPLICATION_REVIEW_REQUIRED");
    return decision;
  }
  const action=(provider:Provider,name:string)=>{
    const found=provider.actions.filter(item=>item.name===name);
    check(found.length===1,"APPLICATION_SCHEMA_CHANGED");
    return found[0];
  };
  async function identity(provider:Provider) {
    check(applicationContract(provider.actions)===recipe!.contract,"APPLICATION_SCHEMA_CHANGED");
    if (lookup) {
      const schema=action(provider,lookup.name).binding;
      check(obj(schema) && schema.readOnly===true,"APPLICATION_LOOKUP_INVALID");
    }
    const read=action(provider,probe.name);
    check(obj(read.binding) && read.binding.readOnly===true,"APPLICATION_PROBE_INVALID");
    validate(probe.input,read.input);
    check(await gate("operate")==="approved","APPLICATION_HELD");
    const reply=await read.invoke(probe.input);
    if (!obj(reply) || !obj(reply.structuredContent) || hash(reply.structuredContent)!==hash(probe.expected)) {
      await decide("mismatch");
      throw new Fault("APPLICATION_IDENTITY_MISMATCH");
    }
  }
  async function connect() {
    check(await gate("operate")==="approved","APPLICATION_HELD");
    const crossdeskApplicationId = recipe!.crossdeskApplicationId
      ?? (!source.url && !source.argv && source.application ? recipe!.identity.name : undefined);
    let bridge:Provider|undefined;
    let next:Provider|undefined;
    try {
      await clearRegisteredProvider();
      if (crossdeskApplicationId && desktop.applicationCatalog && desktop.registerApplicationProvider) {
        bridge = recipe!.provider ? await recipe!.provider() : source.url || source.argv ? await mcp(local) : undefined;
        if (bridge) {
          desktop.registerApplicationProvider(crossdeskApplicationId, bridge, recipe!.revision, original!.sourceGeneration);
          registeredCrossdeskApplicationId=crossdeskApplicationId;
          registeredBridge=bridge;
        }
      }
      next=crossdeskApplicationId && desktop.applicationCatalog
        ? await desktop.applicationCatalog.provider(crossdeskApplicationId)
        : await mcp(local);
      const decision=await decide("online");
      check(decision.action==="verify","APPLICATION_POLICY_INVALID");
      const connected=next;
      check(connected,"APPLICATION_SCHEMA_CHANGED");
      await desktop.operate(original!.sourceGeneration,epoch,()=>identity(connected));
      current=connected;
      next=undefined;
    } catch (error) {
      await closeProvider(next);
      if (bridge !== registeredBridge) await closeProvider(bridge);
      await clearRegisteredProvider();
      throw error;
    }
  }
  async function reconcilePending() {
    if (!pendingChanges.length) return;
    const decision=await decide("uncertain","inspect");
    check(decision.action==="reconcile","APPLICATION_POLICY_INVALID");
    // A pending receipt only authorizes observation. Do not even acquire a
    // transient input grant, or disturb other readers' desktop generation.
    const live=async()=>await gate("inspect")==="approved";
    const observation=await desktop.observe(original!.sourceGeneration,epoch,live);
    const setting=await timed(recipe!.inspect(observation),decision.seconds*1000);
    check(await live(),"APPLICATION_HELD");
    if(setting!=="enabled") {
      await decide("unresolved","inspect");
      throw new Fault("APPLICATION_REVIEW_REQUIRED");
    }
    verifySetting(observation,true);
    remaining=await desktop.operate(original!.sourceGeneration,epoch,async()=>{
      check(await gate("inspect")==="approved","APPLICATION_HELD");
      await active();
      check(await gate("inspect")==="approved","APPLICATION_HELD");
      return context.confirmPending(pendingChanges);
    });
    pendingChanges=[];
    await record({action:"confirm_pending",signal:"uncertain",status:"verified",source:source.id,
      recipe:plan!.revision,domain:original!.controlDomain,policy:applicationPolicy.revision});
  }
  async function repair() {
    const decision=await decide("repeated","inspect");
    check(decision.action==="inspect","APPLICATION_POLICY_INVALID");
    let revoked=false,writing=false;
    const live=async()=>!revoked && await gate(writing?"configure":"inspect")==="approved";
    const agent=await desktop.open(original!.sourceGeneration,epoch,live,()=>{revoked=true;});
    try {
      const before=await agent.read();
      const setting=await timed(recipe!.inspect(before),decision.seconds*1000);
      if (setting==="disabled") throw new Fault("APPLICATION_DISABLED");
      if (setting!=="managed_off") {await decide("unresolved");return;}
      verifySetting(before,false);
      const change=await decide("managed_off","configure");
      check(change.action==="configure" && !revoked && await live(),"APPLICATION_HELD");
      writing=true;
      await active();
      confirm=await context.reserve(remaining);
      remaining--;
      await timed(agent.dispatch(enable,()=>{if (revoked) throw new Fault("APPLICATION_HELD");}),change.seconds*1000);
      const after=await agent.read();
      verifySetting(after,true);
      check(await timed(recipe!.inspect(after),decision.seconds*1000)==="enabled","APPLICATION_SETTING_UNKNOWN");
    } finally {
      await agent.close();
    }
    const next=desktop.source();
    check(next && next.sourceGeneration===original!.sourceGeneration && next.authorityEpoch===epoch+1,"APPLICATION_HELD");
    epoch=next.authorityEpoch;
  }
  async function recover() {
    await reconcilePending();
    const previous=current;
    current=undefined;
    await clearRegisteredProvider();
    await closeProvider(previous);
    try {await connect();return;}
    catch(error) { if (!offline(error)) throw error; }
    const retry=await decide("offline");
    check(retry.action==="retry","APPLICATION_POLICY_INVALID");
    await new Promise(resolve=>setTimeout(resolve,100));
    try {await connect();return;}
    catch(error) { if (!offline(error)) throw error; }
    check(!confirm,"APPLICATION_SETTING_UNKNOWN");
    await repair();
    await connect();
    if (confirm) {
      await (confirm as ()=>Promise<void>)();
      confirm=undefined;
    }
  }
  async function reconcile(name:string,input:Obj) {
    const decision=await decide("uncertain");
    check(decision.action==="reconcile" && lookup && own(input,lookup.key) && safeName(input[lookup.key]),"EFFECT_UNKNOWN");
    await recover();
    const selected=current!;
    return desktop.operate(original!.sourceGeneration,epoch,async()=>{
      await identity(selected);
      const read=action(selected,lookup.name);
      const args={[lookup.key]:input[lookup.key]};
      validate(args,read.input);
      check(await gate("operate")==="approved","APPLICATION_HELD");
      const reply=await read.invoke(args);
      const receipt=obj(reply) && reply.structuredContent;
      check(obj(receipt) && receipt.state==="applied" && receipt.key===input[lookup.key] &&
        receipt.requestDigest===hash([name,input]) && obj(receipt.identity) && hash(receipt.identity)===hash(probe.expected) &&
        obj(receipt.result) && Array.isArray(receipt.result.content) && !receipt.result.isError,"EFFECT_UNKNOWN");
      return receipt.result;
    });
  }
  async function invoke(name:string,input:Obj,permit?:string,invocationContext?:{revision?:string;sourceGeneration?:string}) {
    check(current && !closed,"APPLICATION_HELD");
    const write=source.allow[name].effect==="write";
    check(!write || !!permit,"WRITE_REQUIRES_APPROVAL");
    if (write && lookup) check(own(input,lookup.key) && safeName(input[lookup.key]),"APPLICATION_LOOKUP_INVALID");
    const send=async()=>{
      const selected=current!;
      return desktop.operate(original!.sourceGeneration,epoch,async()=>{
        await identity(selected);
        const decision=await decide("verified");
        check(decision.action==="operate" && await gate("operate")==="approved","APPLICATION_HELD");
        return action(selected,name).invoke(input,permit);
      });
    };
    const execute=async()=>{
      try {return await send();}
      catch(error) {
        if (!offline(error)) throw error;
        if (write) return reconcile(name,input);
        await recover();
        return send();
      }
    };
    const writeRequest = source.allow[name].effect === "write" && permit;
    if (writeRequest && context.execution) {
      const result = await context.execution.bridge.call({
        requestId: permit, sourceId: source.id, machineId: source.machine,
        sourceGeneration: invocationContext?.sourceGeneration ?? original!.sourceGeneration,
        actionId: `${source.id}.${name}`, surface: source.allow[name].surface,
        revision: invocationContext?.revision ?? plan!.revision, input,
        owner: context.execution.owner,
      }, execute);
      return result.value;
    }
    return execute();
  }
  const close=async()=>{closed=true;await clearRegisteredProvider();await closeProvider(current);current=undefined;};
  try {
    await exclusive(desktop,recover);
    const actions=Object.keys(source.allow).map(name=>{
      const originalAction=action(current!,name);
      const keyed=source.allow[name].effect==="write" && lookup;
      if (keyed) check(originalAction.input.required?.includes(keyed.key) &&
        originalAction.input.properties?.[keyed.key]?.type==="string","APPLICATION_LOOKUP_INVALID");
      return {...originalAction,binding:{tool:originalAction.binding,recipe:plan.revision,contract:recipe.contract,policy:applicationPolicy.revision},
        ...(keyed && {
          effectId:(input:Obj)=>{
            check(own(input,keyed.key) && safeName(input[keyed.key]),"APPLICATION_LOOKUP_INVALID");
            return hash(["mao.application-effect/1",scope.businessSystemId,probe.expected,name,input[keyed.key]]);
          },
          reconcile:(input:Obj)=>exclusive(desktop,()=>reconcile(name,input)),
        }),
        invoke:(input:Obj,permit?:string,invocationContext?:{revision?:string;sourceGeneration?:string})=>
          exclusive(desktop,()=>invoke(name,input,permit,invocationContext))};
    });
    return {actions,close};
  } catch(error) { await close();throw error; }
}
