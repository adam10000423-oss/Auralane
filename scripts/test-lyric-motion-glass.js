"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),os=require("node:os");
const {chromium}=require("playwright-core");
const renderer=path.resolve(__dirname,"../src/renderer");
test("following lines move in staggered order without a first-frame jump or opacity reset",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage();await page.setContent('<div id="host" style="height:300px;width:500px;overflow:auto"><div id="list">'+Array.from({length:100},(_,i)=>`<div class="lyric-line" style="height:65px;opacity:.8">Line ${i}</div>`).join("")+"</div></div>");
    await page.addScriptTag({path:path.join(renderer,"lyricMotion.js")});
    const initial=await page.evaluate(()=>{
      const host=document.getElementById("host"),anchor=document.querySelectorAll(".lyric-line")[3],lines=[...document.querySelectorAll(".lyric-line")];
      const before=lines.slice(0,7).map(line=>line.getBoundingClientRect().top);
      AuralaneLyricMotion.follow(host,180,anchor);
      return {deltas:lines.slice(0,7).map((line,i)=>line.getBoundingClientRect().top-before[i]),delays:document.getAnimations().map(animation=>animation.effect.getTiming().delay),count:document.getAnimations().length};
    });
    assert.ok(initial.deltas.every(delta=>Math.abs(delta)<1),JSON.stringify(initial));assert.ok(new Set(initial.delays).size>3);assert.ok(initial.count<=21);
    await page.evaluate(()=>{for(const animation of document.getAnimations()){animation.pause();animation.currentTime=180;}});
    const moving=await page.evaluate(()=>[...document.querySelectorAll(".lyric-line")].slice(0,7).map(line=>AuralaneLyricMotion.lineOffset(line)));
    assert.ok(moving[0]<moving[3]-10,JSON.stringify(moving));
    const interruption=await page.evaluate(()=>{
      const host=document.getElementById("host"),lines=[...document.querySelectorAll(".lyric-line")],before=lines[3].getBoundingClientRect().top;
      AuralaneLyricMotion.follow(host,230,lines[4]);
      const jump=lines[3].getBoundingClientRect().top-before;
      const beforeCancel=lines[4].getBoundingClientRect().top;AuralaneLyricMotion.cancelScroll(host);
      return{jump,cancelJump:lines[4].getBoundingClientRect().top-beforeCancel,opacity:getComputedStyle(lines[3]).opacity};
    });
    assert.ok(Math.abs(interruption.jump)<1,JSON.stringify(interruption));assert.ok(Math.abs(interruption.cancelJump)<1,JSON.stringify(interruption));assert.equal(interruption.opacity,"0.8");
    await page.evaluate(()=>AuralaneLyricMotion.follow(document.getElementById("host"),250,document.querySelectorAll(".lyric-line")[4],{disabled:true}));
    assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
  }finally{await browser.close();}
});
test("timed motion preserves fill, pauses on stalls, seeks and stays bounded",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:800}});
    await page.setContent('<html data-color-scheme="dark"><body><div class="lyrics-list" id="lyricsPane"><div class="lyric-line active"><div class="lyric-original"><span class="lyric-word lyric-fluid-word" data-start="1" data-end="3">Tomorrow<span class="lyric-word-fill">Tomorrow</span></span></div></div></div></body></html>');
    for(const file of ["styles.css","renderPerformance.css","lyricMotion.css"])await page.addStyleTag({path:path.join(renderer,file)});
    for(const file of ["lyricMotion.js","lyricFill.js"])await page.addScriptTag({path:path.join(renderer,file)});
    const result=await page.evaluate(()=>{
      const word=document.querySelector(".lyric-word"),audio={paused:true,readyState:4,playbackRate:1};
      for(let i=0;i<40;i++){AuralaneLyricFill.update(word,1.8,audio,false);AuralaneLyricMotion.updateWord(word,1.8,audio,false);}
      const fill=word._fillAnimation,motion=word._motionAnimation;
      const transform=getComputedStyle(word).transform,rect=word.getBoundingClientRect(),opacity=getComputedStyle(word).opacity;
      const frozen=motion.playState==="paused"&&Math.abs(motion.currentTime-800)<1;
      AuralaneLyricMotion.updateWord(word,2,audio,false);
      const reused=word._motionAnimation===motion&&word._fillAnimation===fill;
      AuralaneLyricFill.update(word,3.1,audio,false);AuralaneLyricMotion.updateWord(word,3.1,audio,false);
      const complete=word.classList.contains("lyric-fill-complete")&&!word._motionAnimation&&getComputedStyle(word).opacity===opacity;
      AuralaneLyricFill.update(word,1.5,audio,false);AuralaneLyricMotion.updateWord(word,1.5,audio,false);
      const seek=word._motionAnimation.currentTime===500&&!word.classList.contains("lyric-fill-complete");
      AuralaneLyricMotion.updateWord(word,1.6,audio,false,{disabled:true});
      const disabled=!word._motionAnimation;
      for(let i=0;i<2000;i++){const span=word.cloneNode(true);span.dataset.start="20";span.dataset.end="21";document.querySelector(".lyric-original").append(span);AuralaneLyricMotion.updateWord(span,1.5,audio,false);}
      const bounded=document.getAnimations().filter(animation=>animation.id==="auralane-word-motion").length===0;
      AuralaneLyricMotion.enter(document.querySelector(".lyric-line"));
      const lineNoOpacity=document.getAnimations().every(animation=>!animation.effect.getKeyframes().some(frame=>"opacity"in frame));
      return {frozen,reused,complete,seek,disabled,bounded,lineNoOpacity,transform,width:rect.width};
    });
    for(const key of ["frozen","reused","complete","seek","disabled","bounded","lineNoOpacity"])assert.equal(result[key],true,key);
    assert.notEqual(result.transform,"none");assert.ok(result.width>0);
    const intro=await page.evaluate(()=>{
      const node=document.createElement("button");node.className="lyrics-intro active";node.dataset.introUntil="9";node.innerHTML="<span></span><span></span><span></span>";document.body.append(node);
      AuralaneLyricMotion.updateIntro(node,4.5,{paused:true},false);
      const progress=node._introAnimations.map(animation=>animation.currentTime),pause=node._introAnimations.every(animation=>animation.playState==="paused");
      AuralaneLyricMotion.updateIntro(node,10,{paused:true},false);
      return {progress,pause,clean:!node._introAnimations};
    });
    assert.deepEqual(intro,{progress:[4500,4500,4500],pause:true,clean:true});
  }finally{await browser.close();}
});
test("glass actually refracts background pixels and cleans up on theme and power changes",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:800,height:500}});
    await page.setContent('<html data-color-scheme="dark"><body data-material="glass" style="margin:0;--surface:#18191d;--ink:white;--glass-surface-fill:30%;background:repeating-conic-gradient(#e24b65 0% 25%,#55b7af 0% 50%) 0 0/24px 24px"><div class="topbar" style="position:absolute;left:100px;top:100px;width:500px;height:160px;border-radius:24px"><span style="position:absolute;left:100px;top:60px;color:white;font:24px sans-serif">Auralane</span></div></body></html>');
    await page.addStyleTag({path:path.join(renderer,"liquidGlass.css")});await page.addScriptTag({path:path.join(renderer,"liquidGlass.js")});
    await page.waitForFunction(()=>AuralaneLiquidGlass.stats().surfaces===1);
    await page.waitForTimeout(100);
    const refracted=await page.screenshot({path:path.join(os.tmpdir(),"auralane-liquid-refraction.png")});
    await page.evaluate(()=>document.querySelector(".topbar").style.setProperty("backdrop-filter","saturate(1.14)","important"));
    const flat=await page.screenshot();
    const pixels=await page.evaluate(async images=>{
      const load=async data=>{const img=new Image();img.src="data:image/png;base64,"+data;await img.decode();const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=img.height;const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);return ctx.getImageData(0,0,img.width,img.height).data;};
      const [a,b]=await Promise.all(images.map(load));let edge=0,center=0;
      for(let y=105;y<255;y++)for(let x=105;x<595;x++){const i=(y*800+x)*4,delta=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);if(delta>50){if(x<130||x>570||y<130||y>230)edge++;else center++;}}
      return{edge,center};
    },[refracted.toString("base64"),flat.toString("base64")]);
    assert.ok(pixels.edge>1000,JSON.stringify(pixels));
    assert.ok(pixels.center<pixels.edge/2,JSON.stringify(pixels));
    await page.evaluate(()=>{document.querySelector(".topbar").style.removeProperty("backdrop-filter");document.documentElement.classList.add("apt-low-power");});
    await page.waitForFunction(()=>AuralaneLiquidGlass.stats().maps===0);
    await page.evaluate(()=>{document.documentElement.classList.remove("apt-low-power");document.body.dataset.material="standard";});
    await page.waitForTimeout(150);assert.equal(await page.locator(".liquid-lens").count(),0);
    await page.evaluate(()=>{document.body.dataset.material="glass";});await page.waitForFunction(()=>AuralaneLiquidGlass.stats().surfaces===1);
    assert.equal(await page.evaluate(()=>AuralaneLiquidGlass.stats().mapBuilds),1,"Reopening the same glass surface must not re-encode its optical map");
    await page.evaluate(()=>{for(let width=300;width<350;width++){document.querySelector('.topbar').style.width=`${width}px`;AuralaneLiquidGlass.refresh();}});
    assert.ok(await page.evaluate(()=>AuralaneLiquidGlass.stats().cachedMaps)<=24);
    for(let i=0;i<8;i++)await page.evaluate(()=>AuralaneLiquidGlass.refresh());
    assert.equal(await page.evaluate(()=>AuralaneLiquidGlass.stats().maps),1);
    await page.evaluate(()=>AuralaneLiquidGlass.destroy());assert.equal(await page.locator("filter").count(),0);
  }finally{await browser.close();}
});
