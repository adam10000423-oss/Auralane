"use strict";
const {createHmac}=require("node:crypto");
const {DOMImplementation,XMLSerializer}=require("@xmldom/xmldom");
const error=code=>Object.assign(new Error(`Lyprio: ${code}`),{code});
function configuration(env=process.env){
  if(!env.AURALANE_LYPRIO_URL||!env.AURALANE_LYPRIO_KEY)throw error("CONFIG_REQUIRED");
  let url;try{url=new URL(env.AURALANE_LYPRIO_URL);}catch{throw error("INVALID_CONFIG");}
  const key=Buffer.from(env.AURALANE_LYPRIO_KEY,"base64");
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.search||url.hash||key.length!==32||key.toString("base64")!==env.AURALANE_LYPRIO_KEY.trim())throw error("INVALID_CONFIG");
  return {base:url.href.replace(/\/$/,""),key};
}
function mlxDocument(text){
  const blocks=new Map();let section="";
  for(const line of text.replace(/^\uFEFF/,"").split(/\r?\n/)){
    if(/^\[[A-Za-z]+\]$/.test(line)){section=line.slice(1,-1);if(!blocks.has(section))blocks.set(section,[]);}
    else if(section)blocks.get(section)?.push(line);
  }
  if(!blocks.has("lyrics")||!blocks.get("meta")?.some(line=>/^mlx_version=1(?:\.\d+)?$/.test(line)))throw error("INVALID_RESPONSE");
  const metadata=Object.fromEntries((blocks.get("song")||[]).filter(line=>line.includes("=")).map(line=>[line.slice(0,line.indexOf("=")),line.slice(line.indexOf("=")+1)]));
  const doc=new DOMImplementation().createDocument("http://www.w3.org/ns/ttml","tt",null),tt=doc.documentElement;
  tt.setAttribute("xmlns:ttm","http://www.w3.org/ns/ttml#metadata");
  const body=doc.createElement("body");tt.appendChild(body);
  const clock="\\d{1,5}:[0-5]\\d(?:\\.\\d{1,3})?";
  function append(parent,content){
    const marks=[...content.matchAll(new RegExp(`<(${clock})>`,"g"))];
    if(!marks.length){parent.appendChild(doc.createTextNode(content));return;}
    if(content.slice(0,marks[0].index).trim())parent.appendChild(doc.createTextNode(content.slice(0,marks[0].index)));
    for(let i=0;i<marks.length-1;i++){
      const value=content.slice(marks[i].index+marks[i][0].length,marks[i+1].index);if(!value)continue;
      const span=doc.createElement("span");span.setAttribute("begin",marks[i][1]);span.setAttribute("end",marks[i+1][1]);span.appendChild(doc.createTextNode(value));parent.appendChild(span);
    }
    if(content.slice(marks.at(-1).index+marks.at(-1)[0].length).trim())throw error("INVALID_RESPONSE");
  }
  for(const line of blocks.get("lyrics")){
    if(!line.trim()||/^\[part(?::|\])/.test(line))continue;
    const match=line.match(new RegExp(`^\\[(${clock})(?:~(${clock}))?(?:\\|([^\\]]+))?\\](.*)$`));
    const p=doc.createElement("p");body.appendChild(p);
    if(match){p.setAttribute("begin",match[1]);if(match[2])p.setAttribute("end",match[2]);if(match[3])p.setAttribute("ttm:agent",match[3]);}
    let content=match?match[4]:line;
    if(content.startsWith("{bg}")){p.setAttribute("ttm:role","x-bg");content=content.slice(4);}
    const bg=content.match(/\s*\[bg:([\s\S]*)\]\s*$/);
    append(p,bg?content.slice(0,bg.index):content);
    if(bg){const span=doc.createElement("span");span.setAttribute("ttm:role","x-bg");append(span,bg[1]);p.appendChild(span);}
  }
  if(!body.childNodes.length)throw error("NOT_FOUND");
  const timed=Array.from(body.childNodes).some(p=>p.hasAttribute("begin"));
  return {rawLyrics:timed?new XMLSerializer().serializeToString(doc):Array.from(body.childNodes).map(p=>p.textContent).join("\n"),title:metadata.title,artist:metadata.artist};
}
async function requestQuery(context,{fetch:fetcher=fetch,signal,timeoutMs=10000,env=process.env}={}){
  const config=configuration(env),deadline=Date.now()+Math.min(timeoutMs,30000),combined=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(Math.min(timeoutMs,30000))]);
  const body=JSON.stringify({title:context.title,artist:context.artist,...context.album?{album:context.album}:{},...context.duration?{duration:context.duration}:{},...context.videoId?{videoId:context.videoId}:{},allSources:true});
  async function send(version){
    combined.throwIfAborted();const timestamp=String(Math.floor(Date.now()/1000));
    const response=await fetcher(`${config.base}/v${version}/lyrics/search`,{method:"POST",redirect:"error",signal:combined,headers:{"Content-Type":"application/json","X-Lyprio-Timestamp":timestamp,"X-Lyprio-Signature":createHmac("sha256",config.key).update(`${timestamp}\n${body}`).digest("hex"),...version===1?{"X-Lyprio-Romanization":"client"}:{}},body});
    if(Number(response.headers.get("content-length"))>2*1024*1024){await response.body?.cancel();throw error("RESPONSE_TOO_LARGE");}
    const chunks=[];let size=0;for await(const chunk of response.body||[]){size+=chunk.length;if(size>2*1024*1024)throw error("RESPONSE_TOO_LARGE");chunks.push(Buffer.from(chunk));}
    let data;try{data=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{if(![404,405].includes(response.status))throw error("INVALID_RESPONSE");}
    return {response,data};
  }
  let version=2,results=[],complete=false;
  for(let attempt=0;attempt<8;attempt++){
    const {response,data}=await send(version);
    if(version===2&&(response.status===405||response.status===404&&!response.headers.has("X-Lyprio-Protocol"))){version=1;continue;}
    if(version===2&&response.headers.get("X-Lyprio-Protocol")!=="2")throw error("INVALID_RESPONSE");
    if(version===1&&response.status===404)throw error("NOT_FOUND");
    if(!Array.isArray(data?.results)||version===2&&typeof data.complete!=="boolean")throw error("INVALID_RESPONSE");
    if(response.status===200){
      if(version===2&&data.status!=="ready")throw error("INVALID_RESPONSE");results=[...results,...data.results.slice(0,64)].slice(-128);
      if(version===1||data.complete){complete=true;break;}
    }else if(response.status===404&&data.status==="not_found"&&data.complete){complete=true;break;}
    else if(![202,429,503].includes(response.status))throw error([401,403].includes(response.status)?"ACCESS_DENIED":"HTTP_ERROR");
    else if(data.complete)throw error("UNAVAILABLE");
    const retry=response.headers.get("Retry-After"),header=retry?/^\d+$/.test(retry)?Number(retry)*1000:Math.max(0,Date.parse(retry)-Date.now()):0;
    const delay=Math.max(250,header,Number(data.retryAfterMs??2000));
    if(!Number.isFinite(delay)||delay>20000||Date.now()+delay>=deadline){if(results.length)break;throw error("TIMEOUT");}
    await require("node:timers/promises").setTimeout(delay,undefined,{signal:combined});
  }
  const usable=results.filter(r=>typeof r.lyrics==="string"&&["mlx","ttml","lrc","plain"].includes(r.format?.toLowerCase())).sort((a,b)=>(/word/i.test(b.syncType)?2:/line/i.test(b.syncType)?1:0)-(/word/i.test(a.syncType)?2:/line/i.test(a.syncType)?1:0));
  if(!usable.length)throw error(complete?"NOT_FOUND":"TIMEOUT");
  const selected=usable[0],value=selected.format.toLowerCase()==="mlx"?mlxDocument(selected.lyrics):{rawLyrics:selected.lyrics};
  return {...value,sourceId:`lyprio:${String(selected.subprovider||"search").slice(0,80)}`,metadata:{match:"query",durationVerified:false,label:"Lyprio",provider:"lyprio",synced:!/^plain$/i.test(selected.format)}};
}
async function query(context,options={}){
  const timeout=options.timeoutMs??10000;
  if(!Number.isFinite(timeout)||timeout<1||timeout>30000)throw error("INVALID_OPTIONS");
  if(options.signal?.aborted)throw error("ABORTED");
  const controller=new AbortController();let timer,abort;
  const stopped=new Promise((_,reject)=>{
    abort=()=>{controller.abort();reject(error("ABORTED"));};
    options.signal?.addEventListener("abort",abort,{once:true});
    timer=setTimeout(()=>{controller.abort();reject(error("TIMEOUT"));},timeout);
  });
  try{return await Promise.race([requestQuery(context,{...options,signal:controller.signal}),stopped]);}
  finally{clearTimeout(timer);options.signal?.removeEventListener("abort",abort);}
}
module.exports={configuration,mlxDocument,query};
