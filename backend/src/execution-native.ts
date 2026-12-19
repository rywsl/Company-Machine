import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { executionId, hash, idPattern, record, type OwnerResource } from "./execution-model";

export type NativeProfile={id:string;role:string;runtime:string;baseUrl?:string;base_url?:string};
export type NativeGrant={hostId:string;version:number;ownerVersion:string;limit:number};

// This is a local policy, independent of hardware capabilities and of worker
// service registrations. Neither URLs nor native login files leave the host.
export function nativeHarnessApprovals(file:string|undefined,hostId:string,profile?:NativeProfile):OwnerResource[] {
  if(!file||!isAbsolute(file))return [];
  try {
    const path=join(realpathSync(dirname(file)),basename(file)),info=lstatSync(path);
    if(!info.isFile()||info.size>65536||realpathSync(path)!==path)return [];
    const entries:unknown=JSON.parse(readFileSync(path,"utf8"));
    if(!record(entries)||Object.keys(entries).length>128)return [];
    const permissions:OwnerResource[]=[];
    for(const [resourceId,entry] of Object.entries(entries)) {
      const role=/^login:(foreman|operator|worker):/.exec(resourceId)?.[1];
      if(!role||!idPattern.test(resourceId)||!idPattern.test(resourceId.slice(("login:"+role+":").length)))continue;
      if(role==="worker"&&!/^login:worker:Agent:[^@]+@[^@]+$/.test(resourceId))continue;
      if(!record(entry)||Object.keys(entry).length!==6||entry.enabled!==true||entry.hostId!==hostId||
        typeof entry.runtime!=="string"||!idPattern.test(entry.runtime)||typeof entry.scope!=="string"||!idPattern.test(entry.scope)||
        typeof entry.revision!=="string"||!idPattern.test(entry.revision)||typeof entry.baseUrl!=="string"||
        (role==="foreman")!==(entry.scope==="factory")||role==="worker"&&entry.baseUrl!=="")continue;
      if(entry.baseUrl) {
        const url=URL.parse(entry.baseUrl);
        if(!url||!["https:","http:"].includes(url.protocol)||url.username||url.password||url.search||url.hash)continue;
      }
      if(profile&&(profile.role!==role||resourceId!=="login:"+role+":"+profile.id||entry.runtime!==profile.runtime||
        entry.baseUrl!==(profile.base_url??profile.baseUrl??"")))continue;
      permissions.push({resourceId,scope:executionId(entry.scope),action:"harness.login",ownerVersion:hash(["mao.local-login/1",resourceId,entry])});
    }
    return permissions;
  } catch {return [];}
}
