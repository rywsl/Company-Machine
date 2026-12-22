import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtlServer, request, type CtlRequest } from "../src/legacy/factoryctl";
import { FactoryError } from "../src/legacy/errors";
import { digestBytes } from "../src/legacy/foundation";
import { openOperatorMailbox, platformPromptFiles, writePlatformContract } from "../src/platform-contract";
import { locales } from "../../shared/locales";

// Execute the exact portable module shipped to scripts, over a real file mailbox.
async function guest(source: string, handle: (request: CtlRequest) => unknown) {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-client-"));
  const server = new CtlServer(root, { async handle(request) {
    const result = await handle(request);
    if (result instanceof FactoryError) return { id: request.id, ok: false, result: null,
      error: { code: result.code, message: result.message, ...result.detail } };
    return { id: request.id, ok: true, result, error: null };
  } });
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    mkdirSync(join(root, "requests"));
    mkdirSync(join(root, "responses"));
    const guestRoot = writePlatformContract(join(root, "platform"), "script");
    const path = join(guestRoot, "guest.mjs");
    const input = join(root, "input.json");
    await Bun.write(path, 'import { browserPage, script } from "./machine.mjs";\n' + source);
    await Bun.write(input, JSON.stringify({ input: { amount: 1 }, checkpoint: { next: 3 } }));
    void server.start(10);
    child = Bun.spawn([process.execPath, "--no-env-file", path], {
      env: { ...process.env, MAO_OPERATOR_MAILBOX: root, MAO_OPERATOR_SCRIPT_INPUT: input },
      stdout: "pipe", stderr: "pipe",
    });
    const timer = setTimeout(() => child?.kill(), 12_000);
    try {
      const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (exit) throw Error("Script guest failed: " + stderr);
      return JSON.parse(stdout);
    } finally { clearTimeout(timer); }
  } finally {
    if (child?.exitCode === null) child.kill();
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

test("shipped script SDK checks chunk receipts and resumes through the Operator mailbox", { timeout: 15_000 }, async () => {
  const blobs = new Map<string, string>();
  const calls: string[] = [];
  const payloads: Record<string, unknown> = {};
  const output = await guest(`
    import { strict as assert } from "node:assert";
    const { input, checkpoint } = await script.readInput();
    await script.start({ versionId: "v", input, requestId: "first" });
    const bytes = Buffer.alloc(512 * 1024 + 1, 33);
    bytes[bytes.length - 1] = 13;
    await assert.rejects(script.putBlob(bytes), /512 KiB/);
    const refs = await script.writeChunks(bytes);
    await script.checkpoint({ refs, next: checkpoint.next + 1 });
    await script.progress({ done: 1 });
    await script.pause();
    await script.resume();
    const state = await script.status();
    const restored = await script.readChunks(state.checkpoint.refs);
    assert.ok(bytes.equals(restored));
    await assert.rejects(script.getBlob(refs[0].digest), /digest mismatch/);
    await assert.rejects(script.putBlob(new Uint8Array(3)), /receipt mismatch/);
    await script.logs();
    await script.result();
    await script.stop();
    script.finish({ status: "waiting", reason: "temporary_unavailable", checkpoint: { next: state.checkpoint.next } });
  `, ({ op, args }) => {
    calls.push(op);
    payloads[op] = args;
    if (op === "operator.script.put") {
      const bytes = Buffer.from(args.data as string, "base64");
      if (bytes.length === 3) return { digest: "wrong", size: 3 };
      const digest = digestBytes(bytes);
      blobs.set(digest, args.data as string);
      return { digest, size: bytes.length };
    }
    if (op === "operator.script.get") {
      const data = blobs.get(args.digest as string);
      blobs.delete(args.digest as string);
      return { data: data ?? "d3Jvbmc=" };
    }
    if (op === "operator.script.status") return { checkpoint: (payloads["operator.script.checkpoint"] as { state: unknown }).state };
    return { accepted: true };
  });
  expect(payloads["operator.script.start"]).toEqual({ versionId: "v", input: { amount: 1 }, requestId: "first" });
  expect(payloads["operator.script.progress"]).toEqual({ progress: { done: 1 } });
  expect(calls).toEqual(["start", "put", "put", "checkpoint", "progress", "pause", "resume", "status", "get", "get", "get", "put",
    "logs", "result", "stop"].map(op => "operator.script." + op));
  expect(output).toEqual({ status: "waiting", reason: "temporary_unavailable", checkpoint: { next: 4 } });
});

test("single delivery checks receipts before and after calling the primary Machine and respects retry hints", { timeout: 15_000 }, async () => {
  const calls: string[] = [];
  let accepted = false;
  const resumeAt = "2030-03-01T12:00:00.000Z";
  const output = await guest(`
    import { strict as assert } from "node:assert";
    await assert.rejects(script.deliver({ input: 1 }), /requestId/);
    const results = [];
    for (const requestId of ["limit","timeout","denied","missing","valid","already"]) {
      results.push(await script.deliver({ requestId, input: { n: 1 }, tool: "build", programFiles: [{ digest: "test", size: 1 }] }));
    }
    script.finish({ status: "completed", result: results });
  `, ({ op, args }) => {
    if (op === "operator.task.get") return { primaryMachineId: "primary", receipts: accepted ? [{ portId: "out" }] : [],
      outstanding: accepted ? undefined : "missing" };
    expect(op).toBe("machine.call");
    expect(args).toMatchObject({ machineId: "primary", tool: "build", input: { n: 1 }, programFiles: [{ digest: "test", size: 1 }] });
    calls.push(String(args.requestId));
    if (args.requestId === "limit") return new FactoryError("RATE_LIMIT", "busy", { resumeAt });
    if (args.requestId === "timeout") return new FactoryError("AUTHORED_MACHINE_TIMEOUT", "timeout");
    if (args.requestId === "denied") return new FactoryError("FORBIDDEN", "429 is not a typed error here");
    accepted = args.requestId === "valid";
    return { callId: "receipt" };
  });
  expect(calls).toEqual(["limit","timeout","denied","missing","valid"]);
  expect(output.result).toEqual([
    { status: "waiting", reason: "rate_limit", resumeAt }, { status: "waiting", reason: "timeout" },
    { status: "needs_agent", reason: "machine_call_failed", diagnostics: { code: "FORBIDDEN" } },
    { status: "needs_agent", reason: "delivery_incomplete", diagnostics: { outstanding: "missing" } },
    { status: "completed", result: { count: 1 } }, { status: "completed", result: { count: 1 } },
  ]);
});

test("interactive browse review chooses one visible candidate and restores scoped deduplication without network access", { timeout: 15_000 }, async () => {
  const calls: string[] = [];
  const result = await guest(`
    import { strict as assert } from "node:assert";
    import { createBrowseReview } from "./machine.mjs";
    const scope = "project/site/topic/private focus";
    const review = createBrowseReview({ scope, limit: 2 });
    const one = { id: "one", url: "https://public.example/item?utm_source=home&id=1", key: "New Release", title: "original" };
    const two = { id: "two", url: "https://public.example/item?id=2", key: "independent test" };
    const copy = { id: "copy", url: "https://public.example/item?id=1" };
    const sameClaim = { id: "other", key: " new   RELEASE " };
    const fresh = { id: "fresh", url: "https://public.example/#/item/3" };
    const list = review.offer([one, copy, sameClaim, two, {id:"two"}]);
    assert.deepEqual(list, [one, two]);
    list[0].title = "tampered";
    assert.throws(() => review.choose("copy", "duplicate"));
    assert.throws(() => review.choose("one", "   "));
    assert.deepEqual(review.choose("one", "verify API version"), {item:one,reason:"verify API version",remaining:1});
    assert.throws(() => review.choose("one", "already selected"));
    review.offer([fresh]);
    assert.throws(() => review.choose("two", "stale"));
    const checkpoint = JSON.parse(JSON.stringify(review.checkpoint()));
    assert.doesNotMatch(JSON.stringify(checkpoint), /private focus|original|public.example|API version/);
    assert.throws(() => createBrowseReview({scope:"another",limit:2,checkpoint}));
    assert.throws(() => createBrowseReview({scope,limit:2,checkpoint:{...checkpoint,selections:[["bad"]]}}));
    assert.throws(() => createBrowseReview({scope,limit:-1}));
    const resumed = createBrowseReview({scope,limit:10,checkpoint});
    checkpoint.selections.length = 0;
    assert.deepEqual(resumed.offer([one, copy, sameClaim, two, fresh]), [two, fresh]);
    assert.deepEqual(resumed.offer([two]), [two]);
    assert.throws(() => resumed.choose("fresh", "no longer visible"));
    assert.throws(() => resumed.offer([fresh,{ id:"bad",url:"javascript:void(0)" }]));
    assert.throws(() => resumed.choose("fresh", "no partial offer"));
    resumed.offer([two]);
    const last = resumed.choose("two", "look for counterexamples");
    assert.equal(last.remaining,0);
    assert.equal(resumed.remaining,0);
    assert.deepEqual(resumed.offer([fresh]), []);
    assert.throws(() => resumed.choose("fresh", "over budget"));
    const exhausted = JSON.parse(JSON.stringify(resumed.checkpoint()));
    const unchanged = createBrowseReview({scope, checkpoint:exhausted});
    assert.equal(unchanged.remaining,0);
    assert.deepEqual(unchanged.offer([fresh]), []);
    assert.throws(() => createBrowseReview({scope:"another", checkpoint:exhausted, limit:null}));
    assert.throws(() => createBrowseReview({scope, checkpoint:{...exhausted, limit:1}, limit:null}));
    const revised = createBrowseReview({scope, checkpoint:exhausted, limit:null});
    assert.equal(revised.remaining,undefined);
    assert.deepEqual(revised.offer([one,two,fresh]),[fresh]);
    assert.deepEqual(revised.duplicates(),[one,two]);
    assert.equal(revised.choose("fresh","new instruction allows following this lead").item.id,"fresh");
    assert.equal("limit" in revised.checkpoint(),false);
    assert.equal(exhausted.limit,2);
    script.finish({status:"completed",result:{count:resumed.checkpoint().selections.length}});
  `, ({op}) => { calls.push(op); throw Error("Unexpected request"); });
  expect(calls).toEqual([]);
  expect(result.result.count).toBe(2);
});

test("the Operator can follow several leads, comments and counterexamples without a default reading cap", async () => {
  const result = await guest(`
    import { strict as assert } from "node:assert";
    import { createBrowseReview } from "./machine.mjs";
    const scope = "project/site/topic";
    const review = createBrowseReview({ scope });
    const leads = ["a","b","c","d"].map(id => ({id, url:"https://public.example/" + id, key:"topic "+id}));
    const similar = { id:"source-2", key:"topic a", title:"A conflicting account" };
    assert.deepEqual(review.offer([...leads, similar]), leads);
    for (const lead of leads) {
      const picked = review.choose(lead.id, "compare independent sources");
      assert.equal(picked.remaining, undefined);
      assert.equal(picked.item.id, lead.id);
    }
    assert.deepEqual(review.duplicates(), [similar]);
    assert.throws(() => review.revisit({id:"unoffered"},"unverified"));
    assert.deepEqual(review.revisit({...similar,title:"altered"},"check conflicting date").item, similar);
    assert.throws(() => review.revisit(similar,"repeat"));
    const checkpoint = JSON.parse(JSON.stringify(review.checkpoint()));
    assert.equal("limit" in checkpoint, false);
    const resumed = createBrowseReview({ scope, checkpoint });
    const comments = [
      { id:"c1", parentId:"a", url:leads[0].url },
      { id:"c2", parentId:"a", url:leads[0].url },
      { id:"reply", parentId:"c1", url:leads[0].url },
      { id:"c1", parentId:"b", url:leads[1].url },
    ];
    assert.deepEqual(resumed.offer([...leads, ...comments]), comments);
    assert.throws(() => resumed.choose("c1","ambiguous"));
    for (const item of comments) {
      assert.deepEqual(resumed.choose(item.id,"compare feedback",item.parentId).item,item);
    }
    assert.deepEqual(resumed.offer(comments), []);
    assert.deepEqual(resumed.duplicates(), comments);
    script.finish({status:"completed",result:{read:resumed.checkpoint().selections.length}});
  `, () => { throw Error("Selection must not access the network"); });
  expect(result.result.read).toBe(9);
});

test("browser SDK keeps the session or paused call fixed across compact operations", { timeout: 15_000 }, async () => {
  const seen: CtlRequest[] = [];
  const output = await guest(`
    import { strict as assert } from "node:assert";
    assert.throws(() => browserPage({ sessionId: "a", machineId: "b" }));
    assert.throws(() => browserPage({ machineId: "b" }));
    const tab = browserPage({ sessionId: "authorized" });
    const snapshot = await tab.snapshot();
    await tab.waitFor(snapshot.elements[0].selector, { timeoutMs: 500 });
    const a = await tab.evaluate("document.title", { sessionId: "other" });
    const batch = await tab.batch([{ type: "snapshot" }, { type: "read", selector: "#label" }]);
    const target = { machineId: "m", requestId: "r", input: { original: true } };
    const machine = browserPage(target);
    target.input.original = false;
    await machine.step({ type: "click", selector: "#ok" });
    const b = await machine.evaluate("document.title");
    await assert.rejects(machine.snapshot(), /no longer paused/);
    script.finish({ status: "completed", result: { a, b, batch } });
  `, request => {
    seen.push(request);
    if (request.op === "browser.session.observe") return { page: { elements: [{ selector: "#ok" }] } };
    if (request.op === "browser.session.script.evaluate") return { value: "one" };
    if (request.op === "browser.session.batch") return { batch: { results: [{}, { text: "label" }], durationsMs: [1, 2] } };
    if (request.op === "machine.browser.script.evaluate") return { result: { value: "two" } };
    if (request.op === "machine.browser.observe") return { status: "completed" };
    return { page: {} };
  });
  expect(seen).toHaveLength(7);
  for (const call of seen.slice(0, 4)) expect(call.args.sessionId).toBe("authorized");
  for (const call of seen.slice(4)) expect(call.args).toMatchObject({ machineId: "m", requestId: "r", input: { original: true } });
  expect(seen[1].args.action).toEqual({ type: "waitFor", selector: "#ok", timeoutMs: 500 });
  expect(seen[3].args.actions).toHaveLength(2);
  expect(seen[4].args.step).toEqual({ type: "click", selector: "#ok" });
  expect(output.result).toMatchObject({ a: "one", b: "two", batch: { durationsMs: [1, 2] } });
});

test("browser SDK binds annotation versions to the authorized session and original Machine request", { timeout: 15_000 }, async () => {
  const seen: CtlRequest[] = [];
  const output = await guest(`
    const tab = browserPage({ sessionId: "authorized" });
    const basis = await tab.annotationBasis();
    const result = await tab.annotate({ id: "properties", revision: 0 }, {
      annotationVersion: basis.annotationVersion, index: 2, sessionId: "unrelated"
    });
    const machine = browserPage({machineId:"machine",requestId:"r",input:{original:true}});
    await machine.annotate({ id: "properties", revision: 1, revoke:true });
    script.finish({status:"completed",result});
  `, request => {
    seen.push(request);
    if(request.op==="browser.session.observe")return {page:{},annotationVersion:"v1"};
    return {annotation:{id:"properties",revision:1,status:"candidate"}};
  });
  expect(seen.map(r=>r.op)).toEqual(["browser.session.observe","browser.session.annotate","machine.browser.annotate"]);
  expect(seen[0].args).toEqual({sessionId:"authorized",forAnnotation:true});
  expect(seen[1].args).toMatchObject({sessionId:"authorized",annotationVersion:"v1",index:2});
  expect(seen[2].args).toMatchObject({machineId:"machine",requestId:"r",input:{original:true},annotation:{revoke:true}});
  expect(output.result).toMatchObject({status:"candidate"});
});

test("browser SDK preserves page snapshots and rereads perception within the original session or paused Machine call", { timeout: 15_000 }, async () => {
  const seen: CtlRequest[] = [];
  const output = await guest(`
    import { strict as assert } from "node:assert";
    const target = { machineId: "draft", requestId: "original", input: { part: 7 } };
    const machine = browserPage(target);
    target.input.part = 8;
    for (const client of [browserPage({ sessionId: "approved" }), machine]) {
      const observation = await client.observe();
      const { frame, viewId, source } = observation.perception;
      assert.equal(source, "fused");
      assert.equal(observation.page.title, "Draft");
      if (client === machine) assert.equal(observation.status, "needs_agent");
      const replay = await client.observe({ source: "vision", frame, viewId, details: true });
      assert.deepEqual(replay.perception, { source: "vision", frame, viewId, details: [{ ref: "g1_1" }] });
      assert.deepEqual(await client.snapshot(), observation.page);
    }
    await assert.rejects(machine.observe(), /no longer paused/);
    script.finish({ status: "completed", result: { checked: true } });
  `, request => {
    seen.push(request);
    const machine = request.op === "machine.browser.observe";
    const viewId = machine ? "22222222-2222-4222-8222-222222222222" : "11111111-1111-4111-8111-111111111111";
    return {
      ...(machine && { status: seen.length === 7 ? "completed" : "needs_agent" }),
      page: { title: "Draft" },
      perception: { frame: 17, viewId, ...(request.args.perception
        ? { source: "vision", details: [{ ref: "g1_1" }] } : { source: "fused" }) },
    };
  });
  const session = { sessionId: "approved" };
  const machine = { machineId: "draft", requestId: "original", input: { part: 7 } };
  const read = (viewId: string) => ({ source: "vision", frame: 17, viewId, details: true });
  expect(seen.map(({ op, args }) => ({ op, args }))).toEqual([
    { op: "browser.session.observe", args: session },
    { op: "browser.session.observe", args: { ...session, perception: read("11111111-1111-4111-8111-111111111111") } },
    { op: "browser.session.observe", args: session },
    { op: "machine.browser.observe", args: machine },
    { op: "machine.browser.observe", args: { ...machine, perception: read("22222222-2222-4222-8222-222222222222") } },
    { op: "machine.browser.observe", args: machine },
    { op: "machine.browser.observe", args: machine },
  ]);
  expect(output.result).toEqual({ checked: true });
});

test("desktop SDK binds read-only observations and retained crops to one host surface", { timeout: 15_000 }, async () => {
  const seen: CtlRequest[] = [];
  const viewId = "11111111-1111-4111-8111-111111111111";
  const output = await guest(`
    import { strict as assert } from "node:assert";
    import { desktopSurface } from "./machine.mjs";
    const invalid = { code: "DESKTOP_PERCEPTION_INVALID" };
    for (const id of [null, 7, {}, "", ".hidden", "-test", "a/b", "vnc://example.org", "host:5900", "x".repeat(97)]) {
      assert.throws(() => desktopSurface(id), invalid);
    }
    assert.doesNotThrow(() => desktopSurface("1" + "x".repeat(95)));
    const surface = desktopSurface("Desk_1.lab-A");
    assert.deepEqual(Object.keys(surface), ["observe", "annotate"]);
    assert.ok(Object.isFrozen(surface));
    for (const query of [null, [], { surfaceId: "other" }, { address: "localhost" },
      { action: { type: "click" } }, { source: "browser" }, { source: "fused" }]) {
      await assert.rejects(surface.observe(query), invalid);
    }
    const first = await surface.observe();
    assert.equal(first.perception.source, "vision");
    assert.equal(first.page, undefined);
    const { frame, viewId } = first.perception;
    const { perception } = await surface.observe({ source: "vision", frame, viewId, details: true });
    assert.deepEqual(perception.details, [{ ref: "g1_1", can_act: false }]);
    const crop = { frame, viewId, region: [4, 8, 20, 24] };
    assert.equal((await surface.observe(crop)).perception.attachment.path, "responses/visual/piece.png");
    await assert.rejects(surface.observe(crop), { code: "DESKTOP_PERCEPTION_DENIED" });
    await assert.rejects(surface.observe({ frame, viewId }), { code: "DESKTOP_PERCEPTION_EXPIRED" });
    script.finish({ status: "completed", result: { frame } });
  `, request => {
    seen.push(request);
    const perception = { frame: 17, viewId, source: "vision", retained: seen.length > 1 };
    if (seen.length === 1) return { perception };
    if (seen.length === 2) return { perception: { ...perception, details: [{ ref: "g1_1", can_act: false }] } };
    if (seen.length === 3) return { perception: { ...perception, attachment: { path: "responses/visual/piece.png" } } };
    return new FactoryError(seen.length === 4 ? "DESKTOP_PERCEPTION_DENIED" : "DESKTOP_PERCEPTION_EXPIRED", "Unavailable");
  });
  const surfaceId = "Desk_1.lab-A";
  const previous = { frame: 17, viewId };
  const crop = { ...previous, region: [4, 8, 20, 24] };
  expect(seen.map(({ op }) => op)).toEqual(Array(5).fill("desktop.observe"));
  expect(seen.map(({ args }) => args)).toEqual([
    { surfaceId },
    { surfaceId, perception: { ...previous, source: "vision", details: true } },
    { surfaceId, perception: crop },
    { surfaceId, perception: crop },
    { surfaceId, perception: previous },
  ]);
  expect(output.result).toEqual({ frame: 17 });
});

test("desktop SDK forwards the previous published cursor without switching surfaces", { timeout: 15_000 }, async () => {
  const since = { frame: 17, viewId: "11111111-1111-4111-8111-111111111111" };
  const output = await guest(`
    import { desktopSurface } from "./machine.mjs";
    const {perception} = await desktopSurface("cad").observe({since: ${JSON.stringify(since)}});
    script.finish({ status: "completed", result: { previous: perception.delta.previous } });
  `, request => {
    expect(request.op).toBe("desktop.observe");
    expect(request.args).toEqual({surfaceId:"cad",perception:{since}});
    return {perception:{delta:{previous:17}}};
  });
  expect(output.result).toEqual({previous:17});
});

test("desktop SDK binds annotation edits to displayed references and revokes by revision", { timeout: 15_000 }, async () => {
  const seen: CtlRequest[] = [];
  const surfaceId = "cad";
  const frame = 12, viewId = "11111111-1111-4111-8111-111111111111";
  const note = { id: "properties", revision: 0, kind: "tool", semanticKey: "panel.properties",
    label: "Properties", context: "Toolbar", meaning: "Show properties", verify: "Check panel title" };
  const output = await guest(`
    import { strict as assert } from "node:assert";
    import { desktopSurface } from "./machine.mjs";
    const desk = desktopSurface("cad");
    const note = ${JSON.stringify(note)};
    const { perception } = await desk.observe({ details: true });
    const { viewId, frame, objects, details } = perception;
    assert.deepEqual(objects[0].annotations, [{ ...note, revision: 1, status: "verified" }]);
    const basis = { viewId, frame, target: objects[0].ref };
    const invalid = { code: "DESKTOP_PERCEPTION_INVALID" };
    for (const bad of [null, undefined, [], {}, { ...basis, target: "" }, { ...basis, target: [1,2,3,4] },
      { ...basis, frame: 0 }, { ...basis, viewId: null }, { ...basis, surfaceId: "other" },
      { ...basis, address: "localhost" }, { ...basis, action: "click" }, { ...basis, experience: "write" }]) {
      await assert.rejects(desk.annotate(note, bad), invalid);
    }
    const receipt = await desk.annotate({ ...note, revision: objects[0].annotations[0].revision }, basis);
    assert.deepEqual(receipt, { id: note.id, revision: 2, status: "verified" });
    const detail = { ...basis, target: details[0].ref };
    assert.deepEqual(await desk.annotate({ ...note, id: "detail" }, detail),
      { id: "detail", revision: 1, status: "candidate" });
    await assert.rejects(desk.annotate(note, basis), { code: "DESKTOP_PERCEPTION_EXPIRED" });
    const revoke = { id: receipt.id, revision: receipt.revision, revoke: true };
    await assert.rejects(desk.annotate(revoke, basis), invalid);
    await assert.rejects(desk.annotate({ ...revoke, target: "r5" }), invalid);
    await assert.rejects(desk.annotate(revoke), { code: "DESKTOP_PERCEPTION_DENIED" });
    script.finish({ status: "completed", result: await desk.annotate(revoke) });
  `, request => {
    seen.push(request);
    if (seen.length === 1) return { perception: { viewId, frame, quality: "exact",
      objects: [{ ref: "r5", annotations: [{ ...note, revision: 1, status: "verified" }] }], details: [{ ref: "g12_1" }] } };
    if (seen.length === 2) return { id: note.id, revision: 2, status: "verified" };
    if (seen.length === 3) return { id: "detail", revision: 1, status: "candidate" };
    if (seen.length === 4) return new FactoryError("DESKTOP_PERCEPTION_EXPIRED", "Expired");
    if (seen.length === 5) return new FactoryError("DESKTOP_PERCEPTION_DENIED", "Denied");
    return { id: note.id, revision: 3, status: "revoked" };
  });
  const revoke = { surfaceId, annotation: { id: note.id, revision: 2, revoke: true } };
  expect(seen.map(({ op }) => op)).toEqual(["desktop.observe", ...Array(5).fill("desktop.annotate")]);
  expect(seen.map(({ args }) => args)).toEqual([
    { surfaceId, perception: { details: true } },
    { surfaceId, viewId, frame, target: "r5", annotation: { ...note, revision: 1 } },
    { surfaceId, viewId, frame, target: "g12_1", annotation: { ...note, id: "detail" } },
    { surfaceId, viewId, frame, target: "r5", annotation: note },
    revoke, revoke,
  ]);
  expect(output.result).toEqual({ id: note.id, revision: 3, status: "revoked" });
});

test("desktop contracts describe separate experience grants for Operators and scripts in every locale", () => {
  for (const role of ["operator", "script"] as const) {
    for (const locale of locales) {
      const text = platformPromptFiles(role, locale)["contract/machines.md"];
      for (const token of ["desktop.observe", "desktop.annotate", "experience=read", "experience=write",
          "annotate(annotation,{viewId,frame,target})", "revoke:true", "hallucination", "suppressed_count"]) expect(text).toContain(token);
    }
  }
});

test("desktop mailbox routes annotation checks through each attempt without enabling input", async () => {
  const attempts: unknown[] = [];
  const args = { surfaceId: "studio", annotation: { id: "panel", revision: 2, revoke: true } };
  const mailbox = openOperatorMailbox(undefined, async (op, params, _id, vision) => {
    expect(op).toBe("desktop.annotate");
    expect(params).toEqual(args);
    expect(vision).toBeDefined();
    attempts.push(vision);
    throw new FactoryError("DESKTOP_PERCEPTION_DENIED", "Read access only");
  });
  try {
    const verify = async (ctl: string) => {
      expect(await request("desktop.annotate", args, { ctl })).toMatchObject({
        ok: false, error: { code: "DESKTOP_PERCEPTION_DENIED" },
      });
      expect(await request("desktop.click", { surfaceId: "studio" }, { ctl })).toMatchObject({
        ok: false, error: { code: "OPERATOR_MAILBOX_INVALID" },
      });
    };
    await verify(mailbox.root);
    await verify(await mailbox.handoff());
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).not.toBe(attempts[1]);
  } finally {
    await mailbox.stop();
    mailbox.remove();
  }
});
