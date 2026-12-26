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
    const result=this.db.query("UPDATE crossdesk_devices SET status='revoked',revoked_at=? WHERE device_id=? AND status='active'")
      .run(this.clock.now().toISOString(),deviceId);
    if (!result.changes) throw fail("CROSSDESK_DEVICE_NOT_FOUND","CrossDesk 设备不存在或已撤销");
  }
  close() { this.db.close(); }
}
