import type { Clock } from "./legacy/foundation";

export type Viewport = {width:number; height:number; scale:number};
type Source = (signal:AbortSignal, quality:number) => Promise<ReadableStream<Uint8Array>>;
export type FrameConsumer = {frame(image:Uint8Array):void; ended():void; detail?:boolean};

// One compositor stream per tab. A slow viewer owns only its latest image.
export class SharedProjection {
  private source?: AbortController;
  private readonly consumers = new Map<FrameConsumer,boolean>();
  private latest?: Uint8Array;
  private lastCompositorFrame?: Uint8Array;
  private stillTimer?: ReturnType<typeof setTimeout>;
  private revision=0;
  private quality=74;
  private adjustedAt=-Infinity;
  constructor(private open:Source, private still:()=>Promise<Uint8Array>, private empty:()=>void, private clock:Clock) {}

  subscribe(consumer:FrameConsumer) {
    this.consumers.set(consumer,false);
    if (this.latest) consumer.frame(this.latest);
    if (!this.source) this.start();
    return {
      pressure:(slow:boolean) => {
        if (!this.consumers.has(consumer)) return;
        this.consumers.set(consumer,slow);
        const visible=[...this.consumers].filter(([item])=>item.detail);
        const quality=visible.length && visible.every(([,backedUp])=>backedUp) ? 48 : 74;
        const now=this.clock.monotonic();
        if (quality !== this.quality && now-this.adjustedAt>2) {
          this.quality=quality; this.adjustedAt=now; this.start();
        }
      },
      stop:() => { this.consumers.delete(consumer); if (!this.consumers.size) this.close(); }
    };
  }
  private start() {
    this.source?.abort();
    const controller=this.source=new AbortController();
    void this.pump(controller).catch(()=>{ if (!controller.signal.aborted) this.close(); });
  }
  private async pump(controller:AbortController) {
    const reader=(await this.open(controller.signal,this.quality)).getReader();
    try {
      while (!controller.signal.aborted) {
        const {value,done}=await reader.read();
        if (controller.signal.aborted) return;
        if (done) { this.close(); return; }
        const image=value.subarray(4);
        if (this.lastCompositorFrame && image.byteLength === this.lastCompositorFrame.byteLength &&
            Buffer.from(image.buffer,image.byteOffset,image.byteLength).equals(this.lastCompositorFrame)) continue;
        this.lastCompositorFrame=image;
        const revision=++this.revision;
        this.latest=image;
        for (const consumer of this.consumers.keys()) consumer.frame(this.latest);
        clearTimeout(this.stillTimer);
        if ([...this.consumers.keys()].some(item=>item.detail)) this.stillTimer=setTimeout(async()=>{
          if (controller.signal.aborted || revision!==this.revision || ![...this.consumers.keys()].some(item=>item.detail)) return;
          const image=await this.still().catch(()=>undefined);
          if (image && !controller.signal.aborted && revision===this.revision) {
            this.latest=image;
            for (const consumer of this.consumers.keys()) if (consumer.detail) consumer.frame(image);
          }
        },450);
      }
    } finally { await reader.cancel().catch(()=>undefined); }
  }
  close() {
    this.source?.abort(); clearTimeout(this.stillTimer); this.latest=undefined;
    const consumers=[...this.consumers.keys()];
    this.consumers.clear(); this.empty();
    for (const consumer of consumers) consumer.ended();
  }
}
