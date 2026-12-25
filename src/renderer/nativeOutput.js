(function(root){
  "use strict";
  function init(o){
    const doc=root.document,audio=o.audio,t=(a,b)=>/^zh/.test(o.state.settings.language)?a:b;
    const request=async(type,payload={})=>{const result=await root.metro.featureRequest({type,payload});if(!result.ok)throw new Error(t("無法使用此音訊輸出，請檢查 mpv.exe 位置或改用系統輸出。","Audio output unavailable. Check the mpv.exe location or use system output."));return result.value;};
    let config={enabled:false},remote={active:false,playing:false,position:0,duration:0,ended:false},anchor=performance.now(),revision=0,pendingTime=null,activeSource="",setting=false;
    const native={play:audio.play.bind(audio),pause:audio.pause.bind(audio)},descriptors={};
    for(const name of ["src","currentTime","duration","paused","ended","readyState","seeking"]){let proto=audio;while(proto&&!Object.getOwnPropertyDescriptor(proto,name))proto=Object.getPrototypeOf(proto);descriptors[name]=Object.getOwnPropertyDescriptor(proto,name);}
    const read=name=>descriptors[name].get.call(audio),enabled=()=>config.enabled===true&&config.available===true;
    function clock(){return Math.max(0,Math.min(remote.duration||Infinity,remote.position+(remote.playing&&!remote.buffering?(performance.now()-anchor)/1000*audio.playbackRate:0)));}
    function dispatch(name){audio.dispatchEvent(new Event(name));}
    function update(value){
      if(!enabled())return;const wasPlaying=remote.playing,wasActive=remote.active,ended=remote.ended;remote={...remote,...value};anchor=performance.now();paint();if(value.devices)paintDevices(value.devices);
      if(remote.active&&!wasActive)dispatch("loadedmetadata");
      if(remote.playing!==wasPlaying){dispatch(remote.playing?"play":"pause");if(remote.playing)dispatch("playing");}
      if(remote.active)dispatch("timeupdate");
      if(remote.ended&&!ended)dispatch("ended");
    }
    Object.defineProperty(audio,"src",{configurable:true,get:()=>read("src"),set:value=>{if(enabled()){revision++;native.pause();remote={...remote,active:false,playing:false,position:0,ended:false};activeSource="";pendingTime=null;void request("output.command",{action:"stop"}).catch(()=>{});}descriptors.src.set.call(audio,value);}});
    Object.defineProperty(audio,"currentTime",{configurable:true,get:()=>!enabled()?read("currentTime"):remote.active?clock():pendingTime??read("currentTime"),set:value=>{
      if(!enabled()){descriptors.currentTime.set.call(audio,value);return;}
      pendingTime=Number(value)||0;if(remote.active){remote.position=pendingTime;anchor=performance.now();dispatch("seeking");void request("output.command",{action:"seek",value:pendingTime}).then(value=>{update(value);pendingTime=null;dispatch("seeked");}).catch(error=>{pendingTime=null;dispatch("seeked");o.toast(error.message,true);});}
    }});
    for(const name of ["duration","paused","ended","readyState","seeking"])Object.defineProperty(audio,name,{configurable:true,get:()=>{
      if(!enabled()||!remote.active)return read(name);
      return name==="duration"?remote.duration||read(name):name==="paused"?!remote.playing:name==="ended"?remote.ended:name==="seeking"?pendingTime!=null:remote.buffering?2:4;
    }});
    audio.play=async()=>{
      if(!enabled())return native.play();const ticket=++revision;native.pause();await o.suspendDSP?.();
      const source=read("src"),position=pendingTime??(activeSource===source?clock():0);
      const value=activeSource===source&&remote.active?await request("output.command",{action:"resume"}):await request("output.play",{url:source,position,volume:audio.muted?0:audio.volume*100});
      if(ticket!==revision)return;activeSource=source;pendingTime=null;update(value);if(audio.playbackRate!==1)await request("output.command",{action:"speed",value:audio.playbackRate});
    };
    audio.pause=()=>{if(!enabled()){native.pause();return;}if(remote.active){remote.position=clock();remote.playing=false;anchor=performance.now();dispatch("pause");void request("output.command",{action:"pause"}).then(update).catch(()=>{});}else native.pause();};
    audio.addEventListener("volumechange",()=>{if(enabled()&&remote.active)void request("output.command",{action:"volume",value:audio.muted?0:audio.volume*100}).catch(()=>{});});
    audio.addEventListener("ratechange",()=>{if(enabled()&&remote.active)void request("output.command",{action:"speed",value:audio.playbackRate}).catch(()=>{});});
    audio.addEventListener("emptied",()=>{if(enabled()&&!audio.getAttribute("src")){revision++;remote.active=false;remote.playing=false;void request("output.command",{action:"stop"}).catch(()=>{});}});
    const off=root.metro.onFeatureEvent?.(event=>{if(event.type==="output.state")update(event.payload);});
    const section=doc.createElement("section");section.className="settings-card native-output-settings";section.dataset.workspaceCategory="playback";section.dataset.i18nSkip="";doc.querySelector("#settingsView .settings-grid")?.append(section);
    const title=section.appendChild(doc.createElement("h2"));title.textContent=t("Windows 音訊輸出","Windows audio output");
    function field(label,type){const row=section.appendChild(doc.createElement("label"));row.className="extension-field";const text=row.appendChild(doc.createElement("span"));text.textContent=label;const input=row.appendChild(doc.createElement("input"));input.type=type;return input;}
    const path=field(t("mpv.exe 位置","mpv.exe location"),"text");path.placeholder="C:\\Tools\\mpv\\mpv.exe";
    const save=section.appendChild(doc.createElement("button"));save.type="button";save.className="secondary";save.textContent=t("檢查並儲存播放器","Check and save player");
    const exclusive=field(t("WASAPI 獨佔輸出","WASAPI exclusive output"),"checkbox");exclusive.disabled=true;
    const row=section.appendChild(doc.createElement("label"));row.className="extension-field";const label=row.appendChild(doc.createElement("span"));label.textContent=t("輸出裝置","Output device");const device=row.appendChild(doc.createElement("select"));device.ariaLabel=label.textContent;
    const text=section.appendChild(doc.createElement("p"));text.className="status";text.setAttribute("role","status");
    function paint(){const label=remote.active?`${remote.mode==="exclusive"?t("獨佔","Exclusive"):t("共享模式備援","Shared fallback")}${remote.sampleRate?` · ${remote.sampleRate.toLocaleString()} Hz`:""}`:config.available?t("播放器已就緒","Player ready"):t("尚未設定 mpv 播放器","mpv player is not configured");if(text.textContent!==label)text.textContent=label;}
    function paintDevices(devices){const selected=device.value||config.device||"auto";const signature=JSON.stringify(devices);if(device.dataset.devices===signature)return;device.dataset.devices=signature;device.replaceChildren();for(const item of [{name:"auto",description:t("系統預設","System default")},...(devices||[]).filter(item=>item.name!=="auto")]){const node=doc.createElement("option");node.value=item.name;node.textContent=item.description;device.append(node);}device.value=selected;}
    async function refresh(value){const next=value||await request("output.status");if(next.enabled&&!config.enabled){native.pause();await o.suspendDSP?.();}if(!next.enabled)pendingTime=null;config=next;exclusive.checked=config.enabled;exclusive.disabled=!config.available;path.value=config.path||"";device.replaceChildren();for(const option of [{name:"auto",description:t("系統預設","System default")},...(config.devices||[]).filter(item=>item.name!=="auto")]){const node=doc.createElement("option");node.value=option.name;node.textContent=option.description;device.append(node);}device.value=config.device||"auto";device.disabled=!config.available;remote={...remote,...config};paint();o.changed?.();}
    async function configure(settings){if(setting)return;setting=true;save.disabled=exclusive.disabled=device.disabled=true;try{audio.pause();await o.suspendDSP?.();await refresh(await request("output.configure",{settings}));o.changed?.();}catch(error){o.toast(error.message,true);await refresh();}finally{setting=false;save.disabled=false;exclusive.disabled=!config.available;device.disabled=!config.available;}}
    save.onclick=()=>configure({path:path.value.trim(),enabled:false,device:"auto"});exclusive.onchange=()=>configure({enabled:exclusive.checked});device.onchange=()=>configure({device:device.value});
    const ready=refresh().catch(error=>{text.textContent=error.message;});
    return {ready,enabled,status:()=>({...config,...remote}),async dispose(){off?.();revision++;native.pause();await request("output.command",{action:"stop"}).catch(()=>{});for(const name of Object.keys(descriptors))delete audio[name];audio.play=native.play;audio.pause=native.pause;section.remove();}};
  }
  root.AuralaneNativeOutput={init};
})(globalThis);
