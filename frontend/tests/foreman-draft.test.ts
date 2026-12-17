import { expect, test } from "bun:test";
import { createForemanDrafts } from "../src/foreman-draft";

const source = { kind: "workarea", id: "a", label: "生产单元 A" };

test("closing the composer preserves its draft, with isolated drafts by scope and app", () => {
  const drafts = createForemanDrafts();
  const a = drafts("a");
  const previous = new File(["abc"], "one.txt");
  a.update({ input: { text: "草稿", mentionQuery: null }, target: { id: "first" }, attachments: [previous] });
  a.addReference(source);
  const submitted = a.getSnapshot();
  const unsubscribe = a.subscribe(() => {});
  a.update({ sending: true });
  unsubscribe();
  const global = drafts("");
  expect(global.getSnapshot().input.text).toBe("");
  expect(global.getSnapshot().references).toEqual([]);
  global.update({ input: { text: "全局", mentionQuery: null } });
  expect(drafts("a").getSnapshot()).toEqual({ ...submitted, sending: true });
  a.sent(submitted);
  expect(drafts("a").getSnapshot()).toEqual(createForemanDrafts()("a").getSnapshot());
  expect(global.getSnapshot().input.text).toBe("全局");
});

test("a delayed response only removes the submitted input, target, references and files", () => {
  const draft = createForemanDrafts()("a");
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
  const draft = createForemanDrafts()("");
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
