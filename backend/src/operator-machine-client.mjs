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
  const message = op.startsWith("mcu.")
    ? "MCU response timed out. Check status and reconcile pending actions before continuing. Do not resend."
    : "Machine response timed out. Retry a call using its original requestId.";
  throw Object.assign(new Error(message), { code: "MAILBOX_TIMEOUT" });
}

// The mailbox supplies the attempt and current authorization. Aborting a local
// wait cannot withdraw an already dispatched action: use execution.interrupt.
const mcuCall = op => (args, options) => request(op, args, options);
export const mcu = Object.freeze({
  perception: Object.freeze({
    start: mcuCall("mcu.perception.start"),
    update: mcuCall("mcu.perception.update"),
    status: mcuCall("mcu.perception.status"),
    pause: mcuCall("mcu.perception.pause"),
    resume: mcuCall("mcu.perception.resume"),
    stop: mcuCall("mcu.perception.stop"),
  }),
  observe: mcuCall("mcu.observe"),
  correct: mcuCall("mcu.correct"),
  watch: mcuCall("mcu.watch"),
  events: Object.freeze({
    read: mcuCall("mcu.events.read"),
    ack: mcuCall("mcu.events.ack"),
  }),
  execute: mcuCall("mcu.execute"),
  executeAsync: mcuCall("mcu.executeAsync"),
  execution: Object.freeze({
    status: mcuCall("mcu.execution.status"),
    interrupt: mcuCall("mcu.execution.interrupt"),
  }),
  recover: mcuCall("mcu.recover"),
  experience: mcuCall("mcu.experience"),
});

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

// Pure decision support. Page reads, business policy, authorization and receipts
// remain with the caller. Never navigate or pick the next candidate implicitly.
export function createBrowseReview({ scope, limit, checkpoint } = {}) {
  const required = value => typeof value === "string" && value.trim().length > 0;
  const hash = (kind, value) => digestOf(JSON.stringify([kind, value]));
  const validLimit = value => value === undefined || Number.isSafeInteger(value) && value > 0;
  if (!required(scope) || (limit !== null && !validLimit(limit))) throw TypeError("Expected a scope and an optional positive limit");
  const scopeId = hash("scope", scope);
  const saved = checkpoint ?? { version: 1, scopeId, selections: [] };
  if (saved.version !== 1 || saved.scopeId !== scopeId || !validLimit(saved.limit) ||
      !Array.isArray(saved.selections) || saved.selections.length > (saved.limit ?? Infinity) ||
      !saved.selections.every(keys => Array.isArray(keys) && keys.length >= 1 && keys.length <= 3 &&
        keys.every(key => typeof key === "string" && /^sha256:[0-9a-f]{64}$/.test(key)))) {
    throw TypeError("Invalid browse checkpoint or scope mismatch");
  }
  const selections = structuredClone(saved.selections);
  const seen = new Set(selections.flat());
  // Omission resumes the previous instructions. Explicit null retires a
  // superseded reading limit without dropping the deduplication history.
  const budget = limit === null ? Infinity : Math.min(limit ?? Infinity, saved.limit ?? Infinity);
  const candidates = new Map();
  const duplicates = new Map();
  function identities(item) {
    if (!required(item?.id)) throw TypeError("Expected a stable string candidate id");
    const child = required(item.parentId);
    const keys = [child ? hash("child", [item.parentId.trim(), item.id.trim()]) : hash("id", item.id.trim())];
    if (item.url != null) {
      const url = new URL(item.url);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw TypeError("Invalid candidate URL");
      // Retain application parameters (including ?id=) and client-side routes.
      for (const key of [...url.searchParams.keys()]) if (/^utm_|^(gclid|fbclid)$/i.test(key)) url.searchParams.delete(key);
      url.searchParams.sort();
      // Child records may share one page URL.
      if (!child) keys.push(hash("url", url.href));
    }
    if (required(item.key)) keys.push(hash("key", item.key.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase()));
    return keys;
  }
  function select(entry, reason) {
    if (!required(reason)) throw TypeError("Explain the missing evidence before choosing");
    if (!entry || selections.length >= budget) throw Error("Expected a current candidate within any explicit limit");
    selections.push(entry.keys);
    for (const key of entry.keys) seen.add(key);
    return { item: structuredClone(entry.item), reason: reason.trim(),
      ...(Number.isFinite(budget) && { remaining: budget - selections.length }) };
  }
  return Object.freeze({
    get remaining() {
      return Number.isFinite(budget) ? Math.max(0, budget - selections.length) : undefined;
    },
    offer(items) {
      candidates.clear();
      duplicates.clear();
      if (!Array.isArray(items)) throw TypeError("Expected visible candidates");
      if (selections.length >= budget) return [];
      const unique = new Set(seen);
      const entries = items.map(item => ({ item: structuredClone(item), keys: identities(item) }));
      for (const entry of entries) {
        const { item, keys } = entry;
        if (keys.some(key => unique.has(key))) {
          duplicates.set(JSON.stringify(keys), entry);
          continue;
        }
        for (const key of keys) unique.add(key);
        candidates.set(keys[0], entry);
      }
      return Array.from(candidates.values(), entry => structuredClone(entry.item));
    },
    choose(id, reason, parentId) {
      const [identity] = identities({id, parentId});
      const matches = parentId === undefined && !candidates.has(identity)
        ? [...candidates.values()].filter(entry => entry.item.id === id) : [];
      if (matches.length > 1) throw Error("Specify the parentId for this ambiguous item id");
      const entry = candidates.get(identity) ?? matches[0];
      const result = select(entry, reason);
      candidates.delete(entry.keys[0]);
      return result;
    },
    duplicates: () => Array.from(duplicates.values(), entry => structuredClone(entry.item)),
    revisit(item, reason) {
      const identity = JSON.stringify(identities(item));
      const result = select(duplicates.get(identity), reason);
      duplicates.delete(identity);
      return result;
    },
    // Do not persist page contents, URL parameters or the user's preferences.
    checkpoint: () => ({ version: 1, scopeId, ...(Number.isFinite(budget) && { limit: Math.max(budget, selections.length) }),
      selections: structuredClone(selections) }),
  });
}

// Only the host resolves this opaque ID and checks the attempt's current grant.
export function desktopSurface(surfaceId) {
  const invalid = () => Object.assign(new TypeError("Invalid desktop request"), { code: "DESKTOP_PERCEPTION_INVALID" });
  const record = value => value && typeof value === "object" && !Array.isArray(value);
  if (typeof surfaceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(surfaceId)) throw invalid();
  return Object.freeze({
    async observe(perception) {
      if (perception === undefined) return request("desktop.observe", { surfaceId });
      if (!record(perception)
        || Object.keys(perception).some(key => !["source", "viewId", "frame", "details", "region", "since"].includes(key))
        || (perception.source !== undefined && perception.source !== "vision")) throw invalid();
      return request("desktop.observe", { surfaceId, perception });
    },
    async annotate(annotation, basis) {
      if (!record(annotation)) throw invalid();
      if (annotation.revoke === true) {
        if (basis !== undefined || Object.keys(annotation).some(key => !["id", "revision", "revoke"].includes(key))) throw invalid();
        return request("desktop.annotate", { surfaceId, annotation });
      }
      if (!record(basis) || Object.keys(basis).some(key => !["viewId", "frame", "target"].includes(key))) throw invalid();
      const { viewId, frame, target } = basis;
      if (typeof viewId !== "string" || !viewId || !Number.isSafeInteger(frame) || frame <= 0
        || typeof target !== "string" || !target) throw invalid();
      return request("desktop.annotate", { surfaceId, viewId, frame, target, annotation });
    },
  });
}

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
    observe: perception => call("observe", perception === undefined ? {} : { perception }),
    annotationBasis: () => call("observe", { forAnnotation: true }),
    annotate: async (annotation, { annotationVersion, index } = {}) =>
      (await call("annotate", { annotation, annotationVersion, index })).annotation,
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
