import { createHash } from "node:crypto";
import { FactoryError } from "./legacy/errors";
import { machineDevelopmentOperations } from "./machine-development";
import type { MachineWebPlatform } from "./machine-web-platform";

type Access = { role: string; system(id: string): boolean; subject: string };
const reply = (body: unknown, status = 200) => Response.json(body, {status,headers:{"cache-control":"no-store"}});

export const machineWebApiPath = /^\/api\/(?:v1|async)\/(?:machine-web\/settings|business-systems\/([^/]+)\/machine-development)$/;

export function managementActor(request: Request, role: string) {
  const credential = request.headers.get("authorization");
  return credential ? role + "-" + createHash("sha256").update(credential).digest("hex").slice(0,24) : "local-" + role;
}

export async function handleMachineWebApi(request: Request, platform: MachineWebPlatform, access: Access) {
  const url = new URL(request.url);
  const match = machineWebApiPath.exec(url.pathname);
  if (!match) return reply({code:"NOT_FOUND"},404);
  const {method} = request;
  try {
    if (!match[1] && method === "GET") return reply(await platform.settings(url.origin, access.system));
    const input: unknown = await request.json().catch(() => undefined);
    if (!input || typeof input !== "object" || Array.isArray(input)) return reply({code:"MACHINE_REQUEST_INVALID"},400);
    const body = input as Record<string, unknown>;
    if (!match[1]) {
      if (access.role !== "admin") return reply({code:"FORBIDDEN_ROLE"},403);
      if (method === "PATCH") {
        await platform.configure(body.sharedPort);
        return reply(await platform.settings(url.origin,access.system));
      }
      if (method === "POST" && body.action === "rotate-token" && typeof body.machineId === "string") {
        return reply(await platform.rotateToken(body.machineId));
      }
      return reply({code:"METHOD_NOT_ALLOWED"},405);
    }
    const systemId = decodeURIComponent(match[1]);
    if (!access.system(systemId)) return reply({code:"FORBIDDEN_SCOPE"},403);
    if (method !== "POST") return reply({code:"METHOD_NOT_ALLOWED"},405);
    const op = body.op;
    if (typeof op !== "string" || !machineDevelopmentOperations.has(op) || !body.args || typeof body.args !== "object" || Array.isArray(body.args)) {
      return reply({code:"MACHINE_REQUEST_INVALID"},400);
    }
    const role = access.role === "admin" || access.role === "foreman" ? "foreman" : "viewer";
    // An Operator's unit identity and writable checkout are supplied only by its leased agent mailbox.
    return reply(await platform.development.execute(op,{...body.args,systemId},{role,id:access.subject,businessSystemId:systemId}));
  } catch (error) {
    if (error instanceof FactoryError) {
      const status = /FORBIDDEN|APPROVAL/.test(error.code) ? 403 : /CONFLICT|UNAVAILABLE|MISMATCH/.test(error.code) ? 409 : 400;
      return reply({code:error.code,message:error.message},status);
    }
    return reply({code:"MACHINE_CONFIG_FAILED",message:"Machine 配置未生效，请检查端口、路径和运行时"},409);
  }
}
