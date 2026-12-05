import { authHeaders } from "../api";

// HTTP can split the four-byte length or the image at any byte, or combine several images in one read.
async function readFrames(body: ReadableStream<Uint8Array>, receive: (image: Uint8Array<ArrayBuffer>) => void) {
  const reader = body.getReader();
  const header = new Uint8Array(4);
  let packet: Uint8Array<ArrayBuffer> = header;
  let filled = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return;
      let offset = 0;
      while (offset < value.length) {
        const count = Math.min(packet.length - filled, value.length - offset);
        packet.set(value.subarray(offset, offset + count), filled);
        offset += count;
        filled += count;
        if (filled !== packet.length) continue;
        filled = 0;
        if (packet === header) {
          const size = new DataView(header.buffer).getUint32(0);
          if (!size || size > 64 * 1024 * 1024) throw Error("页面投影数据无效");
          packet = new Uint8Array(size);
        } else {
          receive(packet);
          packet = header;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function drawChromeStream(url: string, canvas: HTMLCanvasElement, signal: AbortSignal, ready: () => void) {
  const response = await fetch(url, {headers: authHeaders(), signal});
  if (!response.ok || !response.body) throw Error("页面投影暂不可用");
  const context = canvas.getContext("2d", {alpha:false})!;
  let latest: Uint8Array<ArrayBuffer> | undefined;
  let painting = false, ended = false, first = true;
  const paint = async () => {
    painting = true;
    try {
      while (latest && !ended && !signal.aborted) {
        const image = new Blob([latest], {type:"image/jpeg"});
        latest = undefined;
        const bitmap = await createImageBitmap(image);
        try {
          if (signal.aborted || ended) return;
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
          context.drawImage(bitmap, 0, 0);
          if (first) { first = false; ready(); }
        } finally { bitmap.close(); }
      }
    } finally { painting = false; }
  };
  let failDecode!: (error: unknown) => void;
  const decodeFailure = new Promise<never>((_, reject) => { failDecode = reject; });
  try {
    await Promise.race([decodeFailure, readFrames(response.body, image => {
      latest = image;
      if (!painting) void paint().catch(failDecode);
    })]);
  } finally { ended = true; }
}
