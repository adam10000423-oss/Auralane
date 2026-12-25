"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),path=require("node:path");
test("word highlighting snapshots playback and motion policy once per line, not per word",()=>{
  const app=fs.readFileSync(require.resolve("../src/renderer/app.js"),"utf8"),start=app.indexOf("function updateWordHighlights("),end=app.indexOf("\nfunction lyricLineEndTime(",start);
  const calls={playing:0,motion:0,fill:0,word:0},scope={window:{AuralaneLyricFill:{update:()=>calls.fill++},AuralaneLyricMotion:{updateWord:()=>calls.word++}},els:{audio:{}},lyricWidgetIsPlaying:()=>{calls.playing++;return true;},lyricsMotionDisabled:()=>{calls.motion++;return false;}};
  vm.createContext(scope);vm.runInContext(app.slice(start,end),scope);
  const words=Array.from({length:40},()=>({dataset:{start:"0",end:"3"},classList:{contains:()=>true,toggle(){}}}));
  scope.updateWordHighlights({_cachedLyricWords:words},1);
  assert.deepEqual(calls,{playing:1,motion:1,fill:40,word:40});
});
test("completed word animations retire without clearing sung pixels and can be sought backward",async()=>{
  const {chromium}=require("playwright-core"),browser=await chromium.launch({channel:"msedge",headless:true});
  try{const page=await browser.newPage();await page.setContent('<html data-color-scheme="dark"><body><div class="lyrics-list"><span class="lyric-word lyric-fluid-word" data-start="0" data-end="2">Stable<span class="lyric-word-fill">Stable</span></span></div></body></html>');
    await page.addStyleTag({path:path.resolve(__dirname,"../src/renderer/renderPerformance.css")});await page.addScriptTag({path:path.resolve(__dirname,"../src/renderer/lyricFill.js")});
    await page.evaluate(()=>{window.word=document.querySelector(".lyric-word");window.clock={paused:false,seeking:false,readyState:4,playbackRate:1};AuralaneLyricFill.update(word,1,clock,true);word._fillAnimation.finish();});
    await page.waitForFunction(()=>word._fillAnimation===null);assert.equal(await page.evaluate(()=>word.classList.contains("lyric-fill-complete")),true);assert.equal(await page.evaluate(()=>document.getAnimations().length),0);assert.match(await page.evaluate(()=>word.querySelector(".lyric-word-fill").style.clipPath),/0%/);
    await page.evaluate(()=>AuralaneLyricFill.update(word,.25,clock,false));assert.equal(await page.evaluate(()=>word._fillAnimation.currentTime),250);assert.equal(await page.evaluate(()=>word.classList.contains("lyric-fill-complete")),false);
    await page.evaluate(()=>{const finish=word._fillAnimation.onfinish;AuralaneLyricFill.update(word,.1,clock,false);finish();});assert.equal(await page.evaluate(()=>word._fillAnimation.currentTime),100);assert.equal(await page.evaluate(()=>word.classList.contains("lyric-fill-complete")),false,"A queued old finish cannot overwrite a backward seek");
  }finally{await browser.close();}
});
