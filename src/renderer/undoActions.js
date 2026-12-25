(function(root){
  "use strict";
  const jobs=new Map(),host=document.createElement("div");host.className="undo-actions";host.setAttribute("aria-live","polite");document.body.append(host);
  function cancel(key){const job=jobs.get(key);if(!job)return false;jobs.delete(key);clearTimeout(job.timer);job.row.remove();job.undo();return true;}
  async function commit(key){const job=jobs.get(key);if(!job)return;jobs.delete(key);clearTimeout(job.timer);job.row.remove();try{await job.commit();}catch(error){job.error?.(error);}}
  function offer({key,label,undo,commit:save=()=>{},error,duration=6000}){
    if(jobs.has(key))cancel(key);
    if(jobs.size>=3)void commit(jobs.keys().next().value);
    const row=document.createElement("div"),text=document.createElement("span"),button=document.createElement("button"),meter=document.createElement("i");row.className="undo-action";text.textContent=label;button.type="button";button.textContent=/^zh/.test(document.documentElement.lang)?"復原":"Undo";button.onclick=()=>cancel(key);meter.setAttribute("aria-hidden","true");meter.style.animationDuration=duration+"ms";row.append(text,button,meter);host.append(row);
    const job={row,undo,commit:save,error,remaining:duration,started:performance.now(),timer:null};
    const pause=()=>{if(!job.timer)return;clearTimeout(job.timer);job.timer=null;job.remaining=Math.max(0,job.remaining-(performance.now()-job.started));meter.style.animationPlayState="paused";};
    const resume=()=>{if(!jobs.has(key)||job.timer||row.matches(":hover,:focus-within"))return;job.started=performance.now();meter.style.animationPlayState="running";job.timer=setTimeout(()=>void commit(key),job.remaining);};
    jobs.set(key,job);job.timer=setTimeout(()=>void commit(key),duration);row.addEventListener("pointerenter",pause);row.addEventListener("pointerleave",resume);row.addEventListener("focusin",pause);row.addEventListener("focusout",()=>queueMicrotask(resume));return ()=>cancel(key);
  }
  root.addEventListener("beforeunload",()=>{for(const key of [...jobs.keys()])cancel(key);});
  root.AuralaneUndo={offer,cancel,has:key=>jobs.has(key)};
})(globalThis);
