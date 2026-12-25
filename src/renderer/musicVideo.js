(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AuralaneMusicVideo = api;
})(typeof window === "object" ? window : globalThis, function() {
  "use strict";
  const Timeline = typeof module === "object" && module.exports ? require("./mvTimeline") : globalThis.AuralaneMVTimeline;
  function errorInfo(error) {
    const message = typeof error === "string" ? error : error?.message || "MV playback failed";
    try {
      const start = message.indexOf("{");
      const value = JSON.parse(message.slice(start));
      if (!/^MV_[A-Z0-9_]{1,55}$/.test(value.code || "")) throw new Error("Not an MV error");
      return { code: value.code, message: typeof value.message === "string" ? value.message : message,
        stage: ["lookup", "video", "audio"].includes(value.stage) ? value.stage : "resolve", client: typeof value.client === "string" ? value.client.slice(0, 80) : "", itag: Number(value.itag) || 0,networkReason:/^[A-Za-z0-9_:-]{1,60}$/.test(value.networkReason||"")?value.networkReason:"" };
    } catch {
      return { message, ...(/^MV_[A-Z0-9_]{1,55}$/.test(error?.code || "") ? { code: error.code } : {}) };
    }
  }
  function qualityLevels(result, canPlay) {
    const formats=Array.isArray(result.availableVideoFormats)?result.availableVideoFormats:null;
    const values=formats?formats.filter(format=>canPlay(format.mimeType)).map(format=>Number(format.height)):[Number(result.videoHeight)];
    return [...new Set(values.filter(height=>Number.isInteger(height)&&height>=144&&height<=8640))].sort((a,b)=>a-b);
  }
  function isVideoTrack(track) {
    if (!track || track.local || track.customSource || track.live || track.musicVideoType === "MUSIC_VIDEO_TYPE_ATV") return false;
    return track.isVideo === true || track.type === "video" || track.kind === "video" ||
      ["MUSIC_VIDEO_TYPE_OMV","MUSIC_VIDEO_TYPE_UGC"].includes(track.musicVideoType);
  }
  function init(o) {
    const audio = o.audio, doc = audio.ownerDocument;
    const t=source=>doc.defaultView?.AURALANE_COMPONENT_I18N?.[o.state.settings.language]?.[source]||source;
    let revision = 0, id = "", mode = "song", busy = false, song = null, videoId = "", timer, destroyed = false, visible = false, presenting = false;
    let failedClients = [], lastResult = null, videoFailed = false, recoveries = 0, cancelPending = null, playIntent = false, transitioning = false, stallTimer;
    let positionMap = null, failedVideoClients = [], failedVideoItags = [], lastVideoResult = null, videoAttempts = 0, presentation = 0, videoLoadTimer, lastVideoSeek = 0, videoPlayPending = false;
    let audioFailed = false, videoWatch = null, recoveryTimer, recoveringPicture=false, lastFrameAt=0, lastFrameTime=-1,lastAudioPosition=0,networkResumePosition=null,networkPending=false,networkMediaReloaded=false;
    const diagnostics = [];
    const toggle = doc.createElement("div");
    toggle.className = "music-video-toggle";
    toggle.dataset.i18nSkip = "";
    toggle.setAttribute("role", "group");
    const songButton = doc.createElement("button"), mvButton = doc.createElement("button");
    songButton.type = mvButton.type = "button";
    toggle.append(songButton, mvButton);
    const panel = doc.createElement("section");
    panel.className = "music-video-panel";
    panel.hidden = true;
    const video = doc.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.crossOrigin = "anonymous";
    const toolbar = doc.createElement("div");
    toolbar.className = "music-video-toolbar";
    const quality = doc.createElement("select");
    let preferredQuality=Number(o.state.settings.musicVideoQuality)||720,availableHeights=[];
    quality.disabled=true;
    function updateQualities(result) {
      const heights=qualityLevels(result,type=>Boolean(video.canPlayType(type)));
      availableHeights=heights;
      const selected=heights.includes(Number(result.videoHeight))?Number(result.videoHeight):heights.filter(height=>height<=preferredQuality).at(-1)||heights[0];
      const key=heights.join(",");
      if(quality.dataset.levels!==key){
        quality.replaceChildren(...heights.map(height=>{const option=doc.createElement("option");option.value=String(height);option.textContent=`${height}p`;return option;}));
        quality.dataset.levels=key;
      }
      quality.disabled=!heights.length;
      quality.value=String(selected||"");
      quality.title=t("Video quality");
    }
    const fullscreen = doc.createElement("button");
    fullscreen.type = "button";
    fullscreen.className = "secondary icon-only";
    o.setIconButton(fullscreen, "expand", "Fullscreen");
    toolbar.append(quality, fullscreen);
    panel.append(video, toolbar);
    const retry = doc.createElement("button");
    retry.type = "button";
    retry.className = "music-video-retry secondary";
    retry.hidden = true;
    panel.append(retry);
    (o.container || doc.querySelector("#lyricsFullscreenCoverArt") || doc.querySelector(".main"))?.append(panel);
    const expanded = () => o.isExpanded ? o.isExpanded() : Boolean(o.state.lyricsExpanded);
    let observedTarget=null,frameCallback=null;
    const mountObserver=new MutationObserver(()=>{
      if(!destroyed&&mode==="video"&&expanded()&&observedTarget&&panel.parentElement!==observedTarget)queueMicrotask(refresh);
    });
    function visualChanged(){
      if(destroyed)return;
      const target=o.container||doc.querySelector("#lyricsFullscreenCoverArt")||doc.querySelector(".main");
      if(target&&panel.parentElement!==target)target.append(panel);
      panel.hidden=!visible;
      target?.classList.toggle("has-mv-picture",visible);
      panel.dataset.loading=String(visible&&!videoFailed&&video.readyState<2);
      retry.hidden = !videoFailed;
      retry.textContent = t("Video unavailable. Retry");
      o.presentationChanged?.({visible,ready:video.readyState>=2,width:video.videoWidth,height:video.videoHeight});
    }
    function releaseVideo(keepSurface = false) {
      const wasVisible=visible;
      if(frameCallback!=null)video.cancelVideoFrameCallback?.(frameCallback);frameCallback=null;
      presentation++;
      presenting = false;
      videoPlayPending = false;
      lastVideoSeek = 0;
      clearTimeout(videoLoadTimer);
      clearTimeout(recoveryTimer);recoveryTimer=null;
      if(!keepSurface)recoveringPicture=false;
      lastFrameAt=0;lastFrameTime=-1;
      videoWatch = null;
      clearInterval(timer);
      timer = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      visible = keepSurface;
      panel.hidden = !visible;
      if(wasVisible || visible)visualChanged();
    }
    function refresh(restart = false) {
      if (destroyed) return;
      const theater = Boolean(o.isTheater?.());
      if (fullscreen.dataset.theater !== String(theater)) {
        fullscreen.dataset.theater = String(theater);
        o.setIconButton(fullscreen, theater ? "video-collapse" : "expand", t(theater ? "Exit video fullscreen" : "Fullscreen"));
      }
      const videoTarget = o.container || doc.querySelector("#lyricsFullscreenCoverArt") || doc.querySelector(".main");
      if(videoTarget!==observedTarget){observedTarget?.classList.remove("has-mv-picture");mountObserver.disconnect();observedTarget=videoTarget;if(videoTarget)mountObserver.observe(videoTarget,{childList:true});}
      if (videoTarget && panel.parentElement !== videoTarget) videoTarget.append(panel);
      videoTarget?.classList.toggle("has-mv-picture",visible);
      const next = o.state.currentTrack?.id || "";
      if (next !== id || restart === true) {
        revision++;
        cancelPending?.();
        id = next;
        const selectedVideo = !!id && isVideoTrack(o.state.currentTrack);
        mode = selectedVideo ? "video" : "song";
        song = null;
        videoId = selectedVideo ? id : "";
        busy = false;
        failedClients = [];
        lastResult = null;
        videoFailed = false;
        recoveries = 0;
        audioFailed = false;
        lastAudioPosition=0;
        networkResumePosition=null;networkPending=false;networkMediaReloaded=false;
        positionMap = null;
        failedVideoClients = [];
        failedVideoItags = [];
        lastVideoResult = null;
        videoAttempts = 0;
        preferredQuality=Number(o.state.settings.musicVideoQuality)||720;
        availableHeights=[];quality.replaceChildren();delete quality.dataset.levels;quality.disabled=true;
        if (selectedVideo) audio.dataset.mvManaged = "true";
        else delete audio.dataset.mvManaged;
        releaseVideo();
      }
      const like = doc.querySelector("#likeButton");
      const artwork = !o.controls && o.state.lyricsExpanded ? doc.querySelector("#expandedPlayer .expanded-artwork") : null;
      const target = o.controls || artwork || like?.parentElement || doc.querySelector(".now-title-line")?.parentElement;
      if (target && (toggle.parentElement !== target || !o.controls && !artwork && toggle.nextElementSibling !== like)) {
        if (!o.controls && !artwork && like?.parentElement === target) target.insertBefore(toggle, like); else target.append(toggle);
      }
      const text = [t("Song"), "Video", t("Video quality")];
      mvButton.dataset.i18nSkip = "";
      mvButton.setAttribute("aria-label", text[1]);
      songButton.textContent = text[0];
      mvButton.textContent = text[1];
      quality.ariaLabel = text[2];
      songButton.setAttribute("aria-pressed", String(mode === "song"));
      mvButton.setAttribute("aria-pressed", String(mode === "video"));
      toggle.hidden = !id || Boolean(o.state.currentTrack?.local || o.state.currentTrack?.customSource);
      const unavailable=o.state.settings.offlineMode?"offline":o.state.onlineTogether?.isActive()?"room":["embed","web"].includes(o.state.playbackMode)?"web":"";
      const reasons={"zh-TW":{offline:"離線模式無法切換音源，請先關閉離線模式。",room:"一起聽期間暫不支援切換 Video 音源。",web:"目前使用網頁備援播放；重新以直接音源播放後可切換 Video。"},"zh-CN":{offline:"离线模式无法切换音源，请先关闭离线模式。",room:"一起听期间暂不支持切换 Video 音源。",web:"当前使用网页备用播放；重新以直接音源播放后可切换 Video。"},ja:{offline:"オフラインモードを終了すると音源を切り替えられます。",room:"一緒に聴くセッション中はVideo音源に切り替えられません。",web:"ウェブ再生中です。直接再生で再試行するとVideoに切り替えられます。"},ko:{offline:"오프라인 모드를 끄면 음원을 전환할 수 있습니다.",room:"함께 듣는 동안에는 Video 음원으로 전환할 수 없습니다.",web:"웹 재생 중입니다. 직접 재생으로 다시 시도하면 Video로 전환할 수 있습니다."},en:{offline:"Turn off offline mode to switch sources.",room:"Video source switching is unavailable during Listen Together.",web:"Using web fallback playback. Retry direct playback to switch to Video."}};
      toggle.title=(reasons[o.state.settings.language]||reasons.en)[unavailable]||"";
      toggle.dataset.unavailable=unavailable;
      mvButton.title=songButton.title=toggle.title;
      mvButton.disabled = songButton.disabled = busy;
      mvButton.setAttribute("aria-disabled",String(Boolean(unavailable)));
      songButton.setAttribute("aria-disabled",String(Boolean(unavailable)));
      toggle.setAttribute("aria-busy", String(busy));
      if (mode === "video" && (!expanded() || unavailable)) {
        releaseVideo();
        videoFailed = false;
        videoAttempts = 0;
      } else if (mode === "video" && expanded()) {
        if (!video.getAttribute("src") && !busy && !presenting && !videoFailed && !recoveringPicture) void presentVideo();
        else if (visible) sync();
      }
    }
    function sync(force = false) {
      if (mode !== "video" || !visible || !video.src) return;
      if (!expanded()) {
        releaseVideo();
        return;
      }
      if (doc.hidden) { video.pause(); return; }
      if(!audio.paused&&audio.readyState>=3&&!video.seeking){
        if(video.currentTime!==lastFrameTime){lastFrameTime=video.currentTime;lastFrameAt=performance.now();}
        else if(lastFrameAt&&performance.now()-lastFrameAt>12000){pictureFailure({code:"MV_VIDEO_FRAME_STALLED"});return;}
      }else lastFrameAt=performance.now();
      const position = Math.min(audio.currentTime || 0, Number.isFinite(video.duration) ? video.duration : Infinity);
      const drift = video.currentTime - position;
      if (video.readyState && (force || video.readyState >= 3 && Math.abs(drift) > 1.25 && Date.now() - lastVideoSeek > 1500)) {
        try {
          video.currentTime = position;
          lastVideoSeek = Date.now();
        } catch {
        }
      }
      const correction = video.readyState >= 3 && Math.abs(drift) > 0.08 && Math.abs(drift) < 1.25 ? Math.max(-0.04, Math.min(0.04, -drift / 5)) : 0;
      video.playbackRate = (audio.playbackRate || 1) * (1 + correction);
      if (audio.paused || audio.readyState < 3 || audio.ended || video.ended && position >= video.duration - 0.1) video.pause();
      else if (video.paused && !videoPlayPending) {
        const ticket = presentation;
        videoPlayPending = true;
        void video.play().catch(() => {
        }).finally(() => {
          if (ticket === presentation) videoPlayPending = false;
        });
      }
    }
    function diagnostic(value) {
      const record = { kind: "mv", time: Date.now(), ...value };
      diagnostics.push(record);
      if (diagnostics.length > 50) diagnostics.shift();
      o.diagnostic?.(record);
    }
    async function resolve(includeVideo, token, videoQuality = Number(quality.value)||preferredQuality) {
      let last;
      for (let attempt = 0; attempt < (includeVideo ? 1 : 3); attempt++) {
        if (destroyed || token !== revision) return null;
        try {
          const track = { ...o.state.currentTrack };
          if (!track.lengthSeconds && !track.durationSeconds && !track.duration && audio.currentSrc && Number.isFinite(audio.duration) && audio.duration > 0) track.durationSeconds = audio.duration;
          const result = await o.resolve({
            videoId: id,
            track: { ...track, ...videoId ? { musicVideoId: videoId } : {} },
            mediaType: "video",
            includeVideo,
            quality: o.state.settings.quality,
            videoQuality,
            excludeClients: includeVideo ? failedVideoClients : failedClients,
            ...includeVideo ? { excludeVideoItags: failedVideoItags, videoMimeTypes: videoAttempts > 1 ? ["video/mp4"] : ["video/mp4", "video/webm"].filter((type) => video.canPlayType(type)) } : {},
            probe: true
          });
          if (!result?.streamUrl || includeVideo && !result.videoStreamUrl) throw new Error("MV_STREAM_UNAVAILABLE");
          if (token !== revision) return null;
          videoId = result.musicVideoId || videoId || id;
          diagnostic({ stage: "resolved", attempt, client: result.client || "", logicalTrackId: id, musicVideoId: videoId, video: includeVideo });
          return result;
        } catch (error) {
          last = errorInfo(error);
          diagnostic({ stage: last.stage || "resolve", code: last.code || "MV_RESOLVE", attempt, client: last.client || "", logicalTrackId: id,networkReason:last.networkReason||"" });
          if (includeVideo) throw last;
          if (["MV_NOT_FOUND", "MV_LOOKUP_CANCELLED", "MV_LOOKUP_TIMEOUT", "MV_LOOKUP_FAILED"].includes(last.code) || /No matching|Invalid|permission|Sign in/i.test(last.message)) break;
          if (last.client && last.code !== "MV_URL_EXPIRED" && !failedClients.includes(last.client)) failedClients.push(last.client);
          if (attempt < 2) await new Promise((resolve2) => setTimeout(resolve2, 200 * (attempt + 1)));
        }
      }
      throw Object.assign(new Error(last?.message || "MV audio unavailable"), last);
    }
    async function replace(url, position, playing, token) {
      if (token !== revision) return;
      const ready = new Promise((resolve2, reject) => {
        const timeout = setTimeout(() => done(new Error("MV_MEDIA_TIMEOUT")), 15e3);
        const loaded = () => done(), failed = () => done(new Error(`MV_MEDIA_${audio.error?.code || "ERROR"}`));
        const cancel = () => done(new Error("MV_CANCELLED"));
        cancelPending = cancel;
        function done(error) {
          clearTimeout(timeout);
          if (cancelPending === cancel) cancelPending = null;
          audio.removeEventListener("loadedmetadata", loaded);
          audio.removeEventListener("error", failed);
          error ? reject(error) : resolve2();
        }
        audio.addEventListener("loadedmetadata", loaded, { once: true });
        audio.addEventListener("error", failed, { once: true });
      });
      audio.pause();
      audio.src = url;
      audio.load();
      await ready;
      if (token !== revision) return;
      audio.currentTime = Math.max(0, Math.min(position, Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.05) : position));
      if (playing) await audio.play();
    }
    function watchVideo(initial = false) {
      clearTimeout(videoLoadTimer);
      const token = revision, ticket = presentation, started = performance.now();
      videoWatch = { started, progressed: started, ready: video.readyState, end: 0 };
      const check = () => {
        if (token !== revision || ticket !== presentation || !visible || destroyed) return;
        if (video.readyState >= (initial ? 2 : 3)) { videoWatch = null; return; }
        const now = performance.now(), buffered=video.buffered, end = buffered.length ? buffered.end(buffered.length - 1) : 0;
        if (video.readyState > videoWatch.ready || end > videoWatch.end + .05) videoWatch.progressed = now;
        videoWatch.ready = video.readyState; videoWatch.end = end;
        // Allow the native proxy's 15s connection budget, but never wait indefinitely.
        if (now - videoWatch.progressed >= 22000 || now - started >= (initial ? 45000 : 30000)) {
          pictureFailure({ code: "MV_VIDEO_TIMEOUT" }, token); return;
        }
        videoLoadTimer = setTimeout(check, 1000);
      };
      videoLoadTimer = setTimeout(check, 1000);
    }
    function pictureFailure(error, token = revision) {
      if (destroyed || token !== revision || mode !== "video" || recoveringPicture) return;
      if(doc.defaultView?.navigator?.onLine===false){videoFailed=true;releaseVideo(expanded());visualChanged();return;}
      recoveringPicture=true;
      const info = error?.code ? error : errorInfo(error);
      diagnostic({ stage: info.stage || "video-decode", code: info.code || "MV_VIDEO_DECODE", client: info.client || lastVideoResult?.client || "", attempt: videoAttempts });
      if (/CODEC|DECODE/.test(info.code || "")) {
        if (lastVideoResult?.videoItag && !failedVideoItags.includes(lastVideoResult.videoItag)) failedVideoItags.push(lastVideoResult.videoItag);
      } else {
        const client = info.client || lastVideoResult?.client;
        const transient = /TIMEOUT|NETWORK|HTTP_50[234]/.test(info.code || "");
        if (client && info.code !== "MV_URL_EXPIRED" && (!transient || videoAttempts > 1) && !failedVideoClients.includes(client)) failedVideoClients.push(client);
      }
      releaseVideo(expanded());
      if (expanded() && videoAttempts < 3) recoveryTimer=setTimeout(() => {
        recoveryTimer=null;recoveringPicture=false;if (token === revision && expanded()) void presentVideo();
      }, Math.min(2000,500*videoAttempts));
      else {
        recoveringPicture=false;
        videoFailed = true;
        visualChanged();
        o.toast?.(t("MV video unavailable; audio continues. Select MV again to retry."), true);
      }
    }
    async function presentVideo() {
      if (presenting || recoveringPicture || destroyed || !expanded() || mode !== "video" || doc.defaultView?.navigator?.onLine===false) return;
      presenting = true;
      lastFrameAt=performance.now();lastFrameTime=-1;
      visible = true;
      videoFailed = false;
      visualChanged();
      const token = revision, ticket = ++presentation;
      const requested=Number(quality.value)||preferredQuality;
      const caps = [...new Set([requested,...(availableHeights.length?availableHeights:[1080,720,480,360,240,144]).filter(height=>height<requested).sort((a,b)=>b-a)])];
      const cap = caps[Math.min(videoAttempts, caps.length - 1)];
      videoAttempts++;
      try {
        const result = await resolve(true, token, cap);
        if (!result || !expanded() || token !== revision || ticket !== presentation || mode !== "video") return;
        lastVideoResult = result;
        if (result.videoMimeType && !video.canPlayType(result.videoMimeType)) throw { code: "MV_VIDEO_CODEC_UNSUPPORTED" };
        updateQualities(result);
        video.src = result.videoStreamUrl;
        panel.hidden = false;
        visible = true;
        video.load();
        visualChanged();
        if(video.requestVideoFrameCallback)frameCallback=video.requestVideoFrameCallback(()=>{frameCallback=null;if(token===revision&&ticket===presentation)visualChanged();});
        watchVideo(true);
        clearInterval(timer);
        timer = setInterval(sync, 250);
        sync(true);
      } catch (error) {
        if (token === revision && ticket === presentation) pictureFailure(error, token);
      } finally {
        if (ticket === presentation) presenting = false;
      }
    }
    async function switchMode(next, force = false) {
      refresh();
      if (next === "video" && mode === "video" && !force) {
        if(audioFailed){audioFailed=false;recoveries=0;await switchMode("video",true);return;}
        if (videoFailed && expanded()) {
          recoveringPicture=false;
          videoFailed = false;
          videoAttempts = 0;
          failedVideoClients = [];
          failedVideoItags = [];
          releaseVideo(true);
          void presentVideo();
        }
        return;
      }
      if (!id || !force && next === mode || next === "video" && (toggle.hidden||toggle.dataset.unavailable)) return;
      cancelPending?.();
      const token = ++revision, previous = { src: audio.currentSrc || audio.src, position: force&&networkResumePosition!==null?networkResumePosition:force&&audio.readyState===0?lastAudioPosition:audio.currentSrc ? audio.currentTime : Number(o.state.restoredPlaybackTime) || 0, playing: force ? playIntent : !audio.paused, mode: o.state.playbackMode };
      playIntent = previous.playing;
      if (!force && next === "video") {
        failedClients = [];
        failedVideoClients = [];
        failedVideoItags = [];
        recoveries = 0;
        videoAttempts = 0;
        videoFailed = false;
      }
      const startingMode = mode, startingMap = positionMap;
      let sourcePosition = mode === "video" ? Timeline.position(previous.position, positionMap, true) : previous.position;
      const updateSnapshot = () => {
        if (!force && audio.currentSrc && audio.currentSrc === previous.src) {
          previous.position = audio.currentTime;
          previous.playing = playIntent && !audio.paused;
          sourcePosition = startingMode === "video" ? Timeline.position(previous.position, startingMap, true) : previous.position;
        }
      };
      busy = true;
      audio.dataset.mvManaged = "true";
      refresh();
      o.cancelMix?.();
      try {
        let result;
        if (next === "song") {
          const fromVideo = isVideoTrack(o.state.currentTrack);
          result = song?.src?.startsWith("blob:")&&song.quality===o.state.settings.quality
            ? {streamUrl:song.src,mode:song.mode==="offline"?"offline":"direct",cachedMedia:true}
            : await o.resolve({ videoId: id, track: o.state.currentTrack, mediaType: "song", fromVideo, quality: o.state.settings.quality });
          if (fromVideo && !result?.songTrack?.id) throw new Error("No matching song was found. Video playback is unchanged.");
          if (!result?.streamUrl) throw new Error("Original song stream unavailable");
        } else {
          for (let attempt = 0; attempt < 3; attempt++) {
            result = await resolve(false, token);
            if (!result || token !== revision) return;
            updateSnapshot();
            const targetMap = Timeline.normalize(result.positionMap) || positionMap;
            const targetPosition = mode === "video" && force ? previous.position : Timeline.position(sourcePosition, targetMap);
            try {
              transitioning = true;
              await replace(result.streamUrl, targetPosition, previous.playing, token);
              positionMap = targetMap;
              break;
            } catch (error) {
              if (token !== revision) return;
              diagnostic({ stage: "audio-load", code: errorInfo(error).message, client: result.client || "", attempt });
              if (result.client && !failedClients.includes(result.client)) failedClients.push(result.client);
              if (attempt === 2) throw error;
            } finally {
              transitioning = false;
            }
          }
          if (!song) song = { ...previous,quality:o.state.settings.quality };
        }
        if (!result || token !== revision) return;
        if (next === "song") {
          updateSnapshot();
          const songMap = Timeline.normalize(result.positionMap);
          if (songMap) sourcePosition = Timeline.position(previous.position,songMap,true);
          transitioning = true;
          try {
            try{await replace(result.streamUrl, sourcePosition, previous.playing, token);}
            catch(error){
              if(!result.cachedMedia||token!==revision)throw error;
              result=await o.resolve({videoId:id,track:o.state.currentTrack,mediaType:"song",quality:o.state.settings.quality});
              if(token!==revision)return;if(!result?.streamUrl)throw error;
              await replace(result.streamUrl,sourcePosition,previous.playing,token);
            }
          } finally {
            transitioning = false;
          }
        }
        if (token !== revision) return;
        if (next === "song" && result.songTrack) {
          song = {track:result.songTrack};
          positionMap = Timeline.normalize(result.positionMap);
        }
        mode = next;
        lastResult = result;
        releaseVideo();
        videoAttempts = 0;
        videoFailed = false;
        o.state.playbackMode = result.mode === "offline" ? "offline" : "direct";
        o.state.playing = !audio.paused;
        o.state.restoredPlaybackTime = 0;
        networkResumePosition=null;networkMediaReloaded=false;
        o.changed?.();
      } catch (error) {
        if (token !== revision) return;
        if (previous.src && (audio.src !== previous.src || audio.error)) {
          try { await replace(previous.src, previous.position, previous.playing, token); }
          catch {
            if(startingMode==="video"){audioFailed=true;videoFailed=true;releaseVideo(expanded());}
            else {
            try {
              const fallback = await o.resolve({ videoId: id, track: o.state.currentTrack, mediaType: "song", quality: o.state.settings.quality });
              if(token !== revision)return;
              if(fallback?.streamUrl) { await replace(fallback.streamUrl, sourcePosition, previous.playing, token); mode = "song"; lastResult = fallback; releaseVideo();
                o.state.playbackMode = fallback.mode === "offline" ? "offline" : "direct"; o.state.playing = !audio.paused; o.changed?.(); }
            } catch {}
            }
          }
        }
        const info = errorInfo(error);
        const messages = { MV_NOT_FOUND: "No matching official MV was found. Song playback is unchanged.", MV_LOOKUP_FAILED: "MV lookup is temporarily unavailable. Please retry.", MV_LOOKUP_TIMEOUT: "MV lookup timed out. Please retry." };
        if (next === "song" && isVideoTrack(o.state.currentTrack)) {
          const missing = info.code === "MV_SONG_NOT_FOUND";
          const reason = {
            "zh-TW":missing ? "找不到對應的歌曲，繼續播放原影片。" : "暫時無法切換歌曲，請稍後重試。",
            "zh-CN":missing ? "找不到对应的歌曲，继续播放原视频。" : "暂时无法切换歌曲，请稍后重试。",
            ja:missing ? "対応する曲が見つかりません。動画を続けて再生します。" : "曲に切り替えられません。もう一度お試しください。",
            ko:missing ? "해당 곡을 찾지 못해 동영상을 계속 재생합니다." : "곡을 전환할 수 없습니다. 다시 시도해 주세요."
          };
          o.toast?.(reason[o.state.settings.language] || (missing ? info.message : "Cannot switch to Song. Please try again."),true);
        } else o.toast?.(t(messages[info.code] || info.message), true);
      } finally {
        if (token === revision) {
          busy = false;
          if (mode !== "video") delete audio.dataset.mvManaged;
          refresh();
          if(networkPending){networkPending=false;queueMicrotask(networkRestored);}
        }
      }
    }
    const syncSeek = () => sync(true), syncEvent = (event) => {
      if (!transitioning && !audio.error && !audioFailed) {
        if ((event?.type === "play" || event?.type === "playing")&&!audio.paused) playIntent = true;
        else if (event?.type === "pause"&&audio.paused&&audio.readyState>=2&&doc.defaultView?.navigator.onLine!==false) playIntent = false;
      }
      if (["playing", "pause", "ended"].includes(event?.type)) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      if (["waiting", "stalled"].includes(event?.type) && mode === "video" && !busy && playIntent && !stallTimer) {
        const token = revision;
        stallTimer = setTimeout(() => {
          stallTimer = null;
          if (token === revision && mode === "video" && !busy && playIntent && audio.readyState < 3) recoverAudio();
        }, 12e3);
      }
      sync();
      if(mode==="video"&&!visible&&!busy&&!presenting&&!videoFailed&&expanded())refresh();
    };
    for (const name of ["play", "playing", "pause", "waiting", "stalled", "ended", "ratechange"]) audio.addEventListener(name, syncEvent);
    audio.addEventListener("seeked", syncSeek);
    const rememberPosition=()=>{if(mode==="video"&&!networkMediaReloaded&&!audio.error&&audio.readyState>=2&&Number.isFinite(audio.currentTime))lastAudioPosition=audio.currentTime;};
    audio.addEventListener("timeupdate",rememberPosition);
    const videoSize = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        panel.parentElement?.style.setProperty("--music-video-aspect", `${video.videoWidth} / ${video.videoHeight}`);
        doc.querySelector("#expandedPlayer")?.style.setProperty("--music-video-ratio",String(video.videoWidth/video.videoHeight));
      }
      syncSeek();
      visualChanged();
    };
    video.addEventListener("loadedmetadata", videoSize);
    video.addEventListener("resize", videoSize);
    video.addEventListener("loadeddata", () => {clearTimeout(videoLoadTimer);videoWatch=null;visualChanged();sync();});
    for (const name of ["playing", "canplay"]) video.addEventListener(name, () => {clearTimeout(videoLoadTimer);videoWatch=null;visualChanged();});
    for (const name of ["waiting", "stalled"]) video.addEventListener(name, () => {
      if (!visible || audio.paused || audio.readyState < 3) return;
      if (!videoWatch) watchVideo(false);
    });
    video.addEventListener("error", () => {
      if (!visible) return;
      // Chromium also reports HTTP failures as code 4; do not blacklist a valid codec for a dead URL.
      const decode=video.error?.code===3||video.error?.code===4&&/codec|demuxer|unsupported.*format/i.test(video.error?.message||"");
      pictureFailure({ code: decode ? "MV_VIDEO_DECODE" : "MV_VIDEO_NETWORK" });
    });
    songButton.addEventListener("click", () => {
      if(toggle.dataset.unavailable){o.toast?.(toggle.title,true);return;}
      void switchMode("song");
    });
    mvButton.addEventListener("click", () => {
      if(toggle.dataset.unavailable){o.toast?.(toggle.title,true);return;}
      void switchMode("video");
    });
    retry.addEventListener("click", () => void switchMode("video"));
    quality.addEventListener("change", () => {
      recoveringPicture=false;
      o.state.settings.musicVideoQuality = Number(quality.value);
      preferredQuality=Number(quality.value);
      o.save?.();
      videoFailed = false;
      videoAttempts = 0;
      failedVideoItags = [];
      failedVideoClients = [];
      releaseVideo(mode === "video" && expanded());
      void presentVideo();
    });
    const recoverAudio = () => {
      if (mode !== "video" || busy || destroyed) return;
      if(doc.defaultView?.navigator?.onLine===false){audioFailed=true;videoFailed=true;releaseVideo(expanded());visualChanged();return;}
      if (lastResult?.client && !(lastResult.expiresAt && lastResult.expiresAt <= Date.now()) && !failedClients.includes(lastResult.client)) failedClients.push(lastResult.client);
      diagnostic({ stage: "audio-decode", code: `MV_MEDIA_${audio.error?.code || 0}`, attempt: recoveries });
      if (recoveries++ < 2) void switchMode("video", true);
      else {
        audioFailed=true;videoFailed=true;audio.pause();video.pause();visualChanged();
        o.toast?.(t("MV audio unavailable. Retry or select Song."),true);
      }
    };
    audio.addEventListener("error", recoverAudio);
    fullscreen.addEventListener("click", () => {
      if (o.fullscreen) { o.fullscreen(); return; }
      void panel.requestFullscreen?.().catch((error) => o.toast?.(errorInfo(error).message, true));
    });
    const observer = new MutationObserver(refresh);
    observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
    doc.addEventListener("visibilitychange", refresh);
    doc.defaultView?.addEventListener("resize", refresh);
    const networkRestored=()=>{
      if(destroyed||mode!=="video"||doc.defaultView?.navigator.onLine===false)return;
      if(busy){networkPending=true;return;}
      diagnostic({stage:"recovery",code:"MV_NETWORK_RESTORED"});
      if(playIntent&&(audioFailed||audio.paused||networkMediaReloaded)){audioFailed=false;recoveries=0;void switchMode("video",true);}
      else {networkResumePosition=null;if(videoFailed&&expanded())void switchMode("video");}
    };
    doc.defaultView?.addEventListener("online",networkRestored);
    const networkLost=()=>{if(mode==="video"&&playIntent)networkResumePosition=lastAudioPosition;};
    doc.defaultView?.addEventListener("offline",networkLost);
    const mediaEmptied=()=>{
      if(mode==="video"&&playIntent&&!busy&&!transitioning&&(doc.defaultView?.navigator?.onLine===false||networkResumePosition!==null)){
        networkResumePosition=lastAudioPosition;networkMediaReloaded=true;
      }
    };
    audio.addEventListener("emptied",mediaEmptied);
    refresh();
    return {
      refresh,
      switchMode,
      setPlayIntent:playing=>{playIntent=Boolean(playing);if(!playIntent){networkResumePosition=null;networkMediaReloaded=false;}},
      active: () => mode === "video" || busy,
      songTime: (time) => mode === "video" ? Timeline.position(time, positionMap, true) : time,
      mediaTime: (time) => mode === "video" ? Timeline.position(time, positionMap) : time,
      lyricsRunning: () => mode !== "video" || !positionMap || positionMap.some((part) => audio.currentTime >= part.targetStart && audio.currentTime < part.targetStart + part.duration),
      getState: () => ({ mode, busy, trackId:id, videoId, visible, position: video.currentTime,
        songTrack:mode === "song" ? song?.track : undefined,
        isrc:mode === "video" ? lastResult?.musicVideoIsrc : undefined,
        duration:Number.isFinite(audio.duration)?audio.duration:null, videoWidth: video.videoWidth, paused: video.paused, videoAttempts, videoHeight: lastVideoResult?.videoHeight || 0, mapped: Boolean(positionMap) }),
      getDiagnostics: () => diagnostics.map((value) => ({ ...value })),
      destroy() {
        destroyed = true;
        revision++;
        clearTimeout(stallTimer);
        cancelPending?.();
        delete audio.dataset.mvManaged;
        releaseVideo();
        observer.disconnect();
        mountObserver.disconnect();
        doc.removeEventListener("visibilitychange", refresh);
        doc.defaultView?.removeEventListener("resize", refresh);
        doc.defaultView?.removeEventListener("online", networkRestored);
        doc.defaultView?.removeEventListener("offline", networkLost);
        for (const name of ["play", "playing", "pause", "waiting", "stalled", "ended", "ratechange"]) audio.removeEventListener(name, syncEvent);
        audio.removeEventListener("error", recoverAudio);
        audio.removeEventListener("seeked", syncSeek);
        audio.removeEventListener("timeupdate", rememberPosition);
        audio.removeEventListener("emptied", mediaEmptied);
        video.removeEventListener("loadedmetadata", videoSize);
        video.removeEventListener("resize", videoSize);
        panel.parentElement?.style.removeProperty("--music-video-aspect");
        panel.parentElement?.classList.remove("has-mv-picture");
        doc.querySelector("#expandedPlayer")?.style.removeProperty("--music-video-ratio");
        panel.remove();
        toggle.remove();
      }
    };
  }
  return { init, errorInfo, qualityLevels, isVideoTrack };
});
