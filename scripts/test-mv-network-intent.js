"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const source=fs.readFileSync(require.resolve("../src/renderer/musicVideo"),"utf8");
function fixture(){const events={},calls=[],scope={destroyed:false,mode:"video",busy:false,transitioning:false,networkPending:false,networkMediaReloaded:false,playIntent:true,audioFailed:true,recoveries:2,networkResumePosition:null,lastAudioPosition:37,videoFailed:false,audio:{paused:true,addEventListener:(name,callback)=>events[name]=callback},doc:{defaultView:{navigator:{onLine:true},addEventListener:(name,callback)=>events[name]=callback}},diagnostic(){},switchMode:(...args)=>calls.push(args),expanded:()=>true};vm.createContext(scope);const start=source.indexOf("    const networkRestored="),end=source.indexOf("    refresh();",start);vm.runInContext(source.slice(start,end),scope);return {scope,events,calls};}
test("network restoration retries MV at remembered position without interpreting a stall as manual pause",()=>{const f=fixture();f.events.offline();assert.equal(f.scope.networkResumePosition,37);f.events.online();assert.deepEqual(f.calls,[["video",true]]);assert.equal(f.scope.recoveries,0);});
test("manual pause and stale video sessions never resume on an online event",()=>{for(const update of [{playIntent:false},{destroyed:true},{mode:"song"}]){const f=fixture();Object.assign(f.scope,update);f.events.online();assert.equal(f.calls.length,0);}});
test("network restoration during a source transaction is deferred rather than lost",()=>{const f=fixture();f.scope.busy=true;f.events.online();assert.equal(f.calls.length,0);assert.equal(f.scope.networkPending,true);});

test("an offline cached reload that already resumed at zero still restores its saved MV position",()=>{
  const f=fixture();f.scope.audioFailed=false;f.scope.audio.paused=false;f.scope.doc.defaultView.navigator.onLine=false;f.events.offline();f.events.emptied();
  assert.equal(f.scope.networkResumePosition,37);assert.equal(f.scope.networkMediaReloaded,true);f.scope.doc.defaultView.navigator.onLine=true;f.events.online();assert.deepEqual(f.calls,[["video",true]]);
});

test("known offline media failures preserve the retry budget and wait for reconnect",()=>{
  for(const [start,end,name] of [["    function pictureFailure(","    async function presentVideo(","pictureFailure"],["    const recoverAudio =",'    audio.addEventListener("error", recoverAudio)',"recoverAudio"]]){
    const calls=[],scope={destroyed:false,mode:"video",busy:false,revision:1,recoveringPicture:false,doc:{defaultView:{navigator:{onLine:false}}},audioFailed:false,videoFailed:false,recoveries:0,videoAttempts:0,failedClients:[],releaseVideo:surface=>calls.push(surface),expanded:()=>true,visualChanged(){}};
    vm.createContext(scope);vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)))+`\nthis.run=${name};`,scope);scope.run({code:"MV_VIDEO_NETWORK"});
    assert.equal(scope.videoFailed,true);assert.equal(scope.videoAttempts,0);assert.equal(scope.recoveries,0);assert.equal(scope.failedClients.length,0);assert.deepEqual(calls,[true]);
  }
});
