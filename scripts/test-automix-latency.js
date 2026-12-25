"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs");
test("stretch registration measures both rates off-device and reuses bounded calibration",async()=>{
  let registrations=0,closed=0;
  class Offline{
    constructor(_channels,_frames,sampleRate){this.sampleRate=sampleRate;this.destination={};}
    createBuffer(_channels,length){return{getChannelData:()=>new Float32Array(length)}}
    createBufferSource(){return{playbackRate:{value:1},connect(){},disconnect(){},start(){}};}
    async startRendering(){const data=new Float32Array(this.sampleRate);data.fill(.25,Math.round(this.sampleRate*.14));return{getChannelData:()=>data};}
  }
  class Stretch{static async register(){registrations++;}constructor(){this.playbackRate={value:1};this.pitch={value:1};this.port={close(){closed++;}};}connect(){}disconnect(){}}
  const scope={window:{},AuralaneMixAudio:{SoundTouchNode:Stretch},OfflineAudioContext:Offline,URL,location:{href:"http://tauri.localhost/index.html"}};
  vm.createContext(scope);vm.runInContext(fs.readFileSync(require.resolve("../src/renderer/automixDecks"),"utf8"),scope);
  const context={sampleRate:48000},first=await scope.window.AuralaneMixDecks.register(context,.9);
  assert.equal(first.latencyA,.14);assert.equal(first.latencyB,.14);assert.equal(registrations,3);assert.equal(closed,2);
  await scope.window.AuralaneMixDecks.register(context,.9);assert.equal(registrations,3);
  await scope.window.AuralaneMixDecks.register({sampleRate:48000},.9);assert.equal(registrations,4);
});
