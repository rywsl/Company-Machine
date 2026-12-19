import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { harnessCredentialPrompt } from "../../backend/src/harness-credential-card";
import { policyChangeCard } from "../../backend/src/permission-wait";
import { locales } from "../../shared/locales";
import { actionMessages } from "../src/action-messages";
import { ActionCardModal } from "../src/components/ActionCardModal";
import { humanActionLabel, PassiveActionCard } from "../src/components/PassiveActionCard";
import type { HumanActionCard } from "../src/types";

const card = (fields: Partial<HumanActionCard>): HumanActionCard => ({
  id: "test", kind: "foreman_question", status: "open", title: "问题", summary: "原文", payload: {},
  answerSchema: {}, idempotencyKey: "test", createdAt: "", updatedAt: "", ...fields,
});

test("platform action cards render localized messages without changing payloads or free text", () => {
  const prompt = harnessCredentialPrompt({ role: "foreman", runtime: "codex" })!;
  const item = card(prompt);
  const initial = structuredClone(item);
  for (const locale of locales) {
    const display = actionMessages(item, locale);
    const modal = renderToStaticMarkup(<ActionCardModal card={item} locale={locale}
      onClose={() => {}} onChanged={async () => {}} onConfigureForeman={() => {}} />);
    const passive = renderToStaticMarkup(<PassiveActionCard card={item} locale={locale} onChanged={async () => {}} />);
    for (const html of [modal, passive]) {
      expect(html).toContain(display.title);
      expect(html).toContain(display.summary);
      expect(html).toContain(display.detail!);
      expect(html).toContain("Codex");
      if (locale !== "zh-CN") {
        expect(html).not.toContain(prompt.title);
        expect(html).not.toContain(prompt.summary);
        expect(html).not.toContain(prompt.detail);
      }
    }
  }
  expect(item).toEqual(initial);
  const purpose = "为 厂长 (Foreman) 配置 Codex 保险箱凭据，限此项目";
  expect(actionMessages(card(harnessCredentialPrompt({ role: "foreman", runtime: "codex" }, purpose)!), "en-US").summary).toBe(purpose);
  const named = card({ ...prompt, summary: "请为工位「收集{1}$&」的专用 Codex 配置 op:v1 授权模型凭据",
    payload: { ...prompt.payload, role: "operator", unit_id: "u", profile_id: "op:v1" } });
  expect(actionMessages(named, "en-US").summary).toContain("“收集{1}$&” and its dedicated Codex profile op:v1");
  expect(actionMessages({ ...named, payload: { ...named.payload, profile_id: "op:v2" } }, "en-US").summary).toBe(named.summary);
});

test("action message recognition requires matching kinds, complete templates and structured arguments", () => {
  const browser = card({ kind: "browser_authorization", title: "浏览器授权", summary: "https://example.org", detail: "浏览器授权" });
  expect(actionMessages(browser, "en-US")).toEqual({ title: "Browser authorization", summary: browser.summary, detail: browser.detail });
  expect(actionMessages({ ...browser, kind: "foreman_question" }, "en-US").title).toBe(browser.title);
  const secret = card({ kind: "secret_request", title: "项目资源待配置", summary: "项目需要配置 API_{0}$&",
    payload: { name: "API_{0}$&" }, detail: "项目资源待配置" });
  expect(actionMessages(secret, "en-US")).toMatchObject({ summary: "Configure API_{0}$& for this project", detail: secret.detail });
  expect(actionMessages({ ...secret, payload: { name: "API" } }, "en-US").summary).toBe(secret.summary);
  const wait = card({ kind: "foreman_unavailable", title: "Foreman 运行环境待处理", summary: "尚未配置 Foreman Harness",
    detail: "Foreman 在 12345 秒等待窗口后仍不可用。", payload: { grace_seconds: 12345 } });
  expect(actionMessages(wait, "en-US").detail).toBe("Foreman is still unavailable after 12,345 s.");
  expect(actionMessages({ ...wait, payload: { grace_seconds: 5 } }, "en-US").detail).toBe(wait.detail);
  const failure = card({ kind: "foreman_failed", title: "Foreman 本轮处理失败", summary: "Foreman 未能完成本轮处理", detail: "SESSION_TIMEOUT" });
  expect(actionMessages(failure, "en-US")).toMatchObject({ title: "Foreman turn failed", detail: "SESSION_TIMEOUT" });
  const policy = card(policyChangeCard(failure, "unit-run"));
  expect(actionMessages(policy, "en-US").title).toBe("Sandbox policy change request");
  const userRequest = card({ kind: "constitution_request", title: "宪法修改申请", summary: "申请类型 change_policy",
    detail: policy.detail, payload: { option: "change_policy" } });
  expect(actionMessages(userRequest, "en-US")).toMatchObject({ summary: "Request to change policy", detail: policy.detail });
  const proposal = card({ kind: "constitution_proposal", title: "确认签署宪法 MRL 修订草案", summary: "项目资源待配置",
    detail: "已通过 MRL 静态检查（2 条规则，1 项数值上限）。", payload: { rules: 2, limits: [1] } });
  expect(actionMessages(proposal, "en-US")).toMatchObject({ summary: proposal.summary, detail: "MRL static checks passed. Rules (2), numeric limits (1)." });
  expect(actionMessages({ ...proposal, payload: {} }, "en-US").detail).toBe(proposal.detail);
  for (const [summary_template, summary] of [["foreman", "厂长提交宪法 MRL 修订草案"], ["proposal", "宪法 MRL 修订草案"]]) {
    for (const locale of locales) {
      expect(actionMessages({ ...proposal, summary }, locale).summary).toBe(summary);
      const generated = { ...proposal, summary, payload: { ...proposal.payload, summary_template } };
      expect(actionMessages(generated, locale).summary === summary).toBe(locale === "zh-CN");
      expect(actionMessages({ ...generated, summary: "名称" }, locale).summary).toBe("名称");
    }
  }
});

test("project uploads localize only the generated file count receipt, leaving the conversation intact", () => {
  const value = "已上传本地项目（3 个文件）";
  const upload = card({ title: "选择本地项目", summary: "发给我的项目", payload: { input: "project_upload" },
    status: "answered", answer: { action: "upload", value, fileCount: 3 } });
  expect(actionMessages(upload, "en-US")).toMatchObject({ title: upload.title, summary: upload.summary });
  expect(humanActionLabel(upload, "en-US")).toBe("Local project uploaded. Files (3)");
  expect(upload.answer?.value).toBe(value);
  expect(humanActionLabel({ ...upload, answer: { ...upload.answer, fileCount: 2 } }, "en-US")).toBe(value);
  expect(humanActionLabel({ ...upload, answer: { action: "select", value } }, "en-US")).toBe(value);
});
