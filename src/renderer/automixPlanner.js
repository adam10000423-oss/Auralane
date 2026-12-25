(function(root,factory){
  const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.AuralaneMixDecks=Object.assign(root.AuralaneMixDecks,api);
})(typeof window==="object"?window:globalThis,function(){
  "use strict";
  const RULES=Object.freeze({gridConfidence:.2,strongConfidence:.6,mediumConfidence:.45,loopBars:[4,2,1],vocalActive:.25,sungShare:.03,sungRun:.2,maskCoverage:.8,lyricGuard:.3,lyricLead:.15,lyricTail:.35,loudness:.6,minRms:.01,outSearch:60,inSearch:45,entryBars:4,exitBars:2,settleBars:2,bpmPerBar:2.5,minRampBars:2,maxRampBars:24,setupSeconds:15,fallbackSeconds:12,maxFilterBars:8,maxSlow:.1,maxFast:.25});
  // Original MIT implementation; loops require vocal coverage, never just loudness.
  function sungSpans(lyrics,duration){
    const timed=lyrics?.lines?.filter(line=>Number.isFinite(line.time)).sort((a,b)=>a.time-b.time),lines=timed?.filter(line=>line.text?.trim());
    if(!lyrics?.synced||lyrics.mvFallback||!lines||lines.length<8)return null;
    const spans=lines.map(line=>{const ends=(line.words||[]).map(word=>word.end).filter(Number.isFinite),explicit=ends.length?Math.max(...ends):line.end,next=timed.find(other=>other.time>line.time)?.time,end=Number.isFinite(explicit)&&explicit>line.time?explicit:Math.min(line.time+10,next??line.time+10);return[Math.max(0,line.time-RULES.lyricLead),Math.min(duration,end+RULES.lyricTail)];});
    return spans.some(([start,end])=>end<=start)||spans.at(-1)[1]<duration-60?null:spans;
  }
  function maskStats(windows,from,to){
    if(!(to>from))return null;let covered=0,sung=0,longest=0,run=0,last=-Infinity;
    for(const window of [...(windows||[])].sort((a,b)=>a.startSec-b.startSec)){
      if(!(window.fps>0)||!window.curve?.length)continue;
      const first=Math.max(0,Math.ceil((from-window.startSec)*window.fps)),end=Math.min(window.curve.length,Math.floor((to-window.startSec)*window.fps));
      for(let i=first;i<end;i++){const start=window.startSec+i/window.fps,stop=start+1/window.fps;if(start<last-1e-6)continue;if(start-last>1/window.fps+.0001)run=0;const length=stop-start;covered+=length;last=stop;
        if(window.curve[i]>RULES.vocalActive){sung+=length;run+=length;longest=Math.max(longest,run);}else run=0;
      }
    }
    return covered+1e-6>=(to-from)*RULES.maskCoverage?{share:sung/covered,longestRunSec:longest}:null;
  }
  function pick(a,outgoing,earliest=0){
    const {region,regionStart=0,bpm,offset,duration,sung}=a||{};
    if(!a?.trusted||a.musicVideo||!region||(!sung?.length&&!a.vocals?.length)||!Number.isFinite(bpm)||bpm<=0||!Number.isFinite(offset)||Number(a.confidence??1)<RULES.gridConfidence)return null;
    const beat=60/bpm,bar=beat*4,from=outgoing?Math.max(earliest,duration-RULES.outSearch,regionStart):regionStart,to=outgoing?Math.min(duration-.5,regionStart+region.duration-.1):Math.min(RULES.inSearch+4*bar,regionStart+region.duration-20),data=region.getChannelData(0);
    function rms(start,end){let sum=0,count=0;for(let i=Math.max(0,Math.floor((start-regionStart)*region.sampleRate)),stop=Math.min(data.length,Math.floor((end-regionStart)*region.sampleRate));i<stop;i+=16){sum+=data[i]**2;count++;}return count?Math.sqrt(sum/count):0;}
    for(const bars of [4,2,1]){
      const candidates=[];
      const boundaries=[];
      if(a.downbeats?.length>=bars+1)for(const start of a.downbeats){if(start<from)continue;const target=start+bars*bar,end=a.downbeats.reduce((best,t)=>Math.abs(t-target)<Math.abs(best-target)?t:best,a.downbeats[0]);if(Math.abs(end-target)<=beat/4&&end<=to)boundaries.push([start,end]);}
      if(!boundaries.length)for(let start=offset+Math.ceil((from-offset)/bar)*bar;start+bars*bar<=to;start+=bar)boundaries.push([start,start+bars*bar]);
      for(const [start,end]of boundaries){const localBar=(end-start)/bars,energy=Math.min(...Array.from({length:bars},(_,i)=>rms(start+i*localBar,start+(i+1)*localBar)));candidates.push({start,end,bars,energy});}
      const energies=candidates.map(value=>value.energy).sort((a,b)=>a-b),reference=energies[Math.floor(energies.length*.6)]||0;if(outgoing)candidates.reverse();
      for(const value of candidates){if(value.energy<=RULES.minRms||value.energy<reference*RULES.loudness)continue;
        if(sung?.length){if(sung.some(([start,end])=>start<value.end&&end>value.start-RULES.lyricGuard))continue;return{...value,checkedBy:"lyrics",vocal:0};}
        const mask=maskStats(a.vocals,value.start-beat,value.end);if(mask&&mask.share<=RULES.sungShare+1e-9&&mask.longestRunSec<=RULES.sungRun+1e-9)return{...value,checkedBy:"mask",vocal:mask.share};
      }
    }return null;
  }
  function plan(a,b,duration,_seconds=8,earliest=0){
    if(!a?.trusted||!b?.trusted)return null;
    const outgoing=pick(a,true,earliest),incoming=pick(b,false);if(!outgoing||!incoming)return null;
    const outgoingBpm=outgoing.bars*240/(outgoing.end-outgoing.start),nativeIncoming=incoming.bars*240/(incoming.end-incoming.start);
    const incomingBpm=[nativeIncoming,nativeIncoming/2,nativeIncoming*2].reduce((best,value)=>Math.abs(Math.log(value/outgoingBpm))<Math.abs(Math.log(best/outgoingBpm))?value:best),enterBeats=RULES.entryBars*4,rampBeats=Math.max(RULES.minRampBars,Math.min(RULES.maxRampBars,Math.ceil(Math.abs(outgoingBpm-incomingBpm)/RULES.bpmPerBar)))*4;
    const loopBeatsB=(incoming.end-incoming.start)*incomingBpm/60,beats=Math.round(Math.ceil((enterBeats+rampBeats+RULES.exitBars*4-1e-6)/loopBeatsB)*loopBeatsB),clock=[0],tempi=[];
    for(let i=0;i<=beats;i++){tempi.push(outgoingBpm+(incomingBpm-outgoingBpm)*Math.max(0,Math.min(1,(i-enterBeats+.5)/rampBeats)));if(i<beats)clock.push(clock[i]+60/tempi[i]);}
    const release=clock.at(-1);
    return{kind:"dj",start:outgoing.start,cue:incoming.start,outgoing,incoming,clock,tempi,enterBeats,rampBeats,beats,release,handoff:clock[enterBeats+rampBeats/2],seconds:release+RULES.settleBars*4*60/nativeIncoming,fromBpm:outgoingBpm,toBpm:incomingBpm,outgoingBpm,incomingBpm,rate:outgoingBpm/incomingBpm,loopBeatsA:outgoing.bars*4,loopBeatsB};
  }
  function transition(a,b,duration,{requestedBars=16,earliest=0}={}){
    const fallback={kind:"standard",start:Math.max(0,duration-RULES.fallbackSeconds),cue:Math.max(0,b?.introEnd||0),seconds:Math.min(duration,RULES.fallbackSeconds),rate:1,reason:"outgoing-grid-unavailable"};
    const valid=g=>g?.trusted&&Number.isFinite(g.bpm)&&g.bpm>0&&Number.isFinite(g.offset)&&Number(g.confidence??1)>=RULES.gridConfidence;
    if(!valid(a))return fallback;
    const beat=60/a.bpm,bar=beat*4,phrase=bar*8,incoming=valid(b),raw=incoming?a.bpm/b.bpm:1,rate=[raw,raw/2,raw*2].reduce((best,r)=>Math.abs(r-1)<Math.abs(best-1)?r:best),allowed=incoming&&rate>=1-RULES.maxSlow-1e-9&&rate<=1+RULES.maxFast+1e-9;
    const confidence=Math.min(Number(a.confidence??1),Number(b?.confidence??1));
    const maximum=allowed?(confidence>=RULES.strongConfidence?requestedBars:Math.min(requestedBars,confidence>=RULES.mediumConfidence?8:4)):Math.min(requestedBars,RULES.maxFilterBars);
    let bars=Math.max(1,maximum),seconds=bars*bar,start=a.offset+Math.floor(((a.outroStart??duration)-seconds-a.offset)/phrase)*phrase;
    start=Math.min(start,a.offset+Math.floor((duration-seconds-bar-a.offset)/phrase)*phrase);
    if(start<earliest)start=a.offset+Math.ceil((earliest-a.offset)/phrase)*phrase;
    const room=duration-.3-start;if(room<bar)return fallback;
    if(seconds>room){bars=Math.max(1,Math.floor(room/bar));seconds=bars*bar;}
    const anchor=incoming?b.offset:Math.min(b?.introEnd||0,1),full=allowed?anchor+Math.ceil((Math.max(b.introEnd||0,anchor)-anchor)/(32*60/b.bpm))*(32*60/b.bpm):anchor;
    return{kind:allowed?"smart":"filter",start,cue:allowed?Math.max(anchor,full-seconds*rate):anchor,seconds,rate:allowed?rate:1,bars,outgoingOffset:a.offset,beat,incomingBeat:incoming?60/b.bpm:beat,reason:allowed?"":incoming?"tempo-range":"incoming-grid-unavailable"};
  }
  function servo(history,error,rate,gain,now){
    if(now<(history.seekingUntil||0))return{};
    if(Math.abs(error)>.25){history.errors=[];history.seekingUntil=now+.3;return{seek:true};}
    const errors=history.errors||=[];errors.push(error);if(errors.length>5)errors.shift();
    const middle=[...errors].sort((a,b)=>a-b)[errors.length>>1],limit=gain<.3?.1:.03,nudge=Math.abs(middle)<.006?0:Math.max(-limit,Math.min(limit,middle*.8*(limit/.03)));
    return{rate:rate*(1+nudge)};
  }
  function beatAt(s,elapsed){const t=Math.max(0,Math.min(s.release,elapsed));let i=0;while(i+1<s.clock.length&&s.clock[i+1]<=t)i++;return i>=s.beats?s.beats:i+(t-s.clock[i])/(s.clock[i+1]-s.clock[i]);}
  function position(s,elapsed,incoming=true){if(incoming&&elapsed>=s.release)return s.incoming.end-s.cue+elapsed-s.release;return(beatAt(s,elapsed)%(incoming?s.loopBeatsB:s.loopBeatsA))*60/(incoming?s.incomingBpm:s.outgoingBpm);}
  function gains(s,elapsed){const enter=s.clock[s.enterBeats],ramp=s.clock[s.enterBeats+s.rampBeats],r=Math.max(0,Math.min(1,(elapsed-enter)/(ramp-enter)));return{incoming:elapsed<enter?.55*Math.max(0,elapsed/enter):.55+.45*r,outgoing:elapsed<enter?1:elapsed<ramp?1-.4*r:.6*Math.max(0,1-(elapsed-ramp)/(s.release-ramp))};}
  function start({context,destination,a,b,strategy:s,volume,onProgress,startAt=context.currentTime+.06}){
    const master=context.createGain(),level=context.createGain();master.gain.value=0;level.gain.value=volume();master.connect(level);level.connect(destination);const sources=[],nodes=[level],mixers=[];let stopped=false;
    master.gain.setValueAtTime(0,startAt);master.gain.linearRampToValueAtTime(1,startAt+.025);
    master.gain.setValueCurveAtTime(Float32Array.from({length:512},(_,i)=>{const f=gains(s,.025+i/511*(s.seconds-.025));return 1/Math.max(1,f.incoming+f.outgoing);}),startAt+.025,s.seconds-.025);
    try{for(const [analysis,nativeBpm,incoming,chosen]of [[a,s.outgoingBpm,false,s.outgoing],[b,s.incomingBpm,true,s.incoming]]){
      const source=context.createBufferSource(),stretch=new globalThis.AuralaneMixAudio.SoundTouchNode({context}),gain=context.createGain(),bass=context.createBiquadFilter(),filter=context.createBiquadFilter(),inputAt=startAt-(incoming?s.latencyB||0:s.latencyA||0);
      source.buffer=analysis.region;source.loop=true;source.loopStart=chosen.start-analysis.regionStart;source.loopEnd=chosen.end-analysis.regionStart;
      for(const parameter of [source.playbackRate,stretch.playbackRate])for(let i=0;i<s.clock.length;i++)parameter.setValueAtTime(s.tempi[i]/nativeBpm,inputAt+s.clock[i]);
      stretch.pitch.value=1;bass.type="lowshelf";bass.frequency.value=250;const swap=4*60/s.tempi[s.enterBeats+s.rampBeats/2];
      bass.gain.setValueAtTime(incoming?-18:0,startAt);bass.gain.setValueAtTime(incoming?-18:0,startAt+Math.max(0,s.handoff-swap/2));bass.gain.linearRampToValueAtTime(incoming?0:-18,startAt+s.handoff+swap/2);
      filter.type="highpass";filter.Q.value=.5;filter.frequency.setValueAtTime(20,startAt);if(!incoming){filter.frequency.setValueAtTime(20,startAt+s.clock[s.enterBeats+s.rampBeats]);filter.frequency.exponentialRampToValueAtTime(1500,startAt+s.release);}
      gain.gain.setValueCurveAtTime(Float32Array.from({length:512},(_,i)=>gains(s,i/511*s.seconds)[incoming?"incoming":"outgoing"]),startAt,s.seconds);
      source.connect(stretch);stretch.connect(bass);bass.connect(filter);filter.connect(gain);gain.connect(master);sources.push(source);nodes.push(stretch,bass,filter);mixers.push(gain);source.start(inputAt,chosen.start-analysis.regionStart);
      if(incoming){const continuation=context.createBufferSource();continuation.buffer=analysis.region;continuation.connect(stretch);continuation.start(inputAt+s.release,chosen.end-analysis.regionStart);source.stop(inputAt+s.release);sources.push(continuation);}else source.stop(inputAt+s.release);
    }}catch(error){cancel();throw error;}
    function cancel(){if(stopped)return;stopped=true;for(const source of sources){try{source.stop();}catch{}source.disconnect();}for(const node of [...nodes,...mixers,master])node.disconnect();for(const node of nodes)if(node.port)node.port.close();}
    function tick(){const elapsed=Math.max(0,context.currentTime-startAt),progress=Math.min(1,elapsed/s.seconds);level.gain.setTargetAtTime(volume(),context.currentTime,.02);const beat=beatAt(s,elapsed),bpm=s.tempi[Math.min(s.tempi.length-1,Math.floor(beat))];onProgress?.({progress,bpm,outgoing:position(s,elapsed,false),incoming:position(s,elapsed,true),elapsed});return{elapsed,progress,done:elapsed>=s.seconds};}
    return{tick,cancel,fadeOut(seconds=.025){level.gain.setTargetAtTime(0,context.currentTime,seconds/3);},startAt,endAt:startAt+s.seconds};
  }
  return{rules:RULES,sungSpans,maskStats,pick,plan,transition,servo,beatAt,position,gains,start};
});
