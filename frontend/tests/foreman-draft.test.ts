import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildWebMentionTree } from "../../backend/src/web-mentions";
import { locales } from "../../shared/locales";
import { MentionPicker, nodeMatches, remoteMentionTree } from "../src/components/MentionPicker";
import { ReferenceChipBar } from "../src/components/ReferenceChipBar";
import { createForemanDraft, createForemanDrafts } from "../src/foreman-draft";
import { sessionTranscript } from "../src/foreman-talk-history";
import { hostActions } from "../src/components/ExecutionHosts";
import { approvedAccounts, registrationTitle, bindingScope, replacementGrant, type Binding } from "../src/components/HostBindings";
import { gitGrant, gitHostKey } from "../src/components/GitConnections";
import { RecoveryItem, reviewAction } from "../src/components/RecoveryInbox";
import { delta, conflictActions } from "../src/components/ForemanSessions";
import type { Locale } from "../src/i18n";
import type { Graph } from "../src/types";

const source = { kind: "workarea", id: "a", label: "生产单元 A" };
const message = { id: "first", role: "user", body: "旧对话", metadata: { business_system_id: "a" } };
const history = { foremanTurn: { id: "old", messageId: "first", status: "done" as const, cancellable: false },
  message, messages: [message], retryAvailable: false };

test("named drafts and late stream events stay with the selected session", () => {
  const draft = createForemanDrafts();
  draft("one").addReference(source);
  draft("two").update({ input: { text: "pending", mentionQuery: null } });
  expect(draft().getSnapshot().references).toEqual([]);
  expect(draft("one").getSnapshot().references).toEqual([source]);
  expect(draft("two").getSnapshot().references).toEqual([]);
  const root = { ...message, metadata: { foreman_session_id: "one", inbox_id: "old" } };
  const stored = [{ ...history, message: root, messages: [root] }];
  const stream = [{ id: "live-old", metadata: { inbox_id: "old" } }, { id: "live-unknown", metadata: { inbox_id: "unknown" } }];
  expect(sessionTranscript("one", stored, stream, {}, []).talk).toEqual([root, stream[0]]);
  expect(sessionTranscript("two", stored, stream, {}, []).talk).toEqual([]);
  expect(sessionTranscript(undefined, [], [...stream, root], {}, []).talk).toEqual([]);
});

test("withdrawn binding scopes require an explicit selection even when another business remains", () => {
  const spaces=[{id:"alpha"},{id:"beta"}];
  expect(bindingScope("factory",spaces,true)).toBe("factory");
  const cleared=bindingScope("factory",spaces,false);
  expect(cleared).toBe("");
  expect(bindingScope(cleared,spaces,true)).toBe("");
  expect(bindingScope("alpha",[spaces[1]],true)).toBe("");
  expect(bindingScope("missing-home",spaces,false)).toBe("");
  expect(bindingScope("beta",spaces,false)).toBe("beta");
  expect(bindingScope("factory",[],true)).toBe("factory");
  expect(bindingScope("factory",[],false)).toBe("");
});

test("host login choices require a matching current owner registration on the selected device", () => {
  const login={resourceId:"sales",scope:"biz",action:"browser.check" as const,ownerVersion:"owner-2"};
  const host={state:"ready" as const,local:false,capability:{platform:"linux",arch:"x64",cpu:2,memoryMiB:1024,
    bun:"1",capabilities:[],gpus:[],ownerResources:[login,{...login,resourceId:"foreign",scope:"other"},
      {...login,resourceId:"repository",action:"git.read" as const}]}};
  expect(approvedAccounts(host,"biz","browser")).toEqual([login]);
  expect(approvedAccounts(host,"biz","harness")).toEqual([]);
  expect(approvedAccounts({...host,state:"offline"},"biz","browser")).toEqual([]);
  expect(approvedAccounts({...host,local:true},"biz","browser")).toEqual([]);
  const previous:Binding={...login,hostId:"h1",kind:"browser",ownerVersion:"owner-1",limit:1,version:3,
    expiresAt:Date.now()+60000,revoked:true};
  expect(replacementGrant(previous,"h2")).toBeUndefined();
  expect(replacementGrant(previous,"h2",{...login,scope:"other"})).toBeUndefined();
  expect(replacementGrant(previous,"h2",{...login,action:"git.read"})).toBeUndefined();
  expect(replacementGrant(previous,"h2",login)).toMatchObject({hostId:"h2",ownerVersion:"owner-2",expectedVersion:3});
});

test("delegated login choices distinguish Operator actions and pin the Git host branch and approval",()=>{
  const common={scope:"space",ownerVersion:"v1"};
  const operator={...common,resourceId:"harness:operator:reporter",action:"harness.operator" as const};
  const chat={...common,resourceId:"harness:fs-chat",action:"harness.chat" as const};
  const browser={...common,resourceId:"browser:operator:reporter:submit:save",action:"browser.operator" as const};
  const host={state:"ready" as const,local:false,capability:{platform:"linux",arch:"x64",cpu:2,memoryMiB:1024,bun:"1",capabilities:[],gpus:[],
    ownerResources:[operator,chat,browser,{...chat,action:operator.action},{...browser,action:"browser.check" as const}]}};
  expect(approvedAccounts(host,"space","harness")).toEqual([operator,chat]);
  expect(approvedAccounts(host,"space","browser")).toEqual([browser]);
  const names=new Map([["reporter","报表工位"],["fs-chat","会话"]]);
  expect(registrationTitle("zh-CN",operator,names)).toBe("工位执行 · 报表工位");
  expect(registrationTitle("zh-CN",chat,names)).toBe("厂长对话 · 会话");
  expect(registrationTitle("zh-CN",browser,names)).toBe("报表工位 · save · 提交表单");
  const target={scope:"space",version:3,resourceId:"git:reports",branch:"main",name:"Windows",hostId:"alpha",
    action:"git.fetch" as const,login:"ssh-agent" as const};
  const form=new FormData();
  for(const [key,value] of Object.entries({hours:"1",interval:"45",token:"must-stay-local",privateKey:"private",access:"write",account:"reports"}))form.set(key,value);
  expect(gitGrant(form,"token",target)).toEqual({url:"",account:"reports",login:"ssh-agent",ttlSeconds:3600,write:false,autoFetchMinutes:45,
    hostBinding:{scope:"space",resourceId:"git:reports",expectedVersion:3,branch:"main"}});
  expect(gitGrant(form,"github-app",{...target,action:"git.push"})).toMatchObject({autoFetchMinutes:0,write:true});
  form.set("url","ssh://git@example.invalid/orders");
  form.set("privateKey","synthetic");
  expect(gitGrant(form,"github-app",{...target,login:"deploy-key"})).toEqual({
    login:"deploy-key",write:false,ttlSeconds:3600,autoFetchMinutes:45,
    hostBinding:{resourceId:target.resourceId,scope:target.scope,expectedVersion:target.version,branch:target.branch}});
  for(const change of [{branch:"other"},{scope:"other"},{hostId:"other"},{version:4},{action:"git.push" as const}])
    expect(gitHostKey({...target,...change})).not.toBe(gitHostKey(target));
});

test("restored Foreman turns require evidence and never offer automatic replay",()=>{
  const item={kind:"delivery" as const,value:{effect_id:"recover",operation:"foreman.restore",
    target_id:"foreman:inbox-old",spec_hash:"message-digest",fence:0}};
  expect(reviewAction(item)).toBe("foreman");
  for(const locale of ["zh-CN","en-US"] as const) {
    const view=renderToStaticMarkup(createElement(RecoveryItem,{item,locale,changed:()=>{}}));
    expect(view).toContain(locale==="zh-CN"?"厂长对话 · inbox-old":"Foreman chat · inbox-old");
    for(const key of ["reference","conclusion","message-digest"])expect(view).toContain(key);
    expect(view).not.toContain("Webhook");
    expect(view).not.toContain("requeue");
  }
});

test("browser reconciliation names the submitting unit and action and never offers a replay",()=>{
  const browser={kind:"delivery" as const,value:{effect_id:"effect-test",operation:"browser.operator.submit",
    target_id:"browser:operator:plant:reports:submit:save",spec_hash:"approval-digest",fence:1}};
  const render=(locale:Locale)=>renderToStaticMarkup(createElement(RecoveryItem,{item:browser,locale,changed:()=>{}}));
  expect(reviewAction(browser)).toBe("browser");
  expect(reviewAction({...browser,value:{...browser.value,operation:"webhook"}})).toBe("delivery");
  const chinese=render("zh-CN");
  expect(chinese).toContain("plant:reports · save · 提交表单");
  expect(chinese).toContain("核对外部结果");
  expect(chinese).toContain("证据来源");
  expect(chinese).toContain("核对结论");
  for(const key of ["effect-test","approval-digest",browser.value.target_id])expect(chinese).toContain(key);
  expect(chinese).not.toContain("Webhook");
  expect(chinese).not.toContain("requeue");
  expect(render("en-US")).toContain("plant:reports · save · Submit form");
});

test("managed host, Git, evidence and revision controls preserve approval boundaries", () => {
  const prior:Binding={hostId:"h1",resourceId:"machine:m",kind:"service",scope:"biz",action:"machine.call",
    limit:1,version:7,expiresAt:Date.now()+60_000,revoked:true};
  expect(replacementGrant(prior,"h2")).toEqual({hostId:"h2",expectedVersion:7,limit:1,kind:"service",scope:"biz",
    action:"machine.call",resourceId:"machine:m",expiresAt:prior.expiresAt});
  for (const overrides of [{revoked:false},{expiresAt:0},{checkpoint:{}},{reservation:{}},{deviceId:"gpu-1"}])
    expect(replacementGrant({...prior,...overrides},"h2")).toBeUndefined();
  const form=new FormData();
  form.set("access","write");form.set("token","fixture");form.set("privateKey","fixture-pem");form.set("hours","12");
  expect(gitGrant(form,"public")).toEqual({url:"",login:"public",write:false,ttlSeconds:43200,autoFetchMinutes:0});
  expect(gitGrant(form,"token")).not.toHaveProperty("privateKey");
  expect(gitGrant(form,"ssh-agent")).not.toHaveProperty("token");
  expect(reviewAction({kind:"delivery",value:{effect_id:"x",operation:"git.push",target_id:"repo",spec_hash:"test",fence:1}})).toBe("git");
  const a={size:3,digest:"a"}, b={size:3,digest:"b"};
  expect(delta({keep:a,edit:a,remove:b},{keep:a,edit:b,added:a}).map(row=>row.path)).toEqual(["added","edit","remove"]);
  const executable={...a,executable:true};
  expect(delta({enable:a,disable:executable,unchanged:a},{enable:executable,disable:a,unchanged:{...a,executable:false}}))
    .toEqual([{path:"disable",before:executable,after:a},{path:"enable",before:a,after:executable}]);
});

test("host and conflict controls respect deployment and resource state", () => {
  expect(hostActions({ local: true, state: "ready" }, false)).toEqual([]);
  expect(hostActions({ local: true, state: "ready" }, true)).toEqual(["drain"]);
  expect(hostActions({ local: false, state: "pending" }, true)).toEqual(["approve", "revoke"]);
  expect(hostActions({ local: false, state: "revoked" }, true)).toEqual([]);
  expect(conflictActions("execution:GPU1")).toEqual(["prioritize", "escalate"]);
  expect(conflictActions("git-ref:demo")).toEqual(["retain", "revise", "escalate"]);
  expect(conflictActions("project:app")).toEqual(["retain", "adopt", "revise", "escalate"]);
});

test("mention and reference labels follow the locale without translating user text or reference data", () => {
  const node = { type: "workarea" as const, group: "factory", position: { x: 0, y: 0 }, status: "completed" };
  const graph: Graph = {
    scope: "factory", id: "factory", title: "工厂", edges: [],
    nodes: [
      { ...node, id: "a", label: "示例 A" },
      { ...node, id: "b", label: "示例 B", metadata: { brief: "completed" } },
    ],
  };
  const references = [source, { kind: "human_action", id: "b", label: "completed", summary: "completed" },
    { kind: "extension_kind", id: "c", label: "其他" }];
  const picker = (locale?: Locale) => renderToStaticMarkup(createElement(MentionPicker, {
    locale, query: "示例", graph, assets: [], logs: [], onSelect() {}, onClose() {},
  }));
  const chips = (locale?: Locale) => renderToStaticMarkup(createElement(ReferenceChipBar, {
    locale, references, onRemove() {},
  }));
  const zh = picker();
  expect(zh).toContain('class="mention-kind">生产单元<');
  expect(zh).toContain('class="mention-kind">分组<');
  expect(zh).toContain("示例 A</strong><small>已完成</small>");
  expect(zh).toContain("示例 B</strong><small>completed</small>");
  expect(picker("en-US")).toContain('class="mention-kind">Production unit<');
  expect(picker("en-US")).toContain("Factory</strong>");
  expect(chips()).toContain('class="reference-chip-kind">生产单元<');
  expect(chips()).toContain('class="reference-chip-kind">人工事项<');
  expect(chips()).toContain('class="reference-chip-kind">extension_kind<');
  expect(chips()).toContain('class="reference-chip-label">completed<');
  expect(chips("en-US")).toContain('class="reference-chip-kind">Human action<');
  expect(references[1]).toEqual({ kind: "human_action", id: "b", label: "completed", summary: "completed" });
});

test("remote mention search uses localized roots and groups while preserving reference data and user text", () => {
  const nodes = buildWebMentionTree({
    graph: { id: "factory", title: "工厂", nodes: [
      { type: "workarea", id: "unit", label: "工厂", metadata: { brief: "当前可见范围" } },
    ] },
    assets: [
      { id: "a", type: "artifact", title: "成品产物", description: "已封存或正在生成的产物记录", business_system_id: "unit", project_id: "p" },
      { id: "m", type: "material", title: "输入物料" },
    ],
    logs: [{ id: "l", kind: "foreman.done" }, { id: "r", kind: "run.done" }],
  });
  const original = structuredClone(nodes);
  for (const locale of locales) {
    const tree = remoteMentionTree(nodes, locale);
    const builtins = tree.flatMap(root => [root, ...root.children!]);
    expect(builtins).toHaveLength(8);
    for (const item of builtins) {
      expect(item.display?.label).toBeTruthy();
      expect(item.display?.summary).toBeTruthy();
      if (locale !== "zh-CN") {
        expect(item.display?.label).not.toBe(item.ref.label);
        expect(item.display?.summary).not.toBe(item.ref.summary);
      }
    }
    const unit = tree[0].children![0].children![0];
    expect(unit.display).toBeUndefined();
    expect(unit.ref).toMatchObject({ label: "工厂", summary: "当前可见范围" });
    const asset = tree[1].children![0].children![0];
    expect(asset.display).toBeUndefined();
    expect(asset.ref).toEqual({ kind: "artifact", id: "a", label: "成品产物", summary: "已封存或正在生成的产物记录", businessSystemId: "unit", projectId: "p" });
    expect(tree[2].ref).toMatchObject({ kind: "logs", id: "logs", label: "运行日志", summary: "当前权限范围内的运行和边界事件" });
  }
  expect(nodes).toEqual(original);
  const [factory, assets, logs] = remoteMentionTree(nodes, "en-US");
  expect(nodeMatches(factory, "production line")).toBe(true);
  expect(nodeMatches(assets, "输入物料")).toBe(true);
  expect(nodeMatches(logs, "mailbox")).toBe(true);
  expect(nodeMatches(logs, "厂长自治")).toBe(false);
  expect(nodeMatches(logs, "autonomie")).toBe(false);
  expect(nodeMatches(remoteMentionTree(nodes, "fr-FR")[2], "autonomie")).toBe(true);
  nodes[0].label = "Factory";
  expect(remoteMentionTree(nodes, "zh-CN")[0].display?.label).toBe("工厂");
  nodes[0].id = "unit";
  nodes[2].children![0].label = "自定义分组";
  nodes[2].children![0].summary = "自定义描述";
  const changed = remoteMentionTree(nodes, "zh-CN");
  expect(changed[0].display?.label).toBe("Factory");
  expect(remoteMentionTree(nodes, "en-US")[2].children![0].display).toEqual({ label: "自定义分组", summary: "自定义描述" });
});

test("starting a new session clears the shared draft and history selection only in the current app", () => {
  const draft = createForemanDraft();
  const other = createForemanDraft();
  const file = new File(["content"], "one.txt");
  draft.update({ history, input: { text: "内容", mentionQuery: null }, target: { id: "old" }, attachments: [file], references: [source] });
  other.update({ input: { text: "其他草稿", mentionQuery: null } });
  const submitted = draft.getSnapshot();
  draft.sent(submitted);
  expect(draft.getSnapshot().history).toBe(history);
  draft.update(submitted);
  const boundary = { resetAt: "2026-01-01T00:00:00.000Z", inboxes: new Set(["old"]), messages: new Set<string>() };
  draft.newSession(boundary, submitted);
  expect(draft.getSnapshot()).toMatchObject({ input: { text: "" }, attachments: [], references: [], boundary });
  expect(draft.getSnapshot().history).toBeUndefined();
  expect(draft.getSnapshot().target).toBeUndefined();
  expect(other.getSnapshot().input.text).toBe("其他草稿");
  expect(other.getSnapshot().boundary.inboxes.size).toBe(0);
});

test("reopening the composer from another workarea preserves the selected conversation and pending edits", () => {
  const draft = createForemanDraft();
  const previous = new File(["abc"], "one.txt");
  const unsubscribe = draft.subscribe(() => {});
  draft.update({ history, input: { text: "草稿", mentionQuery: null }, target: { id: "old" }, attachments: [previous] });
  draft.addReference(source);
  const submitted = draft.getSnapshot();
  draft.update({ sending: true });
  unsubscribe();
  const otherUnit = { kind: "workarea", id: "b", label: "生产单元 B" };
  draft.addReference(otherUnit);
  const close = draft.subscribe(() => {});
  expect(draft.getSnapshot()).toEqual({ ...submitted, sending: true, references: [source, otherUnit] });
  expect(draft.getSnapshot().attachments[0]).toBe(previous);
  draft.sent(submitted);
  expect(draft.getSnapshot()).toMatchObject({ history, input: { text: "" }, attachments: [], references: [otherUnit], sending: false });
  expect(draft.getSnapshot().target).toBeUndefined();
  close();
});

test("factory resets survive reload without restoring a workarea boundary or persisting draft content", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const factoryKey = 'mao.foreman.session.""';
  const workareaKey = 'mao.foreman.session."a"';
  const old = JSON.stringify({ resetAt: "2026-01-01", inboxes: ["older"], messages: [] });
  const values = new Map([[factoryKey, old], [workareaKey, JSON.stringify({ resetAt: "2026-01-02", inboxes: ["unit"], messages: [] })]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    const draft = createForemanDraft();
    expect(draft.getSnapshot().boundary.inboxes).toEqual(new Set(["older"]));
    draft.update({ history, input: { text: "草稿", mentionQuery: null }, references: [source] });
    const boundary = { resetAt: "2026-01-03", inboxes: new Set(["old"]), messages: new Set(["first"]) };
    draft.newSession(boundary, draft.getSnapshot());
    expect(JSON.parse(values.get(factoryKey)!)).toEqual({ resetAt: boundary.resetAt, inboxes: ["old"], messages: ["first"] });
    expect(JSON.parse(values.get(workareaKey)!).inboxes).toEqual(["unit"]);
    expect(createForemanDraft().getSnapshot().boundary).toEqual(boundary);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a delayed response only removes the submitted input, target, references and files", () => {
  const draft = createForemanDraft();
  const first = new File(["a"], "a.txt");
  const second = new File(["b"], "b.txt");
  draft.update({ input: { text: "第一条", mentionQuery: null }, target: { id: "first" }, attachments: [first] });
  draft.addReference(source);
  const submitted = draft.getSnapshot();
  draft.update({ sending: true });
  const next = { input: { text: "第二条 @b", mentionQuery: "b" }, target: { id: "second" } };
  draft.update({ ...next, attachments: [first, second] });
  const other = { kind: "machine", id: "b", label: "机器 B" };
  draft.addReference(other);
  draft.sent(submitted);
  expect(draft.getSnapshot()).toMatchObject({ ...next, attachments: [second], references: [other], sending: false });
  expect(draft.getSnapshot().attachments[0]).toBe(second);
});

test("edits that restore the same text, target or reference are independent of the submitted version", () => {
  const draft = createForemanDraft();
  const input = { text: "继续", mentionQuery: null };
  draft.update({ input, target: { id: "same" } });
  draft.addReference(source);
  const submitted = draft.getSnapshot();
  draft.update({ sending: true, target: undefined, references: [] });
  draft.update({ input: { ...input }, target: { id: "same" } });
  draft.addReference(source);
  draft.sent(submitted);
  expect(draft.getSnapshot()).toEqual(submitted);
});
