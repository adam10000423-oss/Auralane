"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),crypto=require("node:crypto");
const {createMusicServices,parseStations,cleanUrl,addressIsPublic}=require("../src/main/musicServices"),ui=require("../src/renderer/musicServices");
function vault(){let value="";return {get:async()=>value,set:async(_id,next)=>{value=next;}};}
test("radio imports M3U and PLS, deduplicates URLs and rejects non-media schemes",()=>{
  assert.deepEqual(parseStations("#EXTM3U\n#EXTINF:-1,Radio One\nhttps://radio.example/live\nhttps://radio.example/live","x.m3u"),[{name:"Radio One",url:"https://radio.example/live"}]);
  assert.deepEqual(parseStations("[playlist]\nFile1=https://radio.example/live\nTitle1=Radio One","x.pls"),[{name:"Radio One",url:"https://radio.example/live"}]);
  assert.throws(()=>parseStations("file:///private/music.wav"),/SERVICE_URL_INVALID/);assert.throws(()=>parseStations("#EXT-X-TARGETDURATION:10\nhttps://example.com/segment.ts"),/HLS/);
  for(const url of ["file:///c:/x","https://user:pass@example.com/x","javascript:alert(1)"])assert.throws(()=>cleanUrl(url));
  for(const ip of ["127.0.0.1","10.0.0.2","169.254.169.254","::1","::ffff:127.0.0.1"])assert.equal(addressIsPublic(ip),false,ip);
});
test("Subsonic uses salted authentication, hides passwords, browses and streams through opaque loopback URLs",async()=>{
  const calls=[],secret="not-in-renderer";
  const fetcher=async(url,options)=>{calls.push({url:new URL(url),options});
    if(url.hostname==="radio.example")return new Response(new Uint8Array([1,2,3]),{headers:{"Content-Type":"audio/wav"}});
    assert.equal(url.searchParams.has("p"),false);assert.equal(url.searchParams.get("t"),crypto.createHash("md5").update(secret+url.searchParams.get("s")).digest("hex"));
    const name=url.pathname.split("/").at(-1);if(name==="stream.view")return new Response(new Uint8Array([4,5,6]),{headers:{"Content-Type":"audio/wav"}});
    return Response.json({"subsonic-response":{status:"ok",...(name==="search3.view"?{searchResult3:{song:[{id:"song-id",title:"Original",artist:"Artist",duration:123,coverArt:"cover"}]}}:{})}});
  };
  const service=createMusicServices({vault:vault(),fetcher});
  try{
    await assert.rejects(service.saveServer({url:"http://127.0.0.1:4533",username:"test",password:secret}),/HTTPS_REQUIRED/);
    const saved=await service.saveServer({url:"https://music.example/base",name:"My music",username:"test",password:secret});const id=saved.servers[0].id;
    assert.ok(!JSON.stringify(saved).includes(secret));assert.equal(saved.servers[0].url,"https://music.example/base");
    const result=await service.browse(id);assert.equal(result.tracks[0].title,"Original");assert.match(result.tracks[0].thumbnail,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/);assert.ok(!JSON.stringify(result).includes(secret));
    const media=await service.media(result.tracks[0].customSource);const response=await fetch(media.streamUrl);assert.equal(response.status,200);assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[4,5,6]);
    await service.star(result.tracks[0].customSource,true);assert.ok(calls.some(call=>call.url.pathname.endsWith("/star.view")));
    await service.remove("servers",id);assert.equal((await fetch(media.streamUrl)).status,404);
    const station=await service.saveStation({name:"Radio",url:"https://radio.example/live"});const radio=await service.media({kind:"radio",stationId:station.id});assert.equal(radio.live,true);assert.equal((await fetch(radio.streamUrl)).status,200);
    await service.remove("stations",station.id);assert.equal((await service.status()).stations.length,0);
  }finally{await service.dispose();}
});
test("private server redirects cannot send credentials to another origin",async()=>{
  const calls=[];const service=createMusicServices({vault:vault(),fetcher:async url=>{calls.push(url.origin);return url.pathname.endsWith("ping.view")?Response.json({"subsonic-response":{status:"ok"}}):new Response("",{status:302,headers:{location:"https://evil.example/audio"}});}});
  try{const data=await service.saveServer({url:"https://music.example",username:"me",password:"secret"});const media=await service.media({kind:"subsonic",serverId:data.servers[0].id,songId:"a"});assert.equal((await fetch(media.streamUrl)).status,502);assert.ok(!calls.includes("https://evil.example"));}finally{await service.dispose();}
});
test("following feed asks only followed artist pages and deduplicates releases",async()=>{
  const calls=[];const service=createMusicServices({vault:vault(),youtube:{library:async id=>{calls.push(id);return {items:[{type:"artist",browseId:"UCabc",title:"Artist"}]};},artist:async id=>{calls.push(id);return {sections:[{items:[{type:"album",browseId:"MPREa",title:"Release",year:"2026"},{type:"album",browseId:"MPREa",title:"Release",year:"2026"}]}]};}}});
  try{const value=await service.feed({account:"account"});assert.deepEqual(calls,["FEmusic_library_corpus_artists","UCabc"]);assert.equal(value.items.length,1);assert.equal(value.items[0].followedArtist,"Artist");assert.equal(value.checked,1);}finally{await service.dispose();}
});
test("release countdown requires a real date or explicit upcoming flag, never an inferred year",()=>{
  const now=Date.parse("2026-12-06T00:00:00Z");assert.equal(ui.upcoming({year:"2027"},now),false);assert.equal(ui.upcoming({releaseDate:"2026-12-25"},now),true);assert.equal(ui.upcoming({releaseDate:"2026-01-01"},now),false);assert.equal(ui.upcoming({isUpcoming:true},now),true);assert.match(ui.countdown({releaseDate:"2026-12-25"},"en",now),/19 days/);
});
test("followed-artist release feed follows artist pagination without querying Explore",async()=>{
  const calls=[];const service=createMusicServices({vault:vault(),youtube:{library:async()=>({items:[{type:"artist",browseId:"UCone",title:"One"}],continuations:[{token:"next",endpoint:"browse"}]}),continuation:async(...args)=>{calls.push(args);return {items:[{type:"artist",browseId:"UCtwo",title:"Two"}]};},artist:async id=>({items:[{type:"album",browseId:`MPRE${id}`,title:id}]})}});
  try{const first=await service.feed();assert.equal(first.nextOffset,1);const next=await service.feed({offset:1});assert.deepEqual(calls,[["next","browse"]]);assert.equal(next.items[0].followedArtist,"Two");assert.equal(next.nextOffset,null);}finally{await service.dispose();}
});
