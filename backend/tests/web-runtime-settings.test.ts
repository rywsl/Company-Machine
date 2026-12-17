import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "rebrowser-puppeteer-core";
import type { Bootstrap } from "../../frontend/src/types";
import { defaultPlatformSettings, type PlatformContainerRuntime, type PlatformLocale } from "../src/platform-settings";

// Resolve the same React instance as the Web app, outside the backend's non-JSX TypeScript project.
const { createRequire } = await import("node:module" as string);
const fromWeb = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { createElement } = fromWeb("react");
const { renderToStaticMarkup } = fromWeb("react-dom/server");
const { SettingsPage } = fromWeb("./src/components/SettingsPage.tsx");
const { BrowserPreferences } = fromWeb("./src/components/BrowserWorkbench.tsx");

function renderSettings(provider: PlatformContainerRuntime, locale: PlatformLocale): string {
  const bootstrap: Pick<Bootstrap, "harnesses" | "foreman" | "dependencies" | "constitution" | "platform_settings"> = {
    harnesses: [{ id: "codex", name: "Codex", enabled: true, execution_scope: "container" }],
    foreman: { configured: false },
    dependencies: { harnesses: [], [provider]: { state: "online", provider }, storage: { mode: "local" } },
    constitution: { limits: [] },
    platform_settings: defaultPlatformSettings({
      MAO_CONTAINER_RUNTIME: provider,
      MAO_PODMAN_EXECUTABLE: "/fixture/podman",
      MAO_KIRI_SOCKET: "/fixture/kiri.sock",
    }),
  };
  const value = { link: {}, status: { enabled: true, showWorkbench: true, state: "ready" } };
  return renderToStaticMarkup(createElement(BrowserPreferences.Provider, { value },
    createElement(SettingsPage, { bootstrap, locale })));
}

test("keeps runtime controls in one panel and explains the selected execution boundary", () => {
  for (const provider of ["local", "podman", "kiri"] as const) {
    const html = renderSettings(provider, "zh-CN");
    const panels = [...html.matchAll(/<section\b[^>]*aria-labelledby="runtime-heading"[^>]*>([\s\S]*?)<\/section>/g)];
    expect(panels).toHaveLength(1);
    const [panel, content] = panels[0];
    expect(html.slice(0, panels[0].index)).toContain('aria-label="启用内置浏览器"');
    expect(html.replace(panel, "")).toContain("存储与密钥");
    expect(content).not.toContain("存储与密钥");
    expect(content).not.toContain('aria-label="启用内置浏览器"');
    expect(content).not.toMatch(/class="(?:[^"]* )?panel(?: |")/);

    const local = provider === "local";
    const engine = provider === "podman" ? "Podman" : "Kiri";
    let previous = -1;
    for (const marker of [
      'id="runtime-heading"', 'id="runtime-provider"', `value="${provider}" selected=""`,
      local ? "请只运行可信代码" : `使用 ${engine} 容器`,
      "切换不会迁移运行中的应用", "内置浏览器始终在宿主机上独立运行",
      ...(local ? [] : [provider === "podman" ? "Podman 可执行文件路径" : "Kiri Unix Socket 路径"]),
      'id="harness-heading"', "安装与升级", "编辑厂长参数", "配置 Operator Harness", "管理 Harness 凭据", 'id="machine-gateway-heading"',
    ]) {
      const position = content.indexOf(marker);
      expect(position).toBeGreaterThan(previous);
      previous = position;
    }
    expect(content.includes('value="/fixture/podman"')).toBe(provider === "podman");
    expect(content.includes('value="/fixture/kiri.sock"')).toBe(provider === "kiri");
    expect(content).toContain("网关在宿主机监听端口");
    expect(content.includes("允许出网的域名")).toBe(!local);
    expect(content.includes("Codex 升级到最新版")).toBe(!local);
    expect(content).toContain(local ? "保留已有的容器镜像绑定" : "移除该 Harness 的镜像绑定");
    const location = content.match(/<select[^>]*aria-label="Codex 默认运行位置"[^>]*>[\s\S]*?<\/select>/)?.[0];
    expect(location).toContain(`value="${local ? "local" : "container"}" selected=""`);
    expect(location?.includes("disabled")).toBe(local);
  }
  const english = renderSettings("kiri", "en-US");
  expect(english).toContain("run in Kiri containers");
  expect(english).toContain("built-in browser runs independently on the MAO host");
});

const chrome = process.env.MAO_TEST_CHROME;
if (chrome) {
  const withPage = async (run: (page: Page, url: string) => Promise<void>) => {
    const { startServer } = await import("../src/server");
    const puppeteer = fromWeb("rebrowser-puppeteer-core").default;
    const root = mkdtempSync(join(tmpdir(), "mao-settings-ui-"));
    const dbPath = join(root, "factory.db");
    const app = startServer({ storageRoot: root, dbPath, legacyPath: dbPath, port: 0, hostname: "127.0.0.1", dispatchWork: false });
    try {
      const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: join(root, "chrome") });
      try {
        await run(await browser.newPage(), String(app.server.url));
      } finally {
        await browser.close();
      }
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  };

  const openSidebar = async (page: Page) => {
    await page.waitForSelector(".mao-float");
    await page.click(".mao-float");
    await page.waitForSelector(".sidebar.is-open:not([inert])");
    await page.waitForFunction(() => !document.querySelector(".sidebar")!.getAnimations().length);
  };

  test("recovers failed bootstrap and keeps keyboard and mobile navigation reachable", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.setViewport({ width: 1366, height: 768 });
    await page.evaluateOnNewDocument(() => localStorage.setItem("mao-m18-web-layout", JSON.stringify({ maoTop: 918 })));
    let offline = true;
    await page.setRequestInterception(true);
    page.on("request", request => offline && new URL(request.url()).pathname === "/api/web/bootstrap"
      ? request.respond({ status: 503, contentType: "application/json", body: '{"message":"unavailable"}' })
      : request.continue());
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".boot-screen [role=alert]");
    expect(await page.$eval(".boot-screen button", button => button.textContent)).toContain("重新加载");
    offline = false;
    await page.click(".boot-screen button");
    await page.waitForSelector(".metric-card");
    expect(await page.$(".boot-screen")).toBeNull();
    expect(await page.evaluate(() => Array.from(document.querySelectorAll(".metric-card"))
      .find(card => card.textContent?.includes("项目资源") && !card.matches("button,[role=button]"))?.textContent)).toContain("暂无资源请求");
    expect(await page.$eval(".sidebar", sidebar => sidebar.hasAttribute("inert"))).toBe(true);
    expect(await page.$eval(".mao-float", button => button.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.matches(".mao-float"))).toBe(true);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar.is-open:not([inert])");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".mao-float:focus");
    await openSidebar(page);
    await page.click(".sidebar-brand button");
    await page.waitForSelector(".mao-float:focus");

    await page.setViewport({ width: 390, height: 844 });
    expect(await page.$eval(".mao-float", button => {
      const box = button.getBoundingClientRect();
      return box.top >= 0 && box.top < 68 && box.left >= 0 && box.left < 68 &&
        Array.from(document.querySelectorAll(".metric-card")).every(card => card.getBoundingClientRect().top >= box.bottom);
    })).toBe(true);
    await openSidebar(page);
    await page.click(".sidebar .nav-item:nth-child(3)");
    await page.waitForSelector(".filter-pill-group");
    await page.waitForSelector(".sidebar[inert]");
    expect(await page.$(".mao-float")).not.toBeNull();
  }));

  test("closing Foreman settings preserves the runtime draft without opening chat", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openSidebar(page);
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item"))
      .find(button => button.textContent?.includes("设置"))!.click());
    await page.waitForSelector("#runtime-provider");
    const draft = await page.evaluate(() =>
      document.querySelector<HTMLSelectElement>("#runtime-provider")?.value === "kiri" ? "podman" : "kiri");
    await page.select("#runtime-provider", draft);
    await page.waitForSelector("#runtime-engine-path");
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".runtime-settings button"))
      .find(button => button.textContent === "编辑厂长参数")!.click());
    const close = '[aria-label="关闭 Harness 配置"]';
    await page.waitForSelector(close);
    expect(await page.evaluate(() => document.querySelector(".settings-harness-overlay h2")?.textContent)).toBe("配置厂长 Harness");
    await page.click(close);
    await page.waitForSelector(close, { hidden: true });
    expect(await page.evaluate(() => document.querySelector<HTMLSelectElement>("#runtime-provider")?.value)).toBe(draft);
    expect(await page.$("#global-foreman-panel")).toBeNull();
  }));
}
