import type { Database } from "bun:sqlite";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { invalidGit, readGitBundle, type GitObject } from "./machine-git-pack";
import type { BlobProvider } from "./providers";

type Edge={id:string;kind?:GitObject["kind"]};
const oid=/^[0-9a-f]{40}$/;
function gatewayRef(ref:string) {
  if(ref==="HEAD")return true;
  const name=/^refs\/(?:heads|tags|remotes\/origin)\/([a-zA-Z0-9][a-zA-Z0-9_./-]{0,159})$/.exec(ref)?.[1];
  return !!name&&name.split("/").every(part=>part&&!part.startsWith(".")&&!part.endsWith(".")&&!part.endsWith(".lock")&&!part.includes(".."));
}

function links({kind,body}:GitObject,pending:Edge[]) {
  if(kind==="blob")return;
  if(kind==="tree") {
    for(let at=0;at<body.length;){
      const space=body.indexOf(32,at),end=body.indexOf(0,at);
      if(space<=at||end<=space+1||end+21>body.length)invalidGit();
      const mode=body.toString("ascii",at,space);
      const id=body.toString("hex",end+1,end+21);
      if(mode==="40000")pending.push({id,kind:"tree"});
      else if(["100644","100755","120000"].includes(mode))pending.push({id,kind:"blob"});
      else if(mode!=="160000")invalidGit(); // A submodule commit lives in a different repository.
      at=end+21;
    }
    return;
  }
  const end=body.indexOf("\n\n");
  const header=body.toString("utf8",0,end<0?body.length:end);
  if(kind==="tag") {
    const match=/^object ([0-9a-f]{40})\ntype (tag|commit|tree|blob)\n/.exec(header);
    if(!match)invalidGit();
    pending.push({id:match[1],kind:match[2] as GitObject["kind"]});
    return;
  }
  const tree=/^tree ([0-9a-f]{40})\n/.exec(header);
  if(!tree)invalidGit();
  pending.push({id:tree[1],kind:"tree"});
  for(const match of header.matchAll(/^parent (.*)$/gm)){
    if(!oid.test(match[1]))invalidGit();
    pending.push({id:match[1],kind:"commit"});
  }
}

/** Restore only objects reachable from the exact published ref set. A pack
 * checksum alone does not prove that a mapped commit belongs to this repository. */
export function verifyGatewayBundle(bytes:Uint8Array,expected:Record<string,string>,mapped:Iterable<string>) {
  const {refs,objects}=readGitBundle(bytes,gatewayRef);
  const pending:Edge[]=[];
  if(refs.has("HEAD")&&refs.get("HEAD")!==expected["refs/heads/main"])invalidGit();
  refs.delete("HEAD");
  if(!refs.size||refs.size!==Object.keys(expected).length)invalidGit();
  for(const [ref,id] of refs) {
    if(expected[ref]!==id)invalidGit();
    pending.push({id,kind:ref.startsWith("refs/tags/")?undefined:"commit"});
  }
  const seen=new Set<string>();
  while(pending.length) {
    const {id,kind}=pending.pop()!;
    const item=objects.get(id);
    if(!item||kind&&item.kind!==kind)invalidGit();
    if(seen.has(id))continue;
    seen.add(id);
    links(item,pending);
  }
  for(const id of mapped)if(!seen.has(id)||objects.get(id)?.kind!=="commit")invalidGit();
}

export async function verifyGatewayHistory(db:Database,reader:Pick<BlobProvider,"get">,known:Set<string>) {
  const mappings=new Map<string,Set<string>>();
  if(known.has("management_git_mappings")) {
    const rows=db.query(`SELECT g.mapping_id,g.git_oid,g.repo_id,g.revision_id,g.tree_digest,r.tree_digest AS actual
      FROM management_git_mappings g LEFT JOIN management_revisions r ON g.revision_id=r.revision_id`).all();
    for(const row of rows) {
      const key=digestBytes(canonicalBytes([row.repo_id,row.git_oid,row.revision_id]));
      if(row.mapping_id!==key||row.tree_digest!==row.actual)invalidGit();
      const group=mappings.get(row.repo_id)??new Set<string>();
      group.add(row.git_oid);
      mappings.set(row.repo_id,group);
    }
  }
  if(known.has("management_git_history")&&db.query(`SELECT 1 FROM management_git_history h LEFT JOIN management_git_mappings g
    ON g.mapping_id=h.mapping_id WHERE g.mapping_id IS NULL LIMIT 1`).get())invalidGit();
  if(known.has("management_git_repositories")) {
    for(const row of db.query("SELECT repo_id,refs_json,bundle_ref FROM management_git_repositories").all()){
      const refs=JSON.parse(row.refs_json);
      if(!refs||typeof refs!=="object"||Array.isArray(refs))invalidGit();
      if(row.bundle_ref===null) {
        if(Object.keys(refs).length||mappings.has(row.repo_id))invalidGit();
        continue;
      }
      if(!/^cas:\/\/sha256:[0-9a-f]{64}$/.test(row.bundle_ref))invalidGit();
      const bytes=await reader.get(row.bundle_ref.slice(6));
      if("cas://"+digestBytes(bytes)!==row.bundle_ref)invalidGit();
      verifyGatewayBundle(bytes,refs,mappings.get(row.repo_id)??[]);
      mappings.delete(row.repo_id);
    }
  }
  if(mappings.size)invalidGit();
}
