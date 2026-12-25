"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),P=require("../src/renderer/automixPlanner");
function analysis(bpm=120){return{bpm,duration:180,offset:0,trusted:true,sung:[[20,140]],regionStart:0,region:{duration:180,sampleRate:128,getChannelData:()=>new Float32Array(180*128).fill(.2)}};}
test("instrumental loops require coverage, reject vocal overlaps and try shorter bars",()=>{
  const a=analysis();assert.equal(P.pick({...a,sung:null},true),null);assert.equal(P.pick({...a,sung:[[0,180]]},true),null);
  const selected=P.pick(a,true);assert.ok(selected.start>140&&selected.end<180);assert.equal(selected.bars,4);
  const short=P.pick({...a,sung:[[0,172],[177,180]]},true);assert.ok(short&&short.bars<4);assert.ok(short.start>=172.3&&short.end<=177);
  const quiet={...a,region:{...a.region,getChannelData:()=>new Float32Array(180*128)}};assert.equal(P.pick(quiet,true),null);
});
test("one audio clock has entry, bounded bar ramp, bass-handoff point and natural release",()=>{
  const s=P.plan(analysis(111),analysis(169),180);assert.ok(s);assert.equal(s.toBpm,84.5);assert.ok(Math.abs(s.fromBpm-s.toBpm)/(s.rampBeats/4)<=2.5);
  assert.ok(s.handoff>s.clock[s.enterBeats]&&s.handoff<s.release);assert.ok(s.seconds>s.release);assert.ok(Math.abs(s.tempi[0]-111)<1e-7);assert.ok(Math.abs(s.tempi.at(-1)-84.5)<1e-7);
  for(let beat=0;beat<s.clock.length;beat++)assert.ok(Math.abs(P.beatAt(s,s.clock[beat])-beat)<1e-7);
  const atRelease=P.position(s,s.release,true);assert.ok(Math.abs(atRelease-(s.incoming.end-s.cue))<1e-7);assert.ok(Math.abs(P.position(s,s.release+1,true)-atRelease-1)<1e-7);
  const end=P.gains(s,s.seconds);assert.ok(end.outgoing<1e-7&&end.incoming>.999);
});
test("lyrics with unknown recording coverage or non-MV-synced fallback never approve a loop",()=>{
  const lines=Array.from({length:12},(_,i)=>({text:"test",time:i*10,words:[{start:i*10,end:i*10+2}]}));
  assert.ok(P.sungSpans({synced:true,lines},150));assert.equal(P.sungSpans({synced:true,lines,mvFallback:true},150),null);assert.equal(P.sungSpans({synced:true,lines},300),null);
});
test("a resolved Spotify handoff is retained, but a different front track cancels it",()=>{
  const fs=require("node:fs"),vm=require("node:vm"),source=fs.readFileSync(require.resolve("../src/renderer/automix"),"utf8"),start=source.indexOf("    function queueChanged()"),end=source.indexOf("    function phaseError()",start);
  let canceled=0;const scope={handingOver:false,transitioning:true,expected:"resolved",prep:{next:{id:"spotify"},playback:{resolvedTrackId:"resolved"}},preparing:false,preparingPair:null,o:{state:{currentTrack:{id:"resolved"}},next:()=>({id:"following"})},cancel(){canceled++;}};
  vm.createContext(scope);vm.runInContext(source.slice(start,end),scope);scope.queueChanged();assert.equal(canceled,0);scope.o.state.currentTrack.id="other";scope.queueChanged();assert.equal(canceled,1);
});
test("cached handoff preserves source metadata and its URL through MV, then releases it on another track",()=>{
  const fs=require("node:fs"),vm=require("node:vm"),source=fs.readFileSync(require.resolve("../src/renderer/automix"),"utf8"),start=source.indexOf("    function pruneMedia()"),end=source.indexOf("    let lead=",start),revoked=[];
  const scope={mediaUrls:new Map(),o:{state:{currentTrack:{id:"outgoing"}}},URL:{createObjectURL:()=>"blob:prepared",revokeObjectURL:url=>revoked.push(url)}};
  vm.createContext(scope);vm.runInContext(source.slice(start,end),scope);
  const pending={media:{},playback:{streamUrl:"https://example.invalid/audio",resolvedTrackId:"incoming",itag:140},next:{id:"spotify"}},ready=scope.preparedMedia(pending);
  assert.equal(ready.streamUrl,"blob:prepared");assert.equal(ready.itag,140);assert.equal(pending.playback.streamUrl,"https://example.invalid/audio");
  scope.o.state.currentTrack.id="incoming";scope.pruneMedia();assert.equal(revoked.length,0);
  scope.o.state.currentTrack.mediaType="video";scope.pruneMedia();assert.equal(revoked.length,0);
  scope.o.state.currentTrack.id="other";scope.pruneMedia();assert.deepEqual(revoked,["blob:prepared"]);assert.equal(scope.mediaUrls.size,0);
});
