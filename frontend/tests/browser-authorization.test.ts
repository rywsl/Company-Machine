import { expect, test } from "bun:test";
import { authorizationStageLabel } from "../src/components/BrowserAuthorizationCard";
import { browserTabTitle, workbenchError } from "../src/components/workbench-connection";
import { locales } from "../../shared/locales";

test("only platform authorization tabs and known browser errors follow the interface locale", () => {
  for (const locale of locales) {
    for (const title of ["授权页面", "授权弹窗"]) {
      const tab = { title, url: "https://example.org/" };
      expect(browserTabTitle(tab, false, locale)).toBe(title);
      expect(browserTabTitle(tab, true, locale) === title).toBe(locale === "zh-CN");
      expect(browserTabTitle({ ...tab, title: "名称" }, true, locale)).toBe("名称");
    }
    for (const error of ["浏览器操作未完成", "请等待当前授权页面显示后再操作"]) {
      expect(workbenchError(error, locale) === error).toBe(locale === "zh-CN");
    }
    expect(workbenchError("PAGE_DISCONNECTED", locale)).toBe("PAGE_DISCONNECTED");
  }
});

test("web login prompts for the missing page without changing verification and provider states", () => {
  const waiting = { stage: "waiting", mode: "web", origin: "https://example.org" } as const;
  expect(authorizationStageLabel("waiting", { ...waiting, needsLoginPage: true })).toBe("请打开登录页，完成后回到这里确认");
  expect(authorizationStageLabel("waiting", { ...waiting, canConfirmLogin: true })).toBe("等待你确认登录");
  expect(authorizationStageLabel("waiting", { ...waiting, verification: { code: "account_marker_missing" } })).toBe("等待站点显示已登录内容");
  for (const mode of ["pkce", "device"] as const) {
    expect(authorizationStageLabel("waiting", { ...waiting, mode })).toBe("等待服务商确认");
  }
  expect(authorizationStageLabel("waiting", waiting)).toBe("等待服务商确认");
  expect(authorizationStageLabel("applied")).toBe("授权完成");
  expect(authorizationStageLabel("cancelled")).toBe("授权已取消");
});
