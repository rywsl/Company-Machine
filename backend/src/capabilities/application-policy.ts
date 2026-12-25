import source from "../../../spec/mrl/machine/application.mrl" with { type:"text" };
import { buildRuleProgram } from "../../mrl/rules";
import { canonicalBytes, digestBytes } from "../legacy/foundation";
import { check } from "./common";

const gates=["approved","human","revoked","disabled","unavailable"] as const;
const actions={
  offline:["retry","supervisor",10], repeated:["inspect","operator",15], managed_off:["configure","operator",30],
  online:["verify","operator",15], verified:["operate","operator",20], mismatch:["hold","foreman",120],
  uncertain:["reconcile","operator",15], unresolved:["escalate","foreman",60],
} as const;
export type AppGate=typeof gates[number];
export type AppSignal=keyof typeof actions;
type Decision=typeof actions[AppSignal];

export function compileApplicationPolicy(text:string) {
  const program=buildRuleProgram([{name:"machine/application.mrl",source:text}]);
  check(!program.warnings.length,"APPLICATION_POLICY_INVALID");
  const table=new Map<string,Decision>();
  for(const gate of gates) for(const signal of Object.keys(actions) as AppSignal[]) for(const budget of ["available","spent"]){
    const frame=[gate,signal,budget];
    const expected=gate!=="approved"?actions.mismatch:signal==="managed_off" && budget==="spent"?actions.unresolved:actions[signal];
    const rows=program.evaluate({observed:[frame]},256).rowsOf("decision");
    check(rows.length===1 && rows[0].length===3 && expected.every((v,i)=>v===rows[0][i]),"APPLICATION_POLICY_COUNTEREXAMPLE",frame.join("/"));
    table.set(frame.join("/"),rows[0] as unknown as Decision);
  }
  const revision=digestBytes(canonicalBytes(["mao.app-mcp/1",text.replaceAll("\r\n","\n")]));
  return {revision, size:table.size, decide(gate:AppGate,signal:AppSignal,remaining:number){
    check(Number.isSafeInteger(remaining) && remaining>=0 && remaining<=2,"APPLICATION_BUDGET_INVALID");
    const key=[gate,signal,remaining?"available":"spent"].join("/");
    const decision=table.get(key);
    check(decision,"APPLICATION_OBSERVATION_INVALID");
    const [action,owner,seconds]=decision;
    return {action,owner,seconds};
  }};
}
export const applicationPolicy=compileApplicationPolicy(source);
