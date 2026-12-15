import { createInterface } from "node:readline";
import { readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const mailbox = process.argv[2] ?? "/factory/objective-worker";
const output = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const error = (id, code, message) => output({ jsonrpc: "2.0", id, error: { code, message } });

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let message;
  try { message = JSON.parse(line); }
  catch {
    error(null, -32700, "parse error");
    continue;
  }
  try {
    const id = "r-" + randomUUID().replaceAll("-", "");
    const request = `${mailbox}/requests/${id}`;
    await writeFile(request + ".part", JSON.stringify({ id, op: "mcp", args: { message } }), { flag: "wx" });
    await rename(request + ".part", request + ".json");
    const deadline = performance.now() + 15_000;
    for (;;) {
      try {
        const response = JSON.parse(await readFile(`${mailbox}/responses/${id}.json`, "utf8"));
        if (!response.ok || response.id !== id) throw new Error("invalid mailbox response");
        if (response.result.message !== null) output(response.result.message);
        break;
      } catch (failure) {
        if (failure.code !== "ENOENT" || performance.now() >= deadline) throw failure;
        await delay(50);
      }
    }
  } catch {
    if (message?.id !== undefined) error(message.id, -32603, "mailbox unavailable");
  }
}
