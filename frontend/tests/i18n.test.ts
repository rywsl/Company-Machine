import { expect, test } from "bun:test";
import { deletionPhrase, locales } from "../../shared/locales";
import { formatMessage, messages, t, type TranslationKey } from "../src/i18n";
import { improvementDecisionLabel, runTriggerLabel, statusLabel } from "../src/status-labels";
import { faultPresentation, foremanReasonLabel, foremanTurnPresentation, foremanTurnStatusLabel, waitActionReason } from "../src/foreman-turn-presentation";
import { foremanCopy } from "../src/locales/foreman";
import type { TalkMessage } from "../src/types";

const slots = (message: string) => (message.match(/\{\w+\}/g) ?? []).sort();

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
