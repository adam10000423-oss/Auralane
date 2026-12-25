"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {rewriteManifest,readManifest}=require("../src/main/hlsManifest");
const {createMusicServices}=require("../src/main/musicServices");
const media="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST\n";
const token="http://127.0.0.1:1234/"+"a".repeat(48);
test("HLS manifest rewrites variants, alternate audio, keys, maps and segments structurally",()=>{
  const seen=[],register=(url,kind)=>{seen.push([url.href,kind]);return token;};
  const master='#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=128000,AUDIO="a"\nmain.m3u8\n';
  assert.ok(!rewriteManifest(master,new URL("https://radio.example/live/master.m3u8"),register).includes("audio.m3u8"));
  rewriteManifest(media,new URL("https://radio.example/live/index.m3u8"),register);
  rewriteManifest('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\npart.m4s\n#EXT-X-ENDLIST\n',new URL("https://radio.example/live/index.m3u8"),register);
  assert.deepEqual(seen.map(x=>x[1]).sort(),["playlist","playlist","key","segment","segment","segment"].sort());
  assert.ok(seen.every(x=>x[0].startsWith("https://radio.example/live/")));
});
test("HLS rejects malformed manifests, non-http resources and DRM",async()=>{
  for(const text of ["not HLS",media.replace("key.bin","file:///secret"),media.replace("AES-128","SAMPLE-AES")])assert.throws(()=>rewriteManifest(text,new URL("https://radio.example/index.m3u8"),()=>token));
  await assert.rejects(readManifest(new Response("x",{headers:{"content-length":2000000}})),/TOO_LARGE/);
});
test("radio HLS proxy follows relative paths, forwards ranges and revokes every child capability",async()=>{
  let storage="";const calls=[];
  const service=createMusicServices({vault:{get:async()=>storage,set:async(_key,value)=>{storage=value;}},fetcher:async(url,options)=>{
    calls.push({url:url.href,options});
    if(url.pathname.endsWith(".m3u8"))return new Response(media,{headers:{"content-type":"application/vnd.apple.mpegurl"}});
    if(url.pathname.endsWith("key.bin"))return new Response(new Uint8Array(16));
    return new Response(new Uint8Array([1,2,3]),{status:206,headers:{"content-type":"video/mp2t","content-range":"bytes 0-2/3"}});
  }});
  try{
    const station=await service.saveStation({name:"Test",url:"https://radio.example/live/index.m3u8"});
    const descriptor=await service.media({kind:"radio",stationId:station.id});assert.equal(descriptor.hls,true);
    const response=await fetch(descriptor.streamUrl);assert.equal(response.status,200);const text=await response.text();
    const key=text.match(/URI="([^"]+)"/)[1],segment=text.split("\n").find(x=>x.startsWith("http"));
    assert.equal((await fetch(key)).headers.get("content-length"),"16");
    const part=await fetch(segment,{headers:{Range:"bytes=0-2"}});assert.equal(part.status,206);assert.deepEqual([...new Uint8Array(await part.arrayBuffer())],[1,2,3]);
    assert.equal(calls.at(-1).options.headers.Range,"bytes=0-2");assert.ok(calls.every(x=>x.options.privateHost===false));
    assert.equal((await fetch(descriptor.streamUrl+"?target=http://127.0.0.1")).status,502);
    await fetch(descriptor.streamUrl+"?_HLS_msn=4&_HLS_skip=YES");assert.match(calls.at(-1).url,/_HLS_msn=4/);
    await service.remove("stations",station.id);for(const url of [descriptor.streamUrl,key,segment])assert.equal((await fetch(url)).status,404);
  }finally{await service.dispose();}
});
test("real public-radio transport rejects private IP station targets",async()=>{
  const service=createMusicServices({vault:{get:async()=>"",set:async()=>{}}});
  try{const station=await service.saveStation({name:"Blocked",url:"http://127.0.0.1:9/live.m3u8"});await assert.rejects(service.media({kind:"radio",stationId:station.id}),/ADDRESS_BLOCKED/);}finally{await service.dispose();}
});

test("cyclic nested master playlists cannot bypass the proxy depth limit",async()=>{
  let value="";const service=createMusicServices({vault:{get:async()=>value,set:async(_key,next)=>{value=next;}},fetcher:async url=>new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000\n${url.pathname==="/a.m3u8"?"b":"a"}.m3u8\n`,{headers:{"content-type":"application/vnd.apple.mpegurl"}})});
  try{const station=await service.saveStation({name:"Cycle",url:"https://radio.example/a.m3u8"});let url=(await service.media({kind:"radio",stationId:station.id})).streamUrl;let blocked=false;
    for(let i=0;i<8;i++){const response=await fetch(url);if(response.status===502){blocked=true;break;}const text=await response.text();url=text.split("\n").find(line=>line.startsWith("http"));assert.ok(url);}
    assert.equal(blocked,true);
  }finally{await service.dispose();}
});
