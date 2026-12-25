"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const source=fs.readFileSync(require.resolve("../src/renderer/musicVideo"),"utf8"),start=source.indexOf("    async function switchMode("),end=source.indexOf("    const syncSeek",start);
function fixture({expired=false,quality="auto"}={}){
  const loaded=[],resolved=[];
  const scope={id:"recording",mode:"video",busy:false,transitioning:false,revision:0,networkResumePosition:null,lastAudioPosition:41,playIntent:true,positionMap:null,networkPending:false,networkMediaReloaded:false,cancelPending:null,song:{src:"blob:cached-song",quality:"auto",mode:"direct"},toggle:{hidden:false,dataset:{}},audio:{src:"mv-stream",currentSrc:"mv-stream",currentTime:41,paused:false,dataset:{}},o:{state:{currentTrack:{id:"recording"},settings:{quality},playbackMode:"direct"},resolve:async payload=>{resolved.push(payload);return{streamUrl:"https://example.invalid/song"};}},Timeline:{position:time=>time,normalize:()=>null},refresh(){},releaseVideo(){},videoAttempts:0,videoFailed:false,lastResult:null,t:value=>value,errorInfo:error=>({message:error.message}),replace:async url=>{loaded.push(url);if(expired&&url.startsWith("blob:"))throw Error("Revoked cached media");scope.audio.src=scope.audio.currentSrc=url;}};
  scope.isVideoTrack=require("../src/renderer/musicVideo").isVideoTrack;
  vm.createContext(scope);vm.runInContext(source.slice(start,end),scope);return{scope,loaded,resolved};
}
test("returning from MV reuses immutable cached audio only at the original quality",async()=>{
  const f=fixture();await f.scope.switchMode("song");assert.deepEqual(f.loaded,["blob:cached-song"]);assert.equal(f.resolved.length,0);assert.equal(f.scope.mode,"song");assert.equal(f.scope.o.state.playing,true);
  const changed=fixture({quality:"balanced"});await changed.scope.switchMode("song");assert.equal(changed.resolved.length,1);assert.deepEqual(changed.loaded,["https://example.invalid/song"]);
});
test("a revoked audio blob falls back to one fresh song resolution without losing the MV transaction",async()=>{
  const f=fixture({expired:true});await f.scope.switchMode("song");assert.deepEqual(f.loaded,["blob:cached-song","https://example.invalid/song"]);assert.equal(f.resolved.length,1);assert.equal(f.scope.mode,"song");assert.equal(f.scope.busy,false);
});
