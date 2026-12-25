(function(root,factory){const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.AuralaneAutomixModels=api;})(globalThis,function(){
  "use strict";
  let endpointPromise;
  const cache=new Map();
  function pack(windows,recording){
    const header={version:1,windows:[],...(recording?{recording}: {})};let samples=0;
    for(const w of windows){header.windows.push({kind:w.kind,startSec:w.startSec,samples:w.channels[0].length,offset:samples});samples+=w.channels.reduce((sum,c)=>sum+c.length,0);}
    const json=new TextEncoder().encode(JSON.stringify(header)),offset=Math.ceil((json.length+4)/4)*4,bytes=new Uint8Array(offset+samples*4);new DataView(bytes.buffer).setUint32(0,json.length,true);bytes.set(json,4);
    const data=new Float32Array(bytes.buffer,offset);let at=0;for(const w of windows)for(const c of w.channels){data.set(c,at);at+=c.length;}return bytes;
  }
  async function structure(samples,rate,bpm){
    const window=Math.max(1,Math.round((bpm?16*60/bpm:4)*rate)),curve=[];
    for(let start=0;start<samples.length;start+=window){let sum=0;const end=Math.min(samples.length,start+window);for(let i=start;i<end;i++)sum+=samples[i]*samples[i];curve.push(Math.sqrt(sum/(end-start)));if(curve.length%4===0)await new Promise(resolve=>setTimeout(resolve,0));}
    const peak=Math.max(1e-9,...curve),energy=curve.map(v=>v/peak),seconds=bpm?16*60/bpm:4,duration=samples.length/rate;
    let introEnd=0,outroStart=duration;
    for(let i=0;i+1<energy.length;i++)if(energy[i]>=.6&&energy[i+1]>=.6){introEnd=i*seconds;break;}
    for(let i=energy.length-2;i>=0;i--)if(energy[i]>=.6&&energy[i+1]>=.6){outroStart=Math.min(duration,(i+2)*seconds);break;}
    return{introEnd:Math.min(introEnd,duration/3),outroStart:Math.max(outroStart,duration/2),energyCurve:energy};
  }
  function mono(buffer,start,count){const out=new Float32Array(count);for(let channel=0;channel<buffer.numberOfChannels;channel++){const data=buffer.getChannelData(channel);for(let i=0;i<count;i++)out[i]+=data[start+i]/buffer.numberOfChannels;}return out;}
  async function decodeWindows(media,signal){
    const encoded=await media.arrayBuffer(),windows=[];
    {
      const buffer=await new OfflineAudioContext(1,1,22050).decodeAudioData(encoded.slice(0)),count=Math.min(buffer.length,Math.round(59*22050));signal.throwIfAborted();
      windows.push({kind:"beat",startSec:0,channels:[mono(buffer,0,count)]});
      if(buffer.duration>59)windows.push({kind:"beat",startSec:buffer.duration-59,channels:[mono(buffer,Math.round((buffer.duration-59)*22050),count)]});
    }
    const buffer=await new OfflineAudioContext(2,1,44100).decodeAudioData(encoded.slice(0));signal.throwIfAborted();
    const span=958*1024/44100,starts=[0,span].filter(t=>t+span<=buffer.duration);
    for(let i=1;i<=3;i++){const start=buffer.duration-i*span;if(start>=2*span)starts.push(start);}
    for(const start of starts){const first=Math.round(start*44100),end=Math.min(buffer.length,first+958*1024);windows.push({kind:"vocal",startSec:start,channels:[buffer.getChannelData(0).slice(first,end),buffer.getChannelData(Math.min(1,buffer.numberOfChannels-1)).slice(first,end)]});}
    return{windows,mono:mono(buffer,0,buffer.length),rate:44100};
  }
  async function analyze(full,tail,signal,recording,media){
    if(!globalThis.metro?.featureRequest)throw Error("Automix models unavailable");
    const key=JSON.stringify(recording),identity=/^[A-Za-z0-9_-]{11}$/.test(recording?.id)?{id:recording.id,duration:full.duration}:null;
    if(cache.has(key)){const stored=cache.get(key);return{...stored,grid:tail?stored.beats.at(-1):stored.beats[0]};}
    let result,decoded;if(identity){const reply=await globalThis.metro.featureRequest({type:"automix.cache",payload:identity});if(reply.ok)result=reply.value;}
    signal.throwIfAborted();
    if(!result){
      endpointPromise ||= globalThis.metro.featureRequest({type:"automix.endpoint",payload:{}}).then(reply=>{if(!reply.ok)throw Error("Automix models unavailable");return reply.value.url;}).catch(error=>{endpointPromise=null;throw error;});
      const endpoint=await endpointPromise;signal.throwIfAborted();decoded=await decodeWindows(media,signal);
      let response;try{response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:pack(decoded.windows,identity),signal});}catch(error){endpointPromise=null;throw error;}
      if(!response.ok)throw Error("Automix model inference failed");result=await response.json();
    }
    const beats=(result.beats||[]).map(g=>g&&Number.isFinite(g.bpm)&&g.bpm>=40&&g.bpm<=220&&g.confidence>=.2&&g.downbeats?.length>=2&&g.beats.length<=1000&&g.downbeats.length<=1000&&g.beats.every(Number.isFinite)&&g.downbeats.every(Number.isFinite)?g:null);
    let energy={introEnd:result.introEnd,outroStart:result.outroStart};
    if(!Number.isFinite(energy.introEnd)||!Number.isFinite(energy.outroStart)){
      if(!decoded){const buffer=await new OfflineAudioContext(1,1,44100).decodeAudioData(await media.arrayBuffer());decoded={mono:mono(buffer,0,buffer.length),rate:44100};}
      signal.throwIfAborted();energy=await structure(decoded.mono,decoded.rate,beats[0]?.bpm);
      if(identity)await globalThis.metro.featureRequest({type:"automix.cache",payload:{...identity,structure:{introEnd:energy.introEnd,outroStart:energy.outroStart}}});
    }
    const stored={beats,vocals:(result.vocals||[]).filter(w=>Number.isFinite(w.startSec)&&Number.isFinite(w.fps)&&w.fps>0&&Array.isArray(w.curve)&&w.curve.length<=960&&w.curve.every(v=>Number.isFinite(v)&&v>=0&&v<=1)),version:result.version,...energy};
    signal.throwIfAborted();if(key){cache.set(key,stored);while(cache.size>120)cache.delete(cache.keys().next().value);}
    return{...stored,grid:tail?beats.at(-1):beats[0]};
  }
  return{analyze,pack,structure};
});
