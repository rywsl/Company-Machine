import type { A2AConnection, A2ADirectory, A2AGrants, A2AReview } from "../../shared/a2a";
import { AsyncBusinessStore } from "./async-db";
import { agentCard, foremanCard, https, object, reject, type Fields } from "./a2a-card";
import { createA2AClient, type A2AClient } from "./a2a-client";
import { enqueueA2A, readA2ATask, type A2ATurn } from "./a2a-turns";
import { digestBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { fingerprint, lockResources, writeTransaction, type CommandLedger } from "./management-command";
import type { SecretProvider } from "./providers";
import { safeHarnessText } from "./remote-harness";
import type { AsyncStateDatabase as DB } from "./state-database";
import { vaultRandomBytes } from "./vault";

type Link = A2AConnection & {
  generation: string;
  first?: A2ATurn;
  firstTask?: string;
  sendRef?: string;
  contacted?: string[];
};
type Directory = {enabled: boolean; publicUrl: string; items: Link[]};
type Actor = Parameters<A2AClient["call"]>[0];
const key = "a2a.connections.v1";
const digest = (value: string) => digestBytes(Buffer.from(value));
const ticket = (link: Link) => "approval-" + link.peer;
const bearer = /^[a-zA-Z0-9._~+\/-]+=*$/;
function managementToken(value: string) {
  if (value === process.env.MAO_AUTH_TOKEN?.trim() || value === process.env.MAO_CSRF_TOKEN?.trim()) return true;
  if (!process.env.MAO_AUTH_SCOPES_JSON) return false;
  try {
    const scopes = JSON.parse(process.env.MAO_AUTH_SCOPES_JSON);
    return object(scopes) && Object.hasOwn(scopes,value);
  } catch { return true; }
}

export function receiveFingerprint(value: unknown) {
  if (typeof value !== "string" || value.length < 32 || value.length > 256 || !bearer.test(value) || managementToken(value)) reject("A2A_TOKEN_INVALID");
  return digest(value);
}

async function load(db: DB): Promise<Directory> {
  const value = (await new AsyncBusinessStore(db).getPlatformRecord(key))?.value;
  return value ? value as Directory : {enabled: false, publicUrl: "", items: []};
}

function visible({generation, first, firstTask, sendRef, contacted, ...item}: Link): A2AConnection {
  return {...item, ...(item.status === "pending" && {firstMessage: first?.text})};
}

async function choices(db: DB) {
  const systems = (await new AsyncBusinessStore(db).listBusinessSystemSummaries()).filter(item => item.status === "active")
    .map(({id, name}) => ({id, name}));
  const units = await db.query<{id:string;name:string;business_system_id:string}>(
    "SELECT id,name,business_system_id FROM business_units WHERE kind='operator' ORDER BY name,id").all();
  const operators = units.filter(row => systems.some(item => item.id === row.business_system_id))
    .map(({id, name, business_system_id: systemId}) => ({id,name,systemId}));
  return {systems,operators};
}

async function grants(db: DB, input: Fields): Promise<A2AGrants> {
  const {systems,operators} = await choices(db);
  if (typeof input.foreman !== "boolean" || !Array.isArray(input.operatorIds)
    || input.operatorIds.some(id => !operators.some(item => item.id === id))
    || input.systemId !== undefined && !systems.some(item => item.id === input.systemId)) reject("A2A_GRANT_INVALID");
  return {foreman:input.foreman, operatorIds:[...new Set<string>(input.operatorIds)], systemId:input.systemId as string|undefined};
}

function emptyLink(createdAt: string, card: A2AConnection["card"], fingerprint?: string): Link {
  return {peer:randomUuid(), generation:randomUuid(), card, fingerprint, inbound: !!fingerprint, status:"pending", createdAt,
    foreman:false, operatorIds:[], hasSendToken:false, sent:0, received:0, reviews:[]};
}

function contact(actor: Actor) {
  return digest(JSON.stringify(actor.role === "operator" ? [actor.role,actor.unitId,actor.unitRunId,actor.attempt]
    : [actor.role,actor.profileId,actor.sessionId]));
}

export class A2ARegistry {
  readonly client: A2AClient;
  constructor(readonly ledger: ()=>Promise<CommandLedger>, private secrets: SecretProvider,
    private dispatch: (id:string)=>void, transport?: Parameters<typeof createA2AClient>[2],
    private clock: Clock = new SystemClock()) {
    const client = createA2AClient(async () => {
      const directory = await load((await ledger()).db);
      return directory.items.filter(item => item.status === "connected").map(item => ({
        peer:item.peer, description:item.card.name + " · " + item.card.description, endpoint:item.card.endpoint, tenant:item.card.tenant,
        foreman:item.foreman, operatorIds:item.operatorIds, verificationId:item.generation, sendSecretRef:item.sendRef,
        latestReview:item.reviews[0], ...(directory.enabled && item.card.skills.some(s => s.id === "mao.foreman")
          && {introduction:{agentCard:foremanCard(directory.publicUrl)}}),
      }));
    }, ref => secrets.get(ref), transport);
    this.client = {call: async (actor, op, args, active) => {
      if (op === "a2a.review") return this.review(actor,args,active);
      const result = await client.call(actor, op, args, active);
      if (op === "a2a.send") {
        await this.change(async directory => {
          const item = directory.items.find(link => link.peer === args.peer && link.status === "connected");
          if (!item) reject("A2A_PEER_DENIED");
          item.sent++;
          item.lastContactAt = this.clock.now().toISOString();
          item.contacted = [...new Set([contact(actor), ...(item.contacted ?? [])])].slice(0,128);
        });
      }
      return result;
    }};
  }

  private async change<T>(apply: (directory:Directory, db:DB, ledger:CommandLedger)=>Promise<T>) {
    const ledger = await this.ledger();
    await ledger.open();
    return writeTransaction(ledger.db,async db => {
      await ledger.authority(db);
      await lockResources(db,[key]);
      const directory = await load(db);
      const result = await apply(directory,db,ledger);
      await new AsyncBusinessStore(db).setPlatformRecord(key,directory);
      return result;
    });
  }

  async settings(): Promise<A2ADirectory> {
    const db = (await this.ledger()).db;
    const {enabled,publicUrl,items} = await load(db);
    return {enabled, publicUrl, items:items.map(visible), ...await choices(db)};
  }

  async publicCard() {
    const directory = await load((await this.ledger()).db);
    return directory.enabled ? foremanCard(directory.publicUrl) : undefined;
  }

  private async review(actor: Actor, args: Fields, active: ()=>boolean|Promise<boolean>) {
    if (Object.keys(args).some(key => !["peer","verdict","reason"].includes(key)) || !safeHarnessText(args.reason)
      || args.reason.length > 1000 || !["positive","caution","negative"].includes(String(args.verdict))
      || typeof args.verdict !== "string" || !await active()) reject("A2A_ARGUMENTS_INVALID");
    const review: A2AReview = {role:actor.role, actor:actor.role === "operator" ? actor.unitId : actor.profileId,
      reason:args.reason.trim(), verdict:args.verdict as A2AReview["verdict"], at:this.clock.now().toISOString()};
    return this.change(async (directory,db) => {
      const item = directory.items.find(link => link.peer === args.peer && link.status === "connected");
      if (!item || !await active()) reject("A2A_PEER_DENIED");
      if (actor.role === "foreman" && actor.sessionId?.startsWith("a2a-")) {
        const row = await db.query<{name:string}>("SELECT name FROM foreman_conversations WHERE id=? AND kind='a2a' AND status='active'").get(actor.sessionId);
        if (row?.name !== fingerprint([item.peer,item.generation])) reject("A2A_PEER_DENIED");
      } else if (!item.contacted?.includes(contact(actor)) || !(actor.role === "foreman" ? item.foreman : item.operatorIds.includes(actor.unitId))) {
        reject("A2A_PEER_DENIED");
      }
      item.reviews = [review,...item.reviews].slice(0,30);
      return {recorded:true};
    });
  }

  async administer(input: unknown) {
    if (!object(input)) reject("A2A_ARGUMENTS_INVALID");
    let fresh: string | undefined;
    let retire: string | undefined;
    let wake: string | undefined;
    try {
      await this.change(async (directory,db,ledger) => {
        if (input.action === "configure") {
          if (typeof input.enabled !== "boolean") reject("A2A_ARGUMENTS_INVALID");
          directory.publicUrl = !input.publicUrl && !input.enabled ? "" : https(input.publicUrl,true);
          directory.enabled = input.enabled;
          return;
        }
        const list = directory.items;
        const item = input.action === "add" ? emptyLink(this.clock.now().toISOString(),agentCard(input.card,true),
          input.receiveToken === undefined ? undefined : receiveFingerprint(input.receiveToken)) : list.find(link => link.peer === input.peer);
        if (!item || (input.action === "reject" || input.action === "approve") && item.status !== "pending"
          || (input.action === "update" || input.action === "revoke") && item.status !== "connected") reject("A2A_CONNECTION_CHANGED");
        if (input.action === "reject" || input.action === "revoke") {
          item.status = input.action === "reject" ? "rejected" : "revoked";
          item.first = undefined;
          retire = item.sendRef;
          item.sendRef = undefined;
          item.hasSendToken = false;
          item.operatorIds = [];
          item.foreman = false;
          item.systemId = undefined;
          return;
        }
        if (input.action !== "add" && input.action !== "approve" && input.action !== "update") reject("A2A_ARGUMENTS_INVALID");
        const grant = await grants(db,input);
        if (input.action === "add") {
          if (item.fingerprint && list.some(link => link.fingerprint === item.fingerprint || link.sendFingerprint === item.fingerprint))
            reject("A2A_IDENTITY_CONFLICT");
          if (!item.inbound && !grant.foreman && !grant.operatorIds.length) reject("A2A_GRANT_INVALID");
          list.unshift(item);
        }
        if (item.systemId !== grant.systemId) item.generation = randomUuid();
        Object.assign(item,grant);
        let token = input.sendToken;
        if (token === undefined && !item.sendRef && (grant.foreman || grant.operatorIds.length) && item.card.skills.some(skill => skill.id === "mao.foreman"))
          token = vaultRandomBytes(32).toString("base64url");
        if (token !== undefined) {
          if (typeof token !== "string" || !bearer.test(token) || token.length > 4096 || managementToken(token)) reject("A2A_TOKEN_INVALID");
          const sendFingerprint = digest(token);
          if (list.some(link => link.fingerprint === sendFingerprint || link.peer !== item.peer && link.sendFingerprint === sendFingerprint)) reject("A2A_IDENTITY_CONFLICT");
          retire = item.sendRef;
          fresh = "vault://a2a/" + randomUuid();
          await this.secrets.put(fresh,token);
          Object.assign(item,{sendRef:fresh, sendFingerprint,hasSendToken:true});
        }
        item.status = "connected";
        if (item.first) {
          const queued = await enqueueA2A(ledger,item.peer,item.first,async()=>{},db,item.generation);
          wake = item.firstTask = queued.id;
          item.received++;
          item.lastContactAt = this.clock.now().toISOString();
          item.first = undefined;
        }
      });
    } catch (error) {
      if (fresh) await this.secrets.delete(fresh).catch(()=>{});
      throw error;
    }
    if (retire) await this.secrets.delete(retire).catch(()=>{});
    if (wake) this.dispatch(wake);
    return this.settings();
  }

  async send(identity:string, turn:A2ATurn, card:unknown) {
    const result = await this.change(async (directory,db,ledger) => {
      const item = directory.items.find(link => link.fingerprint === identity);
      if (!item) {
        if (!directory.enabled || !card || turn.contextId || turn.taskId || directory.items.some(link => link.sendFingerprint === identity))
          reject("A2A_UNAUTHORIZED");
        const pending = directory.items.filter(link => link.status === "pending");
        if (pending.length >= 32 || pending.filter(link => Date.parse(link.createdAt) > this.clock.now().getTime() - 60000).length >= 8) reject("A2A_LIMIT");
        const application = emptyLink(this.clock.now().toISOString(),agentCard(card),identity);
        application.first = turn;
        directory.items.unshift(application);
        return {peer:application.peer, id:ticket(application)};
      }
      if (item.status === "pending") {
        if (item.first?.messageId !== turn.messageId || item.first.text !== turn.text || turn.contextId || turn.taskId)
          reject("A2A_PENDING");
        return {peer:item.peer,id:ticket(item)};
      }
      if (item.status !== "connected") reject("A2A_UNAUTHORIZED");
      const input = turn.taskId === ticket(item) && item.firstTask ? {...turn, taskId:item.firstTask} : turn;
      const queued = await enqueueA2A(ledger,item.peer,input,async()=>{},db,item.generation);
      if (!queued.replay) {
        item.lastContactAt = this.clock.now().toISOString();
        item.received++;
      }
      return {peer:item.peer,id:queued.id === item.firstTask ? ticket(item) : queued.id, wake:queued.replay ? undefined : queued.id};
    });
    if ("wake" in result && result.wake) this.dispatch(result.wake);
    return result.id;
  }

  async get(identity:string, id:string) {
    const db = (await this.ledger()).db;
    const item = (await load(db)).items.find(link => link.fingerprint === identity);
    if (!item || item.status === "revoked") reject("A2A_UNAUTHORIZED");
    const first = id === ticket(item);
    if (first && item.status !== "connected") return {id,status:{state:item.status === "rejected" ? "TASK_STATE_REJECTED" : "TASK_STATE_AUTH_REQUIRED"}};
    if (item.status !== "connected" || first && !item.firstTask) reject("A2A_NOT_FOUND");
    const task = await readA2ATask(db,item.peer,first ? item.firstTask! : id,item.generation);
    if (first) {
      task.id = id;
      if (object(task.status.message)) task.status.message.taskId = id;
    }
    return task;
  }
}

export async function externalGrant(store: {getPlatformRecord(key:string):unknown}, metadata:Fields) {
  const record = await store.getPlatformRecord(key) as {value:Directory}|undefined;
  if (metadata.source !== "a2a" || typeof metadata.a2a_grant !== "string") return;
  const item = record?.value.items.find(link => link.peer === metadata.a2a_peer && link.generation === metadata.a2a_grant);
  if (!item?.inbound || item.status !== "connected") return;
  return {peer:item.peer,systemId:item.systemId};
}
