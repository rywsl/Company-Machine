import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export async function request(op, args = {}, {signal} = {}) {
  signal?.throwIfAborted();
  const mailbox = process.env.MAO_OPERATOR_MAILBOX;
  if (!mailbox) throw new Error("MAO_OPERATOR_MAILBOX is unavailable");
  const id = "r-" + randomUUID().replaceAll("-", "");
  const path = join(mailbox, "requests", id + ".json");
  await writeFile(path + ".tmp", JSON.stringify({ id, op, args }), { flag: "wx", mode: 0o644 });
  await rename(path + ".tmp", path);
  const waitForEvent = op === "browser.watch.next" || op === "browser.watch.nextNotice";
  const deadline = waitForEvent ? Infinity : Date.now() + 180_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    let response;
    try {
      response = JSON.parse(await readFile(join(mailbox, "responses", id + ".json"), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await delay(100, undefined, {signal});
      continue;
    }
    if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result;
  }
  throw new Error("Machine response timed out. Retry a call using its original requestId.");
}

// The host holds one event request until the cursor advances. This also works across
// container bind mounts that do not forward native filesystem notifications.
async function* visualEvents(watchId, op, signal) {
  let after=0;
  while (!signal?.aborted) {
    let event;
    try { event=await request(op,{watchId,after},{signal}); }
    catch (error) { if (signal?.aborted || error.code==="BROWSER_WATCH_ENDED") return; throw error; }
    if (event.state==="ended") return;
    after=event.seq;
    yield event;
  }
}

export async function* visualNotices(watchId, {signal} = {}) {
  for await (const event of visualEvents(watchId,"browser.watch.nextNotice",signal)) yield event.notice;
}


export async function mountVisualWatcher(target, program) {
  // Import a published project entry inside the same guest environment as an inline handler.
  const handler = typeof program === "string" || program instanceof URL
    ? (await import(program instanceof URL ? program.href : pathToFileURL(resolve(program)).href)).default : program;
  if (typeof handler !== "function") throw Error("A visual watcher needs a handler or a mounted module with a default export");
  const {watchId} = await request(target.sessionId ? "browser.session.watch" : "machine.browser.watch", target);
  const controller = new AbortController();
  const close = async () => {
    if (controller.signal.aborted) return;
    controller.abort();
    await request("browser.watch.unmount",{watchId});
  };
  const screenshot = async () => {
    const {attachment} = await request("browser.watch.frame",{watchId});
    return join(process.env.MAO_OPERATOR_MAILBOX, attachment.path);
  };
  const notify = message => request("browser.watch.notify",{watchId,message});
  const done = (async () => {
    try {
      for await (const event of visualEvents(watchId,"browser.watch.next",controller.signal)) {
        await handler({watchId,sequence:event.seq,screenshot,notify,request});
      }
    } finally { await close(); }
  })();
  // The caller can await done for errors, or keep doing other work until a notice arrives.
  void done.catch(()=>undefined);
  return {watchId, close, done, screenshot, notices:({signal}={})=>visualNotices(watchId,{signal:signal || controller.signal})};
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
