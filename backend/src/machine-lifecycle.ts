import source from "../../spec/mrl/machine/resident.mrl" with { type:"text" };
import { buildRuleProgram, parseRuleModule } from "../mrl/rules";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

const outcomes = ["ok","failed","cancelled","unknown"] as const;
type Outcome = typeof outcomes[number];
type Action = "probe"|"admit"|"inspect"|"drain"|"retire"|"backoff"|"quarantine"|"check";
type Owner = "supervisor"|"foreman";
type Decision = { action:Action; owner:Owner; seconds:number; target?:string };
type Probe = { command:string[]; seconds:number; hook:string };
const phases = ["attached","probe"] as const;
const baseline = new Map<string,Decision>();
const base = buildRuleProgram([{name:"machine/resident.mrl",source}]);
export const residentRevision = digestBytes(canonicalBytes(["mao.resident/1",source.replaceAll("\r\n","\n")]));
function invalid(reason:string, key?:string):never {
  throw new FactoryError("MACHINE_POLICY_INVALID","实例生命周期规则未通过检查",{reason,...(key && {key})});
}

function checked(key:string, rows:unknown[][], expected:Action) {
  const [action,owner,seconds] = rows[0] ?? [];
  if (rows.length!==1 || rows[0].length!==3 || action!==expected ||
      owner!==(["inspect","quarantine"].includes(expected)?"foreman":"supervisor") ||
      typeof seconds!=="number" || !Number.isSafeInteger(seconds) ||
      (["retire","admit"].includes(expected) ? seconds!==0 : seconds<1 || seconds>300)) invalid("counterexample",key);
  baseline.set(key,{action:expected,owner:owner as Owner,seconds});
}

for (const stage of phases) for (const outcome of outcomes) {
  const expected = outcome==="unknown"?"inspect":outcome!=="ok"?"drain":stage==="attached"?"probe":"admit";
  checked(stage+"/"+outcome,base.evaluate({observed:[[stage,outcome]],disposition:[]},256).rowsOf("next"),expected);
}
for (const intent of ["running","stopped"]) for (const evidence of ["absent","unknown"]) for (const budget of ["open","spent"]) {
  const expected = evidence==="unknown"?"inspect":intent==="stopped"?"retire":budget==="open"?"backoff":"quarantine";
  checked([intent,evidence,budget].join("/"),base.evaluate({observed:[],disposition:[[intent,evidence,budget]]},256).rowsOf("next"),expected);
}

const record = (value:unknown):value is Record<string,unknown> => !!value && typeof value==="object" && !Array.isArray(value);
const identifier = (value:unknown):value is string => typeof value==="string" && /^[a-z][a-z0-9_]{0,47}$/.test(value);

/** A bounded sublanguage. A custom rule may insert finite probes before the
 * mandatory health check. The host owns recovery, cancellation and stop. */
export function compileResidentPolicy(raw:unknown, approved:unknown = {}) {
  const decisions = new Map(baseline);
  const probes = new Map<string,Probe>();
  if (raw !== undefined && (!record(raw) || (raw.mode!=="default" && raw.mode!=="custom"))) invalid("mode");
  if (record(raw) && raw.mode === "default" && Object.keys(raw).length !== 1) invalid("unexpected_fields");
  if (record(raw) && raw.mode === "custom") {
    if (raw.baseRef!==residentRevision || typeof raw.mrl!=="string" || Buffer.byteLength(raw.mrl)>16384 ||
        Object.keys(raw).some(k=>!["mode","baseRef","mrl"].includes(k)) || !record(approved)) invalid("base_or_size");
    const text = raw.mrl;
    const name = "machine/custom.mrl";
    try {
      const module = parseRuleModule(text,name);
      if (module.relations.length!==1 || module.relations[0].name!=="step" || module.relations[0].input ||
          module.relations[0].columns.map(c=>c.type).join("/")!=="string/string/string/int" ||
          !module.rules.length || module.rules.length>24 || module.rules.some(rule=>rule.relation!=="step" ||
            rule.body.length || rule.head.some(term=>term.kind!=="expression" || term.ast.kind!=="literal"))) invalid("static_steps_only");
      const program = buildRuleProgram([{name,source:text}]);
      if (program.warnings.length) invalid("policy_warning");
      const rows = program.evaluate({},256).rowsOf("step");
      if (rows.length!==module.rules.length) invalid("duplicate");
      for (const [stage,hook,target,seconds] of rows) {
        if (!identifier(stage) || !identifier(hook) || !identifier(target) || stage==="probe" ||
            (stage!=="attached" && !stage.startsWith("check_")) || (target!=="probe" && !target.startsWith("check_")) ||
            typeof seconds!=="number" || !Number.isSafeInteger(seconds) || seconds<1 || seconds>60 ||
            !Object.hasOwn(approved,hook)) invalid("step");
        const argv = approved[hook];
        if (probes.has(stage) || !Array.isArray(argv) || !argv.length || argv.length>64 ||
            argv.some(item=>typeof item!=="string" || item.length>2048 || item.includes("\0")) || !argv[0]) invalid("hook_or_conflict",stage);
        probes.set(stage,{command:[...argv],seconds,hook});
        decisions.set(stage+"/ok",{action:"check",owner:"supervisor",seconds,target});
        for (const outcome of ["failed","cancelled","unknown"]) decisions.set(stage+"/"+outcome,baseline.get("probe/"+outcome)!);
      }
      let stage = "attached", remaining = 180;
      const visited = new Set<string>();
      while (stage!=="probe") {
        const step = probes.get(stage);
        if (!step || visited.has(stage)) invalid("cycle_or_missing",stage);
        visited.add(stage);
        remaining -= step.seconds;
        if (remaining<0) invalid("budget",stage);
        stage = decisions.get(stage+"/ok")!.target!;
      }
      if (visited.size!==probes.size) invalid("unreachable");
    } catch (error) {
      if (error instanceof FactoryError) throw error;
      invalid("invalid_mrl");
    }
  }
  // Keep deployed Registry revisions stable. The original digest identifies
  // the resolved command and budget, independent of the hook's display name.
  const resolved = Array.from(probes,([stage,{command,seconds}])=>[stage,{command,seconds}]);
  const revision = probes.size ? digestBytes(canonicalBytes([residentRevision,Array.from(decisions),resolved])) : residentRevision;
  function decide(key:string) {
    const result = decisions.get(key);
    if (!result) return invalid("unknown_frame",key);
    return {...result};
  }
  return {
    revision,
    steps() {
      const steps = [];
      let stage="attached";
      while (probes.has(stage)) {
        const {hook,seconds}=probes.get(stage)!;
        const target=decide(stage+"/ok").target!;
        steps.push({stage,hook,seconds,target});
        stage=target;
      }
      return steps;
    },
    outcome: (stage:string,outcome:Outcome)=>decide(stage+"/"+outcome),
    disposition: (desired:"running"|"stopped",evidence:"absent"|"unknown",spent:boolean)=>
      decide([desired,evidence,spent?"spent":"open"].join("/")),
    async run(check:(name:string, command:string[], timeoutMs:number)=>Promise<boolean>,current:()=>Promise<boolean>) {
      let stage = "attached";
      for (let left=probes.size+1;left>0;left--) {
        const next = decide(stage+"/ok");
        if (!await current()) return decide(stage+"/cancelled");
        if (next.action==="probe") return next;
        const probe = probes.get(stage);
        if (next.action!=="check" || !probe || !next.target) return invalid("unknown_step",stage);
        if (!await check(stage,[...probe.command],probe.seconds*1000)) return decide(stage+"/failed");
        stage = next.target;
        if (stage==="probe") return {...baseline.get("attached/ok")!};
      }
      return invalid("budget");
    },
  };
}
