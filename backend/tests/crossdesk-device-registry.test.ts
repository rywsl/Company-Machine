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
    const registration=first.register(invite.token,{platform:"win32",arch:"x64"});
    const device=registration.device;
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
    const registeredBody=await registered.json() as {deviceId:string;authToken:string;endpoint:string};
    expect(typeof registeredBody.authToken).toBe("string");
    expect(registeredBody.endpoint).toBe("http://localhost/api/v1/crossdesk/devices/heartbeat");
    const heartbeat=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/heartbeat",{method:"POST",body:JSON.stringify({deviceId:registeredBody.deviceId,authToken:registeredBody.authToken}),headers:{"content-type":"application/json"}}),registry,false);
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).not.toHaveProperty("authToken");
    const denied=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/invite",{method:"POST",body:JSON.stringify({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}),headers:{"content-type":"application/json"}}),registry,false);
    expect(denied.status).toBe(403);
  } finally { registry.close(); }
});

test("registered CrossDesk devices can self-register a projection with their auth token",async()=>{
  const registry=new CrossDeskDeviceRegistry(":memory:");
  try {
    const issued=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/invite",{method:"POST",body:JSON.stringify({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}),headers:{"content-type":"application/json"}}),registry,true);
    const invite=await issued.json() as {token:string};
    const registered=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/register",{method:"POST",body:JSON.stringify({token:invite.token,platform:"linux",arch:"x64"}),headers:{"content-type":"application/json"}}),registry,false);
    const host=await registered.json() as {deviceId:string;authToken:string};
    const response=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projection/self",{method:"POST",body:JSON.stringify({
      deviceId:host.deviceId,authToken:host.authToken,nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"
    }),headers:{"content-type":"application/json"}}),registry,false);
    expect(response.status).toBe(201);
    const body=await response.json() as Record<string,unknown>;
    expect(body).toMatchObject({deviceId:host.deviceId,machineId:"machine-a",status:"active",connectionEpoch:1});
    expect(body).not.toHaveProperty("token");
    const denied=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projection/self",{method:"POST",body:JSON.stringify({
      deviceId:host.deviceId,authToken:"wrong-token-value",nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"
    }),headers:{"content-type":"application/json"}}),registry,false);
    expect(denied.status).toBe(409);
    const revoked=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projection/self/revoke",{method:"POST",body:JSON.stringify({deviceId:host.deviceId,authToken:host.authToken}),headers:{"content-type":"application/json"}}),registry,false);
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({removed:true});
    expect(registry.listDesktopProjections("cluster-a")).toEqual([]);
    const stale=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/projection/self/revoke",{method:"POST",body:JSON.stringify({deviceId:host.deviceId,authToken:"wrong-token-value"}),headers:{"content-type":"application/json"}}),registry,false);
    expect(stale.status).toBe(409);
  } finally { registry.close(); }
});

test("desktop projections are protected metadata and keep relay credentials internal",async()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const invite=registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"});
    const device=registry.register(invite.token,{platform:"win32",arch:"x64"}).device;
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
    const internal=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/relay-projections?clusterId=cluster-a"),registry,true);
    expect(internal.status).toBe(200);
    expect((await internal.json()).projections[0]).toMatchObject({id:device.deviceId,token:"relay-secret"});
    const internalDenied=await handleCrossDeskDeviceApi(new Request("http://localhost/api/v1/crossdesk/devices/relay-projections?clusterId=cluster-a"),registry,false);
    expect(internalDenied.status).toBe(403);
    registry.revoke(device.deviceId);
    expect(registry.listDesktopRelayRegistrations("cluster-a")).toEqual([]);
  } finally { registry.close(); }
});

test("desktop projections must keep the registered device platform", () => {
  const registry = new CrossDeskDeviceRegistry(":memory:", new FakeClock(new Date("2026-12-26T00:00:00Z")));
  try {
    const registration = registry.register(
      registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-28T01:00:00Z" }).token,
      { platform: "win32", arch: "x64" },
    );
    expect(() => registry.upsertDesktopProjection(registration.device.deviceId, {
      nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Linux", platform: "linux",
      endpoint: "https://node.example.invalid/relay", token: "relay-token",
    })).toThrow("平台");
  } finally {
    registry.close();
  }
});

test("desktop projections use a renewable lease and deterministic conflict ownership",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const a=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"win32",arch:"x64"}).device;
    const b=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"win32",arch:"x64"}).device;
    const input={nodeId:"node",machineId:"machine",surfaceId:"desktop",title:"Desktop",platform:"win32",endpoint:"https://node.example.invalid/relay",token:"relay"};
    const first=registry.upsertDesktopProjection(a.deviceId,input);
    expect(first.status).toBe("active");
    const winner=[a,b].sort((left,right)=>left.deviceId.localeCompare(right.deviceId))[0];
    const loser=winner.deviceId===a.deviceId ? b : a;
    expect(registry.upsertDesktopProjection(winner.deviceId,input).status).toBe("active");
    expect(()=>registry.upsertDesktopProjection(loser.deviceId,{...input,nodeId:"node-loser",token:"relay-loser"})).toThrow("占用");
    expect(registry.listDesktopRelayRegistrations("cluster-a").map(item=>item.deviceId)).toEqual([winner.deviceId]);
    clock.advance(31);
    expect(registry.listDesktopRelayRegistrations("cluster-a")).toEqual([]);
  } finally { registry.close(); }
});

test("desktop projection lease starts from the registration call even with an older frame timestamp",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const projection=registry.upsertDesktopProjection(registration.device.deviceId,{
      nodeId:"node",machineId:"machine",surfaceId:"desktop",title:"Desktop",platform:"linux",
      endpoint:"https://node.example.invalid/relay",token:"relay",lastSeen:"2026-12-25T23:00:00Z",
    });
    expect(projection.leaseExpiresAt).toBe("2026-12-26T00:00:30.000Z");
    expect(registry.listDesktopRelayRegistrations("cluster-a")).toHaveLength(1);
  } finally { registry.close(); }
});

test("device heartbeat authenticates with the bootstrap secret and renews only an active projection",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const device=registration.device;
    const input={nodeId:"node",machineId:"machine",surfaceId:"desktop",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay"};
    registry.upsertDesktopProjection(device.deviceId,input);
    clock.advance(20);
    expect(registry.heartbeat(device.deviceId,registration.authToken)).toMatchObject(device);
    expect(registry.getDesktopProjection(device.deviceId)?.leaseExpiresAt).toBe("2026-12-26T00:00:50.000Z");
    expect(()=>registry.heartbeat(device.deviceId,"wrong-token-value")).toThrow("不存在");
    clock.advance(31);
    expect(registry.getDesktopProjection(device.deviceId)?.status).toBe("revoked");
    registry.heartbeat(device.deviceId,registration.authToken);
    expect(registry.getDesktopProjection(device.deviceId)?.status).toBe("revoked");
  } finally { registry.close(); }
});

test("cluster desktop write leases are single-holder, fenced by epoch, and revoked on gateway replacement",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const device=registration.device;
    const projection={nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-a"};
    registry.upsertDesktopProjection(device.deviceId,projection);
    const first=registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",kind:"agent"});
    expect(first.lease).toMatchObject({clusterId:"cluster-a",machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",kind:"agent",epoch:1});
    expect(()=>registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-b"})).toThrow("占用");
    expect(registry.renewDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",epoch:first.lease.epoch,token:first.token})).toMatchObject({epoch:1});
    registry.upsertDesktopProjection(device.deviceId,{...projection,endpoint:"https://node-b.example.invalid/relay",token:"relay-b"});
    expect(registry.getDesktopProjection(device.deviceId)?.connectionEpoch).toBe(2);
    expect(()=>registry.renewDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",epoch:first.lease.epoch,token:first.token})).toThrow("失效");
    const second=registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-b",kind:"human"});
    expect(second.lease.epoch).toBe(1);
    registry.revoke(device.deviceId);
    expect(()=>registry.renewDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-b",epoch:second.lease.epoch,token:second.token})).toThrow("不存在");
  } finally { registry.close(); }
});

test("relay credential rotation advances connection epoch and clears the old write lease",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const device=registration.device;
    const projection={nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-a"};
    expect(registry.upsertDesktopProjection(device.deviceId,projection).connectionEpoch).toBe(1);
    const lease=registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",kind:"human"});

    const rotated=registry.upsertDesktopProjection(device.deviceId,{...projection,token:"relay-b"});
    expect(rotated.connectionEpoch).toBe(2);
    expect(()=>registry.renewDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-a",epoch:lease.lease.epoch,token:lease.token}))
      .toThrow("失效");
    const replacement=registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"operator-b",kind:"human"});
    expect(replacement.lease.epoch).toBe(1);
  } finally { registry.close(); }
});

test("CrossDesk desktop control events are durable, queryable and redact secrets",()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-crossdesk-events-"));
  const path=join(root,"devices.sqlite");
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const first=new CrossDeskDeviceRegistry(path,clock);
  try {
    const registration=first.register(first.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const device=registration.device;
    first.upsertDesktopProjection(device.deviceId,{nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"});
    const lease=first.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"agent-a",kind:"agent"});
    first.renewDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"agent-a",epoch:lease.lease.epoch,token:lease.token});
    first.releaseDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"agent-a",epoch:lease.lease.epoch,token:lease.token});
    first.removeDesktopProjection(device.deviceId);
    const events=first.listDesktopEvents({clusterId:"cluster-a"});
    expect(events.map(event=>event.kind)).toEqual(["device_registered","projection_upserted","lease_acquired","lease_renewed","lease_released","projection_removed"]);
    expect(JSON.stringify(events)).not.toContain("relay-secret");
    expect(JSON.stringify(events)).not.toContain(lease.token);
    first.close();
    const reopened=new CrossDeskDeviceRegistry(path,clock);
    try { expect(reopened.listDesktopEvents({deviceId:device.deviceId}).length).toBe(6); }
    finally { reopened.close(); }
  } finally { try { first.close(); } catch {} rmSync(root,{recursive:true,force:true,maxRetries:5}); }
});

test("desktop event cursors page after an existing event and reject unknown cursors",()=>{
  const registry=new CrossDeskDeviceRegistry(":memory:");
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,{platform:"linux",arch:"x64"});
    registry.upsertDesktopProjection(registration.device.deviceId,{nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"});
    const first=registry.listDesktopEvents({clusterId:"cluster-a",limit:1});
    expect(first).toHaveLength(1);
    const next=registry.listDesktopEvents({clusterId:"cluster-a",after:first[0]!.id});
    expect(next[0]!.kind).toBe("projection_upserted");
    expect(()=>registry.listDesktopEvents({after:"missing-event"})).toThrow("事件游标");
  } finally { registry.close(); }
});

test("sweepExpired is idempotent and records only the first cleanup",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,{platform:"linux",arch:"x64"});
    registry.upsertDesktopProjection(registration.device.deviceId,{nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"});
    registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"agent-a",kind:"agent",ttlMs:1_000});
    clock.advance(31_000);
    expect(registry.sweepExpired()).toEqual({projections:1,leases:1});
    expect(registry.tick()).toEqual({projections:0,leases:0});
  } finally { registry.close(); }
});

test("expired projection and lease cleanup append explicit events",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    registry.upsertDesktopProjection(registration.device.deviceId,{nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Linux",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-secret"});
    registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"agent-a",kind:"agent",ttlMs:1_000});
    clock.advance(31_000);
    expect(registry.listDesktopRelayRegistrations("cluster-a")).toEqual([]);
    expect(registry.listDesktopEvents({clusterId:"cluster-a"}).map(event=>event.kind)).toEqual([
      "device_registered","projection_upserted","lease_acquired","projection_expired","lease_expired",
    ]);
  } finally { registry.close(); }
});

test("reactivating a revoked projection advances connection epoch even when its binding is unchanged",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const projection={nodeId:"node-a",machineId:"machine-a",surfaceId:"desktop-a",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-a"};
    expect(registry.upsertDesktopProjection(registration.device.deviceId,projection).connectionEpoch).toBe(1);
    clock.advance(31_000);
    expect(registry.getDesktopProjection(registration.device.deviceId)?.status).toBe("revoked");
    expect(registry.upsertDesktopProjection(registration.device.deviceId,projection).connectionEpoch).toBe(2);
  } finally { registry.close(); }
});

test("changing a projection Machine or surface removes leases from the old coordinates",()=>{
  const registry=new CrossDeskDeviceRegistry(":memory:");
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,{platform:"linux",arch:"x64"});
    const oldProjection={nodeId:"node-a",machineId:"machine-old",surfaceId:"desktop-old",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay-a"};
    registry.upsertDesktopProjection(registration.device.deviceId,oldProjection);
    const oldLease=registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine-old",surfaceId:"desktop-old",holderId:"operator-a",kind:"human"});
    const nextProjection={...oldProjection,machineId:"machine-new",surfaceId:"desktop-new"};
    expect(registry.upsertDesktopProjection(registration.device.deviceId,nextProjection).connectionEpoch).toBe(2);
    expect(()=>registry.renewDesktopLease(registration.device.deviceId,{machineId:"machine-old",surfaceId:"desktop-old",holderId:"operator-a",epoch:oldLease.lease.epoch,token:oldLease.token}))
      .toThrow("投影");
    expect(registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine-new",surfaceId:"desktop-new",holderId:"operator-b",kind:"human"}).lease.holderId)
      .toBe("operator-b");
  } finally { registry.close(); }
});

test("cluster desktop leases expire without allowing a stale token to reacquire",()=>{
  const clock=new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry=new CrossDeskDeviceRegistry(":memory:",clock);
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-26T01:00:00Z"}).token,{platform:"win32",arch:"x64"});
    registry.upsertDesktopProjection(registration.device.deviceId,{nodeId:"node",machineId:"machine",surfaceId:"surface",title:"Desktop",platform:"win32",endpoint:"https://node.example.invalid/relay",token:"relay"});
    const first=registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"agent",ttlMs:1_000});
    clock.advance(1.001);
    const next=registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"human"});
    expect(next.lease.holderId).toBe("human");
    expect(()=>registry.releaseDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"agent",epoch:first.lease.epoch,token:first.token})).toThrow("失效");
  } finally { registry.close(); }
});

test("cluster desktop leases require an active projection and disappear when the projection is removed",()=>{
  const registry=new CrossDeskDeviceRegistry(":memory:");
  try {
    const registration=registry.register(registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,{platform:"linux",arch:"x64"});
    expect(()=>registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"agent"}))
      .toThrow("投影");
    registry.upsertDesktopProjection(registration.device.deviceId,{nodeId:"node",machineId:"machine",surfaceId:"surface",title:"Desktop",platform:"linux",endpoint:"https://node.example.invalid/relay",token:"relay"});
    const lease=registry.acquireDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"agent"});
    registry.removeDesktopProjection(registration.device.deviceId);
    expect(()=>registry.renewDesktopLease(registration.device.deviceId,{machineId:"machine",surfaceId:"surface",holderId:"agent",epoch:lease.lease.epoch,token:lease.token}))
      .toThrow("投影");
  } finally { registry.close(); }
});
