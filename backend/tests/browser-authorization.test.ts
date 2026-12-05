import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { BrowserAuthorizations, loginSpec, type LoginSpec } from "../src/browser-authorization";
import { BrowserCardActions } from "../src/browser-card-actions";
import { WorkbenchSockets, type ViewerSocket } from "../src/browser-socket";
import { SqliteStore } from "../src/db";
import { FakeClock } from "../src/legacy/foundation";
import type { BrowserCondition, BrowserTab, ManagedBrowser } from "../src/managed-browser";
import type { SecretProvider } from "../src/providers";

const origin = "http://127.0.0.1:36170";
const callback = origin + "/api/v1/browser/oauth/callback";
const account = "warehouse-account";
const token = "fixture-access-token-3f1655";
const authCode = "fixture-once-code-138f55";

test("an Agent's semantic card binds observed controls to one document and a single click", async () => {
  const store=new SqliteStore(":memory:",":memory:");
  let documentId="first", clicks=0;
  const chrome={
    claim:async()=>({token:"lease"}),release:()=>true,
    perform:async(_a:string,_t:string,_token:string,action:{activate?:boolean; documentId?:string; control:{name:string}})=>{
      if (action.documentId && action.documentId!==documentId) throw Error("page changed");
      if(action.activate) clicks++;
      return {matches:action.control.name==="选择登录方式",documentId};
    }
  } as unknown as ManagedBrowser;
  const actions=new BrowserCardActions(store,chrome,()=>{});
  const target={account:"one",tab:"bound",origins:["https://service.example"]};
  const controls=[{id:"mode",name:"选择登录方式",role:"tab",selector:"#mode"}];
  try {
    const first=await actions.present("ticket",target,controls);
    expect(await actions.publicState("ticket","another")).toEqual({});
    expect((await actions.publicState("ticket","bound")).actions).toEqual([{id:"mode",label:"选择登录方式"}]);
    const input={actionId:"mode",revision:first.revision};
    const clicksRequested=await Promise.allSettled([actions.act("ticket",target,input,async()=>true),actions.act("ticket",target,input,async()=>true)]);
    expect(clicksRequested.filter(result=>result.status==="fulfilled")).toHaveLength(1); expect(clicks).toBe(1);
    expect(await actions.receipt("ticket")).toMatchObject({status:"clicked",actionId:"mode"});
    const second=await actions.present("ticket",target,controls);
    documentId="new";
    await expect(actions.act("ticket",target,{actionId:"mode",revision:second.revision},async()=>true)).rejects.toThrow();
    expect(clicks).toBe(1);
    expect(await actions.receipt("ticket")).toMatchObject({status:"needs_observation"});
    await expect(actions.present("ticket",target,[{id:"unknown",name:"不存在"}])).rejects.toThrow();
  } finally {store.close();}
});

function fixture(send?: typeof fetch) {
  const store = new SqliteStore(":memory:", ":memory:");
  const project = store.createIntake({ name: "Browser login fixture", skip_default_units: true });
  const privateValues = new Map<string, string>();
  const vault: SecretProvider = {
    kind: "local", status: () => ({ kind: "local", available: true, mode: "local" }),
    async put(ref, value) { privateValues.set(ref, value); },
    async get(ref) { return privateValues.get(ref); },
    async has(ref) { return privateValues.has(ref); },
    async delete(ref) { return privateValues.delete(ref); },
  };
  const tabs = new Map<string, BrowserTab & { accountText?: string }>();
  const chrome = {
    status: () => ({ enabled: true, state: "ready" }),
    async openTab(_: string, url: string, id: string) {
      const existing = tabs.get(id);
      if (existing) return existing;
      const tab = { id, url, title: "Authorization" };
      tabs.set(id, tab);
      return tab;
    },
    async tabs() { return [...tabs.values()]; },
    async observe(_: string, id: string, condition?: BrowserCondition) {
      const tab = tabs.get(id);
      if (!tab) throw new Error("Closed tab");
      const current = new URL(tab.url);
      return { ...tab, matches: !!condition && current.origin === condition.origin && current.pathname === condition.pathPrefix
        && condition.selector === "#account" && !!tab.accountText && (condition.text === undefined || tab.accountText === condition.text) };
    },
  } as unknown as ManagedBrowser;
  const applied: Array<{ signalId: string; secretId?: string }> = [];
  const create = () => new BrowserAuthorizations(store, chrome, vault, async (spec, secretId) => {
    applied.push({ signalId: spec.signalId, secretId });
  }, { localTest: true, send });
  const base = { projectId: project.id, accountId: account, signalId: "operator-signal", name: "WAREHOUSE_TOKEN" };
  return { store, vault, tabs, create, applied, base };
}

async function until(service: BrowserAuthorizations, id: string, status: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await service.find(id))?.status === status) return;
    await service.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  expect((await service.find(id))?.status).toBe(status);
}

function provider(mode: "pkce" | "device", base: object): LoginSpec {
  return loginSpec({ ...base, mode, clientId: "local-public-client", authorizeUrl: origin + "/authorize", tokenUrl: origin + "/token", scope: "read" }, callback, true);
}

test("background listener matches a login popup and the intended account after restart", async () => {
  const f = fixture();
  const auth = f.create();
  const restored = f.create();
  try {
    const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login", match: {
      origin, pathPrefix: "/account", selector: "#account", text: "Warehouse East",
    } }, callback, true);
    const ticket = await auth.start(spec);
    await until(auth, ticket.id, "pending");
    const login = await auth.location(ticket.id);
    f.tabs.set("popup", { id: "popup", openerId: login.tabId, url: origin + "/account", title: "Account", accountText: "Warehouse West" });
    await auth.tick();
    expect((await auth.find(ticket.id))?.status).toBe("pending");
    expect(await auth.cardStatus(ticket.id, (projectId) => projectId === f.base.projectId, true))
      .toEqual({ stage: "wrong_account", origin, mode: "web" });
    expect(await auth.cardStatus(ticket.id, () => false, true)).toBeUndefined();
    await auth.close();
    f.tabs.get("popup")!.accountText = "Warehouse East";
    await until(restored, ticket.id, "applied");
    await restored.tick();
    expect(await restored.location(ticket.id)).toMatchObject({ status: "applied", tabId: "popup" });
    expect(await restored.cardStatus(ticket.id, () => true, true)).toEqual({ stage: "applied", origin, mode: "web" });
    expect(f.applied).toEqual([{ signalId: f.base.signalId, secretId: undefined }]);
    expect(f.store.listHumanActionCards().find((card) => card.id === ticket.cardId)?.status).toBe("applied");
  } finally {
    await auth.close();
    await restored.close();
    f.store.close();
  }
});

test("PKCE validates callback state, exchanges a code once, and keeps the token in the Vault", async () => {
  let exchanges = 0;
  let challenge = "";
  const send = (async (request: string, init: RequestInit) => {
    expect(request).toBe(origin + "/token");
    const data = init.body as URLSearchParams;
    exchanges++;
    expect(data.get("grant_type")).toBe("authorization_code");
    expect(data.get("code")).toBe(authCode);
    expect(data.get("redirect_uri")).toBe(callback);
    expect(createHash("sha256").update(data.get("code_verifier")!).digest("base64url")).toBe(challenge);
    return Response.json({ access_token: token, token_type: "Bearer", expires_in: 3600 });
  }) as typeof fetch;
  const f = fixture(send);
  const auth = f.create();
  try {
    const ticket = await auth.start(provider("pkce", f.base));
    await until(auth, ticket.id, "pending");
    const redirect = new URL(f.tabs.get((await auth.location(ticket.id)).tabId)!.url);
    expect(redirect.searchParams.get("code_challenge_method")).toBe("S256");
    challenge = redirect.searchParams.get("code_challenge")!;
    expect(await auth.callback(new URL(callback + "?code=" + authCode + "&state=" + ticket.id + ".wrong"))).toBe(false);
    expect(exchanges).toBe(0);
    const valid = new URL(callback);
    valid.searchParams.set("code", authCode);
    valid.searchParams.set("state", redirect.searchParams.get("state")!);
    expect(await auth.callback(valid)).toBe(true);
    expect(await auth.callback(valid)).toBe(false);
    await until(auth, ticket.id, "applied");
    expect(exchanges).toBe(1);
    const secret = f.store.getSecretRequest(f.applied[0].secretId!);
    expect(secret?.status).toBe("available");
    expect(await f.vault.get(secret!.vaultRef)).toBe(token);
    const publicData = JSON.stringify({ location: await auth.location(ticket.id), secret, cards: f.store.listHumanActionCards(), row: await auth.find(ticket.id) });
    expect(publicData).not.toContain(token);
    expect(publicData).not.toContain(authCode);
    expect(publicData).not.toContain(valid.searchParams.get("state"));
  } finally {
    await auth.close();
    f.store.close();
  }
});

test("device code polling backs off when the provider asks and grants only after success", async () => {
  let polls = 0;
  const send = (async (request: string, init: RequestInit) => {
    const data = init.body as URLSearchParams;
    if (request === origin + "/authorize") {
      expect(data.get("client_id")).toBe("local-public-client");
      return Response.json({ device_code: "fixture-private-device-code", user_code: "MAO-DEMO", verification_uri: origin + "/device", interval: 5, expires_in: 600 });
    }
    expect(request).toBe(origin + "/token");
    expect(data.get("device_code")).toBe("fixture-private-device-code");
    polls++;
    if (polls === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
    if (polls === 2) return Response.json({ error: "slow_down" }, { status: 400 });
    return Response.json({ access_token: token, token_type: "Bearer" });
  }) as typeof fetch;
  const f = fixture(send);
  const auth = f.create();
  try {
    const ticket = await auth.start(provider("device", f.base));
    await until(auth, ticket.id, "pending");
    const location = await auth.location(ticket.id);
    expect(location.userCode).toBe("MAO-DEMO");
    expect(await auth.cardStatus(ticket.id, () => true, true)).toEqual({ stage: "waiting", origin, mode: "device", userCode: "MAO-DEMO" });
    expect(await auth.cardStatus(ticket.id, () => true, false)).toEqual({ stage: "waiting", origin, mode: "device" });
    expect(JSON.stringify(location)).not.toContain("fixture-private-device-code");
    const due = () => f.store.db.query("UPDATE browser_authorizations SET next_poll=0 WHERE id=?").run(ticket.id);
    due();
    await auth.tick();
    expect(polls).toBe(1);
    expect(f.applied).toHaveLength(0);
    due();
    await auth.tick();
    expect(polls).toBe(2);
    expect((await auth.find(ticket.id))?.poll_seconds).toBe(10);
    await auth.tick();
    expect(polls).toBe(2);
    due();
    await until(auth, ticket.id, "applied");
    expect(polls).toBe(3);
    expect(f.applied).toHaveLength(1);
    expect((await auth.location(ticket.id)).userCode).toBeUndefined();
  } finally {
    await auth.close();
    f.store.close();
  }
});

test("status ticket streams a single sanitized card and rejects workspace traffic", async () => {
  const chrome = { subscribe: () => () => {} } as unknown as ManagedBrowser;
  const f = fixture();
  const auth = f.create();
  const sockets = new WorkbenchSockets(chrome, auth, new FakeClock(), () => true);
  try {
    const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login?opaque=private-path-token", match: {
      origin, pathPrefix: "/account", selector: "#account", text: "Private account name",
    } }, callback, true);
    const ticket = await auth.start(spec);
    await until(auth, ticket.id, "pending");
    const issued = sockets.authorizationTicket(origin, () => auth.cardStatus(ticket.id, () => true, true))!;
    const request = new Request(origin + "/api/v1/browser/socket", { headers: { origin, "sec-websocket-protocol": "mao.browser.v1," + issued.ticket } });
    let socketData: ViewerSocket["data"] | undefined;
    expect(sockets.upgrade(request, { upgrade(_, options) { socketData = options.data; return true; } })).toBeUndefined();
    const frames: Array<string | Uint8Array> = [];
    let closed = 0;
    const viewer = socketData!.viewer;
    viewer.open({ data: socketData!, send: (frame) => frames.push(frame), close: (code) => { closed = code ?? 0; }, getBufferedAmount: () => 0 });
    for (let attempt = 0; attempt < 10 && !frames.length; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(frames).toEqual([JSON.stringify({ type: "authorization_status", status: { stage: "waiting", mode: "web", origin } })]);
    f.store.cancelHumanActionCard(ticket.cardId, "admin");
    sockets.changed();
    for (let attempt = 0; attempt < 10 && frames.length < 2; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(frames.at(-1)).toBe(JSON.stringify({ type: "authorization_status", status: { stage: "cancelled", mode: "web", origin } }));
    viewer.receive(JSON.stringify({ type: "watch", workspace: true, authorization: "another-id" }));
    expect(closed).toBe(1008);
    expect(frames).toHaveLength(2);
  } finally {
    sockets.close();
    await auth.close();
    f.store.close();
  }
});
