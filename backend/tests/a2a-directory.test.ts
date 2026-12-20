import { expect, test } from "bun:test";
import { cardPath, foremanPath, previewCard } from "../src/a2a-card";
import { A2ARegistry, receiveFingerprint } from "../src/a2a-directory";
import { a2aPublic } from "../src/a2a-http";
import { AsyncBusinessStore } from "../src/async-db";
import { CommandLedger } from "../src/management-command";
import { LocalSecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const active = () => true;
const foreman = { role: "foreman", profileId: "foreman:fixture", sessionId: "local-session" } as const;
type Reply = { taskId: string; state: string; text: string; contextId?: string };

// Both public DNS resolution and HTTP transport terminate inside this fixture.
function offlineTransport() {
  const hosts = new Map<string, A2ARegistry>();
  const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];
  const fetcher: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    const server = hosts.get(new URL(request.url).origin);
    if (!server) throw new Error("Unknown offline destination");
    return a2aPublic(request, server);
  };
  return { hosts, lookup, fetcher };
}

async function factory(origin: string, transport: ReturnType<typeof offlineTransport>) {
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(db);
  const ledger = new CommandLedger(db);
  const credentials = new Map<string, string>();
  const secrets = new LocalSecretProvider({
    get: ref => credentials.get(ref), has: ref => credentials.has(ref), refs: () => [...credentials.keys()],
    put: (ref, value) => { credentials.set(ref, value); }, delete: ref => credentials.delete(ref),
  });
  const queue: string[] = [];
  const directory = new A2ARegistry(async () => ledger, secrets, id => queue.push(id), transport);
  transport.hosts.set(origin, directory);
  await directory.administer({ action: "configure", publicUrl: origin, enabled: true });
  const reply = async (text: string) => {
    const id = queue.at(-1)!;
    expect(await store.claimForemanMessage(id, "local-claim")).toBeDefined();
    expect(await store.replyForemanMessage(id, text, {}, "local-claim")).toBeDefined();
  };
  return { origin, directory, call: directory.client.call, store, queue, credentials, reply };
}

test("two offline A2A directories authenticate introductions and isolate Operator and Foreman grants", async () => {
  const transport = offlineTransport();
  const a = await factory("https://sender.example.com", transport);
  const b = await factory("https://receiver.example.com", transport);
  try {
    const system = await a.store.createBusinessSystem({ name: "Packaging" });
    const station = await a.store.createBusinessUnit({ id: "station-1", kind: "operator", name: "Packaging worker",
      businessSystemId: system.id, status: "ready", metadata: {} });
    const operator = { role: "operator", unitId: station.id, unitRunId: "run-1", attempt: 1 } as const;
    const card = await previewCard(b.origin + cardPath, transport);
    expect(card.endpoint).toBe(b.origin + foremanPath);
    const add = { action: "add", card, foreman: false, operatorIds: [station.id] };
    await expect(a.directory.administer({ ...add, operatorIds: ["unknown"] })).rejects.toThrow("A2A_GRANT_INVALID");
    const { items: [link] } = await a.directory.administer(add);
    const peer = link.peer;
    const request = { peer, text: "Please confirm the order", messageId: "order-1" };
    const review = { peer, verdict: "positive", reason: "Order confirmed" };
    expect(await a.call(foreman, "a2a.list", {}, active)).toEqual({ items: [] });
    await expect(a.call(foreman, "a2a.send", request, active)).rejects.toThrow("A2A_PEER_DENIED");
    await expect(a.call(operator, "a2a.review", review, active)).rejects.toThrow("A2A_PEER_DENIED");
    const submit = () => a.call(operator, "a2a.send", request, active) as Promise<Reply>;
    const pending = await submit();
    expect(pending.state).toBe("TASK_STATE_AUTH_REQUIRED");
    expect(await submit()).toEqual(pending);
    const pendingLinks = (await b.directory.settings()).items;
    expect(pendingLinks).toHaveLength(1);
    const incoming = pendingLinks[0];
    expect(incoming).toMatchObject({ status: "pending", firstMessage: request.text, card: { endpoint: a.origin + foremanPath } });
    expect(a.credentials.size).toBe(1);
    expect(b.credentials.size).toBe(0);
    const [token] = a.credentials.values();
    expect(link.sendFingerprint).toBe(receiveFingerprint(token));
    expect(incoming.fingerprint).toBe(link.sendFingerprint);
    expect(JSON.stringify([pending, pendingLinks, link])).not.toContain(token);
    expect(b.queue).toHaveLength(0);
    const approve = { action: "approve", peer: incoming.peer, foreman: true, operatorIds: [] };
    const { items: [approved] } = await b.directory.administer(approve);
    await expect(b.directory.administer(approve)).rejects.toThrow("A2A_CONNECTION_CHANGED");
    expect(approved.sendFingerprint).not.toBe(incoming.fingerprint);
    expect(b.credentials.size).toBe(1);
    const get = { peer, taskId: pending.taskId };
    expect(await a.call(operator, "a2a.get", get, active)).toMatchObject({ state: "TASK_STATE_SUBMITTED" });
    await b.reply("Confirmed");
    const received = await a.call(operator, "a2a.get", get, active) as Reply;
    expect(received).toMatchObject({ state: "TASK_STATE_COMPLETED", taskId: pending.taskId, text: "Confirmed" });
    expect(received.contextId).toBeTruthy();
    expect(await submit()).toEqual(received);
    expect(b.queue).toHaveLength(1);
    expect((await b.directory.settings()).items[0].received).toBe(1);
    expect(await b.store.db.query("SELECT id FROM foreman_outbox").all()).toHaveLength(1);
    expect(await a.call(operator, "a2a.review", review, active)).toEqual({ recorded: true });
    expect((await a.directory.settings()).items[0].reviews[0]).toMatchObject({ role: "operator", actor: station.id, verdict: "positive" });
    await expect(a.call({ ...operator, attempt: 2 }, "a2a.review", review, active)).rejects.toThrow("A2A_PEER_DENIED");

    await a.directory.administer({ action: "update", peer, foreman: true, operatorIds: [station.id] });
    await expect(a.call(foreman, "a2a.get", get, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
    await expect(a.call(foreman, "a2a.review", review, active)).rejects.toThrow("A2A_PEER_DENIED");
    const fromForeman = await a.call(foreman, "a2a.send", request, active) as Reply;
    expect(fromForeman.taskId).not.toBe(pending.taskId);
    expect(fromForeman.contextId).not.toBe(received.contextId);
    expect(b.queue).toHaveLength(2);
    await b.reply("Foreman response");
    expect(await a.call(foreman, "a2a.get", { peer, taskId: fromForeman.taskId }, active)).toMatchObject({ text: "Foreman response" });
    await a.directory.administer({ action: "update", peer, foreman: true, operatorIds: [] });
    await expect(a.call(operator, "a2a.get", get, active)).rejects.toThrow("A2A_PEER_DENIED");
    await expect(a.call(operator, "a2a.review", review, active)).rejects.toThrow("A2A_PEER_DENIED");

    // The reverse direction uses its own token and independently requires approval at A.
    const back = await b.call(foreman, "a2a.send", { ...request, peer: incoming.peer }, active) as Reply;
    expect(back.state).toBe("TASK_STATE_AUTH_REQUIRED");
    expect(a.queue).toHaveLength(0);
    const reverse = (await a.directory.settings()).items.find(item => item.status === "pending")!;
    expect(reverse.fingerprint).toBe(approved.sendFingerprint);
    await a.directory.administer({ action: "approve", peer: reverse.peer, foreman: false, operatorIds: [] });
    await a.reply("Reverse response");
    expect(await b.call(foreman, "a2a.get", { peer: incoming.peer, taskId: back.taskId }, active)).toMatchObject({ text: "Reverse response" });

    await b.directory.administer({ action: "revoke", peer: incoming.peer });
    expect(b.credentials.size).toBe(0);
    await expect(a.call(foreman, "a2a.send", request, active)).rejects.toThrow("A2A_REQUEST_FAILED");
    await expect(a.call(foreman, "a2a.get", { peer, taskId: fromForeman.taskId }, active)).rejects.toThrow("A2A_REQUEST_FAILED");
    await expect(b.directory.administer({ ...add, foreman: true, operatorIds: [], receiveToken: token }))
      .rejects.toThrow("A2A_IDENTITY_CONFLICT");
    expect(b.queue).toHaveLength(2);
    await a.directory.administer({ action: "revoke", peer });
    expect(a.credentials.size).toBe(0);
    await expect(a.call(foreman, "a2a.send", request, active)).rejects.toThrow("A2A_PEER_DENIED");
  } finally {
    await Promise.all([a.store.close(), b.store.close()]);
  }
});
