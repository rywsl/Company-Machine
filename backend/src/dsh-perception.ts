import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessContextTail, type HarnessPerceptionStep } from "./harness";
import { randomUuid } from "./legacy/foundation";

// A private, disposable dsh profile overlay. This hook is passive: it can only
// append to an already-admitted next step. It never queues messages or turns.
const plugin = String.raw`
import { randomUUID } from "node:crypto";
export const name = "mao-perception";
export function apply(ctx, { endpoint, token }) {
  const send = async (payload, signal) => {
    const response = await fetch(endpoint, { method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(payload) });
    if (response.ok) return response.json();
  };
  ctx.on("agent/pre-step", async ({ agent, turn, step, signal, modelSelection }, next) => {
    const admitted = await next();
    if (admitted.kind !== "enter" || step <= 1 || signal.aborted) return admitted;
    const key = { sessionId: agent.session.id, turn, step };
    try {
      const store = ctx.get("attachments");
      const data = await send({ ...key, images: !!store, model: modelSelection.model }, signal);
      if (!data?.text || signal.aborted) return admitted;
      const content = [{ type: "text", text: data.text }];
      if (data.images?.length) {
        const attachments = await store.saveImages(data.images.map(image => ({
          data: Buffer.from(image.data, "base64"), mediaType: image.mimeType,
        })));
        if (attachments.length !== data.images.length) return admitted;
        for (const attachment of attachments) content.push({ type: "image", attachment });
      }
      if (signal.aborted) return admitted;
      const message = { id: randomUUID(), role: "user", source: { kind: "mao-perception" }, content };
      if (data.receipt) {
        const off = ctx.on("session/event", (session, event) => {
          if (session !== agent.session) return;
          if (event.type === "turn/end") return off();
          if (event.type !== "user/message" || event.data?.id !== message.id) return;
          off();
          void send({ ...key, receipt: data.receipt }, signal).catch(() => {});
        });
      }
      return { ...admitted, messages: [...admitted.messages, message] };
    } catch {
      // Host teardown, expired evidence and failed image admission cannot
      // manufacture another step or turn a partial pair into an edit receipt.
      return admitted;
    }
  });
}
`;

/** The installed dsh reads this patch only for this local ACP child. The
 * loopback channel accepts no tool arguments, paths, pixels or model prompts. */
export function openDshPerception(step: HarnessPerceptionStep, model: string, officialRoute = true) {
  const directory = mkdtempSync(join(tmpdir(), "mao-dsh-perception-"));
  const patch = join(directory, "perception.yml");
  const token = randomUuid();
  let active = true, session = "", images = false, lastTurn = 0, lastStep = 0, busy = false;
  let pending: { receipt: string; confirm: () => void } | undefined;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const empty = () => Response.json({});
    if (!active || !session || request.method !== "POST" || request.headers.get("authorization") !== "Bearer " + token ||
        Number(request.headers.get("content-length") ?? Infinity) > 2048) return new Response(null, { status: 403 });
    const body = await request.json().catch(() => undefined) as Record<string, unknown> | undefined;
    if (!body || body.sessionId !== session || busy || !active) return empty();
    const turn = Number(body.turn), index = Number(body.step);
    if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(index) || turn < 1 || index <= 1) return empty();
    if (body.receipt) {
      if (turn === lastTurn && index === lastStep && pending?.receipt === body.receipt) {
        const current = pending;
        pending = undefined;
        current.confirm();
      }
      return empty();
    }
    if (turn < lastTurn || turn === lastTurn && index <= lastStep) return empty();
    lastTurn = turn;
    lastStep = index;
    pending = undefined;
    busy = true;
    try {
      const context = await step();
      if (!active || !context?.contextTail || request.signal.aborted) return empty();
      const attachments = images && body.images === true && body.model === model ? await context.contextImages?.() : undefined;
      if (!active || request.signal.aborted || context.contextCurrent && !await context.contextCurrent()) return empty();
      if (context.confirmDelivery) pending = { receipt: randomUuid(), confirm: context.confirmDelivery };
      return Response.json({ text: harnessContextTail(context.contextTail), images: attachments, receipt: pending?.receipt });
    } catch { return empty(); }
    finally { busy = false; }
  } });
  const close = () => {
    if (!active) return;
    active = false;
    pending = undefined;
    void server.stop(true);
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    writeFileSync(join(directory, "perception.mjs"), plugin, { encoding: "utf8", mode: 0o600 });
    writeFileSync(patch, JSON.stringify([
      // dsh negotiates image input at initialize, before ACP model selection.
      ...(officialRoute && (model === "deepseek-flash" || model === "deepseek-pro")
        ? [{ id: "acp", config: { provider: "deepseek-official", model } }] : []),
      { insert: [{ id: "mao-perception", name: "./perception.mjs",
        config: { endpoint: server.url.href, token } }] },
    ]), { encoding: "utf8", mode: 0o600 });
    return { patch, bind(id: string, canSendImages: boolean) { session = id; images = canSendImages; }, close };
  } catch (error) { close(); throw error; }
}
