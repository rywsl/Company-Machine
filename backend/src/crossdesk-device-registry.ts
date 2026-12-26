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
};
export type CrossDeskDesktopRelayRegistration = CrossDeskDesktopProjection & { id:string; token:string };
export type CrossDeskInvite = { token:string; clusterId:string; expiresAt:string; allowedPlatform?:string; allowedArch?:string };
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
        arch TEXT NOT NULL, status TEXT NOT NULL, registered_at TEXT NOT NULL, revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS crossdesk_desktop_projections (
        device_id TEXT PRIMARY KEY, cluster_id TEXT NOT NULL, node_id TEXT NOT NULL,
        machine_id TEXT NOT NULL, surface_id TEXT NOT NULL, title TEXT NOT NULL,
        platform TEXT NOT NULL, endpoint TEXT NOT NULL, relay_token TEXT NOT NULL,
        status TEXT NOT NULL, last_seen TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY(device_id) REFERENCES crossdesk_devices(device_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS crossdesk_desktop_projections_cluster
        ON crossdesk_desktop_projections(cluster_id,status);
      CREATE INDEX IF NOT EXISTS crossdesk_devices_cluster ON crossdesk_devices(cluster_id,status);
    `);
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

  register(token:string,input:{platform:string;arch:string}):CrossDeskDevice {
    if (typeof token!=="string" || !/^[0-9a-f]{64}$/.test(token) || !safeId.test(input.platform) || !safeId.test(input.arch))
      throw fail("CROSSDESK_INVITE_INVALID","设备引导凭据或平台信息无效");
    const tokenDigest=digest(token);
    let device!:CrossDeskDevice;
    this.db.transaction(()=>{
      const row=this.db.query<InviteRow>("SELECT * FROM crossdesk_invites WHERE token_digest=?").get(tokenDigest);
      if (!row || !timingSafeEqual(Buffer.from(row.token_digest,"hex"),Buffer.from(tokenDigest,"hex"))) throw fail("CROSSDESK_INVITE_INVALID","设备引导凭据不存在");
      if (row.consumed_at || Date.parse(row.expires_at)<=this.clock.now().getTime()) throw fail("CROSSDESK_INVITE_EXPIRED","设备引导凭据已过期或已消费");
      if (row.allowed_platform && row.allowed_platform!==input.platform || row.allowed_arch && row.allowed_arch!==input.arch)
        throw fail("CROSSDESK_DEVICE_MISMATCH","设备平台与引导范围不符");
      const now=this.clock.now().toISOString();
      const deviceId="desktop:"+randomUuid();
      this.db.query("UPDATE crossdesk_invites SET consumed_at=? WHERE token_digest=? AND consumed_at IS NULL").run(now,tokenDigest);
      device={deviceId,clusterId:row.cluster_id,platform:input.platform,arch:input.arch,status:"active",registeredAt:now};
      this.db.query("INSERT INTO crossdesk_devices(device_id,cluster_id,platform,arch,status,registered_at) VALUES(?,?,?,?,?,?)")
        .run(device.deviceId,device.clusterId,device.platform,device.arch,device.status,device.registeredAt);
    }).immediate();
    return device;
  }

  get(deviceId:string):CrossDeskDevice|undefined {
    const row=this.db.query<any>("SELECT * FROM crossdesk_devices WHERE device_id=?").get(deviceId);
    return row&&{deviceId:row.device_id,clusterId:row.cluster_id,platform:row.platform,arch:row.arch,status:row.status,
      registeredAt:row.registered_at,...(row.revoked_at&&{revokedAt:row.revoked_at})};
  }
  list(clusterId?:string) {
    const rows=clusterId===undefined?this.db.query<any>("SELECT * FROM crossdesk_devices ORDER BY registered_at,device_id").all():
      this.db.query<any>("SELECT * FROM crossdesk_devices WHERE cluster_id=? ORDER BY registered_at,device_id").all(clusterId);
    return rows.map((row:any)=>this.get(row.device_id)!);
  }
  revoke(deviceId:string) {
    const now=this.clock.now().toISOString();
    const result=this.db.query("UPDATE crossdesk_devices SET status='revoked',revoked_at=? WHERE device_id=? AND status='active'")
      .run(now,deviceId);
    if (!result.changes) throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
    this.db.query("UPDATE crossdesk_desktop_projections SET status='revoked',updated_at=? WHERE device_id=?").run(now,deviceId);
  }
  /** Register the authenticated relay details used for clustered desktop discovery. */
  upsertDesktopProjection(deviceId:string,input:{nodeId:string;machineId:string;surfaceId:string;title:string;platform:string;endpoint:string;token:string;lastSeen?:string}):CrossDeskDesktopProjection {
    const device=this.get(deviceId);
    if (!device || device.status!=="active") throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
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
    this.db.query(`INSERT INTO crossdesk_desktop_projections
      (device_id,cluster_id,node_id,machine_id,surface_id,title,platform,endpoint,relay_token,status,last_seen,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'active',?,?)
      ON CONFLICT(device_id) DO UPDATE SET cluster_id=excluded.cluster_id,node_id=excluded.node_id,
      machine_id=excluded.machine_id,surface_id=excluded.surface_id,title=excluded.title,platform=excluded.platform,
      endpoint=excluded.endpoint,relay_token=excluded.relay_token,status='active',last_seen=excluded.last_seen,updated_at=excluded.updated_at`)
      .run(device.deviceId,device.clusterId,input.nodeId,input.machineId,input.surfaceId,input.title,input.platform,endpoint.href,input.token,lastSeen,now);
    return this.getDesktopProjection(deviceId)!;
  }
  getDesktopProjection(deviceId:string):CrossDeskDesktopProjection|undefined {
    const row=this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE device_id=?").get(deviceId);
    return row && {deviceId:row.device_id,clusterId:row.cluster_id,nodeId:row.node_id,machineId:row.machine_id,surfaceId:row.surface_id,
      title:row.title,platform:row.platform,endpoint:row.endpoint,status:row.status,lastSeen:row.last_seen,updatedAt:row.updated_at};
  }
  listDesktopProjections(clusterId?:string):CrossDeskDesktopProjection[] {
    const rows=clusterId===undefined
      ? this.db.query<any>("SELECT * FROM crossdesk_desktop_projections ORDER BY updated_at,device_id").all()
      : this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE cluster_id=? ORDER BY updated_at,device_id").all(clusterId);
    return rows.map((row:any)=>this.getDesktopProjection(row.device_id)!);
  }
  /** Internal node-to-node projection read. The public projection omits relay credentials. */
  listDesktopRelayRegistrations(clusterId?:string):CrossDeskDesktopRelayRegistration[] {
    const rows=clusterId===undefined
      ? this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE status='active' ORDER BY updated_at,device_id").all()
      : this.db.query<any>("SELECT * FROM crossdesk_desktop_projections WHERE cluster_id=? AND status='active' ORDER BY updated_at,device_id").all(clusterId);
    return rows.map((row:any)=>({...this.getDesktopProjection(row.device_id)!,id:row.device_id,token:row.relay_token}));
  }
  removeDesktopProjection(deviceId:string) {
    const result=this.db.query("DELETE FROM crossdesk_desktop_projections WHERE device_id=?").run(deviceId);
    if (!result.changes) throw fail("CROSSDESK_PROJECTION_NOT_FOUND","CrossDesk 桌面投影不存在");
  }
  close() { this.db.close(); }
}
