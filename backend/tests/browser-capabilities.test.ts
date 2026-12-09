import { expect, test } from "bun:test";
import { browserCapabilities, browserCdpMethodScope } from "../src/browser-capabilities";

test("classifies browser CDP methods by authorization scope", () => {
  expect(browserCdpMethodScope("Page.navigate")).toBe("page");
  expect(browserCdpMethodScope("Runtime.evaluate")).toBe("page");
  expect(browserCdpMethodScope("Target.createTarget")).toBe("browser");
  expect(browserCdpMethodScope("Browser.grantPermissions")).toBe("browser");
  expect(browserCdpMethodScope("FutureDomain.method")).toBe("unknown");
});

test("advertises the versioned browser capability surface", () => {
  const capabilities = browserCapabilities({ status: () => ({ enabled: true, state: "ready", version: "Chrome/158" }) } as never);
  expect(capabilities).toMatchObject({
    version: "mao.browser.v2",
    chrome: "Chrome/158",
    cdp: { send: true },
    script: { isolatedWorld: true, mainWorld: true },
    files: { stage: true, upload: true, download: true },
  });
  expect(capabilities.actions).toContain("browser.cdp.send");
  expect(capabilities.actions).toContain("browser.file.upload");
});
