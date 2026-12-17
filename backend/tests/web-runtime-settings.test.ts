import { expect, test } from "bun:test";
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
      'id="harness-heading"', "安装与升级", "配置 Operator Harness", "管理 Harness 凭据", 'id="machine-gateway-heading"',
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
