import { expect, test } from "bun:test";
import { authorizationStageLabel } from "../src/components/BrowserAuthorizationCard";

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
