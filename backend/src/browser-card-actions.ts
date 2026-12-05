import { randomUuid } from "./legacy/foundation";
import { upsert } from "./sql";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { ManagedBrowser } from "./managed-browser";
import type { CardControl } from "./managed-browser-page";
import { redactHumanActionText } from "./human-action-cards";

type Store = SqliteStore | AsyncBusinessStore;
type Target = { account:string; tab:string; origins:string[] };
type Row = { revision:string; tab_id:string; document_id:string; controls:string; state:string; action_id:string };
export const browserCardSchema = `CREATE TABLE IF NOT EXISTS browser_card_actions (
  authorization_id VARCHAR(96) PRIMARY KEY, revision VARCHAR(80) NOT NULL, tab_id VARCHAR(192) NOT NULL,
  document_id VARCHAR(192) NOT NULL, controls TEXT NOT NULL, state VARCHAR(24) NOT NULL, action_id VARCHAR(64) NOT NULL);`;
const stale=()=>Error("登录页面或卡片已改变，请重新观察后操作");
function parseControls(value:unknown):CardControl[] {
  if (!Array.isArray(value) || value.length>8) throw Error("卡片操作列表无效");
  const seen=new Set<string>();
  return value.map(input=>{
    if (!input || typeof input !== "object") throw Error("卡片操作无效");
    const {id,name,role,selector}=input;
    if (typeof id!=="string" || !/^[a-zA-Z][\w-]{0,63}$/.test(id) || seen.has(id) ||
        typeof name!=="string" || !name.trim() || name.length>96 || /[\u0000-\u001f]/.test(name) ||
        redactHumanActionText(name)!==name || role!==undefined && !["button","link","tab","checkbox","radio"].includes(role) ||
        selector!==undefined && (typeof selector!=="string" || !selector.length || selector.length>512)) throw Error("卡片控件标识或名称无效");
    seen.add(id);
    return {id,name,role,selector};
  });
}

function publicControls(controls: CardControl[]) {
  return controls.map(({id,name,expectedChecked}) => ({
    id,label:name,...(expectedChecked===undefined ? {} : {checked:expectedChecked}),
  }));
}

export class BrowserCardActions {
  constructor(private store:Store,private chrome:ManagedBrowser,private changed:()=>void) {}
  private row(id:string, store=this.store) {return store.db.query<Row>("SELECT revision,tab_id,document_id,controls,state,action_id FROM browser_card_actions WHERE authorization_id=?").get(id);}
  async receipt(id:string,store=this.store) {
    const row=await this.row(id,store);
    return row && row.state!=="offered" ? {revision:row.revision,actionId:row.action_id,status:row.state} : undefined;
  }
  async publicState(id:string,tab:string) {
    const row=await this.row(id);
    if (!row || row.tab_id!==tab || row.state!=="offered") return {};
    return {revision:row.revision,actions:publicControls(JSON.parse(row.controls) as CardControl[])};
  }
  async invalidate(id: string) {
    const changed = await this.store.db.query("UPDATE browser_card_actions SET state='needs_observation' WHERE authorization_id=? AND state='offered'").run(id);
    if (changed.changes) this.changed();
  }
  async present(id:string,target:Target,raw:unknown,store:Store=this.store, afterCommit?:(notify:()=>void)=>void) {
    const controls=parseControls(raw);
    let documentId="";
    if (controls.length) {
      const owner=await this.chrome.claim(target.account,target.tab,{kind:"agent",id:"card-observe:"+id,origins:target.origins});
      try {
        for (const control of controls) {
          const result=await this.chrome.perform(target.account,target.tab,owner.token,{type:"cardControl",control,documentId:documentId||undefined});
          if (!result.matches || !result.documentId) throw stale();
          if (result.checked!==undefined) control.expectedChecked=result.checked;
          documentId=result.documentId;
        }
      } finally {this.chrome.release(target.account,target.tab,owner.token);}
    }
    const revision=randomUuid();
    const columns=["authorization_id","revision","tab_id","document_id","controls","state","action_id"];
    await store.db.query(upsert(store.db.dialect ?? "sqlite","browser_card_actions",columns,["authorization_id"],columns.slice(1)))
      .run(id,revision,target.tab,documentId,JSON.stringify(controls),"offered","");
    if(afterCommit) afterCommit(this.changed); else this.changed();
    return {revision,actions:publicControls(controls)};
  }
  async act(id:string,target:Target,input:Record<string,unknown>, current:()=>Promise<boolean>) {
    const row=await this.row(id);
    if (!row || row.state!=="offered" || row.revision!==input.revision || row.tab_id!==target.tab) throw stale();
    const control=(JSON.parse(row.controls) as CardControl[]).find(item=>item.id===input.actionId);
    if (!control) throw stale();
    const owner=await this.chrome.claim(target.account,target.tab,{kind:"agent",id:"card-click:"+id,origins:target.origins});
    try {
      if (!await current()) throw stale();
      // Claim this composition once, before the click. A lost response must not repeat a site action.
      const used=await this.store.db.query("UPDATE browser_card_actions SET state='claimed',action_id=? WHERE authorization_id=? AND revision=? AND state='offered'").run(control.id,id,row.revision);
      if (!used.changes) throw stale();
      this.changed();
      try {
        await this.chrome.perform(target.account,target.tab,owner.token,{type:"cardControl",control,activate:true,documentId:row.document_id});
      } catch (error) {
        await this.store.db.query("UPDATE browser_card_actions SET state='needs_observation' WHERE authorization_id=? AND revision=?").run(id,row.revision);
        throw error;
      }
      await this.store.db.query("UPDATE browser_card_actions SET state='clicked' WHERE authorization_id=? AND revision=?").run(id,row.revision);
      return {accepted:true};
    } finally { this.chrome.release(target.account,target.tab,owner.token); }
  }
}
