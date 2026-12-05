export function displayChromeFrame(canvas: HTMLCanvasElement, ready: () => void, onError:(error:string)=>void) {
  const context=canvas.getContext("2d",{alpha:false})!;
  let latest: {bytes:ArrayBuffer; ack:()=>void} | undefined;
  let busy=false, closed=false;
  const paint=async () => {
    busy=true;
    try {
      while (!closed && latest) {
        const frame=latest;
        latest=undefined;
        const bitmap=await createImageBitmap(new Blob([frame.bytes],{type:"image/jpeg"}));
        try {
          if (closed) return;
          if (canvas.width !== bitmap.width) canvas.width=bitmap.width;
          if (canvas.height !== bitmap.height) canvas.height=bitmap.height;
          context.drawImage(bitmap,0,0);
          ready();
        } finally { bitmap.close(); frame.ack(); }
      }
    } finally { busy=false; }
  };
  return {
    receive(bytes:ArrayBuffer, ack:()=>void) {
      latest={bytes,ack};
      if (!busy) void paint().catch(() => { ack(); onError("画面解码失败"); });
    },
    close() { closed=true; latest=undefined; }
  };
}
