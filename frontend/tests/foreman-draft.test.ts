import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MentionPicker } from "../src/components/MentionPicker";
import { ReferenceChipBar } from "../src/components/ReferenceChipBar";
import { createForemanDraft } from "../src/foreman-draft";
import type { Locale } from "../src/i18n";
import type { Graph } from "../src/types";

const source = { kind: "workarea", id: "a", label: "生产单元 A" };
const message = { id: "first", role: "user", body: "旧对话", metadata: { business_system_id: "a" } };
const history = { foremanTurn: { id: "old", messageId: "first", status: "done" as const, cancellable: false },
  message, messages: [message], retryAvailable: false };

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
  expect(chips()).toContain('class="reference-chip-kind">生产单元<');
  expect(chips()).toContain('class="reference-chip-kind">人工事项<');
  expect(chips()).toContain('class="reference-chip-kind">extension_kind<');
  expect(chips()).toContain('class="reference-chip-label">completed<');
  expect(chips("en-US")).toContain('class="reference-chip-kind">Human action<');
  expect(references[1]).toEqual({ kind: "human_action", id: "b", label: "completed", summary: "completed" });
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
