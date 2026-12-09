import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedBrowser } from "../src/managed-browser";

test("stages a browser file through chunked workbench phases", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-file-"));
  const browser = new ManagedBrowser({ root });
  try {
    const started = browser.fileStage({ phase: "start", name: "video.mp4", mimeType: "video/mp4", size: 5 });
    const transferId = String(started.transferId);
    expect(browser.fileStage({ phase: "chunk", transferId, offset: 0, base64: Buffer.from("hello").toString("base64") })).toMatchObject({ received: 5 });
    const completed = browser.fileStage({ phase: "complete", transferId });
    expect(completed).toMatchObject({ id: transferId, name: "video.mp4", size: 5 });
    expect(browser.fileStage({ fileHandle: transferId })).toEqual({ id: transferId });
  } finally {
    await browser.close();
    expect(existsSync(join(root, "transfers"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  }
});

test("stages an inline browser file with a bounded payload", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-file-inline-"));
  const browser = new ManagedBrowser({ root });
  try {
    const result = browser.fileStage({ kind: "inline", name: "note.txt", mimeType: "text/plain", base64: Buffer.from("hello").toString("base64") });
    expect(result).toMatchObject({ name: "note.txt", mimeType: "text/plain", size: 5 });
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});
