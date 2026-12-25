"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto"),net=require("node:net"),{spawn,execFile}=require("node:child_process"),{promisify}=require("node:util");
const fault=code=>Object.assign(new Error(code),{code});
function mediaUrl(value){let url;try{url=new URL(value);}catch{throw fault("OUTPUT_URL_INVALID");}if(url.username||url.password||url.hash||value.length>8192)throw fault("OUTPUT_URL_INVALID");
  const local=url.protocol==="http:"&&url.hostname==="127.0.0.1"&&(/^\/(?:audio\/[a-f0-9]{64}|[a-f0-9]{48})$/.test(url.pathname)||/^\/local-music-audio\/[\w%.-]+$/.test(url.pathname));
  if(!local&&!(url.protocol==="https:"&&(url.hostname==="googlevideo.com"||url.hostname.endsWith(".googlevideo.com"))))throw fault("OUTPUT_URL_INVALID");return url.href;}
function createNativeOutput({root,emit=()=>{},spawnProcess=spawn,probe=promisify(execFile),platform=process.platform}){
  const configFile=path.join(root,"native-output.json");let config={enabled:false,path:"",device:"auto"},loaded,child,socket,connecting,generation=0,sequence=0,ready,disposed=false,lastEmit=0;
  const pending=new Map();let jobs=Promise.resolve(),playRevision=0,state={active:false,playing:false,position:0,duration:0,buffering:false,ended:false,mode:"shared",sampleRate:0,sourceRate:0,devices:[],error:""};
  const serial=fn=>{const next=jobs.then(fn);jobs=next.catch(()=>{});return next;};
  async function load(){if(!loaded)loaded=(async()=>{try{const value=JSON.parse(await fs.readFile(configFile,"utf8"));if(typeof value.path==="string"&&typeof value.enabled==="boolean")config={...config,...value};}catch(error){if(error.code!=="ENOENT")throw fault("OUTPUT_CONFIG_INVALID");}})();await loaded;}
  async function status(){await load();let available=false;try{available=platform==="win32"&&Boolean(config.path)&&(await fs.stat(config.path)).isFile();}catch{}return {...config,available,...state};}
  function notify(force=false){if(!force&&Date.now()-lastEmit<125)return;lastEmit=Date.now();emit("output.state",{...state});}
  function failPending(){for(const item of pending.values()){clearTimeout(item.timer);item.reject(fault("OUTPUT_DISCONNECTED"));}pending.clear();ready?.reject(fault("OUTPUT_DISCONNECTED"));ready=null;}
  async function quit(){generation++;failPending();socket?.destroy();socket=null;const previous=child;child=null;if(previous){previous.kill();await new Promise(resolve=>{if(previous.exitCode!=null)return resolve();previous.once("exit",resolve);setTimeout(resolve,1500).unref?.();});}state.active=false;state.playing=false;}
  function send(command){if(!socket||socket.destroyed)return Promise.reject(fault("OUTPUT_DISCONNECTED"));const id=++sequence;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(fault("OUTPUT_COMMAND_TIMEOUT"));},5000);pending.set(id,{resolve,reject,timer});socket.write(JSON.stringify({command,request_id:id})+"\n",error=>{if(error){clearTimeout(timer);pending.delete(id);reject(fault("OUTPUT_DISCONNECTED"));}});});}
  function message(value){
    if(value.request_id){const item=pending.get(value.request_id);if(item){pending.delete(value.request_id);clearTimeout(item.timer);value.error==="success"?item.resolve(value.data):item.reject(fault("OUTPUT_COMMAND_FAILED"));}return;}
    if(value.event==="file-loaded"){state.active=true;state.ended=false;ready?.resolve();ready=null;notify(true);return;}
    if(value.event==="end-file"){if(value.reason==="error"){state.error="OUTPUT_MEDIA_FAILED";ready?.reject(fault(state.error));ready=null;}else if(value.reason==="eof"){state.playing=false;state.ended=true;notify(true);}return;}
    if(value.event!=="property-change")return;const data=value.data;
    if(value.name==="time-pos"&&Number.isFinite(data))state.position=data;
    else if(value.name==="duration"&&Number.isFinite(data))state.duration=data;
    else if(value.name==="pause"&&state.active)state.playing=data===false;
    else if(value.name==="paused-for-cache")state.buffering=data===true;
    else if(value.name==="audio-out-params")state.sampleRate=Number(data?.samplerate)||0;
    else if(value.name==="audio-params")state.sourceRate=Number(data?.samplerate)||0;
    notify(value.name!=="time-pos");
  }
  async function start(exclusive){
    if(child&&socket&&!socket.destroyed)return;
    if(connecting)return connecting;
    connecting=(async()=>{
      if(child)await quit();
      if(platform!=="win32")throw fault("OUTPUT_WINDOWS_REQUIRED");if(!config.path)throw fault("OUTPUT_PLAYER_REQUIRED");
      const pipe=`\\\\.\\pipe\\auralane-output-${crypto.randomUUID()}`,ticket=++generation;
      child=spawnProcess(config.path,["--no-config","--load-scripts=no","--autoload-files=no","--ytdl=no","--access-references=no","--no-video","--idle=yes","--no-terminal","--gapless-audio=no","--audio-fallback-to-null=no","--ao=wasapi",`--audio-exclusive=${exclusive?"yes":"no"}`,`--audio-device=${config.device}`,`--input-ipc-server=${pipe}`],{windowsHide:true,stdio:["ignore","ignore","ignore"],shell:false});
      child.on("error",()=>{if(ticket===generation){state.error="OUTPUT_PLAYER_FAILED";failPending();notify(true);}});
      child.once("exit",()=>{if(ticket===generation){child=null;socket?.destroy();socket=null;state.active=false;state.playing=false;failPending();notify(true);}});
      const until=Date.now()+6000;while(Date.now()<until&&ticket===generation&&!disposed){try{socket=await new Promise((resolve,reject)=>{const connection=net.createConnection(pipe);connection.once("connect",()=>{connection.removeListener("error",reject);resolve(connection);});connection.once("error",reject);});break;}catch{await new Promise(resolve=>setTimeout(resolve,80));}}
      if(!socket)throw fault("OUTPUT_PLAYER_UNAVAILABLE");let buffer="";
      socket.on("error",()=>{});socket.on("close",()=>{if(ticket===generation)failPending();});socket.on("data",chunk=>{buffer+=chunk.toString();if(buffer.length>1024*1024){socket.destroy();return;}let end;while((end=buffer.indexOf("\n"))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{message(JSON.parse(line));}catch{}}});
      for(const [index,name]of ["time-pos","duration","pause","paused-for-cache","audio-params","audio-out-params"].entries())await send(["observe_property",index+1,name]);
      state.devices=(await send(["get_property","audio-device-list"])||[]).filter(item=>item.name==="auto"||String(item.name).startsWith("wasapi/")).slice(0,100).map(item=>({name:String(item.name),description:String(item.description||item.name)}));state.mode=exclusive?"exclusive":"shared-fallback";
    })().finally(()=>connecting=null);return connecting;
  }
  async function configure(value){
    await load();if(!value||Object.keys(value).some(key=>!["enabled","path","device"].includes(key)))throw fault("OUTPUT_CONFIG_INVALID");
    const next={...config,...value};if(typeof next.enabled!=="boolean"||typeof next.path!=="string"||next.path.length>512||typeof next.device!=="string"||next.device.length>300||!(next.device==="auto"||next.device.startsWith("wasapi/")))throw fault("OUTPUT_CONFIG_INVALID");
    if(next.path){if(!path.isAbsolute(next.path)||next.path.startsWith("\\\\")||path.basename(next.path).toLowerCase()!=="mpv.exe"||!(await fs.stat(next.path)).isFile())throw fault("OUTPUT_PLAYER_INVALID");const result=await probe(next.path,["--version"],{windowsHide:true,timeout:5000,maxBuffer:65536,shell:false});if(!/^mpv\s+(?:v?\d|[a-f0-9]{7})/im.test(result.stdout||""))throw fault("OUTPUT_PLAYER_INVALID");}
    if(next.enabled&&!next.path)throw fault("OUTPUT_PLAYER_REQUIRED");await quit();config=next;await fs.mkdir(root,{recursive:true});const temp=configFile+".tmp";await fs.writeFile(temp,JSON.stringify(config),{mode:0o600});await fs.rename(temp,configFile);notify(true);return status();
  }
  async function play(value,ticket){
    await load();if(!config.enabled)throw fault("OUTPUT_NOT_ENABLED");const url=mediaUrl(String(value.url||"")),position=Math.max(0,Number(value.position)||0),volume=Math.max(0,Math.min(100,Number(value.volume??100)));
    const loadFile=async exclusive=>{await start(exclusive);state.error="";state.ended=false;state.duration=0;state.position=position;await send(["set_property","pause",true]);
      let timeout;const waiting=new Promise((resolve,reject)=>{ready={resolve,reject};timeout=setTimeout(()=>{ready=null;reject(fault("OUTPUT_MEDIA_TIMEOUT"));},12000);});waiting.catch(()=>{});
      try{await send(["loadfile",url,"replace"]);await waiting;}finally{clearTimeout(timeout);}
      const input=await send(["get_property","audio-params"]).catch(()=>null),output=await send(["get_property","audio-out-params"]).catch(()=>null);
      state.sourceRate=Number(input?.samplerate)||0;state.sampleRate=Number(output?.samplerate)||0;
      if(exclusive&&state.sourceRate&&state.sampleRate&&state.sourceRate!==state.sampleRate)throw fault("OUTPUT_FORMAT_UNSUPPORTED");
      await send(["set_property","volume",volume]);if(position)await send(["seek",position,"absolute+exact"]);await send(["set_property","pause",false]);state.active=true;state.playing=true;notify(true);return status();};
    if(ticket!==playRevision)throw fault("OUTPUT_CANCELLED");
    try{return await loadFile(true);}catch(error){if(ticket!==playRevision||disposed)throw fault("OUTPUT_CANCELLED");await quit();try{return await loadFile(false);}catch(error){state.error=error.code||"OUTPUT_MEDIA_FAILED";notify(true);throw error;}}
  }
  async function command(action,value){await load();if(action==="stop"){if(socket&&!socket.destroyed)await send(["stop"]).catch(()=>{});state.active=false;state.playing=false;state.ended=false;notify(true);return status();}
    if(!state.active)throw fault("OUTPUT_NOT_PLAYING");
    if(action==="pause"||action==="resume"){await send(["set_property","pause",action==="pause"]);state.playing=action==="resume";}
    else if(action==="seek"&&Number.isFinite(value)&&value>=0){await send(["seek",value,"absolute+exact"]);state.position=value;}
    else if(action==="volume"&&Number.isFinite(value)&&value>=0&&value<=100)await send(["set_property","volume",value]);
    else if(action==="speed"&&Number.isFinite(value)&&value>=.25&&value<=4)await send(["set_property","speed",value]);
    else throw fault("OUTPUT_COMMAND_INVALID");return status();}
  return {status,configure:value=>serial(()=>configure(value)),play:value=>{const ticket=++playRevision;ready?.reject(fault("OUTPUT_CANCELLED"));return serial(()=>play(value,ticket));},command:(action,value)=>{if(action==="stop"){playRevision++;ready?.reject(fault("OUTPUT_CANCELLED"));}return serial(()=>command(action,value));},async dispose(){disposed=true;playRevision++;await quit();await jobs;}};
}
module.exports={createNativeOutput,mediaUrl};
