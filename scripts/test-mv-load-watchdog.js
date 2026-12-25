"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
function fixture(){
  const source=fs.readFileSync(require.resolve("../src/renderer/musicVideo"),"utf8");
  const start=source.indexOf("    function watchVideo("),end=source.indexOf("    function pictureFailure(",start);
  let now=0,pending;
  const scope={revision:1,presentation:1,visible:true,destroyed:false,videoLoadTimer:null,videoWatch:null,
    video:{readyState:0,buffered:{length:0,end:()=>0}},performance:{now:()=>now},
    clearTimeout:()=>{pending=null;},setTimeout:fn=>{pending=fn;return 1;},pictureFailure:error=>scope.failure=error};
  vm.runInNewContext(source.slice(start,end)+";watchVideo(true)",scope);
  return {scope,advance(seconds){for(let i=0;i<seconds;i++){now+=1000;const fn=pending;pending=null;fn?.();}}};
}
test("first frame allows the native connection budget but stops an idle request",()=>{
  const f=fixture();f.advance(16);assert.equal(f.scope.failure,undefined);f.advance(6);assert.equal(f.scope.failure.code,"MV_VIDEO_TIMEOUT");
});
test("real buffering progress extends waiting only up to the absolute deadline",()=>{
  const f=fixture();let end=0;f.scope.video.buffered={length:1,end:()=>end};
  for(let i=0;i<44;i++){end+=.1;f.advance(1);}assert.equal(f.scope.failure,undefined);
  f.advance(1);assert.equal(f.scope.failure.code,"MV_VIDEO_TIMEOUT");
});
test("decoded frames complete the watch and superseded presentations cannot retry",()=>{
  const f=fixture();f.scope.video.readyState=2;f.advance(60);assert.equal(f.scope.failure,undefined);assert.equal(f.scope.videoWatch,null);
  const old=fixture();old.scope.presentation++;old.advance(60);assert.equal(old.scope.failure,undefined);
});
