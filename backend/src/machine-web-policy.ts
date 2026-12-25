import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { compileResidentPolicy, residentRevision } from "./machine-lifecycle";
import { machineFailure, machineObject, webProbePath, type MachineRuntimeManifest } from "./machine-development-types";

export type WebLifecycle = {mode:"default"|"custom"; baseRef:string; revision:string; mrl?:string};
const invalid = ():never=>machineFailure("MACHINE_POLICY_INVALID","Web Machine 生命周期与已核准的检查项或规则版本不符");

/** The software declares GET paths. Only Foreman selects a rule. Both the
 * preview and the gateway resolve the same bounded graph without running
 * commands supplied by the policy or following redirects. */
export function webLifecycle(runtime:MachineRuntimeManifest, input:unknown, frozen=false) {
  const paths=runtime.healthProbes??{};
  if (!webProbePath(runtime.healthPath) || !machineObject(paths) || Object.keys(paths).length>24) return invalid();
  const approved=Object.fromEntries(Object.entries(paths).map(([name,path])=>{
    if (!/^[a-z][a-z0-9_]{0,47}$/.test(name)||!webProbePath(path)) return invalid();
    return [name,[path]];
  }));
  const raw=input===undefined ? {mode:"default"} : machineObject(input);
  if (!raw || Object.keys(raw).some(key=>!["mode","baseRef","revision","mrl"].includes(key))) return invalid();
  const {mode,baseRef,revision,mrl}=raw;
  if (mode!=="default" && mode!=="custom" || baseRef!==undefined && baseRef!==residentRevision ||
      mode==="default" && mrl!==undefined || mode==="custom" && typeof mrl!=="string") return invalid();
  const policy=compileResidentPolicy(mode==="default"?{mode}:{mode,baseRef,mrl},approved);
  const steps=policy.steps().map(step=>({...step,path:paths[step.hook]}));
  const source=typeof mrl==="string" ? mrl.replaceAll("\r\n","\n") : undefined;
  const digest=digestBytes(canonicalBytes(["mao.web-lifecycle/1",policy.revision,source??null,steps,runtime.healthPath]));
  if ((frozen && input!==undefined && (!revision || !baseRef)) || (revision!==undefined && revision!==digest)) return invalid();
  const lifecycle:WebLifecycle={mode,baseRef:residentRevision,revision:digest,...(source && {mrl:source})};
  const stages=[...new Set(["attached",...steps.map(step=>step.stage),"probe"])];
  function preview(frame?:unknown) {
    const event=machineObject(frame);
    if (frame!==undefined && (!event || typeof event.stage!=="string" || !stages.includes(event.stage)
        || typeof event.outcome!=="string" || !["ok","failed","cancelled","unknown"].includes(event.outcome)
        || Object.keys(event).length!==2)) return invalid();
    return {lifecycle,available:paths,steps,mandatory:runtime.healthPath,
      ...(event && {decision:policy.outcome(event.stage as string,event.outcome as "ok"|"failed"|"cancelled"|"unknown")})};
  }
  return {lifecycle,policy,preview};
}
