(function(root){
  "use strict";
  let engine;
  function loadEngine(){
    if(root.Hls)return Promise.resolve(root.Hls);
    if(!engine)engine=new Promise((resolve,reject)=>{
      const script=document.createElement("script");script.src="hls.generated.js";
      const timer=setTimeout(()=>failed(),15000);
      function failed(){clearTimeout(timer);script.remove();engine=null;reject(new Error("HLS_ENGINE_UNAVAILABLE"));}
      script.onerror=failed;script.onload=()=>{clearTimeout(timer);root.Hls?resolve(root.Hls):failed();};document.head.append(script);
    });
    return engine;
  }
  function init({audio,onError=()=>{},onRecovery=()=>{},onRecovered=()=>{},onDiagnostic=()=>{},retryDelay=1000,stallTimeout=20000}){
    let session=null,generation=0;
    async function play(){let timer;try{await Promise.race([audio.play(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("SERVICE_PLAY_TIMEOUT")),30000);})]);}finally{clearTimeout(timer);}}
    const interrupted=()=>new DOMException("Playback replaced","AbortError");
    function current(s){return session===s&&s.generation===generation;}
    function cancel(){
      generation++;const old=session;session=null;
      if(old){clearTimeout(old.retryTimer);clearInterval(old.watchdog);old.rejectReady?.(interrupted());old.hls?.destroy();audio.pause();audio.removeAttribute("src");audio.load();}
      delete audio.dataset.serviceManaged;
    }
    function fail(s,error){
      if(!current(s))return;s.failed=true;s.wanted=false;clearTimeout(s.retryTimer);s.retryTimer=null;clearInterval(s.watchdog);s.rejectReady?.(error);s.rejectReady=null;s.hls?.destroy();s.hls=null;audio.pause();onError(error);
    }
    async function resume(){
      let s=session;if(!s)return false;
      if(s.failed){const expected=generation+1;try{await load(s.descriptor);s=session;}catch(error){if(session?.generation===expected)fail(session,error);return false;}}
      s.wanted=true;s.lastProgress=Date.now();
      try{if(s.retryTimer){clearTimeout(s.retryTimer);s.retryTimer=null;}if(s.hls&&s.stopped){s.stopped=false;s.hls.startLoad(-1);}await play();return current(s)&&s.wanted;}
      catch(error){if(current(s)&&s.wanted){if(error.name==="NotAllowedError")fail(s,error);else recover(s,error);}return false;}
    }
    function pause(){const s=session;if(!s)return;s.wanted=false;s.stopped=true;clearTimeout(s.retryTimer);s.retryTimer=null;s.hls?.stopLoad();audio.pause();}
    function recover(s,error){
      if(!current(s)||!s.wanted||s.retryTimer)return;
      if(s.retries>=3){fail(s,error);return;}
      s.wasRecovering=true;s.stableSince=0;const delay=retryDelay*2**s.retries++;onRecovery(s.retries);
      s.retryTimer=setTimeout(async()=>{
        s.retryTimer=null;if(!current(s)||!s.wanted)return;s.lastProgress=Date.now();
        try{
          if(s.hls){s.hls.startLoad(-1);}else{audio.src=s.descriptor.streamUrl;audio.load();}
          await play();
        }catch(next){recover(s,next);}
      },delay);
    }
    async function load(descriptor){
      cancel();const s={generation,descriptor,wanted:false,retries:0,mediaRetries:0,lastTime:0,lastProgress:Date.now(),stableSince:0};session=s;audio.dataset.serviceManaged="true";
      s.watchdog=setInterval(()=>{if(current(s)&&s.wanted&&!audio.seeking&&Date.now()-s.lastProgress>stallTimeout)recover(s,new Error("SERVICE_STREAM_STALLED"));},Math.min(1000,stallTimeout));
      try{
        if(descriptor.hls){
          const Hls=await loadEngine();if(!current(s))throw interrupted();
          if(Hls.isSupported()){
            const hls=s.hls=new Hls({enableWorker:true,maxBufferLength:30,maxMaxBufferLength:60,maxBufferSize:8*1024*1024,backBufferLength:15});
            for(const event of [Hls.Events.FRAG_LOADED,Hls.Events.BUFFER_APPENDED])hls.on(event,(_event,data)=>{if(current(s))onDiagnostic({event,bytes:data.payload?.byteLength,ready:audio.readyState});});
            await new Promise((resolve,reject)=>{
              const timer=setTimeout(()=>ready(new Error("HLS_MANIFEST_TIMEOUT")),20000);
              const ready=error=>{clearTimeout(timer);s.rejectReady=null;error?reject(error):resolve();};s.rejectReady=ready;
              hls.on(Hls.Events.MANIFEST_PARSED,()=>ready());
              hls.on(Hls.Events.ERROR,(_event,data)=>{
                if(!current(s))return;
                onDiagnostic({type:data.type,details:data.details,fatal:data.fatal,message:data.error?.message});
                if(!current(s)||!data.fatal)return;const error=new Error(data.details||"HLS_PLAYBACK_FAILED");
                if(s.rejectReady){ready(error);return;}
                if(!s.wanted)return;
                if(data.type===Hls.ErrorTypes.MEDIA_ERROR&&s.mediaRetries++<2){hls.recoverMediaError();return;}
                if(data.type===Hls.ErrorTypes.NETWORK_ERROR)recover(s,error);else fail(s,error);
              });
              hls.attachMedia(audio);hls.loadSource(descriptor.streamUrl);
            });
          }else if(audio.canPlayType("application/vnd.apple.mpegurl"))audio.src=descriptor.streamUrl;
          else throw new Error("HLS_NOT_SUPPORTED");
        }else audio.src=descriptor.streamUrl;
        if(!current(s))throw interrupted();return true;
      }catch(error){if(current(s)){s.failed=true;s.wanted=false;clearInterval(s.watchdog);s.hls?.destroy();s.hls=null;}throw error;}
    }
    const progress=()=>{const s=session;if(!s||audio.currentTime===s.lastTime)return;s.lastTime=audio.currentTime;s.lastProgress=Date.now();if(s.wasRecovering){s.wasRecovering=false;onRecovered();}if(!s.stableSince)s.stableSince=Date.now();if(Date.now()-s.stableSince>30000){s.retries=0;s.mediaRetries=0;}};
    const failed=()=>{const s=session;if(s&&!s.hls)recover(s,new Error("SERVICE_STREAM_FAILED"));};
    const ended=()=>{if(session?.descriptor.live)recover(session,new Error("SERVICE_STREAM_ENDED"));};
    audio.addEventListener("timeupdate",progress);audio.addEventListener("error",failed);audio.addEventListener("ended",ended);
    return {load,resume,pause,cancel,active:()=>Boolean(session),live:()=>Boolean(session?.descriptor.live),wantsPlayback:()=>Boolean(session?.wanted),getState:()=>({active:Boolean(session),hls:Boolean(session?.hls),wanted:Boolean(session?.wanted),retries:session?.retries||0,recovering:Boolean(session?.retryTimer)}),destroy(){cancel();audio.removeEventListener("timeupdate",progress);audio.removeEventListener("error",failed);audio.removeEventListener("ended",ended);}};
  }
  root.AuralaneServicePlayback={init};
})(typeof window!=="undefined"?window:globalThis);
