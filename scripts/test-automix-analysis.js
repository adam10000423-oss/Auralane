"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const source=fs.readFileSync(require.resolve("../src/renderer/automix"),"utf8"),start=source.indexOf("    async function analyze("),end=source.indexOf("    async function prepare(",start);
function fixture(tempos){
  const calls=[],data=new Float32Array(24000*180);data.fill(.2);
  const decoded={duration:180,sampleRate:24000,length:data.length,numberOfChannels:1,getChannelData:()=>data};
  const scope={cache:new Map(),mediaCache:new Map(),Blob,prep:null,preparingPair:null,lead:null,o:{state:{performancePolicy:{}}},phase:"",analysisRates:[],window:{AuralaneBeatDetector:{guess:async(buffer,at)=>{scope.analysisRates.push(buffer.sampleRate);calls.push(at);const tempo=tempos[calls.length-1];return {tempo,offset:.1};}}},bounded:async task=>task,fetch:async()=>new Response(new Uint8Array([1])),OfflineAudioContext:class{async decodeAudioData(){return {...decoded,numberOfChannels:2,sampleRate:48000,length:48000*180,getChannelData:channel=>({subarray:()=>new Float32Array([channel?-.3:.4])})};}createBufferSource(){return{connect(){},start(){},disconnect(){}};}async startRendering(){return decoded;}createBuffer(channels,frames,sampleRate){const copied=[];return {duration:frames/sampleRate,numberOfChannels:channels,sampleRate,getChannelData:channel=>copied[channel],copyToChannel(data,channel){copied[channel]=data;}};}}};
  vm.createContext(scope);vm.runInContext(source.slice(start,end),scope);return {scope,calls};
}
test("DJ analysis searches past a vocal intro only when the first phrase has no consistent beat",async()=>{
  const f=fixture([98,117,108,134.01,134.02,134]);const result=await f.scope.analyze("test",180,false,new AbortController().signal,"intro");
  assert.equal(f.calls.length,6);assert.ok(result.trusted&&Math.abs(result.bpm-134)<.1);assert.ok(result.offset>=42&&result.region);assert.equal(result.region.sampleRate,48000);
  const ready=fixture([120,120.1,120]);await ready.scope.analyze("test",180,false,new AbortController().signal,"ready");assert.equal(ready.calls.length,3);
});
test("uncertain extended analysis remains a fallback, and cached loops do not redownload",async()=>{
  const f=fixture([80,95,110,125,140,155]);assert.equal(await f.scope.analyze("test",180,false,new AbortController().signal,"bad"),null);
  const ready=fixture([120,120.1,120]);await ready.scope.analyze("test",180,false,new AbortController().signal,"ready");await ready.scope.analyze("other-url",180,false,new AbortController().signal,"ready");assert.equal(ready.calls.length,3);
});
test("DJ output copies full-band stereo PCM while beat analysis stays low-rate mono",async()=>{
  const f=fixture([120,120.1,120]),result=await f.scope.analyze("test",180,false,new AbortController().signal,"stereo");
  assert.equal(result.region.numberOfChannels,2);assert.equal(result.region.sampleRate,48000);assert.ok(f.scope.analysisRates.every(rate=>rate===24000));
  assert.ok(Math.abs(result.region.getChannelData(0)[0]-.4)<1e-6);assert.ok(Math.abs(result.region.getChannelData(1)[0]+.3)<1e-6);
});
test("switching from legacy beat matching to DJ never reuses an unmeasured confidence result",async()=>{
  const f=fixture([120,120.1,120]),signal=new AbortController().signal;
  await f.scope.analyze("test",180,false,signal,"same");let calls=0;
  Object.assign(f.scope,{Response,mode:()=>"dj",status:{}});f.scope.o.state.settings={};
  f.scope.window.AuralaneAutomixModels={analyze:async()=>{calls++;return{grid:{bpm:122,confidence:.91,downbeats:[.2,2.17]},vocals:[],version:"test"};}};
  const result=await f.scope.analyze("test",180,false,signal,"same");assert.equal(result.analysisSource,"beat-this-final0");assert.equal(result.bpm,122);assert.equal(result.confidence,.91);assert.equal(calls,1);
  await f.scope.analyze("test",180,false,signal,"same");assert.equal(calls,1);
});
