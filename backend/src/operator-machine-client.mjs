import { createHash, randomUUID } from "node:crypto";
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
    if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code, resumeAt: response.error.resumeAt });
    return response.result;
  }
  throw Object.assign(new Error("Machine response timed out. Retry a call using its original requestId."), { code: "MAILBOX_TIMEOUT" });
}

// One logical delivery. Multi-stage programs retain control of their own batching and checkpoints.
async function deliver({ tool, input, requestId, programFiles }) {
  if (typeof requestId !== "string" || !/^[\w.:-]{1,128}$/.test(requestId)) throw new TypeError("Use a stable Machine requestId");
  try {
    let task = await request("operator.task.get");
    if (task.problem || !task.primaryMachineId) return { status: "needs_agent", reason: "machine_unavailable" };
    if (task.outstanding) {
      await request("machine.call", { machineId: task.primaryMachineId, tool, input, requestId, programFiles });
      task = await request("operator.task.get");
    }
    if (task.outstanding || !task.receipts?.length) return { status: "needs_agent", reason: "delivery_incomplete",
      diagnostics: { outstanding: String(task.outstanding ?? "missing_receipt").slice(0, 3000) } };
    return { status: "completed", result: { count: task.receipts.length } };
  } catch (error) {
    const code = String(error.code ?? "").toUpperCase();
    const reason = ["RATE_LIMIT", "RATE_LIMITED", "HTTP_429", "429"].includes(code) ? "rate_limit"
      : ["AUTHORED_MACHINE_TIMEOUT", "MAILBOX_TIMEOUT", "TIMEOUT"].includes(code) ? "timeout"
      : ["DEPENDENCY_UNAVAILABLE", "TEMPORARY_UNAVAILABLE"].includes(code) ? code.toLowerCase() : undefined;
    if (reason) return { status: "waiting", reason, resumeAt: error.resumeAt };
    return { status: "needs_agent", reason: "machine_call_failed", diagnostics: { code: code.slice(0, 100) } };
  }
}

const chunkBytes = 512 * 1024;
const digestOf = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");

async function putBlob(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > chunkBytes) throw new TypeError("Expected at most 512 KiB of bytes");
  const data = Buffer.from(bytes);
  const ref = await request("operator.script.put", { data: data.toString("base64") });
  if (ref.digest !== digestOf(data) || ref.size !== data.length) throw Error("Script blob receipt mismatch");
  return { digest: ref.digest, size: ref.size };
}

async function getBlob(digest) {
  const blob = await request("operator.script.get", { digest });
  const data = Buffer.from(blob.data, "base64");
  if (data.length > chunkBytes || digestOf(data) !== digest) throw Error("Script blob digest mismatch");
  return data;
}

async function* chunks(refs) {
  for (const ref of refs) {
    const data = await getBlob(ref.digest);
    if (ref.size !== data.length) throw Error("Script blob size mismatch");
    yield data;
  }
}

export const script = Object.freeze({
  deliver,
  start: options => request("operator.script.start", options),
  status: () => request("operator.script.status"),
  logs: () => request("operator.script.logs"),
  result: () => request("operator.script.result"),
  pause: () => request("operator.script.pause"),
  resume: () => request("operator.script.resume"),
  stop: () => request("operator.script.stop"),
  checkpoint: state => request("operator.script.checkpoint", { state }),
  progress: progress => request("operator.script.progress", { progress }),
  async readInput() {
    const path = process.env.MAO_OPERATOR_SCRIPT_INPUT;
    if (!path) throw Error("MAO_OPERATOR_SCRIPT_INPUT is unavailable");
    return JSON.parse(await readFile(path, "utf8"));
  },
  finish(outcome) {
    if (!["completed", "waiting", "retrying", "needs_agent", "failed"].includes(outcome?.status)) throw Error("Invalid script status");
    process.stdout.write(JSON.stringify(outcome) + "\n");
  },
  putBlob, getBlob, chunks,
  async writeChunks(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array");
    const refs = [];
    for (let i = 0; i < bytes.length; i += chunkBytes) refs.push(await putBlob(bytes.subarray(i, i + chunkBytes)));
    return refs;
  },
  async readChunks(refs) {
    const parts = [];
    for await (const part of chunks(refs)) parts.push(part);
    return Buffer.concat(parts);
  },
});

// A page stays bound to one authorized session or one paused Machine call. The
// host verifies the binding on every operation, including each step of a batch.
export function browserPage(target) {
  const session = target?.sessionId !== undefined;
  if (session === (target?.machineId !== undefined) || !(session ? target.sessionId : target.machineId && target.requestId)) {
    throw Error("Expected sessionId or machineId with the original requestId and input");
  }
  const id = session ? { sessionId: target.sessionId }
    : { machineId: target.machineId, requestId: target.requestId, input: structuredClone(target.input) };
  const scope = session ? "browser.session." : "machine.browser.";
  const call = async (name, args) => {
    const reply = await request(scope + name, { ...args, ...id });
    if (!session && reply.status === "completed") throw Error("Browser Machine is no longer paused");
    return reply;
  };
  const step = async action => (await call("step", session ? { action } : { step: action })).page;
  return Object.freeze({
    capabilities: () => call("capabilities"),
    step,
    snapshot: async () => (await call("observe")).page,
    screenshot: () => call("observe", { screenshot: true }),
    watch: handler => mountVisualWatcher(id, handler),
    waitFor: (selector, { timeoutMs } = {}) => step({ type: "waitFor", selector, timeoutMs }),
    async evaluate(expression, options = {}) {
      const result = await call("script.evaluate", { ...options, expression });
      return (session ? result : result.result)?.value;
    },
    batch: async actions => (await call("batch", { actions })).batch,
  });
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
