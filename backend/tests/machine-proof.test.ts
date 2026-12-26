import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildRuleProgram } from "../mrl/rules";
import { scriptBoundary } from "../src/script-boundary";
import { assertAuthorRepairResponsibility, compileScriptResponsibility, scriptResponsibility } from "../src/script-responsibility";

// Derive the domain separately so deleting an input from the runtime breaks the proof binding.
function exportDecisions() {
  const source = readFileSync("spec/mrl/machine/script-boundary.mrl", "utf8");
  const program = buildRuleProgram([{ name: "machine/script-boundary.mrl", source }]);
  const lines = ["-- Revision " + scriptBoundary.revision];
  for (const origin of ["current","other","foreman","missing"] as const) {
    for (const trigger of ["transient","fault","unknown"] as const) {
      for (const retries of ["open","spent"] as const) for (const repairs of ["open","spent"] as const) {
        const frame: Parameters<typeof scriptBoundary.decide>[0] = [origin, trigger, retries, repairs];
        const rows = program.evaluate({ frame: [frame] }, 256).rowsOf("decision");
        const { action, responsible, claimSeconds } = scriptBoundary.decide(frame);
        expect(rows).toEqual([[action, responsible, claimSeconds]]);
        const key = frame.map(x => x === "open" ? ".openBudget" : "." + x).join(", ");
        lines.push(`  | ${key} => [⟨.${action}, .${responsible}, ${claimSeconds}⟩]`);
      }
    }
  }
  expect(lines.length).toBe(scriptBoundary.size + 1);
  return lines.join("\n");
}

test("the shipped Lean decision table is exactly the one evaluated and dispatched by MAO", { timeout: 60_000 }, () => {
  const path = "spec/mrl/machine/ScriptBoundary.lean";
  const proof = readFileSync(path, "utf8").replaceAll("\r\n","\n");
  const body = /-- BEGIN TABLE\n([\s\S]+?)\n-- END TABLE/.exec(proof)?.[1];
  expect(body).toBe(exportDecisions());
  expect(proof).not.toMatch(/\b(sorry|admit|axiom|native_decide|unsafe|partial|skipKernelTC)\b/);
  // No new toolchain dependency for Bun users. With LEAN_EXE set, fail if the proof or the negative control fails.
  if (!process.env.LEAN_EXE) return;
  const lean = process.env.LEAN_EXE;
  const result = Bun.spawnSync([lean, "--trust=0", path], { stdout:"pipe", stderr:"pipe" });
  expect(result.exitCode).toBe(0);
  const log = new TextDecoder().decode(result.stdout);
  expect(log).not.toContain("sorryAx");
  for (const name of ["exact_decision","total_unique","guarded","retry_bounded"]) {
    expect(log).toContain("'MAO.ScriptBoundary." + name + "'");
  }
  const changed = proof.replace("[⟨.reconcile, .author, 60⟩]", "[⟨.retry, .author, 0⟩]");
  expect(changed).not.toBe(proof);
  const rejected = Bun.spawnSync([lean, "--trust=0", "--stdin"], {
    stdin: new TextEncoder().encode(changed), stdout:"pipe", stderr:"pipe",
  });
  expect(rejected.exitCode).not.toBe(0);
  expect(new TextDecoder().decode(rejected.stdout)).toContain("Trigger.unknown");
});

test("script responsibility routes authored, unavailable and Foreman-owned paths", () => {
  const text = readFileSync("spec/mrl/machine/responsibility.mrl", "utf8");
  const policy = compileScriptResponsibility(text.replaceAll("\r\n", "\n"));
  expect(policy.revision).toBe(scriptResponsibility.revision);
  const base = {
    release: "release-1", entry: "main.ts", origin: "origin-1",
    businessForeman: { actor: "foreman-1", context: "business-1" }, phase: "initial", assessed: "publish",
  };
  expect(policy.decide({ ...base, authored: { role: "operator", actor: "operator-1", context: "ctx-1" }, contextState: "resume" }))
    .toMatchObject({ boundary: "exit", role: "operator", actor: "operator-1", context: "ctx-1", dispatch: "resume" });
  expect(policy.decide({ ...base, authored: { role: "operator", actor: "operator-1", context: "ctx-1" }, contextState: "unavailable" }))
    .toMatchObject({ role: "foreman", actor: "foreman-1", context: "business-1", dispatch: "escalate" });
  expect(policy.decide({ ...base, authored: { role: "foreman", actor: "foreman-1", context: "ctx-foreman" }, contextState: "unavailable" }))
    .toMatchObject({ role: "foreman", actor: "foreman-1", context: "business-1", dispatch: "foreman_inbox" });
  expect(() => policy.decide({ ...base, authored: { role: "guest", actor: "guest-1", context: "ctx" }, contextState: "resume" }))
    .toThrow("SCRIPT_RESPONSIBILITY_INVALID_FRAME");
});

test("script responsibility compilation rejects a policy that omits an entire phase", () => {
  const text = readFileSync("spec/mrl/machine/responsibility.mrl", "utf8");
  const missingContain = text.replace(/responsibility\("foreman", F, K, "contain"\)[^\n]*\n/, "");
  expect(() => compileScriptResponsibility(missingContain)).toThrow("SCRIPT_RESPONSIBILITY_INCOMPLETE_DOMAIN");
});

test("author repair is admitted only by the compiled responsibility policy", () => {
  expect(assertAuthorRepairResponsibility({
    originId: "origin-1", release: "release-1", entry: "main.ts", operatorId: "operator-1",
    contextRef: "ctx-1", businessForeman: "foreman-1",
  })).toMatchObject({ boundary: "inside", role: "operator", actor: "operator-1", context: "ctx-1", dispatch: "script" });
});

import { compileResidentPolicy } from "../src/machine-lifecycle";

test("resident startup and stop rules match the Lean table and a stopped restart fails kernel checking", {timeout:60_000}, async()=>{
  const policy=compileResidentPolicy(undefined);
  const text=readFileSync("spec/mrl/machine/resident.mrl","utf8");
  const program=buildRuleProgram([{name:"machine/resident.mrl",source:text}]);
  const lines=["def startup : Stage → Outcome → Decision"];
  const row=(keys:string[],decision:{action:string;owner:string;seconds:number},actual:unknown[][])=>{
    const {action,owner,seconds}=decision;
    expect(actual).toEqual([[action,owner,seconds]]);
    lines.push("  | "+keys.map(key=>"."+key).join(", ")+" => ⟨."+action+", ."+owner+", "+seconds+"⟩");
  };
  for(const stage of ["attached","probe"]) for(const event of ["ok","failed","cancelled","unknown"] as const) {
    row([stage,event],policy.outcome(stage,event),program.evaluate({observed:[[stage,event]],disposition:[]},256).rowsOf("next"));
  }
  lines.push("def disposition : Intent → Evidence → Budget → Decision");
  for(const intent of ["running","stopped"] as const) for(const evidence of ["absent","unknown"] as const)
    for(const budget of ["open","spent"] as const) {
      row([intent,evidence,budget==="open"?"available":budget],policy.disposition(intent,evidence,budget==="spent"),
        program.evaluate({observed:[],disposition:[[intent,evidence,budget]]},256).rowsOf("next"));
    }
  const path="spec/mrl/machine/Resident.lean";
  const proof=readFileSync(path,"utf8").replaceAll("\r\n","\n");
  expect(proof.split("-- BEGIN RESIDENT TABLE\n")[1].split("\n-- END RESIDENT TABLE")[0]).toBe(lines.join("\n"));
  expect(proof).not.toMatch(/\b(sorry|admit\s*\(|axiom|native_decide|unsafe|partial|skipKernelTC)\b/);
  const lean=process.env.LEAN_EXE;
  if(!lean)return;
  const checked=Bun.spawnSync([lean,"--trust=0",path]);
  expect(checked.exitCode).toBe(0);
  const log=new TextDecoder().decode(checked.stdout);
  for(const name of ["only_after_probe","retry_guard","unknown_stays_owned","custom_checks"])expect(log).toContain("MAO.Resident."+name);
  expect(log).not.toContain("sorryAx");
  const broken=proof.replace(".stopped, .absent, .available => ⟨.retire", ".stopped, .absent, .available => ⟨.backoff");
  expect(broken).not.toEqual(proof);
  const rejected=Bun.spawnSync([lean,"--trust=0","--stdin"],{stdin:new TextEncoder().encode(broken)});
  expect(rejected.exitCode).not.toBe(0);
  expect(new TextDecoder().decode(rejected.stdout)).toContain("Intent.stopped");
});

import { applicationPolicy,compileApplicationPolicy } from "../src/capabilities/application-policy";

test("Lean and runtime agree on all application guards and reject an unsafe recovery",{timeout:60000},async()=>{
  const path="spec/mrl/machine/Application.lean";
  const text=readFileSync("spec/mrl/machine/application.mrl","utf8");
  const program=buildRuleProgram([{name:"machine/application.mrl",source:text}]);
  const rows:string[]=[];
  for(const gate of ["approved","human","revoked","disabled","unavailable"] as const) {
    for(const signal of ["offline","repeated","managed_off","online","verified","mismatch","uncertain","unresolved"] as const)
      for(const budget of ["available","spent"]) {
        const frame=[gate,signal,budget];
        const {action,owner,seconds}=applicationPolicy.decide(gate,signal,budget==="spent"?0:1);
        expect(program.evaluate({observed:[frame]},256).rowsOf("decision")).toEqual([[action,owner,seconds]]);
        rows.push("  | "+frame.map(s=>"."+s).join(", ")+" => ⟨."+action+", ."+owner+", "+seconds+"⟩");
      }
  }
  expect(rows).toHaveLength(applicationPolicy.size);
  const proof=readFileSync(path,"utf8").replaceAll("\r\n","\n");
  expect(proof.split("-- BEGIN APP TABLE\n")[1].split("\n-- END APP TABLE")[0]).toBe(rows.join("\n"));
  expect(proof).not.toMatch(/\b(sorry|admit|axiom|native_decide|unsafe|partial|skipKernelTC)\b/);
  expect(()=>compileApplicationPolicy(text.replace('decision("reconcile"','decision("operate"'))).toThrow("APPLICATION_POLICY_COUNTEREXAMPLE");
  expect(()=>compileApplicationPolicy(text.replace(/decision\("hold".+G != "approved"\./,""))).toThrow();
  expect(()=>applicationPolicy.decide("approved","managed_off",-1)).toThrow();
  const lean=process.env.LEAN_EXE;
  if(!lean)return;
  const result=Bun.spawnSync([lean,"--trust=0",path],{stdout:"pipe",stderr:"pipe"});
  expect(result.exitCode).toBe(0);
  for(const theorem of ["configure_iff","production_iff","no_replay","bounded"]){
    expect(new TextDecoder().decode(result.stdout)).toContain("'MAO.Application."+theorem+"' does not depend on any axioms");
  }
  const changed=proof.replace("⟨.reconcile, .operator, 15⟩","⟨.operate, .operator, 15⟩");
  expect(changed).not.toBe(proof);
  const rejected=Bun.spawnSync([lean,"--trust=0","--stdin"],{stdin:new TextEncoder().encode(changed),stdout:"pipe",stderr:"pipe"});
  expect(rejected.exitCode).not.toBe(0);
  expect(new TextDecoder().decode(rejected.stdout)).toContain("Signal.uncertain");
});
