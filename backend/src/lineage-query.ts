import { fingerprint, rejectManagement, requiredId } from "./management-command";
import { buildInClause } from "./sql";
import { readSnapshot, type AsyncStateDatabase } from "./state-database";

type Edge = { source_id:string; target_id:string; relation:string };
const capacity=512;

function bound(value:string|null, fallback:number, max:number) {
  if(value===null)return fallback;
  if(!/^[1-9]\d{0,2}$/.test(value)||Number(value)>max)rejectManagement("MANAGEMENT_ID_INVALID");
  return Number(value);
}

/** Keep the two directed paths independent. An ancestor's other outputs are
 * not ancestors of this product. Shared host identities only locate work. */
export async function traceLineage(database:AsyncStateDatabase,params:URLSearchParams) {
  for(const key of params.keys()) {
    if(!["resourceId","direction","depth","limit","cursor"].includes(key)||params.getAll(key).length!==1)
      rejectManagement("MANAGEMENT_ID_INVALID");
  }
  const root=requiredId(params.get("resourceId"));
  const depth=bound(params.get("depth"),1,8);
  const limit=bound(params.get("limit"),100,256);
  const direction=params.get("direction")??"both";
  if(!["upstream","downstream","both"].includes(direction))rejectManagement("MANAGEMENT_ID_INVALID");
  const cursor=params.get("cursor");
  if(cursor!==null&&!/^[1-9]\d{0,2}\.sha256:[a-f0-9]{64}$/.test(cursor))rejectManagement("MANAGEMENT_ID_INVALID");
  return readSnapshot(database,async db=>{
    const walks=["upstream","downstream"].filter(d=>direction==="both"||direction===d)
      .map(d=>({up:d==="upstream",seen:new Set([root]),frontier:[root]}));
    const edges=new Map<string,Edge>();
    let boundary:"depth"|"capacity"|null=null;
    // Probe one more level so a leaf at the requested depth is not reported
    // as truncated. Each step uses one bounded query per direction.
    levels:for(let level=1;level<=depth+1;level++) {
      for(const walk of walks) {
        if(!walk.frontier.length)continue;
        const column=walk.up?"target_id":"source_id";
        const ids=buildInClause(walk.frontier);
        const rows=await db.query<Edge&{link_id:string}>(`SELECT link_id,source_id,target_id,relation
          FROM management_lineage WHERE ${column} IN (${ids.sql}) ORDER BY link_id LIMIT ?`).all(...ids.params,capacity+1);
        walk.frontier=[];
        for(const {link_id,...edge} of rows) {
          if(!edges.has(link_id)) {
            if(level>depth||edges.size===capacity) {
              boundary=level>depth?"depth":"capacity";
              break levels;
            }
            edges.set(link_id,edge);
          }
          const next=walk.up?edge.source_id:edge.target_id;
          if(walk.seen.has(next)||edge.relation==="location"||/^(host|node):/.test(next))continue;
          walk.seen.add(next);
          walk.frontier.push(next);
        }
      }
    }
    const digest=fingerprint([root,direction,depth,[...edges.keys()],boundary]);
    const offset=cursor?Number(cursor.split(".")[0]):0;
    if(cursor&&(cursor!==offset+"."+digest||offset>=edges.size))rejectManagement("MANAGEMENT_CONFLICT_MOVED");
    const next=offset+limit;
    const nextCursor=next<edges.size?next+"."+digest:null;
    return {edges:[...edges.values()].slice(offset,next),root,direction,depth,limit,nextCursor,boundary,
      truncated:!!(nextCursor||boundary)};
  });
}
