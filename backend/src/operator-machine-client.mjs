import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export async function request(op, args = {}) {
  const mailbox = process.env.MAO_OPERATOR_MAILBOX;
  if (!mailbox) throw new Error("MAO_OPERATOR_MAILBOX is unavailable");
  const id = "r-" + randomUUID().replaceAll("-", "");
  const path = join(mailbox, "requests", id + ".json");
  await writeFile(path + ".tmp", JSON.stringify({ id, op, args }), { flag: "wx", mode: 0o644 });
  await rename(path + ".tmp", path);
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    let response;
    try {
      response = JSON.parse(await readFile(join(mailbox, "responses", id + ".json"), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await delay(100);
      continue;
    }
    if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result;
  }
  throw new Error("Machine response timed out. Retry a call using its original requestId.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [op, json] = process.argv.slice(2);
  try {
    console.log(JSON.stringify(await request(op, json ? JSON.parse(json) : {})));
  } catch (error) {
    console.error(error.code ?? "MACHINE_REQUEST_FAILED", error.message);
    process.exitCode = 1;
  }
}
