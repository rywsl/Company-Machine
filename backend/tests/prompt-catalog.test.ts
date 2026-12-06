import { describe, expect, test } from "bun:test";
import { defaultPlatformSettings, validatePlatformSettingsPatch } from "../src/platform-settings";
import { promptText } from "../src/prompt-catalog";

describe("locale settings and prompt catalog", () => {
  test("defaults both locales to Simplified Chinese", () => {
    expect(defaultPlatformSettings()).toMatchObject({ uiLocale: "zh-CN", promptLocale: "zh-CN" });
  });

  test("validates independent UI and prompt locales", () => {
    expect(validatePlatformSettingsPatch({ ui_locale: "en-US", prompt_locale: "zh-CN" })).toMatchObject({ uiLocale: "en-US", promptLocale: "zh-CN" });
    expect(() => validatePlatformSettingsPatch({ prompt_locale: "fr-FR" })).toThrow("prompt_locale must be zh-CN or en-US");
  });

  test("renders equivalent Foreman and Operator prompts in English", () => {
    expect(promptText("en-US", "foreman.contract")).toContain("You are the Foreman");
    expect(promptText("en-US", "operator.task", { runId: "run-1", operator: "Builder", projectId: "project-1" })).toBe("Execute business run run-1. Operator Builder is responsible for project project-1.");
  });

  for (const [locale, role, readOnly] of [
    ["zh-CN", "本工厂的最高运营管理员", "只读"],
    ["en-US", "the highest operational administrator for this factory", "read-only"],
  ] as const) test(`${locale} Foreman retains the factory role in execution, planning, and result notifications`, () => {
    expect(promptText(locale, "foreman.contract")).toContain(role);
    expect(promptText(locale, "foreman.planContract")).toContain(role);
    expect(promptText(locale, "foreman.planContract")).toContain(readOnly);
    expect(promptText(locale, "foreman.readOnlyContract")).toContain(role);
    expect(promptText(locale, "foreman.readOnlyContract")).toContain(readOnly);
  });
});
