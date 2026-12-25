(function(root){
  "use strict";
  const registrations=new WeakMap(),latencies=new Map();
  async function measureLatency(sampleRate,rate){
    const key=`${sampleRate}|${rate.toFixed(4)}`;
    if(latencies.has(key))return latencies.get(key);
    const pending=(async()=>{
      const context=new OfflineAudioContext(2,sampleRate,sampleRate),source=context.createBufferSource(),buffer=context.createBuffer(2,Math.ceil(sampleRate*.5),sampleRate);
      for(let channel=0;channel<2;channel++)buffer.getChannelData(channel).fill(.25);
      await globalThis.AuralaneMixAudio.SoundTouchNode.register(context,new URL("automix-processor.generated.js",location.href).href);
      const stretch=new globalThis.AuralaneMixAudio.SoundTouchNode({context});
      try{source.buffer=buffer;source.playbackRate.value=rate;stretch.playbackRate.value=rate;stretch.pitch.value=1;source.connect(stretch);stretch.connect(context.destination);source.start(0);const rendered=await context.startRendering(),first=rendered.getChannelData(0).findIndex(value=>Math.abs(value)>1e-4);if(first<0)throw Error("Stretch latency measurement failed");return first/sampleRate;}
      finally{source.disconnect();stretch.disconnect();stretch.port.close();}
    })();
    latencies.set(key,pending);while(latencies.size>8)latencies.delete(latencies.keys().next().value);
    try{return await pending;}catch(error){latencies.delete(key);throw error;}
  }
  async function register(context,rate=1){
    if(!globalThis.AuralaneMixAudio?.SoundTouchNode)return Promise.reject(new Error("Time-stretch engine unavailable"));
    if(!registrations.has(context))registrations.set(context,globalThis.AuralaneMixAudio.SoundTouchNode.register(context,new URL("automix-processor.generated.js",location.href).href).catch(error=>{registrations.delete(context);throw error;}));
    await registrations.get(context);
    const [latencyA,latencyB]=await Promise.all([measureLatency(context.sampleRate,1),measureLatency(context.sampleRate,rate)]);
    return{latencyA,latencyB};
  }
  if(typeof module==="object"&&module.exports)module.exports={register,...require("./automixPlanner")};
  else root.AuralaneMixDecks={register};
})(typeof window==="object"?window:globalThis);
