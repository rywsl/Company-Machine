import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { FactoryError } from "./legacy/errors";
import { randomBearerToken, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { ManagedDatabase } from "./sqlite";

export type CrossDeskDevice = {
  deviceId:string; clusterId:string; platform:string; arch:string; status:"active"|"revoked";
  registeredAt:string; revokedAt?:string;
};
/** One-time bootstrap response. The auth token is never persisted in the device metadata. */
export type CrossDeskDeviceRegistration = { device:CrossDeskDevice; authToken:string };
export type CrossDeskDesktopProjection = {
  deviceId:string;
  clusterId:string;
  nodeId:string;
  machineId:string;
  surfaceId:string;
  title:string;
  platform:string;
  endpoint:string;
  status:"active"|"revoked";
  lastSeen:string;
  updatedAt:string;
  leaseExpiresAt?:string;
  /** Increments when the relay gateway or source binding changes. */
  connectionEpoch:number;
};
export type CrossDeskDesktopRelayRegistration = CrossDeskDesktopProjection & { id:string; token:string };
export type CrossDeskDesktopWriteLease = {
  clusterId:string; machineId:string; surfaceId:string; deviceId:string; holderId:string;
  kind:"agent"|"human"|"service"; epoch:number; expiresAt:string;
};
export type CrossDeskDesktopLeaseGrant = { lease:CrossDeskDesktopWriteLease; token:string };
export type CrossDeskInvite = { token:string; clusterId:string; expiresAt:string; allowedPlatform?:string; allowedArch?:string };
export type CrossDeskDesktopEventKind =
  | "device_registered" | "device_revoked"
  | "projection_upserted" | "projection_removed" | "projection_expired"
  | "lease_acquired" | "lease_renewed" | "lease_released" | "lease_expired";
export type CrossDeskDesktopEvent = {
  id:string; at:string; kind:CrossDeskDesktopEventKind; clusterId:string; deviceId:string;
  machineId?:string; surfaceId?:string; holderId?:string; epoch?:number; connectionEpoch?:number;
};
type InviteRow = { token_digest:string; cluster_id:string; expires_at:string; allowed_platform:string|null; allowed_arch:string|null; consumed_at:string|null };
const fail=(code:string,message:string)=>new FactoryError(code,message);
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const safeId=/^[A-Za-z0-9_.:-]{1,128}$/;
const maxInviteLifetimeMs=7*24*60*60*1000;

/** Durable, one-time CrossDesk device bootstrap registration. */
export class CrossDeskDeviceRegistry {
  private readonly db:ManagedDatabase;
  private readonly clock:Clock;
  constructor(path:string,clock:Clock=new SystemClock()) {
    if (path!==":memory:") { mkdirSync(dirname(path),{recursive:true,mode:0o700}); if (existsSync(path)) {/* opened below */} }
    this.db=new ManagedDatabase(path,{create:true});
    this.clock=clock;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS crossdesk_invites (
        token_digest TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, expires_at TEXT NOT NULL,
        allowed_platform TEXT, allowed_arch TEXT, consumed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS crossdesk_devices (
        device_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, platform TEXT NOT NULL,
        arch TEXT NOT NULL, status TEXT NOT NULL, registered_at TEXT NOT NULL, revoked_at TEXT,
        auth_token_digest TEXT
      );
      CREATE TABLE IF NOT EXISTS crossdesk_desktop_projections (
        device_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, node_id TEXT NOT NULL,
        machine_id TEXT NOT NULL, surface_id TEXT NOT NULL, title TEXT NOT NULL,
        platform TEXT NOT NULL, endpoint TEXT NOT NULL, relay_token TEXT NOT NULL,
        status TEXT NOT NULL, last_seen TEXT NOT NULL, updated_at TEXT NOT NULL,
        lease_expires_at TEXT,
        connection_epoch INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY(device_id) REFERENCES crossdesk_devices(device_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS crossdesk_desktop_leases (
        cluster_id TEXT NOT NULL, machine_id TEXT NOT NULL, surface_id TEXT NOT NULL,
        device_id TEXT NOT NULL, holder_id TEXT NOT NULL, kind TEXT NOT NULL,
        epoch INTEGER NOT NULL, token_digest TEXT NOT NULL, expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(cluster_id,machine_id,surface_id),
        FOREIGN KEY(device_id) REFERENCES crossdesk_devices(device_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS crossdesk_desktop_leases_device ON crossdesk_desktop_leases(device_id);
      CREATE INDEX IF NOT EXISTS crossdesk_desktop_projections_cluster
        ON crossdesk_desktop_projections(cluster_id,status);
      CREATE INDEX IF NOT EXISTS crossdesk_devices_cluster ON crossdesk_devices(cluster_id,status);
      CREATE TABLE IF NOT EXISTS crossdesk_desktop_events (
        id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL,
        cluster_id TEXT NOT NULL, device_id TEXT NOT NULL,
        machine_id TEXT, surface_id TEXT, holder_id TEXT,
        epoch INTEGER, connection_epoch INTEGER
      );
      CREATE INDEX IF NOT EXISTS crossdesk_desktop_events_scope
        ON crossdesk_desktop_events(cluster_id,at,id);
    `);
    try { this.db.exec("ALTER TABLE crossdesk_devices ADD COLUMN auth_token_digest TEXT"); } catch { /* already present */ }
    try { this.db.exec("ALTER TABLE crossdesk_desktop_projections ADD COLUMN lease_expires_at TEXT"); } catch { /* already present */ }
    try { this.db.exec("ALTER TABLE crossdesk_desktop_projections ADD COLUMN connection_epoch INTEGER NOT NULL DEFAULT 1"); } catch { /* already present */ }
  }

  private recordEvent(input:Omit<CrossDeskDesktopEvent,"id"|"at"> & { at?:string }) {
    const at=input.at ?? this.clock.now().toISOString();
    this.db.query(`INSERT INTO crossdesk_desktop_events
      (id,at,kind,cluster_id,device_id,machine_id,surface_id,holder_id,epoch,connection_epoch)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(randomUuid(),at,input.kind,input.clusterId,input.deviceId,
      input.machineId??null,input.surfaceId??null,input.holderId??null,input.epoch??null,input.connectionEpoch??null);
  }

  listDesktopEvents(input:{clusterId?:string;deviceId?:string;machineId?:string;limit?:number;after?:string} = {}):CrossDeskDesktopEvent[] {
    const limit=Math.max(1,Math.min(1000,Math.trunc(input.limit ?? 100)));
    const clauses:string[]=[]; const args:unknown[]=[];
    for (const [key,value] of [["cluster_id",input.clusterId],["device_id",input.deviceId],["machine_id",input.machineId]] as const) {
      if (value !== undefined) { if (!safeId.test(value)) throw fail("CROSSDESK_EVENT_INVALID","事件查询标识无效"); clauses.push(`${key}=?`); args.push(value); }
    }
    if (input.after !== undefined) {
      if (typeof input.after !== "string" || !input.after) throw fail("CROSSDESK_EVENT_INVALID","事件游标无效");
      const cursor=this.db.query<{rowid:number}>("SELECT rowid FROM crossdesk_desktop_events WHERE id=?").get(input.after);
      if (!cursor) throw fail("CROSSDESK_EVENT_INVALID","事件游标不存在");
      clauses.push("rowid>?"); args.push(cursor.rowid);
    }
    const where=clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows=this.db.query<any>(`SELECT rowid,* FROM crossdesk_desktop_events ${where} ORDER BY rowid LIMIT ?`).all(...args,limit);
    return rows.map((row:any)=>({ id:row.id, at:row.at, kind:row.kind, clusterId:row.cluster_id, deviceId:row.device_id,
      ...(row.machine_id && {machineId:row.machine_id}), ...(row.surface_id && {surfaceId:row.surface_id}),
      ...(row.holder_id && {holderId:row.holder_id}), ...(row.epoch !== null && {epoch:Number(row.epoch)}),
      ...(row.connection_epoch !== null && {connectionEpoch:Number(row.connection_epoch)}) }));
  }

  issue(input:{clusterId:string;expiresAt:string;allowedPlatform?:string;allowedArch?:string}):CrossDeskInvite {
    const expires=Date.parse(input.expiresAt), now=this.clock.now().getTime();
    if (!safeId.test(input.clusterId) || !Number.isFinite(expires) || expires<=now || expires>now+maxInviteLifetimeMs)
      throw fail("CROSSDESK_INVITE_INVALID","CrossDesk 设备引导期限或集群标识无效");
    if (input.allowedPlatform!==undefined && !safeId.test(input.allowedPlatform)) throw fail("CROSSDESK_INVITE_INVALID","平台标识无效");
    if (input.allowedArch!==undefined && !safeId.test(input.allowedArch)) throw fail("CROSSDESK_INVITE_INVALID","架构标识无效");
    const token=randomBearerToken();
    this.db.query("INSERT INTO crossdesk_invites(token_digest,cluster_id,expires_at,allowed_platform,allowed_arch) VALUES(?,?,?,?,?)")
      .run(digest(token),input.clusterId,new Date(input.expiresAt).toISOString(),input.allowedPlatform??null,input.allowedArch??null);
    return {token,clusterId:input.clusterId,expiresAt:new Date(input.expiresAt).toISOString(),
      ...(input.allowedPlatform!==undefined&&{allowedPlatform:input.allowedPlatform}),
      ...(input.allowedArch!==undefined&&{allowedArch:input.allowedArch})};
  }

  register(token:string,input:{platform:string;arch:string}):CrossDeskDeviceRegistration {
    if (typeof token!=="string" || !/^[0-9a-f]{64}$/.test(token) || !safeId.test(input.platform) || !safeId.test(input.arch))
      throw fail("CROSSDESK_INVITE_INVALID","设备引导凭据或平台信息无效");
    const tokenDigest=digest(token);
    let registration!:CrossDeskDeviceRegistration;
    this.db.transaction(()=>{
      const row=this.db.query<InviteRow>("SELECT * FROM crossdesk_invites WHERE token_digest=?").get(tokenDigest);
      if (!row || !timingSafeEqual(Buffer.from(row.token_digest,"hex"),Buffer.from(tokenDigest,"hex"))) throw fail("CROSSDESK_INVITE_INVALID","设备引导凭据不存在");
      if (row.consumed_at || Date.parse(row.expires_at)<=this.clock.now().getTime()) throw fail("CROSSDESK_INVITE_EXPIRED","设备引导凭据已过期或已消费");
      if (row.allowed_platform && row.allowed_platform!==input.platform || row.allowed_arch && row.allowed_arch!==input.arch)
        throw fail("CROSSDESK_DEVICE_MISMATCH","设备平台与引导范围不符");
      const now=this.clock.now().toISOString();
      const deviceId="desktop:"+randomUuid();
      const authToken=randomBearerToken();
      this.db.query("UPDATE crossdesk_invites SET consumed_at=? WHERE token_digest=? AND consumed_at IS NULL").run(now,tokenDigest);
      const device:CrossDeskDevice={deviceId,clusterId:row.cluster_id,platform:input.platform,arch:input.arch,status:"active",registeredAt:now};
      this.db.query("INSERT INTO crossdesk_devices(device_id,cluster_id,platform,arch,status,registered_at,auth_token_digest) VALUES(?,?,?,?,?,?,?)")
        .run(device.deviceId,device.clusterId,device.platform,device.arch,device.status,device.registeredAt,digest(authToken));
      this.recordEvent({kind:"device_registered",clusterId:device.clusterId,deviceId:device.deviceId,at:now});
      registration={device,authToken};
    }).immediate();
    return registration;
  }

  get(deviceId:string):CrossDeskDevice|undefined {
    const row=this.db.query<any>("SELECT * FROM crossdesk_devices WHERE device_id=?").get(deviceId);
    return row&&{deviceId:row.device_id,clusterId:row.cluster_id,platform:row.platform,arch:row.arch,status:row.status,
      registeredAt:row.registered_at,...(row.revoked_at&&{revokedAt:row.revoked_at})};
  }
  heartbeat(deviceId:string,authToken:string):CrossDeskDevice {
    if (!safeId.test(deviceId) || typeof authToken!=="string" || authToken.length<16) throw fail("CROSSDESK_DEVICE_INVALID","设备心跳凭据无效");
    const row=this.db.query<any>("SELECT * FROM crossdesk_devices WHERE device_id=? AND status='active'").get(deviceId);
    if (!row || !row.auth_token_digest || !timingSafeEqual(Buffer.from(row.auth_token_digest,"hex"),Buffer.from(digest(authToken),"hex"))) throw fail("CROSSDESK_DEVICE_NOT_FOUND","设备不存在或已撤销");
    const now=this.clock.now().toISOString();
    this.db.transaction(()=>{
      this.expireLeases(now);
      this.db.query("UPDATE crossdesk_desktop_projections SET last_seen=?,updated_at=?,lease_expires_at=? WHERE device_id=? AND status='active'")
        .run(now,now,new Date(this.clock.now().getTime()+30_000).toISOString(),deviceId);
    }).immediate();
    return this.get(deviceId)!;
  }
  /** Register or refresh a desktop projection from the authenticated host itself. */
  upsertDesktopProjectionSelf(deviceId:string,authToken:string,input:{nodeId:string;machineId:string;surfaceId:string;title:string;platform:string;endpoint:string;token:string;lastSeen?:string}):CrossDeskDesktopProjection {
    this.heartbeat(deviceId,authToken);
    return this.upsertDesktopProjection(deviceId,input);
  }
  /** Authenticated host shutdown path. It removes only this device projection. */
  removeDesktopProjectionSelf(deviceId:string,authToken:string) {
    this.heartbeat(deviceId,authToken);
    const row=this.db.query<{device_id:string}>("SELECT device_id FROM crossdesk_desktop_projections WHERE device_id=?").get(deviceId);
    if (!row) return false;
    this.removeDesktopProjection(deviceId);
    return true;
  }
  list(clusterId?:string) {
    const rows=clusterId===undefined?this.db.query<any>("SELECT * FROM crossdesk_devices ORDER BY registered_at,device_id").all():
      this.db.query<any>("SELECT * FROM crossdesk_devices WHERE cluster_id=? ORDER BY registered_at,device_id").all(clusterId);
    return rows.map((row:any)=>this.get(row.device_id)!);
  }
  revoke(deviceId:string) {
    const now=this.clock.now().toISOString();
    this.db.transaction(()=>{
      const row=this.db.query<{cluster_id:string}>("SELECT cluster_id FROM crossdesk_devices WHERE device_id=? AND status='active'").get(deviceId);
      if (!row) throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
      this.db.query("UPDATE crossdesk_devices SET status='revoked',revoked_at=? WHERE device_id=? AND status='active'").run(now,deviceId);
      this.db.query("UPDATE crossdesk_desktop_projections SET status='revoked',updated_at=? WHERE device_id=?").run(now,deviceId);
      this.db.query("DELETE FROM crossdesk_desktop_leases WHERE device_id=?").run(deviceId);
      this.recordEvent({kind:"device_revoked",clusterId:row.cluster_id,deviceId,at:now});
    }).immediate();
  }
  /** Register the authenticated relay details used for clustered desktop discovery. */
  upsertDesktopProjection(deviceId:string,input:{nodeId:string;machineId:string;surfaceId:string;title:string;platform:string;endpoint:string;token:string;lastSeen?:string}):CrossDeskDesktopProjection {
    const device=this.get(deviceId);
    if (!device || device.status!=="active") throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
    if (input.platform !== device.platform) throw fail("CROSSDESK_DEVICE_MISMATCH","桌面投影平台与设备登记平台不符");
    for (const [value,message] of [[input.nodeId,"节点标识无效"],[input.machineId,"Machine 标识无效"],[input.surfaceId,"桌面表面标识无效"],[input.platform,"平台标识无效"]] as const) {
      if (typeof value!=="string" || !safeId.test(value)) throw fail("CROSSDESK_PROJECTION_INVALID",message);
    }
    if (typeof input.title!=="string" || input.title.length<1 || input.title.length>256 || /[\u0000-\u001f\u007f]/.test(input.title)) throw fail("CROSSDESK_PROJECTION_INVALID","桌面标题无效");
    if (typeof input.token!=="string" || input.token.length<1 || input.token.length>512) throw fail("CROSSDESK_PROJECTION_INVALID","中继凭据无效");
    let endpoint:URL;
    try { endpoint=new URL(input.endpoint); } catch { throw fail("CROSSDESK_PROJECTION_INVALID","中继地址无效"); }
    if (!['https:','http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.hostname!=="localhost" && endpoint.hostname!=="127.0.0.1" && endpoint.hostname!=="[::1]" && endpoint.protocol!=="https:"))
      throw fail("CROSSDESK_PROJECTION_INVALID","中继地址必须为 HTTPS 或本机回环 HTTP");
    const now=this.clock.now().toISOString(), lastSeen=input.lastSeen ?? now;
    if (!Number.isFinite(Date.parse(lastSeen))) throw fail("CROSSDESK_PROJECTION_INVALID","lastSeen 无效");
    this.sweepExpired();
    let connectionEpoch=1;
    this.db.transaction(()=>{
      const conflict=this.db.query<{device_id:string}>("SELECT device_id FROM crossdesk_desktop_projections WHERE cluster_id=? AND machine_id=? AND surface_id=? AND status='active' AND device_id<>? ORDER BY device_id LIMIT 1")
        .get(device.clusterId,input.machineId,input.surfaceId,deviceId);
      if (conflict && conflict.device_id < deviceId) throw fail("CROSSDESK_PROJECTION_CONFLICT","同一集群的 Machine 桌面表面已由更早登记占用");
      if (conflict) {
        this.db.query("UPDATE crossdesk_desktop_projections SET status='revoked',updated_at=? WHERE device_id=?").run(now,conflict.device_id);
        this.db.query("DELETE FROM crossdesk_desktop_leases WHERE device_id=? AND cluster_id=? AND machine_id=? AND surface_id=?")
          .run(conflict.device_id,device.clusterId,input.machineId,input.surfaceId);
        this.recordEvent({kind:"projection_expired",clusterId:device.clusterId,deviceId:conflict.device_id,machineId:input.machineId,surfaceId:input.surfaceId,at:now});
      }
      const existing=this.db.query<{connection_epoch:number;endpoint:string;relay_token:string;node_id:string;machine_id:string;surface_id:string;status:string}>(
        "SELECT connection_epoch,endpoint,relay_token,node_id,machine_id,surface_id,status FROM crossdesk_desktop_projections WHERE device_id=?").get(deviceId);
    // Rotating the relay credential changes the authority of every caller that
    // was bound through the previous projection. Advance the connection epoch
    // and clear durable write leases even when the gateway address itself is
    // unchanged. Otherwise a source can keep a stale bearer and write lease
    // through a projection that has already been re-keyed.
    connectionEpoch = existing && (existing.status!=="active" || existing.endpoint!==endpoint.href || existing.relay_token!==input.token || existing.node_id!==input.nodeId || existing.machine_id!==input.machineId || existing.surface_id!==input.surfaceId)
      ? existing.connection_epoch + 1 : existing?.connection_epoch ?? 1;
    if (existing && connectionEpoch!==existing.connection_epoch) {
      // A device owns one projection row, but its previous Machine/surface
      // coordinates may differ from the new binding. Clear leases by device so
      // a stale lease cannot survive under the old coordinates.
      this.db.query("DELETE FROM crossdesk_desktop_leases WHERE device_id=?").run(deviceId);
    }
    this.db.query(`INSERT INTO crossdesk_desktop_projections
      (device_id,cluster_id,node_id,machine_id,surface_id,title,platform,endpoint,relay_token,status,last_seen,updated_at,lease_expires_at,connection_epoch)
      VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET cluster_id=excluded.cluster_id,node_id=excluded.node_id,
      machine_id=excluded.machine_id,surface_id=excluded.surface_id,title=excluded.title,platform=excluded.platform,
      endpoint=excluded.endpoint,relay_token=excluded.relay_token,status='active',last_seen=excluded.last_seen,updated_at=excluded.updated_at,lease_expires_at=excluded.lease_expires_at,connection_epoch=excluded.connection_epoch`)
      .run(device.deviceId,device.clusterId,input.nodeId,input.machineId,input.surfaceId,input.title,input.platform,endpoint.href,input.token,lastSeen,now,new Date(this.clock.now().getTime()+30_000).toISOString(),connectionEpoch);
    this.recordEvent({kind:"projection_upserted",clusterId:device.clusterId,deviceId:device.deviceId,machineId:input.machineId,surfaceId:input.surfaceId,connectionEpoch,at:now});
    }).immediate();
    return this.getDesktopProjection(deviceId)!;
  }
  getDesktopProjection(deviceId:string):CrossDeskDesktopProjection|undefined {
    this.expireLeases();
    const row=this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE device_id=?").get(deviceId);
    return row && {deviceId:row.device_id,clusterId:row.cluster_id,nodeId:row.node_id,machineId:row.machine_id,surfaceId:row.surface_id,
      title:row.title,platform:row.platform,endpoint:row.endpoint,status:row.status,lastSeen:row.last_seen,updatedAt:row.updated_at,connectionEpoch:Number(row.connection_epoch||1),...(row.lease_expires_at&&{leaseExpiresAt:row.lease_expires_at})};
  }
  private expireLeases(now=this.clock.now().toISOString()) {
    const expired=this.db.query<any>("SELECT device_id,cluster_id,machine_id,surface_id FROM crossdesk_desktop_projections WHERE status='active' AND lease_expires_at IS NOT NULL AND lease_expires_at<=?").all(now);
    this.db.query("UPDATE crossdesk_desktop_projections SET status='revoked',updated_at=? WHERE status='active' AND lease_expires_at IS NOT NULL AND lease_expires_at<=?").run(now,now);
    for (const row of expired) this.recordEvent({kind:"projection_expired",clusterId:row.cluster_id,deviceId:row.device_id,machineId:row.machine_id,surfaceId:row.surface_id,at:now});
    const leases=this.db.query<any>("SELECT cluster_id,device_id,machine_id,surface_id,holder_id,epoch FROM crossdesk_desktop_leases WHERE expires_at<=? OR NOT EXISTS (SELECT 1 FROM crossdesk_desktop_projections p WHERE p.device_id=crossdesk_desktop_leases.device_id AND p.cluster_id=crossdesk_desktop_leases.cluster_id AND p.machine_id=crossdesk_desktop_leases.machine_id AND p.surface_id=crossdesk_desktop_leases.surface_id AND p.status='active')").all(now);
    for (const row of leases) this.recordEvent({kind:"lease_expired",clusterId:row.cluster_id,deviceId:row.device_id,machineId:row.machine_id,surfaceId:row.surface_id,holderId:row.holder_id,epoch:Number(row.epoch),at:now});
    this.db.query("DELETE FROM crossdesk_desktop_leases WHERE expires_at<=? OR NOT EXISTS (SELECT 1 FROM crossdesk_desktop_projections p WHERE p.device_id=crossdesk_desktop_leases.device_id AND p.cluster_id=crossdesk_desktop_leases.cluster_id AND p.machine_id=crossdesk_desktop_leases.machine_id AND p.surface_id=crossdesk_desktop_leases.surface_id AND p.status='active')").run(now);
  }

  /** Atomically expire stale projections and leases and append audit events. */
  sweepExpired(at=this.clock.now().toISOString()): { projections:number; leases:number } {
    let result={projections:0,leases:0};
    this.db.transaction(()=>{
      result.projections=Number(this.db.query<{count:number}>("SELECT count(*) AS count FROM crossdesk_desktop_projections WHERE status='active' AND lease_expires_at IS NOT NULL AND lease_expires_at<=?").get(at)?.count ?? 0);
      result.leases=Number(this.db.query<{count:number}>("SELECT count(*) AS count FROM crossdesk_desktop_leases WHERE expires_at<=? OR NOT EXISTS (SELECT 1 FROM crossdesk_desktop_projections p WHERE p.device_id=crossdesk_desktop_leases.device_id AND p.cluster_id=crossdesk_desktop_leases.cluster_id AND p.machine_id=crossdesk_desktop_leases.machine_id AND p.surface_id=crossdesk_desktop_leases.surface_id AND p.status='active')").get(at)?.count ?? 0);
      this.expireLeases(at);
    }).immediate();
    return result;
  }
  tick(at=this.clock.now().toISOString()) { return this.sweepExpired(at); }

  private requireActiveProjection(deviceId:string,clusterId:string,machineId:string,surfaceId:string) {
    const projection=this.db.query<{status:string}>("SELECT status FROM crossdesk_desktop_projections WHERE device_id=? AND cluster_id=? AND machine_id=? AND surface_id=?")
      .get(deviceId,clusterId,machineId,surfaceId);
    if (!projection || projection.status!=="active") throw fail("CROSSDESK_PROJECTION_NOT_FOUND","桌面投影不存在或已撤销");
  }

  /** Acquire the single write lease for a clustered desktop surface. */
  acquireDesktopLease(deviceId:string,input:{machineId:string;surfaceId:string;holderId:string;kind?:"agent"|"human"|"service";ttlMs?:number}):CrossDeskDesktopLeaseGrant {
    const device=this.get(deviceId);
    if (!device || device.status!=="active") throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
    if (![input.machineId,input.surfaceId,input.holderId].every(value=>typeof value==="string"&&safeId.test(value))) throw fail("CROSSDESK_LEASE_INVALID","桌面写租约标识无效");
    const kind=input.kind??"service", ttl=Math.trunc(input.ttlMs??30_000);
    if (!Number.isSafeInteger(ttl)||ttl<1_000||ttl>120_000) throw fail("CROSSDESK_LEASE_INVALID","桌面写租约期限无效");
    this.expireLeases();
    this.requireActiveProjection(deviceId,device.clusterId,input.machineId,input.surfaceId);
    const now=this.clock.now(), nowIso=now.toISOString(), expires=new Date(now.getTime()+ttl).toISOString();
    const token=randomBearerToken(), tokenDigest=digest(token);
    let lease!:CrossDeskDesktopWriteLease;
    this.db.transaction(()=>{
      const row=this.db.query<any>("SELECT * FROM crossdesk_desktop_leases WHERE cluster_id=? AND machine_id=? AND surface_id=?")
        .get(device.clusterId,input.machineId,input.surfaceId);
      if (row && !(row.device_id===deviceId && row.holder_id===input.holderId)) throw fail("CROSSDESK_LEASE_CONFLICT","桌面表面已由其他控制者占用");
      const epoch=Number(row?.epoch??0)+1;
      this.db.query(`INSERT INTO crossdesk_desktop_leases
        (cluster_id,machine_id,surface_id,device_id,holder_id,kind,epoch,token_digest,expires_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(cluster_id,machine_id,surface_id) DO UPDATE SET device_id=excluded.device_id,holder_id=excluded.holder_id,kind=excluded.kind,epoch=excluded.epoch,token_digest=excluded.token_digest,expires_at=excluded.expires_at,updated_at=excluded.updated_at`)
        .run(device.clusterId,input.machineId,input.surfaceId,deviceId,input.holderId,kind,epoch,tokenDigest,expires,nowIso,nowIso);
      lease={clusterId:device.clusterId,machineId:input.machineId,surfaceId:input.surfaceId,deviceId,holderId:input.holderId,kind,epoch,expiresAt:expires};
      this.recordEvent({kind:"lease_acquired",clusterId:device.clusterId,deviceId,machineId:input.machineId,surfaceId:input.surfaceId,holderId:input.holderId,epoch,at:nowIso});
    }).immediate();
    return {lease,token};
  }

  renewDesktopLease(deviceId:string,input:{machineId:string;surfaceId:string;holderId:string;epoch:number;token:string;ttlMs?:number}):CrossDeskDesktopWriteLease {
    const device=this.get(deviceId), ttl=Math.trunc(input.ttlMs??30_000);
    if (!device || device.status!=="active") throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
    if (!Number.isSafeInteger(input.epoch)||typeof input.token!=="string"||input.token.length<16||!Number.isSafeInteger(ttl)||ttl<1_000||ttl>120_000) throw fail("CROSSDESK_LEASE_INVALID","桌面写租约参数无效");
    this.expireLeases();
    this.requireActiveProjection(deviceId,device.clusterId,input.machineId,input.surfaceId);
    const row=this.db.query<any>("SELECT * FROM crossdesk_desktop_leases WHERE cluster_id=? AND machine_id=? AND surface_id=?").get(device.clusterId,input.machineId,input.surfaceId);
    if (!row || row.device_id!==deviceId || row.holder_id!==input.holderId || Number(row.epoch)!==input.epoch || !timingSafeEqual(Buffer.from(row.token_digest,"hex"),Buffer.from(digest(input.token),"hex"))) throw fail("CROSSDESK_LEASE_STALE","桌面写租约已失效");
    const expires=new Date(this.clock.now().getTime()+ttl).toISOString();
    this.db.query("UPDATE crossdesk_desktop_leases SET expires_at=?,updated_at=? WHERE cluster_id=? AND machine_id=? AND surface_id=?").run(expires,this.clock.now().toISOString(),device.clusterId,input.machineId,input.surfaceId);
    this.recordEvent({kind:"lease_renewed",clusterId:device.clusterId,deviceId,machineId:input.machineId,surfaceId:input.surfaceId,holderId:input.holderId,epoch:Number(row.epoch)});
    return {clusterId:row.cluster_id,machineId:row.machine_id,surfaceId:row.surface_id,deviceId:row.device_id,holderId:row.holder_id,kind:row.kind,epoch:Number(row.epoch),expiresAt:expires};
  }

  releaseDesktopLease(deviceId:string,input:{machineId:string;surfaceId:string;holderId:string;epoch:number;token:string}) {
    const device=this.get(deviceId);
    if (!device) throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
    this.expireLeases();
    this.requireActiveProjection(deviceId,device.clusterId,input.machineId,input.surfaceId);
    const row=this.db.query<any>("SELECT * FROM crossdesk_desktop_leases WHERE cluster_id=? AND machine_id=? AND surface_id=?").get(device.clusterId,input.machineId,input.surfaceId);
    if (!row || row.device_id!==deviceId || row.holder_id!==input.holderId || Number(row.epoch)!==input.epoch || !timingSafeEqual(Buffer.from(row.token_digest,"hex"),Buffer.from(digest(input.token),"hex"))) throw fail("CROSSDESK_LEASE_STALE","桌面写租约已失效");
    this.db.query("DELETE FROM crossdesk_desktop_leases WHERE cluster_id=? AND machine_id=? AND surface_id=?").run(device.clusterId,input.machineId,input.surfaceId);
    this.recordEvent({kind:"lease_released",clusterId:device.clusterId,deviceId,machineId:input.machineId,surfaceId:input.surfaceId,holderId:input.holderId,epoch:Number(row.epoch)});
  }
  listDesktopProjections(clusterId?:string):CrossDeskDesktopProjection[] {
    this.expireLeases();
    const rows=clusterId===undefined
      ? this.db.query<any>("SELECT * FROM crossdesk_desktop_projections ORDER BY updated_at,device_id").all()
      : this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE cluster_id=? ORDER BY updated_at,device_id").all(clusterId);
    return rows.map((row:any)=>this.getDesktopProjection(row.device_id)!);
  }
  /** Internal node-to-node projection read. The public projection omits relay credentials. */
  listDesktopRelayRegistrations(clusterId?:string):CrossDeskDesktopRelayRegistration[] {
    this.expireLeases();
    const rows=clusterId===undefined
      ? this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE status='active' ORDER BY updated_at,device_id").all()
      : this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE cluster_id=? AND status='active' ORDER BY updated_at,device_id").all(clusterId);
    return rows.map((row:any)=>({...this.getDesktopProjection(row.device_id)!,id:row.device_id,token:row.relay_token}));
  }
  removeDesktopProjection(deviceId:string) {
    const existing=this.getDesktopProjection(deviceId);
    this.db.query("DELETE FROM crossdesk_desktop_leases WHERE device_id=?").run(deviceId);
    const result=this.db.query("DELETE FROM crossdesk_desktop_projections WHERE device_id=?").run(deviceId);
    if (!result.changes) throw fail("CROSSDESK_PROJECTION_NOT_FOUND","CrossDesk 桌面投影不存在");
    if (existing) this.recordEvent({kind:"projection_removed",clusterId:existing.clusterId,deviceId,machineId:existing.machineId,surfaceId:existing.surfaceId});
  }
  close() { this.db.close(); }
}
