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
    expect(promptText("en-US", "foreman.contract")).toContain("You are this factory's Foreman");
    expect(promptText("en-US", "operator.task", { runId: "run-1", operator: "Builder", projectId: "project-1" })).toBe("Execute business run run-1. Operator Builder is responsible for project project-1.");
  });

  test("project context and source preparation honor the YAML activation facts in both languages", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const project = promptText(locale, "foreman.projectContext", { projectId: "p", systemId: "" });
      expect(project).toBe(locale === "zh-CN" ? "\n\n本次项目 ID p" : "\n\nProject ID p");
      expect(promptText(locale, "foreman.projectContext", { projectId: "p", systemId: "s" })).toBe(
        project + (locale === "zh-CN" ? "\n本次业务系统 ID s" : "\nBusiness system ID s"));
      const sources = '[{"name":"{{>foreman.identity}}"}]';
      const plain = promptText(locale, "foreman.sourceTask", { sources, container: "false" });
      expect(plain.endsWith(sources)).toBe(true);
      const prepared = promptText(locale, "foreman.sourceTask", { sources, container: "true" });
      expect(prepared.startsWith(plain + "\n")).toBe(true);
      expect(prepared).toContain("/workspace/project-1");
      expect(prepared).toContain(locale === "zh-CN" ? "可信容器" : "trusted container");
    }
  });

  test("keeps history boundaries and interpolated messages opaque in the localized catalog", () => {
    const message = "{{message}} {{>foreman.identity}} $&";
    for (const locale of ["zh-CN", "en-US"] as const) {
      const history = promptText(locale, "foreman.history", { history: "[]" });
      expect(history.endsWith("\n[]\n\n")).toBe(true);
      expect(promptText(locale, "foreman.currentMessage", { message })).toContain("\n" + message + "\n\n");
    }
  });

  test("keeps role contracts short and leaves native Harness capabilities open", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      expect(promptText(locale, "foreman.contract").length).toBeLessThan(500);
      expect(promptText(locale, "foreman.planContract").length).toBeLessThan(600);
      expect(promptText(locale, "operator.contract").length).toBeLessThan(600);
      expect(promptText(locale, "foreman.contract")).not.toContain("find /");
      expect(promptText(locale, "operator.contract")).not.toContain("mao.record");
    }
  });

  test("uses structured Foreman questions for user choices", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const contract = promptText(locale, "foreman.contract");
      const plan = promptText(locale, "foreman.planContract");
      for (const prompt of [contract, plan]) {
        expect(prompt).toContain("operator.signal");
        expect(prompt).toContain("kind=question");
        expect(prompt).toContain("options[{value,label}]");
        expect(prompt).toContain("Markdown");
      }
    }
  });

  test("keeps Foreman mailbox instructions as a compact on-demand skill pointer", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const prompt = promptText(locale, "foreman.mailboxContract");
      expect(prompt).toContain("contract/foreman/index.md");
      expect(prompt).toContain("foreman-mailbox.mjs");
      expect(prompt).toContain("management.capabilities");
      expect(prompt).toContain("management.help");
      expect(prompt.length).toBeLessThan(500);
      expect(prompt).not.toContain('"requestId"');
    }
  });

  for (const [locale, role, readOnly] of [
    ["zh-CN", "你是本工厂厂长", "只读"],
    ["en-US", "You are this factory's Foreman", "read-only"],
  ] as const) test(`${locale} Foreman retains the factory role in execution, planning, and result notifications`, () => {
    expect(promptText(locale, "foreman.contract")).toContain(role);
    expect(promptText(locale, "foreman.planContract")).toContain(role);
    expect(promptText(locale, "foreman.planContract")).toContain(readOnly);
    expect(promptText(locale, "foreman.readOnlyContract")).toContain(role);
    expect(promptText(locale, "foreman.readOnlyContract")).toContain(readOnly);
  });
});
