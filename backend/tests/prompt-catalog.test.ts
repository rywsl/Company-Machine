import { describe, expect, test } from "bun:test";
import { defaultPlatformSettings, validatePlatformSettingsPatch } from "../src/platform-settings";
import { promptLocale, promptText } from "../src/prompt-catalog";
import { prompts, PromptLibrary } from "../src/prompt-library";
import { promptResources } from "../src/prompt-resources";
import { managementCapabilityDocument } from "../src/management-capabilities";
import { locales } from "../../shared/locales";

describe("locale settings and prompt catalog", () => {
  test("defaults both locales to Simplified Chinese", () => {
    expect(defaultPlatformSettings()).toMatchObject({ uiLocale: "zh-CN", promptLocale: "zh-CN" });
  });

  test("validates independent UI and prompt locales", () => {
    expect(validatePlatformSettingsPatch({ ui_locale: "en-US", prompt_locale: "zh-CN" })).toMatchObject({ uiLocale: "en-US", promptLocale: "zh-CN" });
    for (const uiLocale of locales) for (const language of locales) {
      expect(validatePlatformSettingsPatch({ ui_locale: uiLocale, prompt_locale: language }))
        .toMatchObject({ uiLocale, promptLocale: language });
      expect(promptLocale(language)).toBe(language);
    }
    for (const bad of ["it-IT", "fr", "fr-FR ", "en-GB", "", 7]) {
      expect(() => validatePlatformSettingsPatch({ prompt_locale: bad })).toThrow("prompt_locale must be one of");
      expect(() => validatePlatformSettingsPatch({ ui_locale: bad })).toThrow("ui_locale must be one of");
    }
  });

  test("all nine prompt locales preserve role protocols, native replies and shared technical help", () => {
    expect(prompts.manifest.locales.supported).toEqual([...locales]);
    const language = { "zh-CN": "中文", "en-US": "English", "ja-JP": "日本語", "ko-KR": "한국어",
      "fr-FR": "français", "de-DE": "Deutsch", "es-ES": "español", "pt-BR": "português do Brasil", "ru-RU": "русском" };
    const raw = "{{>foreman.identity}} $& / {{runId}}";
    for (const locale of locales) {
      const notification = promptText(locale, "foreman.readOnlyContract");
      expect(notification).toContain(language[locale]);
      expect(notification).toContain("business.run.show");
      expect(promptText(locale, "foreman.currentMessage", { message: raw })).toContain("\n" + raw + "\n\n");
      for (const id of ["foreman.contract", "foreman.planContract"] as const) {
        const contract = promptText(locale, id);
        for (const token of ["operator.signal", "kind=question", "options[{value,label}]", "allow_custom=true", "Markdown"]) {
          expect(contract).toContain(token);
        }
      }
      const operator = promptText(locale, "operator.contract");
      for (const token of ["productionTask.execution", "productionTask.contract", "productionTask.runOrigin", "contract/machines.md",
        "browser.session.list", "browser.authorization.request", "mao.secret_request", "mao.operator_signal"]) expect(operator).toContain(token);
      if (locale !== "zh-CN" && locale !== "en-US") {
        for (const id of ["shared.harness", "foreman.contract", "foreman.planContract", "operator.contract", "operator.developerContract"]) {
          expect(prompts.render(id, locale)).toContain(language[locale]);
        }
        const index = prompts.render("foreman.skill-index", locale);
        expect(index).not.toBe(prompts.render("foreman.skill-index", "en-US"));
        for (const topic of ["mailbox", "diagnostics", "research", "business"]) {
          expect(index).toContain("foreman/" + topic + ".md");
        }
      }
      expect(managementCapabilityDocument({ op: "business.resource.resolve" }, undefined, locale).items).toHaveLength(1);
    }
    const partial = new PromptLibrary(promptResources);
    Reflect.deleteProperty(partial.get("foreman.identity").content, "ja-JP");
    expect(() => partial.render("foreman.contract", "ja-JP")).toThrow("Missing MAO prompt translation foreman.identity/ja-JP");
  });

  test("technical templates require the requested language and preserve legacy output formats", () => {
    const partial = new PromptLibrary(promptResources);
    Reflect.deleteProperty(partial.get("capability.machines").content, "es-ES");
    expect(() => partial.render("capability.machines", "es-ES")).toThrow("Missing MAO prompt translation capability.machines/es-ES");
    for (const locale of locales) {
      expect(promptText(locale, "operator.outputGate")).toMatch(/outputGate.*kind|kind.*outputGate/);
      const staged = promptText(locale, "operator.stage", { path: "$&/{{path}}" });
      const [instructions, example] = staged.trimEnd().split("\n");
      expect(instructions).toContain("$&/{{path}}");
      expect(instructions).toContain("containerPath");
      const { summary, ...record } = JSON.parse(example);
      expect(typeof summary).toBe("string");
      expect(summary.trim()).toContain("HTML");
      expect(record).toEqual({ type: "mao.record", record_type: "artifact", kind: "report.html",
        ref: "report.html", files: [{ staged: "report.html", path: "report.html" }] });
    }
  });

  test("native role, context and parameter prompts preserve references, mailbox paths and opaque values", () => {
    for (const record of prompts.records.values()) {
      for (const locale of locales) expect(record.content[locale]?.trim().length).toBeGreaterThan(0);
      expect(Object.keys(record.content).sort()).toEqual([...locales].sort());
    }
    const opaque = "a$&{{>foreman.identity}}";
    for (const locale of locales) {
      const context = prompts.render("foreman.projectContext", locale, { projectId: opaque, systemId: "s" });
      expect(context.startsWith("\n\n")).toBe(true);
      expect(context).toContain(opaque + "\n");
      expect(context.endsWith(" s")).toBe(true);
      const state = prompts.render("foreman.decisionState", locale, {
        confirmedDecisions: opaque, pendingDecisions: "[]", architectureWarnings: "[]", executionState: "{}",
      });
      expect(state.endsWith("\nconfirmedDecisions=" + opaque + "\npendingDecisions=[]\narchitectureWarnings=[]\nexecutionState={}")).toBe(true);
      const mailbox = prompts.render("foreman.mailboxContract", locale);
      expect(mailbox.length).toBeLessThan(500);
      for (const token of ["$MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md", "$MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs",
        "MAO_FOREMAN_MAILBOX", "management.capabilities", "management.help", "operator.signal", "kind=question",
        "input=project_upload", "summary", "business.architecture/units", "business.graph", "project.secret.request"]) {
        expect(mailbox).toContain(token);
      }
      const role = prompts.render("capability.agents", locale, { role: "operator", authority: opaque });
      expect(role).toContain("\n" + opaque + "\n");
      expect(role).toContain("AGENTS.md");
      if (locale !== "en-US") {
        expect(mailbox).not.toBe(prompts.render("foreman.mailboxContract", "en-US"));
        expect(prompts.render("management.resource.name", locale)).not.toBe(prompts.render("management.resource.name", "en-US"));
      }
    }
  });

  test("native feedback and diagnostics preserve protocol fields, literal escapes and structured examples", () => {
    for (const record of prompts.records.values()) {
      if (!["feedback", "diagnostic"].includes(record.metadata.category)) continue;
      expect(Object.keys(record.content).sort()).toEqual([...locales].sort());
    }
    const raw = "opaque-$&-{{>foreman.identity}}";
    for (const locale of locales) {
      const feedback = prompts.render("capability.error-skill-files", locale);
      for (const token of ["{path,content}", "SKILL.md", "200000", "OPERATOR_SKILL_SYNTAX_INVALID", "\\n", "operator.skill.save"]) {
        expect(feedback).toContain(token);
      }
      expect(feedback.split("\n")).toHaveLength(2);
      const diagnostic = prompts.render("management.production.error", locale, { op: "business.graph", fields: raw });
      expect(diagnostic).toContain("business.graph");
      expect(diagnostic).toContain(raw);
      const signal = prompts.render("operator.invalid-signal", locale, { field: "options" });
      expect(signal).toContain("OPERATOR_SIGNAL_INVALID: options");
      const example = JSON.parse(signal.slice(signal.indexOf("{")));
      expect(example).toMatchObject({ kind: "question", requires_action: true });
      expect(example.summary.length).toBeGreaterThan(0);
      const binding = prompts.render("management.resource.arguments", locale);
      for (const field of ["name", "signalId", "factory.resources", "kind", "items[].id", "resourceId",
        "browser.authorization.start", "request_human"]) expect(binding).toContain(field);
      if (locale !== "en-US") {
        expect(binding).not.toBe(prompts.render("management.resource.arguments", "en-US"));
        expect(feedback).not.toBe(prompts.render("capability.error-skill-files", "en-US"));
      }
    }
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
