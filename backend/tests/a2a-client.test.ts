import { expect, test } from "bun:test";
import { createA2AClient } from "../src/a2a-client";
import type { A2APeer } from "../src/a2a-config";

const peer: A2APeer = {
  peer: "partner", description: "Partner", endpoint: "https://partner.example.com/rpc",
  sendSecretRef: "vault://a2a/partner/send", tenant: "tenant-1", foreman: true, operatorIds: ["station", "other"],
};
const operator = { role: "operator" as const, unitId: "station", unitRunId: "run", attempt: 1 };
const foreman = { role: "foreman" as const, profileId: "profile", sessionId: "session" };
const send = { peer: "partner", text: "Hello", messageId: "request-1" };
const active = () => true;
const lookup = async () => [{ address: "93.184.216.34", family: 4 as const }];
const secret = async () => "synthetic-private-token";
const message = { messageId: "msg", role: "ROLE_AGENT", contextId: "remote-context", parts: [{ text: "Hello back" }] };
const task = { id: "remote-task", contextId: "remote-context", status: { state: "TASK_STATE_WORKING" } };
const body = (init?: RequestInit) => JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
const result = (id: string, value: unknown) => Response.json({ jsonrpc: "2.0", id, result: value });

test("A2A sends scoped Foreman and Operator messages with a private peer credential", async () => {
  const reads: string[] = [];
  const calls: { url: string; headers: Headers; data: ReturnType<typeof body> }[] = [];
  const client = createA2AClient([peer], async ref => { reads.push(ref); return secret(); }, {
    lookup, fetcher: async (url, init) => {
      const data = body(init);
      calls.push({ url: String(url), headers: new Headers(init?.headers), data });
      return result(data.id, { message: { ...message, parts: [
        ...message.parts, { text: "Bearer synthetic-private-token" }, { url: "https://ignored.example.com/" },
      ] } });
    },
  });
  const reply = await client.call(operator, "a2a.send", send, active) as { contextId: string };
  expect(reply).toEqual({ peer: "partner", text: "Hello back\nBearer [REDACTED]", state: "TASK_STATE_COMPLETED", contextId: reply.contextId });
  expect(reply.contextId).toBeTruthy();
  expect(reply.contextId).not.toBe(message.contextId);
  await client.call(operator, "a2a.send", send, active);
  await client.call(foreman, "a2a.send", send, active);
  await client.call(operator, "a2a.send", { ...send, contextId: reply.contextId, messageId: "next" }, active);
  expect(reads).toEqual(Array(4).fill(peer.sendSecretRef));
  const { url, headers, data } = calls[0];
  expect(url).toBe(peer.endpoint);
  expect(headers.get("authorization")).toBe("Bearer synthetic-private-token");
  expect(headers.get("a2a-version")).toBe("1.0");
  expect(headers.get("content-type")).toBe("application/json");
  expect(data).toMatchObject({ jsonrpc: "2.0", method: "SendMessage", params: {
    tenant: peer.tenant, configuration: { returnImmediately: true, historyLength: 0 },
    message: { role: "ROLE_USER", parts: [{ text: send.text }] },
  } });
  expect(JSON.stringify(data)).not.toMatch(/station|synthetic-private-token|vault:|request-1/);
  expect(data.params.message.messageId).toBe(calls[1].data.params.message.messageId);
  expect(data.params.message.messageId).not.toBe(calls[2].data.params.message.messageId);
  expect(calls[3].data.params.message.contextId).toBe(message.contextId);
});

test("A2A task polling and follow-ups bind local handles to the peer and actor", async () => {
  const calls: ReturnType<typeof body>[] = [];
  const client = createA2AClient([peer, { ...peer, peer: "other" }], secret, {
    lookup, fetcher: async (_, init) => {
      const data = body(init);
      calls.push(data);
      return result(data.id, data.method === "SendMessage" ? { task } : {
        ...task, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { ...message, taskId: task.id } },
        artifacts: [{ artifactId: "file", parts: [{ text: "Draft" }, { data: { ignored: true } }] }],
        history: [{ ...message, parts: [{ text: "hidden" }] }],
      });
    },
  });
  for (const actor of [operator, foreman]) {
    const { taskId, contextId } = await client.call(actor, "a2a.send", send, active) as { taskId: string; contextId: string };
    expect(taskId).toBeTruthy();
    expect(taskId).not.toBe(task.id);
    expect(contextId).not.toBe(task.contextId);
    const get = { peer: peer.peer, taskId };
    const before = calls.length;
    for (const wrong of actor === operator
      ? [foreman, { ...operator, unitId: "other" }, { ...operator, attempt: 2 }, { ...operator, unitRunId: "next" }]
      : [operator, { ...foreman, sessionId: "other" }, { ...foreman, profileId: "other" }]) {
      await expect(client.call(wrong, "a2a.get", get, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
      await expect(client.call(wrong, "a2a.send", { ...send, contextId }, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
    }
    for (const invalid of [{ ...get, peer: "other" }, { ...get, taskId: task.id }, { ...get, taskId: contextId }])
      await expect(client.call(actor, "a2a.get", invalid, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
    expect(calls.length).toBe(before);
    expect(await client.call(actor, "a2a.get", get, active)).toEqual({
      peer: peer.peer, taskId, contextId, state: "TASK_STATE_INPUT_REQUIRED", text: "Hello back\nDraft",
    });
    expect(calls.at(-1)).toMatchObject({ method: "GetTask", params: { id: task.id, historyLength: 0, tenant: peer.tenant } });
    await client.call(actor, "a2a.send", { ...send, taskId, messageId: "follow-up" }, active);
    expect(calls.at(-1).params.message).toMatchObject({ taskId: task.id, contextId: task.contextId });
  }
});

test("A2A rejects unauthorized peers, extra fields and revoked claims before dispatch", async () => {
  let reads = 0, requests = 0;
  const client = createA2AClient([peer, { ...peer, peer: "inbound", endpoint: undefined, receiveSecretRef: "vault://in" },
    { ...peer, peer: "foreman", operatorIds: [] }, { ...peer, peer: "operator", foreman: false }],
  async () => { reads++; return secret(); }, {
    lookup, fetcher: async (_, init) => { requests++; return result(body(init).id, { message }); },
  });
  expect(await client.call(operator, "a2a.list", {}, active)).toEqual({
    items: [{ peer: "partner", description: "Partner" }, { peer: "operator", description: "Partner" }],
  });
  expect(await client.call(foreman, "a2a.list", {}, active)).toEqual({
    items: [{ peer: "partner", description: "Partner" }, { peer: "foreman", description: "Partner" }],
  });
  for (const name of ["inbound", "foreman", "https://example.com"])
    await expect(client.call(operator, "a2a.send", { ...send, peer: name }, active)).rejects.toThrow("A2A_PEER_DENIED");
  await expect(client.call(foreman, "a2a.send", { ...send, peer: "operator" }, active)).rejects.toThrow("A2A_PEER_DENIED");
  for (const change of [{ endpoint: "https://example.com" }, { role: "foreman" }, { headers: {} }, { messageId: "" },
    { configuration: {} }, { text: " " }, { text: "a".repeat(16385) }])
    await expect(client.call(operator, "a2a.send", { ...send, ...change }, active)).rejects.toThrow("A2A_ARGUMENTS_INVALID");
  await expect(client.call(operator, "a2a.send", send, () => false)).rejects.toThrow("A2A_INACTIVE");
  expect(reads).toBe(0);
  await expect(client.call(operator, "a2a.send", send, async () => !reads)).rejects.toThrow();
  expect(requests).toBe(0);
  await expect(client.call(operator, "a2a.send", send, () => !requests)).rejects.toThrow("A2A_INACTIVE");
  expect(requests).toBe(1);
});

test("A2A fails closed on private endpoints, redirects, unavailable credentials and malformed replies", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return Response.redirect("https://other.example.com/", 307); };
  for (const read of [async () => undefined, async () => { throw new Error("synthetic-private-token"); }]) {
    const client = createA2AClient([peer], read, { lookup, fetcher });
    await expect(client.call(foreman, "a2a.send", send, active)).rejects.toThrow("A2A_SECRET_UNAVAILABLE");
  }
  const privateClient = createA2AClient([peer], secret, { lookup: async () => [{ address: "127.0.0.1", family: 4 }], fetcher });
  await expect(privateClient.call(foreman, "a2a.send", send, active)).rejects.toThrow("A2A_REQUEST_FAILED");
  expect(calls).toBe(0);
  const redirected = createA2AClient([peer], secret, { lookup, fetcher });
  await expect(redirected.call(foreman, "a2a.send", send, active)).rejects.toThrow("A2A_REQUEST_FAILED");
  expect(calls).toBe(1);
  for (const reply of [
    () => result("wrong-id", { message }),
    (id: string) => result(id, { message, task }),
    (id: string) => result(id, { message: { ...message, role: "ROLE_USER" } }),
    (id: string) => result(id, { task: { ...task, status: { state: "synthetic-private-token" } } }),
    (id: string) => Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "synthetic-private-token" } }),
    () => new Response("a".repeat(256 * 1024 + 1)),
    () => { throw new Error("synthetic-private-token"); },
  ]) {
    const client = createA2AClient([peer], secret, { lookup, fetcher: async (_, init) => reply(body(init).id) });
    await expect(client.call(foreman, "a2a.send", send, active)).rejects.toThrow(/^A2A_(RESPONSE_INVALID|REQUEST_FAILED|REMOTE_ERROR)$/);
  }
});

test("A2A rejects mismatched task and context identifiers on both sides of the peer boundary", async () => {
  let response = task;
  let calls = 0;
  const client = createA2AClient([{ ...peer, sendSecretRef: undefined }], async () => undefined, {
    lookup, fetcher: async (_, init) => {
      calls++;
      const data = body(init);
      return result(data.id, data.method === "SendMessage" ? { task: response } : response);
    },
  });
  const { taskId } = await client.call(operator, "a2a.send", send, active) as { taskId: string };
  response = { ...task, id: "next", contextId: "another" };
  const { contextId } = await client.call(operator, "a2a.send", { ...send, messageId: "next" }, active) as { contextId: string };
  await expect(client.call(operator, "a2a.send", { ...send, taskId, contextId }, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
  expect(calls).toBe(2);
  response = { ...task, id: "different" };
  await expect(client.call(operator, "a2a.get", { peer: peer.peer, taskId }, active)).rejects.toThrow("A2A_RESPONSE_INVALID");
  response = { ...task, contextId: "different" };
  await expect(client.call(operator, "a2a.send", { ...send, taskId }, active)).rejects.toThrow("A2A_RESPONSE_INVALID");
});

test("A2A rechecks live grants, invalidates changed identities and sends the introduction only with SendMessage", async () => {
  const latestReview = { verdict: "caution" as const, reason: "Check the result" };
  const introduction = { agentCard: { name: "Local Foreman" } };
  const target = { ...peer, verificationId: "verified-1", latestReview, introduction };
  let peers = [target];
  let calls = 0;
  let revoke = false;
  const sent: ReturnType<typeof body>[] = [];
  const client = createA2AClient(async () => peers, async () => {
    if (revoke) peers = [];
    return secret();
  }, {
    lookup, fetcher: async (_, init) => {
      const data = body(init);
      sent.push(data);
      if (++calls === 3) peers = [{ ...target, operatorIds: [] }];
      return result(data.id, data.method === "SendMessage" ? { task } : task);
    },
  });
  expect(await client.call(operator, "a2a.list", {}, active)).toEqual({ items: [{ peer: peer.peer, description: peer.description, latestReview }] });
  const { taskId } = await client.call(operator, "a2a.send", send, active) as { taskId: string };
  const get = { peer: peer.peer, taskId };
  await client.call(operator, "a2a.get", get, active);
  expect(sent[0].params.metadata).toEqual(introduction);
  expect(sent[1].params.metadata).toBeUndefined();
  peers = [{ ...target, verificationId: "verified-2" }];
  await expect(client.call(operator, "a2a.get", get, active)).rejects.toThrow("A2A_REFERENCE_INVALID");
  peers = [target];
  await expect(client.call(operator, "a2a.get", get, active)).rejects.toThrow("A2A_INACTIVE");
  revoke = true;
  await expect(client.call(foreman, "a2a.send", send, active)).rejects.toThrow();
  expect(calls).toBe(3);
});
