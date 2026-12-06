import type { Event } from "./models";
import type { Clock } from "./legacy/foundation";

const pageSize = 128;
const pollIntervalMs = 250;
const heartbeatIntervalSeconds = 15;

type EventStreamOptions = {
  cursor: number;
  clock: Clock;
  signal: AbortSignal;
  after: (cursor: number, limit: number) => Event[] | Promise<Event[]>;
  subscribe: (wake: () => void) => () => void;
  visible: (event: Event) => boolean | Promise<boolean>;
  project?: (data: Record<string, unknown>) => unknown | Promise<unknown>;
};

export function eventStreamResponse({ cursor, clock, signal, after, subscribe, visible, project }: EventStreamOptions): Response {
  const encoder = new TextEncoder();
  let sequence = cursor;
  let page: Event[] = [];
  let index = 0;
  let closed = false;
  let lastWrite = 0;
  let generation = 0;
  let wake: (() => void) | undefined;
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => {
        cleanup();
        controller.close();
      };
      if (signal.aborted) {
        closed = true;
        controller.close();
        return;
      }
      const unsubscribe = subscribe(() => {
        generation++;
        wake?.();
      });
      cleanup = () => {
        closed = true;
        unsubscribe();
        signal.removeEventListener("abort", abort);
        page = [];
        wake?.();
      };
      signal.addEventListener("abort", abort, { once: true });
      // Bun flushes the response headers with the first body chunk.
      controller.enqueue(encoder.encode(": connected\n\n"));
      lastWrite = clock.monotonic();
    },
    async pull(controller) {
      try {
        while (!closed) {
          if (clock.monotonic() - lastWrite >= heartbeatIntervalSeconds) {
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
            lastWrite = clock.monotonic();
            return;
          }
          if (index === page.length) {
            const observed = generation;
            const next = await after(sequence, pageSize);
            if (closed) return;
            page = next;
            index = 0;
            if (!page.length) {
              // Other processes share the log but cannot notify the local listener.
              if (generation === observed) await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, pollIntervalMs);
                wake = () => { clearTimeout(timer); resolve(); };
              });
              wake = undefined;
              continue;
            }
          }
          const event = page[index++];
          sequence = event.seq;
          const allowed = await visible(event);
          if (closed) return;
          if (!allowed) continue;
          const payload = event.data && typeof event.data === "object" ? event.data : { value: event.data };
          const data = { ...payload, type: event.type };
          const projected = project ? await project(data) : data;
          if (closed) return;
          controller.enqueue(encoder.encode(`id: ${sequence}\nevent: mao.event\ndata: ${JSON.stringify(projected)}\n\n`));
          lastWrite = clock.monotonic();
          return;
        }
      } catch (error) {
        if (closed) return;
        cleanup();
        controller.error(error);
      }
    },
    cancel() { cleanup(); },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
