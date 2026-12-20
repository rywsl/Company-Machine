import { cardPath, foremanPath, object, previewCard, reject, type Fields } from "./a2a-card";
import { receiveFingerprint, type A2ARegistry } from "./a2a-directory";
import { safeHarnessText } from "./remote-harness";

const connections = "/api/v1/a2a/connections";
const preview = "/api/v1/a2a/preview";
export const a2aAdminRoute = (path:string) => path === connections || path === preview;
export const a2aPublicRoute = (path:string) => path === cardPath || path === foremanPath;
const json = (value:unknown, status = 200) => Response.json(value,{status,headers:{"cache-control":"no-store","A2A-Version":"1.0"}});
const fail = (id:unknown, code:number, message:string) => json({jsonrpc:"2.0",id,error:{code,message}});
const unauthorized = () => new Response(null, {status:401,headers:{"WWW-Authenticate":'Bearer realm="A2A Foreman"'}});
const validId = (value:unknown):value is string => typeof value === "string" && value.length <= 512 && !!value.trim();
const only = (value:Fields, keys:string[]) => Object.keys(value).every(key => keys.includes(key));

async function payload(request:Request): Promise<unknown> {
  if (!request.body || request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    reject("A2A_JSON_REQUIRED");
  const limit = 128 * 1024;
  if (Number(request.headers.get("content-length")) > limit) reject("A2A_TOO_LARGE");
  const reader = request.body.getReader();
  const chunks:Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    if ((length += next.value.byteLength) > limit) {
      void reader.cancel().catch(()=>{});
      reject("A2A_TOO_LARGE");
    }
    chunks.push(next.value);
  }
  try { return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { return reject("A2A_PARSE"); }
}

const errors:Record<string,string> = {
  A2A_CARD_INVALID:"请提供支持 A2A 1.0 JSON-RPC 的 Agent Card",
  A2A_URL_INVALID:"请填写不含凭据和查询参数的 HTTPS 地址",
  A2A_TOKEN_INVALID:"请检查独立的收发凭据，接收凭据需要 32 至 256 个字符",
  A2A_IDENTITY_CONFLICT:"请为收发双方分别使用独立凭据",
  A2A_GRANT_INVALID:"请检查业务系统和工位的授权范围",
  A2A_CONNECTION_CHANGED:"连接状态已变化，请刷新后重试",
  A2A_LIMIT:"待处理申请已达上限",
  A2A_ARGUMENTS_INVALID:"连接参数无效",
};

export async function a2aAdmin(request:Request, registry:A2ARegistry, allowed:boolean) {
  if (!allowed) return json({code:"FORBIDDEN_ROLE"},403);
  try {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === connections) return json(await registry.settings());
    if (request.method !== "POST") return new Response(null,{status:405});
    const input = await payload(request);
    if (path === preview) return json(await previewCard(object(input) && input.url));
    return json(await registry.administer(input));
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "A2A_TOO_LARGE") return json({code},413);
    if (Object.hasOwn(errors,code)) return json({code,message:errors[code]},code === "A2A_CONNECTION_CHANGED" ? 409 : 400);
    return json({code:"A2A_UNAVAILABLE",message:"暂时无法更新连接"},503);
  }
}

export async function a2aPublic(request:Request, registry:A2ARegistry) {
  let id:unknown = null;
  try {
    const url = new URL(request.url);
    if (url.pathname === cardPath) {
      if (request.method !== "GET") return new Response(null,{status:405});
      const card = await registry.publicCard();
      return card ? json(card) : new Response(null,{status:404});
    }
    if (url.pathname !== foremanPath || [...url.searchParams.keys()].some(key => key !== "A2A-Version"))
      return new Response(null,{status:404});
    if (request.method !== "POST") return new Response(null,{status:405});
    const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return unauthorized();
    const identity = receiveFingerprint(token);
    const rpc = await payload(request);
    if (!object(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string"
      || (!Number.isSafeInteger(rpc.id) && !validId(rpc.id)) || !only(rpc,["jsonrpc","id","method","params"]))
      return fail(null,-32600,"Invalid request");
    id = rpc.id;
    // An unspecified version means 0.3. This interface only implements the 1.0 wire format.
    const versions = [request.headers.get("A2A-Version"), ...url.searchParams.getAll("A2A-Version")].filter(v => v !== null);
    if (!versions.length || versions.some(v => !/^1\.0(?:\.\d+)?$/.test(v!))) return fail(id,-32009,"Version not supported");
    if (!["SendMessage","GetTask"].includes(rpc.method)) return fail(id,-32601,"Method not found");
    const params = rpc.params;
    const invalid = () => fail(id,-32602,"Invalid parameters");
    if (!object(params) || JSON.stringify(params).includes(token)) return invalid();
    if (rpc.method === "GetTask") {
      if (!validId(params.id) || !only(params,["id","historyLength","tenant"]) || params.tenant) return invalid();
      return json({jsonrpc:"2.0",id,result:await registry.get(identity,params.id)});
    }
    if (!only(params,["message","configuration","metadata","tenant"]) || params.tenant) return invalid();
    const {message,configuration,metadata} = params;
    if (metadata !== undefined && (!object(metadata) || !only(metadata,["agentCard"]))) return invalid();
    if (configuration !== undefined) {
      if (!object(configuration) || !only(configuration,["acceptedOutputModes","returnImmediately","historyLength","pushNotificationConfig"])
        || configuration.returnImmediately !== undefined && typeof configuration.returnImmediately !== "boolean") return invalid();
      if (configuration.pushNotificationConfig) return fail(id,-32003,"Push notifications are not supported");
      if (configuration.acceptedOutputModes !== undefined && (!Array.isArray(configuration.acceptedOutputModes)
        || configuration.acceptedOutputModes.length && !configuration.acceptedOutputModes.includes("text/plain")))
        return fail(id,-32005,"Only text/plain is supported");
    }
    if (!object(message) || !only(message,["messageId","role","parts","contextId","taskId","referenceTaskIds","metadata","extensions"])
      || message.role !== "ROLE_USER" || !validId(message.messageId)
      || message.contextId !== undefined && !validId(message.contextId)
      || message.taskId !== undefined && !validId(message.taskId)
      || message.metadata !== undefined && (!object(message.metadata) || Object.keys(message.metadata).length)
      || !Array.isArray(message.parts) || !message.parts.length || message.parts.length > 32) return invalid();
    if (message.parts.some(p => !object(p) || !only(p,["text","mediaType"]) || typeof p.text !== "string"
      || p.mediaType && p.mediaType !== "text/plain")) return fail(id,-32005,"Only text/plain is supported");
    const text = message.parts.map(part => part.text).join("\n");
    if (!safeHarnessText(text) || text.length > 16384) return invalid();
    const taskId = await registry.send(identity, {messageId:message.messageId, text,
      contextId:message.contextId as string|undefined, taskId:message.taskId as string|undefined}, object(metadata) && metadata.agentCard);
    let task = await registry.get(identity,taskId);
    if (!(object(configuration) && configuration.returnImmediately)) {
      const deadline = AbortSignal.timeout(30_000);
      while (["TASK_STATE_SUBMITTED","TASK_STATE_WORKING"].includes(task.status.state)) {
        if (request.signal.aborted || deadline.aborted)
          return json({jsonrpc:"2.0",id,error:{code:-32000,message:"Wait timed out. Use GetTask to continue.",data:{taskId}}});
        await new Promise(resolve => setTimeout(resolve,300));
        task = await registry.get(identity,taskId);
      }
    }
    return json({jsonrpc:"2.0",id,result:{task}});
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "A2A_UNAUTHORIZED" || code === "A2A_TOKEN_INVALID") return unauthorized();
    if (code === "A2A_TOO_LARGE") return new Response(null,{status:413});
    if (code === "A2A_JSON_REQUIRED") return new Response(null,{status:415});
    if (code === "A2A_LIMIT") return new Response(null,{status:429});
    if (code === "A2A_PARSE") return fail(null,-32700,"Invalid JSON payload");
    if (code === "A2A_NOT_FOUND") return fail(id,-32001,"Task not found");
    if (["A2A_PENDING","A2A_ACTIVE","A2A_TERMINAL"].includes(code)) return fail(id,-32004,"Use a new message after approval or completion");
    if (["A2A_CARD_INVALID","A2A_URL_INVALID","MANAGEMENT_REQUEST_REUSED","MANAGEMENT_INTENT_REUSED"].includes(code))
      return fail(id,-32602,"Invalid parameters");
    return fail(id,-32603,"Internal error");
  }
}
