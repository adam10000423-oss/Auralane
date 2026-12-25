"use strict";
const assert=require("node:assert/strict"),http=require("node:http"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),{execFileSync}=require("node:child_process");
const {chromium}=require("playwright-core"),{createMusicServices}=require("../src/main/musicServices");
async function run({nativePage}={}){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"auralane-hls-"));
  const localEncoder=path.join(process.env.LOCALAPPDATA||"","Programs/Python/Python313/Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe");
  const encoder=process.env.FFMPEG_PATH||await fs.access(localEncoder).then(()=>localEncoder,()=>"ffmpeg");
  for(const format of ["mpegts","fmp4","aes128"]){const output=path.join(directory,format);await fs.mkdir(output);const options=[];
    if(format==="aes128"){await fs.writeFile(path.join(output,"key.bin"),require("node:crypto").randomBytes(16));await fs.writeFile(path.join(output,"key.info"),`key.bin\n${path.join(output,"key.bin")}\n`);options.push("-hls_key_info_file",path.join(output,"key.info"));}
    execFileSync(encoder,["-hide_banner","-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=18","-c:a","aac","-b:a","96k","-f","hls","-hls_time","2","-hls_list_size","0","-hls_segment_type",format==="aes128"?"mpegts":format,...options,"index.m3u8"],{stdio:"pipe",cwd:output});}
  let storage="",requests=0,blocked=false,browser,server;
  const service=createMusicServices({vault:{get:async()=>storage,set:async(_id,value)=>{storage=value;}},fetcher:async(url)=>{
    requests++;if(process.env.HLS_DEBUG)console.log("GET",url.pathname);if(blocked)return new Response("offline",{status:503});const name=decodeURIComponent(url.pathname).replace(/^\//,"");
    const file=path.resolve(directory,name);assert.ok(file.startsWith(directory+path.sep));
    const bytes=await fs.readFile(file);return new Response(bytes,{headers:{"content-type":name.endsWith(".m3u8")?"application/vnd.apple.mpegurl":name.endsWith(".ts")?"video/mp2t":"audio/mp4"}});
  }});
  try{
    let page=nativePage;
    if(!page){
      server=http.createServer(async(req,res)=>{const name=req.url==="/"?null:req.url.slice(1);if(![null,"servicePlayback.js","hls.generated.js"].includes(name)){res.writeHead(404).end();return;}res.setHeader("content-type",name?"application/javascript":"text/html");res.end(name?await fs.readFile(path.join(__dirname,"../src/renderer",name)):"<html><body>HLS isolated verification</body></html>");});
      await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
      browser=await chromium.launch({executablePath:"C:/Program Files/Google/Chrome/Application/chrome.exe",headless:true,args:["--autoplay-policy=no-user-gesture-required"]});page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.addScriptTag({url:"/servicePlayback.js"});
    }
    const results=[];
    for(const format of ["mpegts","fmp4","aes128"]){
      console.log("Testing",format);
      const station=await service.saveStation({name:format,url:`https://radio.example/${format}/index.m3u8`}),descriptor=await service.media({kind:"radio",stationId:station.id});
      if(process.env.HLS_DEBUG){const manifest=await(await fetch(descriptor.streamUrl)).text();console.log(manifest);for(const url of [...manifest.matchAll(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/g)].slice(0,2)){const response=await fetch(url[0]);console.log("PROBE",response.status,response.headers.get("x-auralane-error"),(await response.arrayBuffer()).byteLength);}}
      await page.evaluate(async descriptor=>{window.__hlsTest?.destroy();window.__hlsTestAudio?.remove();const audio=window.__hlsTestAudio=new Audio();audio.crossOrigin="anonymous";audio.volume=.02;document.body.append(audio);window.__hlsFailures=[];window.__hlsRecovery=[];window.__hlsTest=AuralaneServicePlayback.init({audio,onError:e=>__hlsFailures.push(e.message),onDiagnostic:e=>__hlsFailures.push(e),onRecovery:n=>__hlsRecovery.push(n),retryDelay:100,stallTimeout:10000});await __hlsTest.load(descriptor);await __hlsTest.resume();},descriptor);
      try{await page.waitForFunction(()=>__hlsTestAudio.currentTime>1&&__hlsTestAudio.readyState>=2,{},{timeout:20000});}catch(error){console.log(await page.evaluate(()=>({failures:__hlsFailures,state:__hlsTest.getState(),ready:__hlsTestAudio.readyState,time:__hlsTestAudio.currentTime,error:__hlsTestAudio.error?.message})));throw error;}
      console.log("Decoded",format);
      const first=await page.evaluate(()=>({time:__hlsTestAudio.currentTime,hls:__hlsTest.getState().hls,errors:__hlsFailures.filter(e=>typeof e==="string"||e.fatal)}));assert.equal(first.hls,true);assert.deepEqual(first.errors,[]);
      await page.evaluate(()=>__hlsTest.pause());const paused=await page.evaluate(()=>__hlsTestAudio.currentTime);await new Promise(r=>setTimeout(r,400));assert.ok(Math.abs(await page.evaluate(()=>__hlsTestAudio.currentTime)-paused)<.1);
      await page.evaluate(()=>__hlsTest.resume());await page.waitForFunction(t=>__hlsTestAudio.currentTime>t+.3,paused);console.log("Resumed",format);
      blocked=true;await page.evaluate(()=>__hlsTestAudio.dispatchEvent(new Event("ended")));await page.waitForFunction(()=>__hlsTest.getState().recovering);
      await page.evaluate(()=>__hlsTest.pause());const recoveryCount=await page.evaluate(()=>__hlsRecovery.length);await new Promise(r=>setTimeout(r,500));assert.equal(await page.evaluate(()=>__hlsRecovery.length),recoveryCount);assert.equal(await page.evaluate(()=>__hlsTestAudio.paused),true);blocked=false;
      await page.evaluate(()=>__hlsTest.resume());await page.waitForFunction(()=>!__hlsTestAudio.paused);
      await page.evaluate(()=>__hlsTest.cancel());assert.equal(await page.evaluate(()=>__hlsTestAudio.getAttribute("src")),null);assert.equal(await page.evaluate(()=>__hlsTest.active()),false);
      results.push({format,...first,pause:true,resume:true,cancel:true,pauseDuringRecovery:true});
    }
    await page.evaluate(()=>{__hlsTest.destroy();__hlsTestAudio.remove();});
    const result={results,requests,directory};await fs.writeFile(path.join(os.tmpdir(),"auralane-hls-playback-result.json"),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return result;
  }finally{await browser?.close();await service.dispose();if(server)await new Promise(resolve=>server.close(resolve));}
}
module.exports={run};if(require.main===module)run().catch(error=>{console.error(error);process.exitCode=1;});
