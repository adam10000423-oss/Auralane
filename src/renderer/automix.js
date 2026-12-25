(function (root, factory) {
  const api = factory(); if (typeof module === "object" && module.exports) module.exports = api; else root.AuralaneAutomix = api;
})(typeof window === "object" ? window : globalThis, function () {
  "use strict";
  const curve = (incoming, count = 128) => Float32Array.from({ length: count }, (_, i) => incoming ? Math.sin(i / (count - 1) * Math.PI / 2) : Math.cos(i / (count - 1) * Math.PI / 2));
  function bounded(task, signal, milliseconds = 6000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Audio analysis timed out")), milliseconds);
      const aborted = () => finish(signal.reason || new Error("Audio analysis canceled"));
      function finish(error, value) { clearTimeout(timer); signal.removeEventListener("abort", aborted); error ? reject(error) : resolve(value); }
      signal.addEventListener("abort", aborted, { once: true });
      Promise.resolve(task).then(value => finish(null, value), error => finish(error));
      if (signal.aborted) aborted();
    });
  }
  function plan(a, b, duration, seconds, range=[.97,1.03]) {
    const standard = { kind: "standard", start: duration - seconds, cue: 0, seconds, rate: 1 };
    if (!a?.trusted || !b?.trusted || duration < 45 || !Number.isFinite(a.bpm) || !Number.isFinite(b.bpm) || !Number.isFinite(a.offset) || !Number.isFinite(b.offset)) return standard;
    let rate = a.bpm / b.bpm; if (rate < range[0] || rate > range[1]) return standard;
    const beat = 60 / a.bpm, bars = Math.max(1, Math.floor(seconds / beat / 4)), fade = Math.min(12, bars * 4 * beat);
    const first = Math.max(duration - 16, a.offset + Math.floor((duration - fade - a.offset) / beat) * beat);
    return { kind: "smart", start: first, cue: Math.max(0, b.offset), seconds: Math.min(fade, duration - first), rate, outgoingOffset: a.offset, beat, incomingBeat: 60 / b.bpm };
  }
  function init(o) {
    const audio = o.audio, cache = new Map(),mediaCache=new Map(),mediaUrls=new Map();
    function pruneMedia(){for(const [url,id]of mediaUrls)if(id!==o.state.currentTrack?.id){URL.revokeObjectURL(url);mediaUrls.delete(url);}}
    function preparedMedia(current){
      if(!current.media)return current.playback;
      if(!current.mediaUrl){current.mediaUrl=URL.createObjectURL(current.media);mediaUrls.set(current.mediaUrl,current.playback.resolvedTrackId||current.next.id);}
      return{...current.playback,streamUrl:current.mediaUrl};
    }
    let lead=null,leadSource=null,leadGain=null,leadFilter=null,tailFilter=null,leadBass=null,tailBass=null,leadHigh=null,tailHigh=null,rateTimer=null;
    let mixStarted=0,mixHandoff=0,mixLength=0,analysisError="";
    let key = "", revision = 0, prep = null, preparing = false, preparingPair = null, transitioning = false, handingOver = false, expected = "", tail = null, tailSource = null, tailGain = null, timer = null, controller = null, disposed = false, cooldown = 0, decks = null, internalSeek = null, loopRestore = null, phase = "idle", fallbackReason = "";
    const phrases = {
      en: ["Transition", "Off", "Crossfade", "Automix", "Beat-aligned transition", "Crossfade transition"],
      "zh-TW": ["歌曲銜接", "關閉", "淡入淡出", "智慧銜接", "拍點對齊銜接", "淡入淡出銜接"],
      "zh-CN": ["歌曲衔接", "关闭", "淡入淡出", "智能衔接", "拍点对齐衔接", "淡入淡出衔接"],
      ja: ["曲のつなぎ", "オフ", "クロスフェード", "Automix", "ビート同期", "クロスフェード中"],
      ko: ["곡 전환", "끄기", "크로스페이드", "Automix", "비트 동기화 전환", "크로스페이드 전환"]
    };
    const t = () => phrases[o.state.settings.language] || phrases.en;
    const text=source=>window.AURALANE_COMPONENT_I18N?.[o.state.settings.language]?.[source]||source;
    const unavailable = {
      en:{mv:"Unavailable during MV playback",room:"Unavailable during shared-room playback",source:"Unavailable for this audio source",speed:"Unavailable at this playback speed",silence:"Unavailable while silence skipping is enabled"},
      "zh-TW":{mv:"MV 播放中暫不可用",room:"一起聽播放中暫不可用",source:"此音源暫不支援混音",speed:"目前播放速度不支援混音",silence:"略過靜音啟用時暫不可用"},
      "zh-CN":{mv:"MV 播放中暂不可用",room:"一起听播放中暂不可用",source:"此音源暂不支持混音",speed:"当前播放速度不支持混音",silence:"跳过静音启用时暂不可用"},
      ja:{mv:"MV 再生中は利用できません",room:"ルーム再生中は利用できません",source:"この音源では利用できません",speed:"現在の再生速度では利用できません",silence:"無音スキップ中は利用できません"},
      ko:{mv:"MV 재생 중에는 사용할 수 없습니다",room:"방 재생 중에는 사용할 수 없습니다",source:"이 음원에서는 사용할 수 없습니다",speed:"현재 재생 속도에서는 사용할 수 없습니다",silence:"무음 건너뛰기 중에는 사용할 수 없습니다"}
    };
    const mode = () => o.state.settings.automixMode || (o.state.settings.crossfadeSeconds ? "standard" : "off");
    function blocked() { return mode() === "off" || o.state.repeatMode === "one" || o.blocked() || !o.state.playing || audio.paused || audio.seeking || audio.muted || (o.state.settings.dspSpeed || 1) !== 1 || o.state.settings.skipSilence || !Number.isFinite(audio.duration) || audio.duration < 30 || /\b(podcast|audiobook|live|concert)\b/i.test(o.state.currentTrack?.title || ""); }
    const setting = document.createElement("label"); setting.className = "settings-field"; setting.dataset.i18nSkip = "";
    const label = document.createElement("strong"), select = document.createElement("select");
    for (const value of ["off", "standard", "smart", "dj"]) { const option = document.createElement("option"); option.value = value; select.append(option); }
    const status = document.createElement("output"); status.className = "muted"; status.setAttribute("aria-live", "polite");
    setting.append(label, select, status); document.getElementById("settingsCrossfade")?.closest(".settings-field")?.before(setting);
    const indicator = document.createElement("button"); indicator.type = "button"; indicator.className = "automix-status"; indicator.hidden = true; indicator.dataset.i18nSkip = ""; indicator.title = "Automix"; indicator.setAttribute("aria-expanded", "false"); document.querySelector(".player")?.append(indicator);
    const monitor = document.createElement("div"); monitor.className = "automix-monitor"; monitor.hidden = true; monitor.dataset.i18nSkip = ""; monitor.setAttribute("role", "dialog"); monitor.ariaLabel = "Automix";
    const heading = document.createElement("strong"), close = document.createElement("button"), cards = document.createElement("div"), meter = document.createElement("progress"), detail = document.createElement("output");
    heading.textContent = "Automix"; close.type = "button"; close.className = "secondary icon-only";
    if (o.setIconButton) o.setIconButton(close, "close", "Close"); else { close.textContent = "X"; close.ariaLabel = "Close"; }
    cards.className = "automix-decks"; meter.max = 1; meter.value = 0;
    monitor.append(heading, close, cards, meter, detail); document.body.append(monitor);
    indicator.addEventListener("click", () => {
      monitor.hidden = !monitor.hidden; indicator.setAttribute("aria-expanded", String(!monitor.hidden));
      if (!monitor.hidden && document.getElementById("compactMorePanel")?.hidden === false) document.querySelector(".compact-more-button")?.click();
    });
    close.addEventListener("click", () => { monitor.hidden = true; indicator.setAttribute("aria-expanded", "false"); });
    function placeIndicator() {
      const compact = document.body.classList.contains("compact-player") && document.getElementById("compactMorePanel");
      indicator.classList.toggle("automix-menu-button", Boolean(compact));
      const parent = compact || document.querySelector(".player");
      if (parent && indicator.parentElement !== parent) parent.append(indicator);
    }
    function refresh() {
      placeIndicator();
      label.textContent = t()[0]; select.setAttribute("aria-label", t()[0]); select.value = mode();
      [...select.options].forEach((option, i) => { option.textContent = i === 3 ? "Automix DJ" : i === 2 ? ({"zh-TW":"拍點對齊","zh-CN":"节拍对齐",ja:"ビート同期",ko:"비트 동기화"}[o.state.settings.language] || "Beat matching") : t()[i + 1]; });
    }
    select.addEventListener("change", () => { cancel(); o.state.settings.automixMode = select.value; if (select.value !== "off" && !o.state.settings.crossfadeSeconds) o.state.settings.crossfadeSeconds = 6; o.save(); o.syncSettings(); refresh(); });
    function disposeTail() {
      if (tail) { tail.pause(); tail.removeAttribute("src"); tail.load(); }
      tailSource?.disconnect(); tailGain?.disconnect(); tail = null; tailSource = null; tailGain = null;
      if(lead){lead.pause();lead.removeAttribute("src");lead.load();}
      for(const node of [leadSource,leadGain,leadFilter,leadBass,tailFilter,tailBass,leadHigh,tailHigh])node?.disconnect();
      lead=null;leadSource=null;leadGain=null;leadFilter=null;leadBass=null;tailFilter=null;tailBass=null;leadHigh=null;tailHigh=null;
    }
    function cancel({settle=true}={}) {
      if(settle&&decks&&prep?.strategy.kind==="dj"&&(o.graph(false)?.context.currentTime||0)>=mixStarted){
        const incomingId=prep.playback.resolvedTrackId||prep.next.id,incoming=o.state.currentTrack?.id===incomingId,outgoing=o.state.currentTrack?.id===prep.outgoing.id;
        if(incoming||outgoing){const elapsed=Math.max(0,(o.graph(false)?.context.currentTime||0)-mixStarted),base=incoming?prep.strategy.cue:prep.strategy.start;audio.currentTime=base+window.AuralaneMixDecks.position(prep.strategy,elapsed,incoming);}
      }
      if(settle&&transitioning&&!decks&&prep){const incoming=o.state.currentTrack?.id===(prep.playback.resolvedTrackId||prep.next.id),clock=incoming?lead:tail;if(clock&&!audio.seeking)audio.currentTime=clock.currentTime;}
      mixProgress(false);
      clearInterval(rateTimer);rateTimer=null;
      mixStarted=0;mixHandoff=0;mixLength=0;
      analysisError="";
      revision++; controller?.abort(); controller = null; preparing = false; preparingPair = null; prep = null; key = ""; expected = ""; transitioning = false; handingOver = false; phase = "idle"; fallbackReason = ""; status.textContent = "";
      if (timer) clearInterval(timer); timer = null; decks?.cancel(); decks = null; internalSeek = null; disposeTail(); monitor.hidden = true; indicator.setAttribute("aria-expanded", "false");
      const graph = o.graph(false); if (graph) { graph.gain.gain.cancelScheduledValues(graph.context.currentTime); graph.gain.gain.setValueAtTime(1, graph.context.currentTime); }
      audio.playbackRate = o.state.settings.dspSpeed || 1; indicator.hidden = true;
      if(loopRestore!==null){audio.loop=loopRestore;loopRestore=null;}
      pruneMedia();
    }
    let mixExitTimer = null;
    function mixProgress(active, bpm = 120, beatPhase = null) {
      const body=document.body,bar=document.getElementById("seekBar");
      clearTimeout(mixExitTimer);
      const wasActive=body.classList.contains("automix-blending");
      if(wasActive!==active)body.classList.toggle("automix-blending",active);
      if(!active){
        bar?.removeAttribute("aria-description");
        if(wasActive||body.classList.contains("automix-settling")){
          body.classList.add("automix-settling");
          mixExitTimer=setTimeout(()=>{body.classList.remove("automix-settling");body.style.removeProperty("--mix-beat");body.style.removeProperty("--mix-beat-delay");},900);
        }
        return;
      }
      body.classList.remove("automix-settling");
      const beat=60/Math.max(40,Math.min(240,bpm||120)),context=o.graph(false)?.context;
      body.style.setProperty("--mix-beat",`${beat}s`);
      body.style.setProperty("--mix-beat-delay",`${-(beatPhase===null?(context?.currentTime||0)%beat:beatPhase*beat)}s`);
      bar?.setAttribute("aria-description",({"zh-TW":"混音中","zh-CN":"混音中",ja:"ミックス中",ko:"믹싱 중"})[o.state.settings.language]||"Mixing");
    }
    async function analyze(url, duration, tailWindow, signal, trackId,variant) {
      const mediaKey = `${trackId || url}|${tailWindow}|${variant||o.state.settings?.quality||"auto"}`,modelMode=Boolean(window.AuralaneAutomixModels&&mode()==="dj"),cacheKey=mediaKey+(modelMode?"|beat-this-final0-v1":"|legacy"); if (cache.has(cacheKey)) return cache.get(cacheKey);
      if (duration > 480 || o.state.performancePolicy?.lowPower || !window.AuralaneBeatDetector) return null;
      phase = tailWindow ? "download-outgoing" : "download-incoming";
      const limit = 20 * 1024 ** 2;
      const held=mediaCache.get(mediaKey),response = held?new Response(held,{headers:{"Content-Type":held.type}}):await fetch(url, { signal, headers: { Range: `bytes=0-${limit - 1}` } });
      const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit
        || response.status === 206 && (!range || Number(range[1]) !== 0 || Number(range[2]) + 1 !== Number(range[3]) || Number(range[3]) > limit)) {
        await response.body?.cancel(); throw new Error("Analysis unavailable");
      }
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 20 * 1024 ** 2) { await response.body.cancel().catch(() => {}); throw new Error("Analysis size limit"); } chunks.push(chunk); }
      signal.throwIfAborted();
      const buffer = new Uint8Array(bytes); let byteOffset = 0; for (const chunk of chunks) { buffer.set(chunk, byteOffset); byteOffset += chunk.length; }
      const media=held||new Blob([buffer],{type:response.headers.get("content-type")||"application/octet-stream"});mediaCache.set(mediaKey,media);while(mediaCache.size>2)mediaCache.delete(mediaCache.keys().next().value);
      if(prep&&preparingPair?.next===trackId&&lead){prep.media=media;lead.src=preparedMedia(prep).streamUrl;lead.load();}
      // Keep full-band stereo PCM for playback; the beat detector gets its own mono analysis buffer.
      phase = tailWindow ? "decode-outgoing" : "decode-incoming";
      const playbackContext=new OfflineAudioContext(2,1,48000),full=await bounded(playbackContext.decodeAudioData(buffer.buffer),signal);
      signal.throwIfAborted();if(full.duration>480)return null;
      if(modelMode){
        phase="models";
        status.textContent=({"zh-TW":"分析拍點與人聲中…","zh-CN":"分析节拍与人声中…",ja:"ビートとボーカルを解析中…",ko:"박자 및 보컬 분석 중…"})[o.state.settings.language]||"Analyzing beats and vocals…";
        const model=await bounded(window.AuralaneAutomixModels.analyze(full,tailWindow,signal,{id:trackId,variant:variant||o.state.settings.quality||"auto",duration:full.duration},media),signal,180000);
        signal.throwIfAborted();
        const grid=model.grid,regionStart=tailWindow?Math.max(0,full.duration-65):0,first=Math.floor(regionStart*full.sampleRate),frames=Math.min(full.length-first,Math.ceil((tailWindow?65:85)*full.sampleRate));
        const region=playbackContext.createBuffer(Math.min(2,full.numberOfChannels),frames,full.sampleRate);
        for(let channel=0;channel<region.numberOfChannels;channel++)region.copyToChannel(full.getChannelData(channel).subarray(first,first+frames),channel);
        const result={bpm:grid?.bpm,offset:grid?.downbeats?.[0],confidence:grid?.confidence||0,downbeats:grid?.downbeats||[],vocals:model.vocals,region,regionStart,duration:full.duration,media,trusted:Boolean(grid),analysisSource:"beat-this-final0",modelVersion:model.version,introEnd:model.introEnd,outroStart:model.outroStart};
        cache.set(cacheKey,result);while(cache.size>2)cache.delete(cache.keys().next().value);return result;
      }
      // 24000 is divisible by four, avoiding fractional indices in the detector's quarter-second skip.
      const context=new OfflineAudioContext(1,Math.ceil(full.duration*24000),24000),analysisSource=context.createBufferSource();analysisSource.buffer=full;analysisSource.connect(context.destination);analysisSource.start(0);
      let decoded;try{decoded=await bounded(context.startRendering(),signal);}finally{analysisSource.disconnect();}
      signal.throwIfAborted();
      const start = tailWindow ? Math.max(0, decoded.duration - 48) : 0;
      const size = Math.min(14, (decoded.duration - start) / 3);
      if (size < 8) return null;
      phase = tailWindow ? "beats-outgoing" : "beats-incoming";
      const windows = [];
      async function measure(at) {
        try {
          const guess = await bounded(window.AuralaneBeatDetector.guess(decoded, at, size), signal);
          if (Number.isFinite(guess.tempo || guess.bpm)) windows.push({ ...guess, start: at });
        } catch { signal.throwIfAborted(); }
      }
      const agreement=()=>windows.flatMap((a,index)=>windows.slice(index+1).map(b=>({a,b,delta:Math.abs((a.tempo||a.bpm)-(b.tempo||b.bpm))}))).sort((a,b)=>a.delta-b.delta)[0];
      for(let index=0;index<3;index++)await measure(start+index*size);
      let pair=agreement();
      // Vocal intros and sparse outros often have no usable grid. Search one more phrase only on failure.
      if((!pair||pair.delta>=1.5)&&decoded.duration>90){
        const extraStart=tailWindow?Math.max(0,start-42):start+3*size;
        for(let index=0;index<3;index++){const at=extraStart+index*size;if(at+size<=decoded.duration)await measure(at);}
        pair=agreement();
      }
      if (!pair || pair.delta >= 1.5) return null;
      signal.throwIfAborted();
      const bpm = ((pair.a.tempo || pair.a.bpm) + (pair.b.tempo || pair.b.bpm)) / 2, offset = pair.a.start + pair.a.offset, beat = 60 / bpm;
      let loopStart = offset;
      if (tailWindow) {
        const data = decoded.getChannelData(0), candidates = [];
        for (let at = offset; at + beat * 8 <= decoded.duration - .1; at += beat * 4) {
          let energy = 0, minimum = Infinity;
          for (let bar = 0; bar < 2; bar++) {
            let sum = 0;
            for (let sample = 0; sample < 512; sample++) { const value = data[Math.floor((at + (bar + sample / 512) * beat * 4) * decoded.sampleRate)] || 0; sum += value * value; }
            energy += sum; minimum = Math.min(minimum, sum);
          }
          candidates.push({ at, energy, minimum });
        }
        const maximum = Math.max(0, ...candidates.map(value => value.energy));
        loopStart = candidates.filter(value => value.energy >= maximum * .3 && value.minimum >= maximum * .1).at(-1)?.at ?? offset;
      }
      const frames = Math.min(Math.round(beat * 8 * decoded.sampleRate), decoded.length - Math.round(loopStart * decoded.sampleRate));
      let loop = null;
      if (Number.isFinite(frames) && frames > decoded.sampleRate && loopStart >= 0) {
        loop = context.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
        const first = Math.round(loopStart * decoded.sampleRate);
        for (let channel = 0; channel < decoded.numberOfChannels; channel++) loop.copyToChannel(decoded.getChannelData(channel).subarray(first, first + frames), channel);
      }
      const regionStart=tailWindow?Math.max(0,full.duration-65):0,regionFrames=Math.min(full.length-Math.floor(regionStart*full.sampleRate),Math.ceil((tailWindow?65:85)*full.sampleRate));
      const region=playbackContext.createBuffer(Math.min(2,full.numberOfChannels),regionFrames,full.sampleRate);
      for(let channel=0;channel<region.numberOfChannels;channel++)region.copyToChannel(full.getChannelData(channel).subarray(Math.floor(regionStart*full.sampleRate),Math.floor(regionStart*full.sampleRate)+regionFrames),channel);
      const result = { bpm, offset, loopStart, loop, region,regionStart,duration:decoded.duration,media,trusted: true };
      cache.set(cacheKey, result); while (cache.size > 2) cache.delete(cache.keys().next().value); return result;
    }
    async function prepare(signature, next, seconds) {
      preparing = true; phase = "resolve"; key = signature; const token = revision; const abort = new AbortController(); controller = abort;
      preparingPair = { current: o.state.currentTrack?.id, next: next.id };
      status.textContent = text("Preparing transition…");
      try {
        const source = audio.currentSrc, duration = audio.duration, playback = await bounded(o.resolve(next), abort.signal, 15000);
        if (token !== revision || !playback?.streamUrl || playback.mode === "webview") return;
        const graph = o.graph(true); if (!graph) return;
        const current = { signature, next, playback, strategy: mode()==="dj"?window.AuralaneMixDecks.transition(null,null,duration):plan(null, null, duration, seconds), a: null, b: null, outgoing: { ...o.state.currentTrack } };
        tail = new Audio(); tail.crossOrigin = audio.crossOrigin || null; tail.preload = "auto"; tail.src = source;
        tailSource = graph.context.createMediaElementSource(tail); tailGain = graph.context.createGain(); tailGain.gain.value = 0;
        tailFilter=graph.context.createBiquadFilter();tailFilter.type="highpass";tailFilter.frequency.value=30;
        tailBass=graph.context.createBiquadFilter();tailBass.type="lowshelf";tailBass.frequency.value=250;
        tailHigh=graph.context.createBiquadFilter();tailHigh.type="highshelf";tailHigh.frequency.value=4000;
        tailSource.connect(tailFilter);tailFilter.connect(tailBass);tailBass.connect(tailHigh);tailHigh.connect(tailGain);tailGain.connect(graph.destination);
        lead=new Audio();lead.crossOrigin=audio.crossOrigin||null;lead.preload="auto";lead.src=playback.streamUrl;
        leadSource=graph.context.createMediaElementSource(lead);leadGain=graph.context.createGain();leadGain.gain.value=0;
        leadFilter=graph.context.createBiquadFilter();leadFilter.type="lowpass";leadFilter.frequency.value=20000;
        leadBass=graph.context.createBiquadFilter();leadBass.type="lowshelf";leadBass.frequency.value=250;
        leadHigh=graph.context.createBiquadFilter();leadHigh.type="highshelf";leadHigh.frequency.value=4000;
        leadSource.connect(leadFilter);leadFilter.connect(leadBass);leadBass.connect(leadHigh);leadHigh.connect(leadGain);leadGain.connect(graph.destination);lead.load();
        tail.addEventListener("loadedmetadata", () => { if (token === revision && tail) tail.currentTime = Math.max(0, current.strategy.start - 1); }, { once: true }); tail.load();
        // A playable fallback exists before optional analysis; its timeout must not cancel the join.
        prep = current; phase = "ready"; fallbackReason = "analysis-pending";
        status.textContent = text("Crossfade ready");
        let a = null, b = null;
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(mode()==="dj"?360000:30000)]);
        if (["smart", "dj"].includes(mode())) {
          try { a = await analyze(source, duration, true, signal, current.outgoing.id,audio.dataset.playbackItag); b = await analyze(playback.streamUrl, Number(next.lengthSeconds || next.durationSeconds) || 240, false, signal, next.id,playback.itag); }
          catch (error) { if (token === revision) {fallbackReason = signal.aborted ? "analysis-timeout" : "analysis-unavailable";analysisError=String(error?.message||error).replace(/https?:\/\/\S+/g,"[redacted]").slice(0,160);} }
        }
        if (token !== revision || abort.signal.aborted || disposed || transitioning || prep !== current) return;
        current.media=b?.media||mediaCache.get(`${next.id}|false|${playback.itag||o.state.settings.quality||"auto"}`);
        let strategy = mode()==="dj" ? window.AuralaneMixDecks.transition(a,b,duration,{requestedBars:Number(o.state.settings.automixBars)||16,earliest:audio.currentTime+2}) : mode()==="smart"?plan(a,b,duration,seconds):plan(null,null,duration,seconds);
        if (mode() === "dj" && window.AuralaneMixDecks) {
          if(a&&b&&o.lyrics){
            phase="vocal-coverage";
            try{const lyrics=await bounded(Promise.all([o.lyrics(current.outgoing,a.duration),o.lyrics(next,b.duration)]),signal,8000);a={...a,sung:window.AuralaneMixDecks.sungSpans(lyrics[0],a.duration)};b={...b,sung:window.AuralaneMixDecks.sungSpans(lyrics[1],b.duration)};}catch{fallbackReason="vocal-coverage-unavailable";}
          }
          const dj = window.AuralaneMixDecks.plan(a, b, duration, seconds,audio.currentTime+window.AuralaneMixDecks.rules.setupSeconds);
          if (dj) { try { phase = "worklet"; const latency=await bounded(window.AuralaneMixDecks.register(graph.context,dj.rate), signal); strategy = {...dj,...latency}; } catch { fallbackReason = "worklet-unavailable"; } }
          else if(a&&b)fallbackReason="safe-loop-unavailable";
        }
        if (token !== revision || abort.signal.aborted || disposed || transitioning || prep !== current) return;
        current.a = a; current.b = b; current.strategy = strategy; phase = "ready";
        if(current.media&&lead){lead.src=preparedMedia(current).streamUrl;lead.load();}
        current.coverage=mode()==="dj"?{outgoing:Boolean(a?.sung),incoming:Boolean(b?.sung),outgoingLoop:window.AuralaneMixDecks.pick(a,true,audio.currentTime+15),incomingLoop:window.AuralaneMixDecks.pick(b,false),sampleRateA:a?.region?.sampleRate,sampleRateB:b?.region?.sampleRate,confidenceA:a?.confidence,confidenceB:b?.confidence,sourceA:a?.analysisSource,sourceB:b?.analysisSource,error:analysisError}:null;
        fallbackReason = mode()==="dj"&&strategy.kind!=="dj" ? (fallbackReason||"safe-loop-unavailable") : !["smart", "dj"].includes(mode()) || strategy.kind !== "standard" ? "" : fallbackReason === "analysis-pending" ? "beat-grid-unavailable" : fallbackReason;
        status.textContent = text(strategy.kind === "dj" ? "Automix DJ · Ready" : strategy.kind === "smart" ? "Beat matching · Ready" : "Crossfade ready");
      } catch { if (token === revision) { phase = "unavailable"; fallbackReason = "stream-unavailable"; cooldown = performance.now() + 15000; } }
      finally { if (token === revision) { preparing = false; preparingPair = null; } }
    }
    async function transition() {
      if (!prep || !tail || transitioning) return;
      if(prep.strategy.kind==="dj"&&prep.strategy.start-audio.currentTime<Math.max(prep.strategy.latencyA||0,prep.strategy.latencyB||0)+.025){prep.strategy=plan(prep.a,prep.b,audio.duration,Math.min(12,Number(o.state.settings.crossfadeSeconds)||6),[.9,1.25]);fallbackReason="late-loop-setup";if(audio.currentTime<prep.strategy.start)return;}
      if(prep.strategy.kind!=="dj"&&(tail.readyState<2||!lead||lead.readyState<2))return;
      const token = revision, current = prep, graph = o.graph(true); if (!graph) return;
      if(preparing)controller?.abort();
      transitioning = true; expected = current.playback.resolvedTrackId || current.next.id;
      phase = "handoff";
      try {
        if(current.strategy.kind==="dj"){
          expected=current.outgoing.id;
          await transitionDJ(current,graph,token);
          return;
        }
        expected=current.outgoing.id;
        await transitionBlend(current,graph,token);
      } catch { if (token === revision) { cancel(); fallbackReason = "transition-unavailable"; cooldown = performance.now() + 15000; } }
    }
    async function transitionBlend(current,graph,token){
      if(!lead||lead.readyState<2)throw Error("Incoming audio not buffered");
      handingOver=true;
      tail.currentTime=audio.currentTime;tail.volume=audio.volume;tail.muted=audio.muted;
      lead.currentTime=current.strategy.cue;lead.volume=audio.volume;lead.muted=audio.muted;lead.preservesPitch=true;lead.playbackRate=current.strategy.rate;
      const asked=graph.context.currentTime;await Promise.all([tail.play(),lead.play()]);if(token!==revision)return;
      const took=graph.context.currentTime-asked,latency=took>0&&took<1?.06+took*.5:.12,lock={errors:[],seekingUntil:0};
      function phaseTarget(clock){const s=current.strategy,phase=((tail.currentTime-s.outgoingOffset)%s.beat+s.beat)%s.beat/s.beat,beat=Math.max(0,Math.round((clock.currentTime-s.cue)/s.incomingBeat-phase));return s.cue+(beat+phase)*s.incomingBeat;}
      if(current.strategy.kind==="smart"){
        const target=phaseTarget(lead);
        if(Math.abs(lead.currentTime-target)>.015)await new Promise(resolve=>{const done=()=>{clearTimeout(deadline);lead?.removeEventListener("seeked",done);resolve();},deadline=setTimeout(done,1000);lead.addEventListener("seeked",done,{once:true});lead.currentTime=target;});
      }
      if(token!==revision)return;if(audio.paused||!lead||lead.readyState<2)throw Error("Prepared blend was interrupted");
      const length=Math.max(.2,Math.min(current.strategy.seconds,tail.duration-tail.currentTime)),start=graph.context.currentTime;
      mixStarted=start;mixHandoff=length/2;mixLength=length;
      graph.gain.gain.setValueAtTime(0,start);tailGain.gain.setValueAtTime(1,start);handingOver=false;
      const fader=(incoming,p)=>{const a=Math.sin(p*Math.PI/2),b=Math.cos(p*Math.PI/2);return(incoming?a:b)/Math.max(1,a+b);};
      tailGain.gain.setValueCurveAtTime(Float32Array.from({length:256},(_,i)=>fader(false,i/255)),start,length);
      leadGain.gain.setValueCurveAtTime(Float32Array.from({length:256},(_,i)=>fader(true,i/255)),start,length);
      placeIndicator();indicator.textContent=t()[current.strategy.kind==="smart"?4:5];indicator.hidden=false;phase="mixing";mixProgress(true,current.a?.bpm||120);
      if(current.strategy.kind==="filter"){
        tailFilter.frequency.setValueAtTime(20,start);tailFilter.frequency.exponentialRampToValueAtTime(1800,start+length);
        leadFilter.frequency.setValueAtTime(350,start);leadFilter.frequency.exponentialRampToValueAtTime(20000,start+length);
      }
      if(current.strategy.kind!=="standard"){
        const cut=current.strategy.kind==="filter"||current.strategy.bars>=8?-12:-6;
        const swap=Math.min(length/2,4*60/(current.a?.bpm||120)),middle=start+length/2;
        leadBass.gain.setValueAtTime(cut,start);leadBass.gain.setValueAtTime(cut,middle-swap/2);leadBass.gain.linearRampToValueAtTime(0,middle+swap/2);
        tailBass.gain.setValueAtTime(0,start);tailBass.gain.setValueAtTime(0,middle-swap/2);tailBass.gain.linearRampToValueAtTime(cut,middle+swap/2);
      }
      if(current.strategy.kind==="smart"){
        tailHigh.gain.setValueAtTime(0,start);tailHigh.gain.linearRampToValueAtTime(-8,start+length);
        leadHigh.gain.setValueAtTime(-8,start);leadHigh.gain.linearRampToValueAtTime(0,start+length);
      }
      let promoted=false,promoting=false,finishing=false,syncDeadline=0;
      timer=setInterval(async()=>{
        if(token!==revision||!lead||finishing)return;
        const now=graph.context.currentTime,elapsed=now-start,p=Math.min(1,elapsed/length);
        tail.volume=audio.volume;lead.volume=audio.volume;tail.muted=audio.muted;lead.muted=audio.muted;
        if(!promoted&&!promoting&&p>=.5){
          promoting=true;handingOver=true;expected=current.playback.resolvedTrackId||current.next.id;phase="handoff";
          try{const success=await o.play(current.next,{automixTransition:true,preparedPlayback:preparedMedia(current),startTime:lead.currentTime});
            if(token!==revision)return;if(success===false||audio.paused)throw Error("Midpoint handoff unavailable");
            internalSeek=lead.currentTime;audio.currentTime=internalSeek;audio.preservesPitch=true;audio.playbackRate=current.strategy.rate;
            const joined=graph.context.currentTime;
            // Keep the audible deck's scheduled EQ through the entire blend.
            // The new main element mirrors it silently until the final handover.
            graph.gain.gain.cancelScheduledValues(joined);graph.gain.gain.setValueAtTime(0,joined);
            promoted=true;promoting=false;handingOver=false;lock.errors=[];phase="mixing";
          }catch{if(token===revision){cancel();fallbackReason="transition-unavailable";}return;}
        }
        const clock=lead;
        if(current.strategy.kind==="smart"&&!promoting&&!clock.paused&&!clock.seeking){
          const target=phaseTarget(clock),adjust=window.AuralaneMixDecks.servo(lock,target-clock.currentTime,current.strategy.rate,leadGain.gain.value,now);
          if(adjust.seek){clock.currentTime=target+latency*current.strategy.rate;}
          else if(Number.isFinite(adjust.rate)&&Math.abs(clock.playbackRate-adjust.rate)>.0015)clock.playbackRate=adjust.rate;
        }
        if(promoted&&!promoting){audio.playbackRate=lead.playbackRate;if(!audio.seeking&&Math.abs(audio.currentTime-lead.currentTime)>.08){internalSeek=lead.currentTime;audio.currentTime=internalSeek;}}
        if(p>=1&&promoted&&!promoting){
          syncDeadline ||= now+1;
          if(now<syncDeadline){if(audio.seeking||audio.readyState<3)return;if(Math.abs(audio.currentTime-lead.currentTime)>.025){internalSeek=lead.currentTime;audio.currentTime=internalSeek;return;}}
          finishing=true;clearInterval(timer);timer=null;
          graph.gain.gain.cancelScheduledValues(now);graph.gain.gain.setValueAtTime(0,now);graph.gain.gain.linearRampToValueAtTime(1,now+.025);
          leadGain.gain.cancelScheduledValues(now);leadGain.gain.setValueAtTime(1,now);leadGain.gain.linearRampToValueAtTime(0,now+.025);
          const initial=current.strategy.rate;audio.playbackRate=initial;
          setTimeout(()=>{
            if(token!==revision)return;disposeTail();transitioning=false;expected="";prep=null;key="";indicator.hidden=true;phase="idle";mixProgress(false);pruneMedia();
            const glideStart=graph.context.currentTime;
            if(Math.abs(initial-1)>.002){let step=0;rateTimer=setInterval(()=>{const next=Math.min(8,Math.floor((graph.context.currentTime-glideStart)/3));if(next>step){step=next;audio.playbackRate=initial+(1-initial)*step/8;}if(step>=8){clearInterval(rateTimer);rateTimer=null;audio.playbackRate=1;}},80);}else audio.playbackRate=1;
          },50);
        }
      },40);
    }
    async function transitionDJ(current, graph, token) {
      cards.replaceChildren();
      for (const track of [current.outgoing, current.next]) {
        const deck = document.createElement("div"), image = document.createElement("img"), title = document.createElement("span");
        image.alt = ""; if (track.thumbnail) image.src = track.thumbnail; else image.hidden = true;
        title.textContent = track.title || ""; deck.append(image, title); cards.append(deck);
      }
      indicator.textContent = "Automix DJ"; meter.value = 0;
      let finished = false,promoted=false,promoting=false,lastBeat=-1;
      const startAt=graph.context.currentTime+Math.max(.06+Math.max(current.strategy.latencyA||0,current.strategy.latencyB||0),current.strategy.start-audio.currentTime);
      mixStarted=startAt;mixHandoff=current.strategy.handoff;mixLength=current.strategy.seconds;
      loopRestore=audio.loop;audio.loop=true;
      decks = window.AuralaneMixDecks.start({ context: graph.context, destination: graph.destination, a: current.a, b: current.b, strategy: current.strategy,
        startAt,
        volume: () => audio.muted ? 0 : audio.volume,
        onProgress: progress => {
          if (finished || token !== revision) return;
          meter.value = progress.progress; detail.textContent = `${progress.bpm.toFixed(1)} BPM`;
          const beat=window.AuralaneMixDecks.beatAt(current.strategy,progress.elapsed);
          if(Math.floor(beat)!==lastBeat){lastBeat=Math.floor(beat);mixProgress(true,progress.bpm,beat%1);}
          monitor.style.setProperty("--mix-progress", String(progress.progress));
          if(promoting||graph.context.currentTime<startAt)return;
          audio.playbackRate = progress.bpm / (promoted?current.strategy.incomingBpm:current.strategy.outgoingBpm);
          const target = promoted?current.strategy.cue+progress.incoming:current.strategy.start+progress.outgoing;
          if (Math.abs(audio.currentTime - target) > .18) { internalSeek = target; audio.currentTime = target; }
        } });
      graph.gain.gain.cancelScheduledValues(graph.context.currentTime);graph.gain.gain.setValueAtTime(1,graph.context.currentTime);graph.gain.gain.setValueAtTime(1,startAt);graph.gain.gain.linearRampToValueAtTime(0,startAt+.025);
      mixProgress(true,current.strategy.fromBpm||current.strategy.incomingBpm||120);
      handingOver = false;
      timer = setInterval(async () => {
        if (token !== revision || !decks) return;
        const progress = decks.tick();
        if(!promoted&&!promoting&&progress.elapsed>=current.strategy.handoff){
          promoting=true;handingOver=true;phase="handoff";expected=current.playback.resolvedTrackId||current.next.id;
          try{
            const success=await o.play(current.next,{automixTransition:true,preparedPlayback:preparedMedia(current),startTime:current.strategy.cue+window.AuralaneMixDecks.position(current.strategy,progress.elapsed,true)});
            if(token!==revision)return;
            if(success===false||audio.paused)throw Error("Midpoint handoff unavailable");
            promoted=true;promoting=false;handingOver=false;audio.loop=loopRestore;loopRestore=null;phase="mixing";
          }catch{if(token===revision){cancel();fallbackReason="transition-unavailable";}return;}
        }
        if (!progress.done || finished || !promoted || promoting) return;
        finished = true;
        audio.playbackRate = o.state.settings.dspSpeed || 1;
        internalSeek = current.strategy.cue + window.AuralaneMixDecks.position(current.strategy,progress.elapsed,true);
        await new Promise(resolve => {
          const done = () => { clearTimeout(deadline); audio.removeEventListener("seeked", done); resolve(); };
          const deadline = setTimeout(done, 1000); audio.addEventListener("seeked", done, { once: true }); audio.currentTime = internalSeek;
        });
        if (token !== revision || audio.paused || !decks) return;
        graph.gain.gain.setTargetAtTime(1, graph.context.currentTime, .025); decks.fadeOut(.08);
        setTimeout(() => {
          if (token !== revision) return;
          decks?.cancel(); decks = null; disposeTail(); clearInterval(timer); timer = null;
          graph.gain.gain.cancelScheduledValues(graph.context.currentTime); graph.gain.gain.value = 1;
          transitioning = false; handingOver = false; expected = ""; prep = null; key = ""; indicator.hidden = true; monitor.hidden = true;
          phase="idle";
          mixProgress(false);
          pruneMedia();
        }, 120);
      }, 60);
    }
    function tick() {
      if (disposed) return;
      if (transitioning) { if (o.blocked() || (expected && o.state.currentTrack?.id !== expected && audio.currentTime < 1)) cancel(); return; }
      if (audio.seeking) return;
      if (blocked()) {
        if (prep || preparing || rateTimer) cancel();
        const reason=o.unavailableReason?.() || ((o.state.settings.dspSpeed||1)!==1?"speed":o.state.settings.skipSilence?"silence":"");
        if(mode()!=="off"&&reason)status.textContent=(unavailable[o.state.settings.language]||unavailable.en)[reason]||"";
        return;
      }
      if(!prep&&!preparing)status.textContent="";
      const next = o.next(); if (!next || next.id === o.state.currentTrack?.id) { if (prep || preparing) cancel(); return; }
      const seconds = Math.max(1, Math.min(12, Number(o.state.settings.crossfadeSeconds) || 6));
      const signature = `${o.state.currentTrack.id}|${next.id}|${audio.currentSrc}|${seconds}|${mode()}`;
      if (key && key !== signature) cancel();
      const remaining = audio.duration - audio.currentTime;
      if (!prep && !preparing && performance.now() >= cooldown && (mode()==="dj" || remaining <= 120) && remaining > 2) void prepare(signature, next, seconds);
      if (prep && audio.currentTime >= prep.strategy.start-(prep.strategy.kind==="dj"?.75:0)) void transition();
    }
    const transport = event => {
      if (event?.type === "seeking" && internalSeek !== null && Math.abs(audio.currentTime - internalSeek) < .1) return;
      if (event?.type === "seeking" && !transitioning && prep) return;
      if ((transitioning || preparing || prep || rateTimer) && !handingOver) cancel({settle:event?.type!=="seeking"});
    };
    const seeked = () => { internalSeek = null; };
    const online=()=>{
      if(disposed||transitioning||handingOver||audio.paused)return;
      const analysisRetry=prep?.strategy.kind==="standard"&&["analysis-unavailable","analysis-timeout"].includes(fallbackReason)&&audio.duration-audio.currentTime>45;
      if(analysisRetry)cancel();
      if(analysisRetry||phase==="unavailable"){cooldown=0;tick();}
    };
    audio.ownerDocument?.defaultView?.addEventListener("online",online);
    function queueChanged() {
      if (handingOver) return;
      if (transitioning && o.state.currentTrack?.id === expected && (expected===(prep?.playback.resolvedTrackId||prep?.next.id)||o.next()?.id===prep?.next.id)) return;
      if (!transitioning && prep && o.state.currentTrack?.id === prep.outgoing.id && o.next()?.id === prep.next.id) return;
      if (preparing && preparingPair?.current === o.state.currentTrack?.id && preparingPair.next === o.next()?.id) return;
      cancel();
    }
    function phaseError() {
      if (!prep || !tail || prep.strategy.kind !== "smart" || handingOver || o.state.currentTrack?.id===prep.outgoing.id) return null;
      const s = prep.strategy, a = ((tail.currentTime - s.outgoingOffset) / s.beat % 1 + 1) % 1, b = (((lead||audio).currentTime - s.cue) / s.incomingBeat % 1 + 1) % 1;
      const delta = Math.abs(a - b); return Math.min(delta, 1 - delta) * s.beat;
    }
    audio.addEventListener("pause", transport); audio.addEventListener("seeking", transport); audio.addEventListener("seeked", seeked);
    refresh(); return { tick, cancel, queueChanged, refresh, isTransitioning: () => transitioning, getState: () => ({ preparing, prepared: Boolean(prep), transitioning, kind: prep?.strategy.kind || "idle", start: prep?.strategy.start, bpmA: prep?.a?.bpm, bpmB: prep?.b?.bpm,coverage:prep?.coverage,tailReady: tail?.readyState, tailError: tail?.error?.code, phaseError: phaseError(), dj: Boolean(decks), elapsed:transitioning?Math.max(0,(o.graph(false)?.context.currentTime||0)-mixStarted):null,handoffAt:transitioning?mixHandoff:null,mixLength:transitioning?mixLength:null,phase, fallbackReason }), destroy() { disposed = true; cancel();for(const url of mediaUrls.keys())URL.revokeObjectURL(url);mediaUrls.clear();mediaCache.clear();cache.clear();audio.ownerDocument?.defaultView?.removeEventListener("online",online); audio.removeEventListener("pause", transport); audio.removeEventListener("seeking", transport); audio.removeEventListener("seeked", seeked); setting.remove(); indicator.remove(); monitor.remove(); } };
  }
  return { plan, curve, init };
});
