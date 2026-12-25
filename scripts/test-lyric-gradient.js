"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {chromium}=require("playwright-core");

test("word fill feathers its boundary in both directions without rebuilding animation or leaking endpoints",async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage({deviceScaleFactor:1});
    await page.setContent('<style>body{margin:0;background:#303030}[dir]{width:240px}.lyric-fluid-word{position:relative;display:block;width:240px;height:60px;font-size:40px}.lyric-word-fill{position:absolute;inset:0}.lyric-fill-glyph{height:100%;background:white}</style><div dir="ltr"><span class="lyric-fluid-word" data-start="1" data-end="3"><span class="lyric-word-fill"></span></span></div>');
    await page.addScriptTag({path:path.join(__dirname,"../src/renderer/lyricFill.js")});
    async function pixels(now){
      await page.evaluate(now=>{window.word=document.querySelector('.lyric-fluid-word');AuralaneLyricFill.update(word,now,{paused:true,readyState:4,playbackRate:1},false);},now);
      const png=await page.screenshot({clip:{x:0,y:0,width:240,height:60}});
      return page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=240;canvas.height=60;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const row=ctx.getImageData(0,30,240,1).data;return Array.from({length:240},(_,i)=>row[i*4]);},png.toString('base64'));
    }
    for(const direction of ["ltr","rtl"]){
      await page.locator('[dir]').evaluate((node,dir)=>node.dir=dir,direction);
      assert.ok((await pixels(0)).every(v=>v===48),"Unstarted word must be entirely unfilled");
      const row=await pixels(2),ramp=row.filter(v=>v>55&&v<248);
      assert.ok(ramp.length>=24&&ramp.length<=36,`Boundary must contain a clearly visible gradient (${direction}: ${ramp.length})`);
      assert.ok(new Set(ramp).size>=24);
      assert.equal(await page.evaluate(()=>word._fillAnimation.effect.getKeyframes().every(frame=>!('maskPosition' in frame))),true);
      assert.equal(row[20],direction==="ltr"?255:48);assert.equal(row[220],direction==="ltr"?48:255);
      await page.evaluate(()=>{window.original=word._fillAnimation;for(let i=0;i<100;i++)AuralaneLyricFill.update(word,2+i/1000,{paused:true,readyState:4,playbackRate:1},false);});
      assert.equal(await page.evaluate(()=>word._fillAnimation===original),true);
      assert.ok((await pixels(3.01)).every(v=>v===255),"Completed fill must be solid");
      assert.equal(await page.evaluate(()=>word._fillAnimation),null);
      assert.equal(await page.locator('.lyric-word-fill').evaluate(node=>getComputedStyle(node).maskImage),"none");
      const seek=await pixels(2);assert.ok(seek.some(v=>v>55&&v<248),"Seeking backwards restores the gradient");
      await page.evaluate(()=>AuralaneLyricFill.reset(word));
    }
  }finally{await browser.close();}
});
