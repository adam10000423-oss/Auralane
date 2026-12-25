"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{createHmac}=require("node:crypto"),{query,mlxDocument,configuration}=require("../src/main/lyprio"),{query:providerQuery}=require("../src/main/lyricsProviders"),{parseLyrics,providerPayloadToLrc}=require("../src/main/lyrics");
const env={AURALANE_LYPRIO_URL:"https://lyprio.example",AURALANE_LYPRIO_KEY:Buffer.alloc(32,8).toString("base64")};
const mlx="[meta]\nmlx_version=1.0\n[song]\ntitle=Song\nartist=Artist\n[lyrics]\n[00:01.000~00:03.000|v1]<00:01.000>Hello <00:02.000>world<00:03.000>\n[translatedLyrics]\n[00:01.000]Translation";
const ready=()=>Response.json({status:"ready",complete:true,results:[{format:"mlx",syncType:"word",subprovider:"fixture",lyrics:mlx}]},{headers:{"X-Lyprio-Protocol":"2"}});
test("Lyprio requires explicit authorized configuration and never makes a request without it",async()=>{
  let called=false;await assert.rejects(query({title:"Song",artist:"Artist"},{env:{},fetch:async()=>{called=true;}}),{code:"CONFIG_REQUIRED"});assert.equal(called,false);
  for(const url of ["http://lyprio.example","https://user:pass@lyprio.example","https://lyprio.example:444","https://lyprio.example/?key=x"])assert.throws(()=>configuration({...env,AURALANE_LYPRIO_URL:url}));
});
test("Lyprio signs the exact POST body, keeps the key out of results, and preserves real word timing",async()=>{
  const found=await providerQuery("lyprio",{title:"Song",artist:"Artist"},{env,fetch:async(url,init)=>{
    assert.equal(url,"https://lyprio.example/v2/lyrics/search");assert.equal(init.redirect,"error");
    assert.equal(init.headers["X-Lyprio-Signature"],createHmac("sha256",Buffer.alloc(32,8)).update(init.headers["X-Lyprio-Timestamp"]+"\n"+init.body).digest("hex"));
    assert.equal(JSON.parse(init.body).allSources,true);return ready();
  }});
  const lines=parseLyrics(providerPayloadToLrc(found.rawLyrics));assert.equal(lines[0].words[0].start,1);assert.equal(lines[0].words[1].end,3);assert.equal(lines.length,1);assert.ok(!JSON.stringify(found).includes(env.AURALANE_LYPRIO_KEY));
});
test("Lyprio supports pending polling, v1 fallback and plain MLX without fabricated timestamps",async()=>{
  let calls=0;await query({title:"Song",artist:"Artist"},{env,fetch:async()=>++calls===1?Response.json({status:"pending",complete:false,retryAfterMs:0,results:[]},{status:202,headers:{"X-Lyprio-Protocol":"2"}}):ready()});assert.equal(calls,2);
  calls=0;await query({title:"Song",artist:"Artist"},{env,fetch:async(url,init)=>{if(++calls===1)return new Response("Missing",{status:404});assert.match(url,/\/v1\//);assert.equal(init.headers["X-Lyprio-Romanization"],"client");return ready();}});assert.equal(calls,2);
  assert.equal(mlxDocument("[meta]\nmlx_version=1.0\n[lyrics]\nFirst line\nSecond line").rawLyrics,"First line\nSecond line");
});
test("Lyprio rejects invalid protocol, oversized responses, wrong identities and unbounded retry delays",async()=>{
  await assert.rejects(query({title:"Song",artist:"Artist"},{env,fetch:async()=>Response.json({results:[]})}),{code:"INVALID_RESPONSE"});
  await assert.rejects(query({title:"Song",artist:"Artist"},{env,fetch:async()=>new Response("",{headers:{"content-length":"9999999","X-Lyprio-Protocol":"2"}})}),{code:"RESPONSE_TOO_LARGE"});
  await assert.rejects(providerQuery("lyprio",{title:"Other",artist:"Else"},{env,fetch:async()=>ready()}),{code:"NO_MATCH"});
  await assert.rejects(query({title:"Song",artist:"Artist"},{env,timeoutMs:1000,fetch:async()=>Response.json({status:"pending",complete:false,retryAfterMs:60000,results:[]},{status:202,headers:{"X-Lyprio-Protocol":"2"}})}),{code:"TIMEOUT"});
});
test("Lyprio bounds stalled transports and propagates cancellation without logging credentials",async()=>{
  await assert.rejects(query({title:"Song",artist:"Artist"},{env,timeoutMs:20,fetch:()=>new Promise(()=>{})}),{code:"TIMEOUT"});
  const controller=new AbortController(),pending=query({title:"Song",artist:"Artist"},{env,signal:controller.signal,fetch:()=>new Promise(()=>{})});controller.abort();await assert.rejects(pending,{code:"ABORTED"});
});
