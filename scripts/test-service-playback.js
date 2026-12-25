"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
const source=fs.readFileSync(require.resolve("../src/renderer/servicePlayback"),"utf8");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(){
  class Audio extends EventTarget{constructor(){super();this.dataset={};this.currentTime=0;this.paused=true;this.plays=0;this.seeking=false;}play(){this.plays++;this.paused=false;return Promise.resolve();}pause(){this.paused=true;}load(){}removeAttribute(){this.src="";}}
  const scope={setTimeout,clearTimeout,setInterval,clearInterval,DOMException};vm.runInNewContext(source,scope);const audio=new Audio(),errors=[],recovery=[];
  const player=scope.AuralaneServicePlayback.init({audio,retryDelay:5,stallTimeout:10000,onError:e=>errors.push(e),onRecovery:n=>recovery.push(n)});return {audio,player,errors,recovery};
}
test("direct service reconnects after a network error and manual pause cancels retry intent",async()=>{
  const f=fixture();try{await f.player.load({streamUrl:"https://radio.example/live",live:true});await f.player.resume();f.audio.dispatchEvent(new Event("error"));await sleep(30);assert.equal(f.audio.plays,2);assert.equal(f.recovery.length,1);
    f.audio.dispatchEvent(new Event("error"));f.player.pause();const plays=f.audio.plays;await sleep(50);assert.equal(f.audio.plays,plays);assert.equal(f.player.wantsPlayback(),false);assert.equal(f.audio.paused,true);
  }finally{f.player.destroy();}
});
test("switching sources cancels an old live reconnect; nonlive end does not reconnect",async()=>{
  const f=fixture();try{await f.player.load({streamUrl:"old",live:true});await f.player.resume();f.audio.dispatchEvent(new Event("ended"));await f.player.load({streamUrl:"new",live:false});const plays=f.audio.plays;await sleep(30);assert.equal(f.audio.src,"new");assert.equal(f.audio.plays,plays);f.audio.dispatchEvent(new Event("ended"));await sleep(30);assert.equal(f.audio.plays,plays);
  }finally{f.player.destroy();assert.equal(f.audio.dataset.serviceManaged,undefined);}
});
test("exhausted retries are bounded and the same play control rebuilds a failed service",async()=>{
  const f=fixture();try{await f.player.load({streamUrl:"live",live:true});await f.player.resume();for(let i=0;i<4;i++){f.audio.dispatchEvent(new Event("error"));await sleep(50);}assert.equal(f.errors.length,1);assert.equal(f.player.wantsPlayback(),false);assert.equal(await f.player.resume(),true);assert.equal(f.player.getState().retries,0);
  }finally{f.player.destroy();}
});
