import { createHmac } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { canonicalBytes } from "./legacy/foundation";
import { executionId, hash, record, requireExecution, type OwnerResource } from "./execution-model";
import { serviceAction, type HostHandlers, type HostOperation } from "./host-service";

type Service=keyof HostHandlers;
type Approval=OwnerResource & {profileDigest?:string};

/** Policy files and login details stay on the worker. Only the approved selectors
 * and an opaque version of each local rule cross the management connection. */
export class OwnerResources {
  constructor(private root:string,private hostId:string,private key:string,private handlers:HostHandlers) {}

  private async entries(kind:Service,only?:string):Promise<Approval[]> {
    const results:Approval[]=[];
    if(!this.handlers[kind]) return results;
    try {
      const root=realpathSync(this.root);
      const file=join(root,kind+".json");
      const stat=lstatSync(file);
      requireExecution(stat.isFile()&&stat.size<=65536&&realpathSync(file)===file);
      const config:unknown=JSON.parse(readFileSync(file,"utf8"));
      requireExecution(record(config));
      for(const [resourceId,row] of Object.entries(config)) {
        if(only&&only!==resourceId) continue;
        try {
          requireExecution(record(row));
          const context={root,hostId:this.hostId,resourceId:executionId(resourceId),scope:executionId(row.scope)};
          let profileDigest:string|undefined;
          if(kind==="harness") {
            const policy=(await import("./remote-harness")).approvedHarness(row,context);
            profileDigest=hash([policy.projectId??null,policy.runtime,policy.model]);
          } else if(kind==="browser") (await import("./host-browser")).approvedBrowser(row,context);
          else (await import("./host-git")).approvedGit(row,context);
          const action=serviceAction(kind,resourceId);
          const ownerVersion="sha256:"+createHmac("sha256",this.key)
            .update(canonicalBytes(["mao.owner/1",resourceId,action,row])).digest("hex");
          results.push({resourceId,scope:context.scope,action,ownerVersion,profileDigest});
        } catch { /* One invalid rule cannot enable a sibling or expose its contents. */ }
      }
    } catch { /* Missing, unreadable and malformed files grant no access. */ }
    return results;
  }

  async report():Promise<OwnerResource[]> {
    const entries=(await Promise.all((["git","browser","harness"] as const).map(kind=>this.entries(kind)))).flat();
    const seen=new Set<string>(),duplicates=new Set<string>();
    for(const row of entries) {
      if(seen.has(row.resourceId)) duplicates.add(row.resourceId);
      seen.add(row.resourceId);
    }
    return entries.filter(row=>!duplicates.has(row.resourceId)).slice(0,128)
      .map(({resourceId,scope,action,ownerVersion})=>({resourceId,scope,action,ownerVersion}));
  }

  async check(op:HostOperation,scope:string) {
    const [rule]=await this.entries(op.service,op.resourceId);
    requireExecution(rule&&rule.scope===scope&&rule.ownerVersion===op.ownerVersion&&rule.profileDigest===op.profileDigest,
      "HOST_OWNER_REQUIRED","主机所有者尚未授权此操作或登记已经变化");
  }
}
