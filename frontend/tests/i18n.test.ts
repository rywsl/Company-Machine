import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "../typescript-api";
import { testCompiler } from "./compiler";
import { deletionPhrase, locales } from "../../shared/locales";
import { formatMessage, messages, t, type TranslationKey } from "../src/i18n";
import { improvementDecisionLabel, runTriggerLabel, statusLabel } from "../src/status-labels";
import { lineageNode, lineageQuery, lineageRelation, lineageVersion } from "../src/lineage";
import { faultPresentation, foremanReasonLabel, foremanTurnPresentation, foremanTurnStatusLabel, waitActionReason } from "../src/foreman-turn-presentation";
import { foremanCopy } from "../src/locales/foreman";
import type { TalkMessage } from "../src/types";
import { copy, itemCount, tr, constitutionText } from "../src/translations";
import { basicConstitutionText } from "../../backend/src/constitution-text";
import { activity } from "../src/copy/activity";
import { assets } from "../src/copy/assets";
import { composition } from "../src/copy/composition";
import { preferences } from "../src/copy/preferences";
import { shell } from "../src/copy/shell";

const api = testCompiler();
const slots = (message: string) => (message.match(/\{\w+\}/g) ?? []).sort();

test("lineage drawers localize record types, preserve IDs and select only the inspected record's version",()=>{
  const history={edges:[
    {source_id:"release:other",target_id:"run:other",relation:"frozen"},
    {source_id:"revision:unrelated",target_id:"artifact:sibling",relation:"implementation"},
    {source_id:"release:direct",target_id:"run:current",relation:"frozen"},
    {source_id:"revision:producer",target_id:"artifact:product",relation:"implementation"},
  ]};
  expect(lineageVersion("run:current",history)).toBe("direct");
  expect(lineageVersion("artifact:product",history)).toBe("producer");
  expect(lineageVersion("artifact:missing",history)).toBeUndefined();
  const path=new URL(lineageQuery("artifact:A&B"),"https://factory.invalid");
  expect(Object.fromEntries(path.searchParams)).toEqual({resourceId:"artifact:A&B",depth:"5",direction:"both",limit:"64"});
  for(const locale of locales) {
    expect(lineageNode("allocation:node-A:42",locale)).toEndWith(" node-A:42");
    expect(lineageNode("cas://sha256:opaque",locale)).toBe("cas://sha256:opaque");
    expect(lineageRelation("unknown_relation",locale)).toBe(tr(locale,"血缘"));
    expect(lineageRelation("partial",locale)).not.toBe("partial");
    for(const prefix of ["registry","registry-line","registry-commit"])expect(lineageNode(prefix+":Line:ABC@1",locale)).toEndWith(" Line:ABC@1");
    for(const kind of ["registry-execution","registry-validation","recipe","resolves","external-reference","active","candidate"])
      expect(lineageRelation(kind,locale)).not.toBe(tr(locale,"血缘"));
    expect(lineageRelation("fulfilled",locale)).toBe(statusLabel("completed",locale));
  }
  expect(lineageNode("host:desktop", "zh-CN")).toBe("主机 desktop");
  expect(lineageRelation("derived","zh-CN")).toBe("物料来源");
});

test("JSX text and accessible labels do not bypass translation with literal Chinese copy", async () => {
  const root = join(import.meta.dir, "../src");
  const labels = new Set(["title", "aria-label", "aria-description", "placeholder", "alt"]);
  const found: string[] = [];
  for (const path of new Bun.Glob("**/*.tsx").scanSync({ cwd: root })) {
    await using lease = await api.createSourceFile(path, readFileSync(join(root, path), "utf8"));
    const source = lease.sourceFile;
    function check(node: ts.Node | undefined) {
      const value = node && ts.isJsxExpression(node) ? node.expression : node;
      if (value && (ts.isJsxText(value) || ts.isStringLiteralLikeNode(value)) && /\p{Script=Han}/u.test(value.text)) {
        const { line } = source.getLineAndCharacterOfPosition(value.getStart(source));
        found.push(`${path}:${line + 1} ${value.text.trim()}`);
      }
    }
    function visit(node: ts.Node) {
      if (ts.isJsxAttribute(node) && labels.has(node.name.getText(source))) check(node.initializer);
      if (ts.isJsxElement(node) || ts.isJsxFragment(node)) node.children.forEach(check);
      node.forEachChild(visit);
    }
    visit(source);
  }
  expect(found).toEqual([]);
});

test("application messages are unique, complete and interpolate opaque values once in every locale", () => {
  const expected = [activity, assets, composition, preferences, shell].flatMap(section => Object.keys(section));
  expect(Object.keys(copy).sort()).toEqual(expected.sort());
  const invalid: string[] = [];
  for (const [source, fields] of Object.entries(copy)) {
    if (fields.length !== locales.length - 1) invalid.push(source);
    for (const [index, value] of fields.entries()) {
      if (!value.trim() || slots(value).join() !== slots(source).join()) invalid.push(source + "/" + locales[index + 1]);
    }
  }
  expect(invalid).toEqual([]);
  for (const locale of locales) {
    const name = "状态 $& $1 {1} {{name}}";
    const text = tr(locale, "{0} · {1} 个关联项目", name, 12500);
    expect(text).toContain(name);
    expect(text).toContain((12500).toLocaleString(locale));
    expect(constitutionText(locale, "factory_custom", basicConstitutionText)).toBe(basicConstitutionText);
    if (locale !== "zh-CN") expect(constitutionText(locale, "builtin_reference", basicConstitutionText)).not.toBe(basicConstitutionText);
  }
  expect(itemCount("en-US", 1)).toBe("1 item");
  expect(itemCount("ru-RU", 21)).toBe("21 элемент");
  expect(itemCount("ru-RU", 22)).toBe("22 элемента");
  expect(itemCount("ru-RU", 25)).toBe("25 элементов");
});

test("every interface locale covers the catalog and preserves named parameters and deletion phrases", () => {
  const keys = Object.keys(messages["zh-CN"]).sort() as TranslationKey[];
  const name = "Unit $& {name} $1";
  for (const locale of locales) {
    expect(Object.keys(messages[locale]).sort()).toEqual(keys);
    for (const key of keys) {
      const translation = messages[locale][key];
      expect(translation.trim()).not.toBe("");
      expect(slots(translation)).toEqual(slots(messages["zh-CN"][key]));
      expect(t(locale, key)).toBe(translation);
    }
    expect(formatMessage(locale, "recycleConfirmPhrase", { name })).toBe(deletionPhrase(locale, name));
    expect(formatMessage(locale, "factorySelectedCount", { count: 12345 })).toContain((12345).toLocaleString(locale));
  }
  for (const [source, translations] of Object.entries(foremanCopy)) {
    expect(translations).toHaveLength(locales.length - 1);
    for (const translation of translations) {
      expect(translation.trim()).not.toBe("");
      expect(slots(translation)).toEqual(slots(source));
    }
  }
});

test("English export counts select each noun independently", () => {
  expect(formatMessage("en-US", "factorySelectedCount", { count: 1 })).toBe("1 production unit selected");
  expect(formatMessage("en-US", "factorySelectedCount", { count: 0 })).toBe("0 production units selected");
  expect(formatMessage("en-US", "factoryExportSummary", { systems: 1, units: 2, records: 1000, files: 1, omitted: 1 }))
    .toBe("Exported 1 production unit, 2 workstations, 1,000 business records, and 1 file. 1 external resource could not be exported.");
});

test("Foreman turns, reasons and recovery follow the interface language without translating user text or diagnostic identifiers", () => {
  const done = ["已完成", "Completed", "完了", "완료", "Terminé", "Abgeschlossen", "Completado", "Concluído", "Завершено"];
  const message: TalkMessage = { id: "m", role: "user", body: "已完成", createdAt: "2026-01-01T00:00:00Z" };
  const fault: TalkMessage = { ...message, role: "operator", metadata: {
    signal_id: "s", fault_attempt: 1, business_system_id: "system", run_id: "r", unit_run_id: "u", fault_recovery: { phase: "waiting" },
  } };
  for (const [index, locale] of locales.entries()) {
    expect(statusLabel("completed", locale)).toBe(done[index]);
    expect(foremanTurnStatusLabel("completed", locale)).toBe(done[index]);
    expect(foremanTurnPresentation(message, undefined, undefined, locale).title).toBe("已完成");
    expect(statusLabel("CustomTraceID", locale)).toBe("CustomTraceID");
    expect(foremanReasonLabel("CUSTOM_FAILURE", locale)).toBe("CUSTOM_FAILURE");
    expect(waitActionReason({ foremanReason: "SESSION_TIMEOUT" }, locale)).toBe(foremanReasonLabel("SESSION_TIMEOUT", locale));
    const recovery = faultPresentation(fault, undefined, locale);
    expect(recovery?.phase).toBe("waiting");
    if (locale !== "zh-CN") {
      expect(recovery?.label).not.toBe("等待依赖恢复");
      expect(foremanReasonLabel("SESSION_TIMEOUT", locale)).not.toBe("会话超时");
      expect(runTriggerLabel("manual", locale)).not.toBe("手动触发");
      expect(improvementDecisionLabel("new_run", locale)).not.toBe("重新运行");
    }
  }
});
