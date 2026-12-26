import { FactoryError } from "./legacy/errors";
import { CrossDeskDeviceRegistry } from "./crossdesk-device-registry";

export const crossDeskDeviceApiPath=/^\/api\/(?:v1|async)\/crossdesk\/devices(?:\/(invite|register|heartbeat|revoke|projection|projection\/self(?:\/revoke)?|projections|relay-projections|events|lease\/(?:acquire|renew|release)))?$/;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});

export async function handleCrossDeskDeviceApi(request:Request,registry:CrossDeskDeviceRegistry,admin:boolean) {
  const url=new URL(request.url);
  const match=crossDeskDeviceApiPath.exec(url.pathname);
  if (!match) return json({code:"NOT_FOUND"},404);
  const listing=(match[1]==="projections" || match[1]==="relay-projections" || match[1]==="events") && request.method==="GET";
  if (request.method!=="POST" && !listing) return json({code:"METHOD_NOT_ALLOWED"},405);
  const body=listing ? {} : await request.json().catch(()=>undefined);
  if (!body || typeof body!=="object" || Array.isArray(body)) return json({code:"CROSSDESK_REQUEST_INVALID"},400);
  try {
    if (match[1]==="register") {
      const value=body as Record<string,unknown>;
      const registration=registry.register(String(value.token??""),{platform:String(value.platform??""),arch:String(value.arch??"")});
      // Return a complete host receipt so the native CrossDesk client can start
      // its lease without reconstructing the API route or guessing /v1 vs /async.
      const heartbeatEndpoint = new URL(url.href);
      heartbeatEndpoint.pathname = heartbeatEndpoint.pathname.replace(/\/register$/, "/heartbeat");
      heartbeatEndpoint.search = "";
      heartbeatEndpoint.hash = "";
      return json({...registration.device,authToken:registration.authToken,endpoint:heartbeatEndpoint.href},201);
    }
    if (match[1]==="heartbeat") {
      const value=body as Record<string,unknown>;
      return json(registry.heartbeat(String(value.deviceId??""),String(value.authToken??"")));
    }
    if (match[1]==="projection/self") {
      const value=body as Record<string,unknown>;
      const projection=registry.upsertDesktopProjectionSelf(String(value.deviceId??""),String(value.authToken??""),{
        nodeId:String(value.nodeId??""),machineId:String(value.machineId??""),surfaceId:String(value.surfaceId??""),
        title:String(value.title??""),platform:String(value.platform??""),endpoint:String(value.endpoint??""),token:String(value.token??""),
        ...(value.lastSeen!==undefined&&{lastSeen:String(value.lastSeen)}),
      });
      return json(projection,201);
    }
    if (match[1]==="projection/self/revoke") {
      const value=body as Record<string,unknown>;
      const removed=registry.removeDesktopProjectionSelf(String(value.deviceId??""),String(value.authToken??""));
      return json({removed});
    }
    if (match[1]==="lease/acquire" || match[1]==="lease/renew" || match[1]==="lease/release") {
      const value=body as Record<string,unknown>;
      const deviceId=String(value.deviceId??""), authToken=String(value.authToken??"");
      const device=registry.heartbeat(deviceId,authToken);
      const input={machineId:String(value.machineId??""),surfaceId:String(value.surfaceId??""),holderId:String(value.holderId??"")};
      if (match[1]==="lease/acquire") {
        const result=registry.acquireDesktopLease(device.deviceId,{...input,
          ...(value.kind!==undefined&&{kind:String(value.kind) as "agent"|"human"|"service"}),
          ...(value.ttlMs!==undefined&&{ttlMs:Number(value.ttlMs)})});
        return json(result,201);
      }
      const epoch=Number(value.epoch), token=String(value.leaseToken??value.token??"");
      if (match[1]==="lease/renew") return json(registry.renewDesktopLease(device.deviceId,{...input,epoch,token,
        ...(value.ttlMs!==undefined&&{ttlMs:Number(value.ttlMs)})}));
      registry.releaseDesktopLease(device.deviceId,{...input,epoch,token});
      return json({ok:true});
    }
    if (!admin) return json({code:"FORBIDDEN_ROLE"},403);
    const value=body as Record<string,unknown>;
    if (match[1]==="invite") {
      return json(registry.issue({clusterId:String(value.clusterId??""),expiresAt:String(value.expiresAt??""),
        ...(value.allowedPlatform!==undefined&&{allowedPlatform:String(value.allowedPlatform)}),
        ...(value.allowedArch!==undefined&&{allowedArch:String(value.allowedArch)})}),201);
    }
    if (match[1]==="revoke") {
      registry.revoke(String(value.deviceId??""));
      return json({ok:true});
    }
    if (match[1]==="projection") {
      const projection=registry.upsertDesktopProjection(String(value.deviceId??""),{
        nodeId:String(value.nodeId??""),machineId:String(value.machineId??""),surfaceId:String(value.surfaceId??""),
        title:String(value.title??""),platform:String(value.platform??""),endpoint:String(value.endpoint??""),token:String(value.token??""),
        ...(value.lastSeen!==undefined&&{lastSeen:String(value.lastSeen)}),
      });
      return json(projection,201);
    }
    if (match[1]==="projections") {
      const clusterId=listing ? url.searchParams.get("clusterId") ?? undefined : value.clusterId===undefined?undefined:String(value.clusterId);
      return json({projections:registry.listDesktopProjections(clusterId)});
    }
    if (match[1]==="relay-projections") {
      const clusterId=url.searchParams.get("clusterId") ?? undefined;
      return json({projections:registry.listDesktopRelayRegistrations(clusterId)});
    }
    if (match[1]==="events") {
      const integer=(name:string, fallback:number) => {
        const raw=url.searchParams.get(name);
        if (raw===null) return fallback;
        const value=Number(raw);
        if (!Number.isSafeInteger(value)) throw new FactoryError("CROSSDESK_EVENT_INVALID", "事件查询参数无效");
        return value;
      };
      const limit=integer("limit",100);
      if (limit<1 || limit>1000) throw new FactoryError("CROSSDESK_EVENT_INVALID", "事件查询数量无效");
      return json({events:registry.listDesktopEvents({
        clusterId:url.searchParams.get("clusterId") ?? undefined,
        deviceId:url.searchParams.get("deviceId") ?? undefined,
        machineId:url.searchParams.get("machineId") ?? undefined,
        after:url.searchParams.get("after") ?? undefined,
        limit,
      })});
    }
    return json({code:"CROSSDESK_REQUEST_INVALID"},400);
  } catch(error) {
    if (error instanceof FactoryError) return json({code:error.code,message:error.message},409);
    return json({code:"CROSSDESK_REQUEST_INVALID"},400);
  }
}
