import { useLayoutEffect, useRef, useState } from "react";

// A pending ticket may appear on the dashboard, in the Foreman dock, and in a modal.
const groups = new Map<string, Map<HTMLElement, (active:boolean)=>void>>();
function elect(id:string) {
  const group=groups.get(id);
  if (!group) return;
  let selected:HTMLElement|undefined;
  if (!document.hidden) for (const item of group.keys()) {
    const rect=item.getBoundingClientRect();
    const left=Math.max(0,rect.left),right=Math.min(window.innerWidth,rect.right);
    const top=Math.max(0,rect.top),bottom=Math.min(window.innerHeight,rect.bottom);
    if (right<=left || bottom<=top) continue;
    const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
    if (!hit || !item.contains(hit)) continue;
    if (!selected || item.contains(document.activeElement) || item.closest('[aria-modal=true]')) selected=item;
  }
  for (const [item,update] of group) update(item===selected);
}

export function useAuthorizationSurface(id:string) {
  const ref=useRef<HTMLElement>(null);
  const [active,setActive]=useState(false);
  useLayoutEffect(()=>{
    const item=ref.current;
    if(!item) return;
    let group=groups.get(id);
    if(!group) { group=new Map(); groups.set(id,group); }
    group.set(item,setActive);
    let scheduled=0;
    const refresh=()=>{ if (!scheduled) scheduled=requestAnimationFrame(()=>{scheduled=0;elect(id);}); };
    const intersection=new IntersectionObserver(refresh);
    intersection.observe(item);
    const resize=new ResizeObserver(refresh);
    resize.observe(item);
    const overlay=new MutationObserver(refresh);
    overlay.observe(document.body,{childList:true,subtree:true});
    const visibility=()=>{ if (document.hidden) elect(id); else refresh(); };
    document.addEventListener("visibilitychange",visibility);
    document.addEventListener("scroll",refresh,true);
    document.addEventListener("focusin",refresh);
    refresh();
    return ()=>{
      group.delete(item);
      if (!group.size) groups.delete(id);
      cancelAnimationFrame(scheduled); intersection.disconnect(); resize.disconnect(); overlay.disconnect();
      document.removeEventListener("visibilitychange",visibility);
      document.removeEventListener("scroll",refresh,true);
      document.removeEventListener("focusin",refresh);
      elect(id);
    };
  },[id]);
  return {ref,active};
}
