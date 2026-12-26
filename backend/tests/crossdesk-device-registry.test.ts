import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CrossDeskDeviceRegistry } from "../src/crossdesk-device-registry";
import { handleCrossDeskDeviceApi } from "../src/crossdesk-device-http";
import { FakeClock } from "../src/legacy/foundation";

test("CrossDesk device invites are one-time, scoped to platform and durable across registry reopen",()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-crossdesk-registry-"));
  const path=join(root,"devices.sqlite");
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const first=new CrossDeskDeviceRegistry(path,clock);
  let reopened:CrossDeskDeviceRegistry|undefined;
  try {
    const invite=first.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z",allowedPlatform:"win32",allowedArch:"x64"});
    expect(()=>first.register(invite.token,{platform:"darwin",arch:"arm64"})).toThrow("平台");
    const device=first.register(invite.token,{platform:"win32",arch:"x64"});
    expect(device).toMatchObject({clusterId:"cluster-a",platform:"win32",arch:"x64",status:"active"});
    expect(()=>first.register(invite.token,{platform:"win32",arch:"x64"})).toThrow("已消费");
    first.close();
    const activeReopened=reopened=new CrossDeskDeviceRegistry(path,clock);
    expect(activeReopened.get(device.deviceId)).toMatchObject(device);
    expect(activeReopened.list("cluster-a").map(item=>item.deviceId)).toEqual([device.deviceId]);
    activeReopened.revoke(device.deviceId);
    expect(activeReopened.get(device.deviceId)?.status).toBe("revoked");
    expect(()=>activeReopened.revoke(device.deviceId)).toThrow("已撤销");
    activeReopened.close(); reopened=undefined;
  } finally { reopened?.close(); first.close(); rmSync(root,{recursive:true,force:true,maxRetries:5}); }
});

test("expired CrossDesk invitations cannot register a device",()=>{
  const clock=new FakeClock(new Date("2026-12-26T02:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const invite=registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T03:00:00Z"});
    clock.advance(3601);
    expect(()=>registry.register(invite.token,{platform:"linux",arch:"x64"})).toThrow("已过期");
  } finally { registry.close(); }
});

test("device HTTP registration consumes a one-time token without pre-authentication",async()=>{
  const registry=new CrossDeskDeviceRegistry(":memory:");
  try {
    const issued=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/invite",{method:"POST",body:JSON.stringify({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}),headers:{"content-type":"application/json"}}),registry,true);
    expect(issued.status).toBe(201);
    const invite=await issued.json() as {token:string};
    const registered=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/register",{method:"POST",body:JSON.stringify({token:invite.token,platform:"linux",arch:"x64"}),headers:{"content-type":"application/json"}}),registry,false);
    expect(registered.status).toBe(201);
    const denied=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/invite",{method:"POST",body:JSON.stringify({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}),headers:{"content-type":"application/json"}}),registry,false);
    expect(denied.status).toBe(403);
  } finally { registry.close(); }
});

test("desktop projections are protected metadata and keep relay credentials internal",async()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const invite=registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"});
    const device=registry.register(invite.token,{platform:"win32",arch:"x64"});
    const response=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projection",{method:"POST",body:JSON.stringify({
      deviceId:device.deviceId,nodeId:"node-a",machineId:"machine.win",surfaceId:"desktop.win",title:"Windows desktop",platform:"win32",
      endpoint:"https://node.example.invalid/api/v1/browser/desktop/relay",token:"relay-secret",
    }),headers:{"content-type":"application/json"}}),registry,true);
    expect(response.status).toBe(201);
    const body=await response.json() as Record<string,unknown>;
    expect(body).not.toHaveProperty("token");
    expect(registry.listDesktopProjections("cluster-a")).toMatchObject([{deviceId:device.deviceId,nodeId:"node-a",status:"active"}]);
    expect(registry.listDesktopRelayRegistrations("cluster-a")[0]?.token).toBe("relay-secret");
    const listed=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projections",{method:"POST",body:JSON.stringify({clusterId:"cluster-a"}),headers:{"content-type":"application/json"}}),registry,true);
    expect((await listed.json()).projections[0]).not.toHaveProperty("token");
    const listedGet=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projections?clusterId=cluster-a"),registry,true);
    expect(listedGet.status).toBe(200);
    expect((await listedGet.json()).projections[0].deviceId).toBe(device.deviceId);
    registry.revoke(device.deviceId);
    expect(registry.listDesktopRelayRegistrations("cluster-a")).toEqual([]);
  } finally { registry.close(); }
});
