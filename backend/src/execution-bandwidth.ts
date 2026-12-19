import { SystemClock, type Clock } from "./legacy/foundation";
import { requireExecution } from "./execution-model";

type Alarm=(seconds:number,wake:()=>void)=>()=>void;
const alarm:Alarm=(seconds,wake)=>{
  const timer=setTimeout(wake,Math.ceil(seconds*1000));
  return ()=>clearTimeout(timer);
};
type Ticket={size:number;complete:()=>void};

/** One FIFO shared by both directions and every allocation, including retries.
 * A stalled event loop or an idle connection can bank at most one small slice. */
export class TransferBudget {
  private available=0;
  private updated:number;
  private readonly waiting=new Set<Ticket>();
  private cancelTimer?:()=>void;
  readonly slice:number;

  constructor(private readonly bytesPerSecond:number,private readonly clock:Pick<Clock,"monotonic">=new SystemClock(),
    private readonly schedule:Alarm=alarm) {
    requireExecution(Number.isSafeInteger(bytesPerSecond)&&bytesPerSecond>=1048576,
      "NODE_TRANSFER_INVALID","MAO_NODE_TRANSFER_MIB_PER_SECOND 需要正整数");
    this.slice=Math.min(256*1024,Math.floor(bytesPerSecond/16));
    this.updated=clock.monotonic();
  }
  static configured(value:string|undefined) {
    if(value===undefined)return;
    requireExecution(/^[1-9]\d*$/.test(value),"NODE_TRANSFER_INVALID","MAO_NODE_TRANSFER_MIB_PER_SECOND 需要正整数");
    return new TransferBudget(Number(value)*1048576);
  }
  private pump() {
    if(this.cancelTimer)return;
    const now=this.clock.monotonic();
    this.available=Math.min(this.slice,this.available+(now-this.updated)*this.bytesPerSecond);
    this.updated=now;
    for(const ticket of this.waiting) {
      if(this.available<ticket.size) {
        this.cancelTimer=this.schedule((ticket.size-this.available)/this.bytesPerSecond,()=>{
          this.cancelTimer=undefined;
          this.pump();
        });
        return;
      }
      this.available-=ticket.size;
      this.waiting.delete(ticket);
      ticket.complete();
    }
  }
  async take(size:number,signal?:AbortSignal) {
    signal?.throwIfAborted();
    requireExecution(Number.isSafeInteger(size)&&size>0&&size<=this.slice);
    await new Promise<void>((resolve,reject)=>{
      const ticket={size,complete:()=>{signal?.removeEventListener("abort",cancel);resolve();}};
      const cancel=()=>{
        const head=this.waiting.values().next().value===ticket;
        this.waiting.delete(ticket);
        reject(signal?.reason);
        if(head) {
          this.cancelTimer?.();
          this.cancelTimer=undefined;
          this.pump();
        }
      };
      this.waiting.add(ticket);
      signal?.addEventListener("abort",cancel,{once:true});
      this.pump();
    });
    signal?.throwIfAborted();
  }

  body(bytes:Uint8Array,signal:AbortSignal) {
    let at=0;
    const abort=new AbortController();
    const stop=AbortSignal.any([signal,abort.signal]);
    return new ReadableStream<Uint8Array>({
      pull:async controller=>{
        if(at<bytes.byteLength) {
          const next=Math.min(at+this.slice,bytes.byteLength);
          await this.take(next-at,stop);
          controller.enqueue(bytes.subarray(at,next));
          at=next;
        }
        if(at===bytes.byteLength)controller.close();
      },
      cancel:()=>abort.abort(),
    },{highWaterMark:0});
  }
}

export function transferBackoff(retry:number,signal:AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve,reject)=>{
    const stop=()=>{cancel();reject(signal.reason);};
    const cancel=alarm(Math.min(1,0.1*2**retry),()=>{
      signal.removeEventListener("abort",stop);
      resolve();
    });
    signal.addEventListener("abort",stop,{once:true});
  });
}
