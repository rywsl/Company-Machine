import { expect, test } from "bun:test";
import { testProcessWindowPolicy } from "../../tools/test-windows";

test("Windows test processes hide console windows while the CrossDesk target remains visible", () => {
  const platform = process.platform;
  const original = process.env.MAO_CROSSDESK_TEST_WINDOW;
  try {
    process.env.MAO_CROSSDESK_TEST_WINDOW = "D:/fixtures/crossdesk-window.exe";
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["bun", "test"], undefined)).toBe(platform === "win32");
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["D:/fixtures/CROSSDESK-WINDOW.exe"], undefined)).toBe(false);
    expect(testProcessWindowPolicy.hideUnlessVisibleFixture(["bun", "test"], { windowsHide: false })).toBe(false);
  } finally {
    if (original === undefined) delete process.env.MAO_CROSSDESK_TEST_WINDOW;
    else process.env.MAO_CROSSDESK_TEST_WINDOW = original;
  }
});
