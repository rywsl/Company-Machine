import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiMessageHeader, apiMessageKey, localizedApiMessage } from "../../shared/api-messages";
import { locales } from "../../shared/locales";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { graphReadRequired } from "../src/production-coordination";
import { architectureGraphConflict, staleGraphConflict } from "../src/business-graph-authority";

test("release and concurrency responses retain diagnostic IDs and localize all nine variants",async()=>{
  const releaseMessage="已发布资源无法重建或授权已变更，请核对后重新发布";
  const script={code:"BUSINESS_SCRIPT_REVISION_CONFLICT",message:"请重新读取工位脚本并核对版本。"};
  for(const payload of [script,graphReadRequired,architectureGraphConflict,{...staleGraphConflict,conflictId:"case-1",candidate:"candidate-1"},
    ...["CORRUPT","UNAVAILABLE","GRANT_CHANGED","INVALID","NOT_ACTIVATED"].map(suffix=>({code:"PRODUCTION_RELEASE_"+suffix,message:releaseMessage}))]){
    const key=apiMessageKey(409,payload);
    expect(key).toBeTruthy();
    expect(apiMessageKey(409,{...payload,code:"PRODUCTION_RELEASE_UNKNOWN"})).toBeUndefined();
    expect(apiMessageKey(409,{...payload,message:payload.message+" external"})).toBeUndefined();
    const translations=locales.map(locale=>localizedApiMessage(locale,payload,key));
    expect(new Set(translations).size).toBe(9);
    expect(translations.every(value=>!!value?.trim())).toBe(true);
    expect(localizedApiMessage("zh-CN",payload,key)).toBe(payload.message);
  }
  for(const asyncStore of [false,true]){
    const root=mkdtempSync(join(tmpdir(),"mao-release-language-"));
    const app=asyncStore?createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}}):
      createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false});
    try {
      const store=await app.store;
      const {id}=await store.createBusinessSystem({name:"Offline"});
      const project="dbPath" in store?store.createIntake({name:"project",business_system_id:id}):
        await store.createProject({name:"project",businessSystemId:id});
      await store.createBusinessUnit({id:"writer",kind:"operator",name:"Writer",projectId:project.id,businessSystemId:id,
        status:"ready",metadata:{operator_mode:"script",script:{source:"// original"}}});
      const send=(suffix:string,data:object,method="POST")=>app.fetch(new Request("http://localhost/api/v1/business-systems/"+id+suffix,
        {method,headers:{"content-type":"application/json"},body:JSON.stringify(data)}));
      const stale=await send("/units/writer/script",{expectedRevision:"stale",source:"// changed"},"PATCH");
      expect(stale.status).toBe(409);
      expect(stale.headers.get(apiMessageHeader)).toBe("scriptRevisionConflict");
      expect(await stale.json()).toEqual(script);
      const draft=await store.changeGraphRelease(id,{kind:"draft",graph:{nodes:[{id:"writer",type:"operator"}],edges:[]}});
      await store.changeGraphRelease(id,{kind:"publish",id:draft.release!.id});
      await store.db.query("DELETE FROM production_release_seals WHERE graph_id=?").run(draft.release!.id);
      const blocked=await send("/runs",{dispatch:false});
      expect(blocked.status).toBe(409);
      expect(blocked.headers.get(apiMessageHeader)).toBe("productionReleaseUnavailable");
      expect(await blocked.json()).toEqual({code:"PRODUCTION_RELEASE_UNAVAILABLE",message:releaseMessage});
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("both HTTP servers retain diagnostic payloads and signal localized errors", async () => {
  for (const asyncStore of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao-api-language-"));
    const app = asyncStore
      ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } })
      : createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const graph = (query: string) => app.fetch(new Request("http://localhost/api/web/graph?" + query));
      const failure = await graph("scope=invalid");
      expect(failure.status).toBe(400);
      const payload = await failure.json();
      expect(payload).toEqual({ code: "INVALID_GRAPH_SCOPE", message: "scope 必须是 factory 或 workarea" });
      const key = failure.headers.get(apiMessageHeader);
      expect(key).toBe("graphScope");
      expect(localizedApiMessage("de-DE", payload, key)).toBe("scope muss factory oder workarea sein.");
      const other = await graph("scope=factory&workarea=x");
      expect(other.status).toBe(400);
      expect(other.headers.get(apiMessageHeader)).toBe("factoryScope");
      expect(localizedApiMessage("de-DE", await other.json(), key)).toBeUndefined();
      const success = await graph("scope=factory");
      expect(success.status).toBe(200);
      expect(success.headers.get(apiMessageHeader)).toBeNull();
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("known failures use exact message variants without scanning successful or untrusted data", () => {
  const access = { code: "FORBIDDEN_SCOPE", message: "无法读取该项目" };
  const key = apiMessageKey(403, access);
  expect(key).toBe("readProject");
  expect(localizedApiMessage("en-US", access, key)).toBe("Cannot read this project.");
  expect(localizedApiMessage("en-US", access)).toBeUndefined();
  expect(localizedApiMessage("en-US", access, "__proto__")).toBeUndefined();
  expect(apiMessageKey(200, { get message() { throw Error("success was inspected"); } })).toBeUndefined();
  for (const other of [null, "无法读取该项目", [access], { payload: access }, { ...access, code: "UNKNOWN" },
    { ...access, message: "无法读取该项目 (user data)" }, { ...access, message: "无法读取该业务系统" }]) {
    expect(localizedApiMessage("en-US", other, key)).toBeUndefined();
  }
  expect(apiMessageKey(500, { code: "FORBIDDEN_SCOPE", message: "third-party diagnostic" })).toBeUndefined();
});

test("static HTTP errors have complete localized messages in all nine languages", () => {
  const seen = new Set<string>();
  for (const file of ["server.ts", "async-server.ts", "project-secret-submission.ts"]) {
    const source = readFileSync(join(import.meta.dir, "../src", file), "utf8");
    // Include errors built by the talk validator as well as direct response literals.
    const calls = /(?:response\(|return \{ error: )\{\s*(?:code:\s*"([^"]+)",\s*)?(?:reasonCode: verified.reasonCode,\s*)?(message|error):\s*"([^"]+)"/g;
    for (const [, code, field, original] of source.matchAll(calls)) {
      const payload = { code, [field]: original };
      const key = apiMessageKey(400, payload);
      if (!key) throw Error("No API message key for " + file + ": " + original);
      if (seen.has(key)) continue;
      seen.add(key);
      for (const locale of locales) {
        const translated = localizedApiMessage(locale, payload, key);
        expect(translated?.trim().length).toBeGreaterThan(0);
        if (locale === "zh-CN") expect(translated).toMatch(/\p{Script=Han}/u);
        if (locale === "ko-KR") expect(translated).toMatch(/\p{Script=Hangul}/u);
        if (locale === "ru-RU") expect(translated).toMatch(/\p{Script=Cyrillic}/u);
        if (locale !== "zh-CN" && locale !== "ja-JP") expect(translated).not.toMatch(/\p{Script=Han}/u);
      }
    }
  }
  for (const payload of [
    { code: "OPERATOR_HARNESS_PROFILE_UNAVAILABLE", message: "能力处理未应用" },
    { code: "HUMAN_ACTION_OPTION_INVALID", message: "人工事项回答格式无效" },
    { code: "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED", message: "生产单元须完成验收后才能运行" },
    { code: "OPERATOR_FAULT_VERIFICATION_UNAVAILABLE", message: "当前厂长轮次无法验证这个 Operator 故障" },
    { code: "operator-profile-runtime-mismatch", error: "具名 Operator profile 与工位绑定不匹配" },
    { code: "operator-credential-delegation-target-mismatch", error: "凭据委派未更改" },
  ]) {
    const key = apiMessageKey(409, payload);
    expect(key).toBeDefined();
    for (const locale of locales) expect(localizedApiMessage(locale, payload, key)).toBeTruthy();
    expect(apiMessageKey(409, { ...payload, code: "UNRELATED_CODE" })).toBeUndefined();
  }
  expect(seen.size).toBeGreaterThanOrEqual(368);
});
