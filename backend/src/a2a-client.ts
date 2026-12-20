import type { A2APeer } from "./a2a-config";
import { fetchResearchUrl, type ForemanResearchOptions } from "./foreman-research";
import { digestBytes, randomUuid } from "./legacy/foundation";

type Actor = { role: "operator"; unitId: string; unitRunId: string; attempt: number }
  | { role: "foreman"; profileId: string; sessionId?: string };
type Fields = Record<string, unknown>;
type Active = () => boolean | Promise<boolean>;
export type A2AClient = {
  call(actor: Actor, op: string, args: Fields, active: Active): Promise<unknown>;
};

const states = new Set(["TASK_STATE_UNSPECIFIED", "TASK_STATE_SUBMITTED", "TASK_STATE_WORKING",
  "TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_INPUT_REQUIRED",
  "TASK_STATE_REJECTED", "TASK_STATE_AUTH_REQUIRED"]);
const record = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 512 && value.trim().length > 0;
const invalid = (): never => { throw new Error("A2A_RESPONSE_INVALID"); };

function textParts(value: unknown): string[] {
  if (!record(value) || !Array.isArray(value.parts)) return invalid();
  // Never fetch URLs or pass files, metadata, history or callback instructions to a tool caller.
  return value.parts.flatMap(part => record(part) && typeof part.text === "string" ? [part.text] : []);
}

function decodeReply(raw: unknown, id: string, send: boolean) {
  if (!record(raw) || raw.jsonrpc !== "2.0" || raw.id !== id) return invalid();
  if ("error" in raw) throw new Error("A2A_REMOTE_ERROR");
  const result = raw.result;
  if (!record(result) || (send && ("message" in result) === ("task" in result))) return invalid();
  if (send && "message" in result) {
    const message = result.message;
    if (!record(message) || message.role !== "ROLE_AGENT" || !identifier(message.messageId) || "taskId" in message) return invalid();
    const text = textParts(message).join("\n");
    if (!text || (message.contextId !== undefined && !identifier(message.contextId))) return invalid();
    return { state: "TASK_STATE_COMPLETED", text, contextId: message.contextId, taskId: undefined };
  }
  const task = send ? result.task : result;
  if (!record(task) || !identifier(task.id) || (task.contextId !== undefined && !identifier(task.contextId))
    || !record(task.status) || typeof task.status.state !== "string" || !states.has(task.status.state)) return invalid();
  const message = task.status.message;
  if (message !== undefined && (!record(message) || message.role !== "ROLE_AGENT" || !identifier(message.messageId)
    || (message.taskId !== undefined && message.taskId !== task.id)
    || (message.contextId !== undefined && message.contextId !== task.contextId))) return invalid();
  if (task.artifacts !== undefined && !Array.isArray(task.artifacts)) return invalid();
  const parts = message ? textParts(message) : [];
  const text = parts.concat((task.artifacts ?? []).flatMap(textParts)).join("\n");
  return { state: task.status.state, text, contextId: task.contextId, taskId: task.id };
}

// Local handles are valid only for the initiating actor and peer in this process.
type Handle = { owner: string; kind: "task" | "context"; remote: string; context?: string };
class Conversations {
  private readonly handles = new Map<string, Handle>();

  resolve(owner: string, kind: Handle["kind"], id: unknown) {
    if (id === undefined) return;
    const entry = identifier(id) && this.handles.get(id);
    if (!entry || entry.owner !== owner || entry.kind !== kind) throw new Error("A2A_REFERENCE_INVALID");
    return entry;
  }

  remember(entry: Handle) {
    let handle: string | undefined;
    for (const [id, old] of this.handles) {
      if (old.owner === entry.owner && old.kind === entry.kind && old.remote === entry.remote) {
        if (old.context !== undefined && entry.context !== old.context) return invalid();
        handle = id;
        this.handles.delete(id);
        break;
      }
    }
    handle ??= randomUuid();
    this.handles.set(handle, entry);
    if (this.handles.size > 4096) this.handles.delete(this.handles.keys().next().value!);
    return handle;
  }
}

export function createA2AClient(
  peers: readonly A2APeer[] | (() => Promise<readonly A2APeer[]>),
  readSecret: (ref: string) => Promise<string | undefined>,
  options: Pick<ForemanResearchOptions, "fetcher" | "lookup"> = {},
): A2AClient {
  const conversations = new Conversations();
  const available = async (actor: Actor) => {
    const current = typeof peers === "function" ? await peers() : peers;
    return current.filter(peer => peer.endpoint && (actor.role === "foreman"
      ? peer.foreman : actor.role === "operator" && peer.operatorIds.includes(actor.unitId)));
  };
  return { async call(actor, op, args, active) {
    if (!await active()) throw new Error("A2A_INACTIVE");
    const send = op === "a2a.send";
    const allowedKeys = send ? ["peer", "text", "messageId", "taskId", "contextId"]
      : op === "a2a.get" ? ["peer", "taskId"] : op === "a2a.list" ? [] : undefined;
    if (!allowedKeys || !record(args) || Object.keys(args).some(key => !allowedKeys.includes(key)))
      throw new Error("A2A_ARGUMENTS_INVALID");
    const allowed = await available(actor);
    if (op === "a2a.list") return { items: allowed.map(({ peer, description, latestReview }) => ({
      peer, description, ...(latestReview && { latestReview: { verdict: latestReview.verdict, reason: latestReview.reason } }),
    })) };
    const target = allowed.find(item => item.peer === args.peer);
    if (!target?.endpoint) throw new Error("A2A_PEER_DENIED");
    if (send ? !identifier(args.messageId) || typeof args.text !== "string" || !args.text.trim() || args.text.length > 16384
      : !identifier(args.taskId)) throw new Error("A2A_ARGUMENTS_INVALID");
    const identity = (peer: A2APeer) => JSON.stringify([peer.peer, peer.verificationId, peer.endpoint, peer.tenant, peer.sendSecretRef]);
    const binding = identity(target);
    const authorized = async () => (await available(actor)).some(item => identity(item) === binding) && await active();
    const owner = JSON.stringify(actor.role === "operator"
      ? [binding, actor.role, actor.unitId, actor.unitRunId, actor.attempt]
      : [binding, actor.role, actor.profileId, actor.sessionId]);
    const task = conversations.resolve(owner, "task", args.taskId);
    const context = conversations.resolve(owner, "context", args.contextId);
    if (context && task && context.remote !== task.context) throw new Error("A2A_REFERENCE_INVALID");
    const contextId = context?.remote ?? task?.context;
    const id = randomUuid();
    const params = send ? {
      tenant: target.tenant,
      metadata: target.introduction,
      message: {
        role: "ROLE_USER", parts: [{ text: args.text }],
        messageId: digestBytes(Buffer.from(JSON.stringify([owner, args.messageId]))).slice(7),
        contextId, taskId: task?.remote,
      },
      configuration: { returnImmediately: true, historyLength: 0, acceptedOutputModes: ["text/plain"] },
    } : { tenant: target.tenant, id: task?.remote, historyLength: 0 };
    const headers: Record<string, string> = {
      "content-type": "application/json", accept: "application/json", "A2A-Version": "1.0",
    };
    let secret: string | undefined;
    if (target.sendSecretRef) {
      try { secret = await readSecret(target.sendSecretRef); } catch { throw new Error("A2A_SECRET_UNAVAILABLE"); }
      if (!secret || /\s/.test(secret)) throw new Error("A2A_SECRET_UNAVAILABLE");
      headers.authorization = `Bearer ${secret}`;
    }
    let raw: unknown;
    try {
      const response = await fetchResearchUrl({
        url: target.endpoint, method: "POST", headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method: send ? "SendMessage" : "GetTask", params }),
      }, {
        lookup: options.lookup, maxRedirects: 0, timeoutMs: 30_000, maxBytes: 256 * 1024, maxBodyBytes: 128 * 1024,
        fetcher: async (url, init) => {
          // DNS resolution and secret retrieval may outlive a run claim.
          if (!await authorized()) throw new Error("A2A_INACTIVE");
          return (options.fetcher ?? fetch)(url, init);
        },
      }, AbortSignal.timeout(30_000));
      raw = JSON.parse(new TextDecoder().decode(response.bytes));
    } catch {
      // Provider errors and HTTP failures may include credentials or the private endpoint.
      throw new Error("A2A_REQUEST_FAILED");
    }
    if (!await authorized()) throw new Error("A2A_INACTIVE");
    const reply = decodeReply(raw, id, send);
    if ((task && task.remote !== reply.taskId) || (contextId && contextId !== reply.contextId)) return invalid();
    const text = secret ? reply.text.replaceAll(secret, "[REDACTED]") : reply.text;
    return {
      peer: target.peer, text, state: reply.state,
      ...(reply.taskId && { taskId: conversations.remember({ owner, kind: "task", remote: reply.taskId, context: reply.contextId }) }),
      ...(reply.contextId && { contextId: conversations.remember({ owner, kind: "context", remote: reply.contextId }) }),
    };
  } };
}
