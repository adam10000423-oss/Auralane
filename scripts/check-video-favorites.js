"use strict";
const assert = require("node:assert/strict");

module.exports = async function checkVideoFavorites(page) {
  page.setDefaultTimeout(8000);
  await page.evaluate(()=>{
    // Independent silent WAVs let Chromium exercise the real media element and seeks.
    const silence = ()=>{
      const n=8000*20, data=new ArrayBuffer(44+n), view=new DataView(data);
      const tag=(i,t)=>[...t].forEach((ch,k)=>view.setUint8(i+k,ch.charCodeAt(0)));
      tag(0,"RIFF");view.setUint32(4,n+36,true);tag(8,"WAVEfmt ");view.setUint32(16,16,true);
      view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,8000,true);
      view.setUint16(32,1,true);view.setUint16(34,8,true);tag(36,"data");view.setUint32(40,n,true);
      new Uint8Array(data,44).fill(128);
      return URL.createObjectURL(new Blob([data],{type:"audio/wav"}));
    };
    window.movie={id:"videofixtur",title:"Fixture performance",artist:"Demo",musicVideoType:"MUSIC_VIDEO_TYPE_UGC",isVideo:true};
    window.single={id:"songfixture",title:"Fixture single",artist:"Demo",musicVideoType:"MUSIC_VIDEO_TYPE_ATV",isVideo:false};
    window.mediaCalls=[];
    window.testPlayback=payload=>{
      mediaCalls.push(payload);
      if (window.missingSong && payload.fromVideo) throw Error(JSON.stringify({code:"MV_SONG_NOT_FOUND",message:"No song"}));
      const result={streamUrl:silence(),mode:"direct",details:{lengthSeconds:20}};
      if (payload.fromVideo) return {...result,songTrack:single,positionMap:[{sourceStart:0,targetStart:3,duration:16}]};
      if (payload.mediaType==="video") return {...result,musicVideoId:movie.id};
      return result;
    };
    window.testSearch=()=>({candidates:[]});
    state.settings.smartQueue=false;
    state.settings.offlineMode=false;
    state.settings.lyricsAutoTranslate=false;
    state.settings.lyricsAutoRomanize=false;
    els.audio.muted=true;
    if (!els.audio.readyState) els.audio.currentTime=30;
    switchView("liked");
    renderLiked({tracks:[single,movie],sections:[]});
  });
  await page.locator('[data-liked-filter="video"]').click();
  const rows=page.locator("#likedResults [data-track-id]");
  assert.equal(await rows.count(),1);
  assert.equal(await rows.first().getAttribute("data-track-id"),"videofixtur");
  await rows.first().click();
  const toggle=page.locator(".music-video-toggle");
  const song=toggle.locator("button").first(), video=toggle.locator("button").last();
  await page.waitForFunction(()=>state.musicVideo.getState().mode==="video"&&!els.audio.paused&&els.audio.readyState>=2);
  assert.equal(await video.textContent(),"Video");
  assert.equal(await video.getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator(".music-video-panel").isVisible(),false);
  assert.ok(await page.evaluate(()=>mediaCalls.every(p=>!p.fromVideo&&!p.includeVideo)));
  await page.evaluate(()=>{els.audio.pause();els.audio.currentTime=8;});
  await song.click();
  await page.waitForFunction(()=>state.musicVideo.getState().mode==="song"&&!state.musicVideo.getState().busy);
  const recording=await page.evaluate(()=>[displayedMediaTrack().title,localLyricsKey(),Math.round(els.audio.currentTime),els.audio.paused]);
  assert.deepEqual(recording,["Fixture single","songfixture",5,true]);
  await page.evaluate(()=>setLyricsExpanded(true));
  for (const panel of ["queue","lyrics"]) {
    const paths = svg=>Array.from(svg.querySelectorAll("path"),path=>path.getAttribute("d"));
    const reference = await page.locator('.side-tab[data-side-panel="'+panel+'"] svg').evaluate(paths);
    assert.ok(reference.length);
    assert.deepEqual(await page.locator("#expandedPlayer #"+panel+"Button svg").evaluate(paths),reference);
  }
  assert.equal(await page.locator("#expandedPlayer .music-video-toggle button").last().textContent(),"Video");
  assert.ok(await toggle.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.evaluate(()=>setLyricsExpanded(false));
  await video.click();
  await page.waitForFunction(()=>state.musicVideo.getState().mode==="video"&&!state.musicVideo.getState().busy);
  assert.deepEqual(await page.evaluate(()=>[state.musicVideo.getState().videoId,Math.round(els.audio.currentTime),els.audio.paused]),["videofixtur",8,true]);
  await page.evaluate(()=>{window.missingSong=true;window.beforeMissing=els.audio.src;});
  await song.click();
  await page.waitForFunction(()=>mediaCalls.filter(p=>p.fromVideo).length===2&&!state.musicVideo.getState().busy);
  assert.ok(await page.evaluate(()=>els.audio.src===beforeMissing&&state.musicVideo.getState().mode==="video"));
  await page.evaluate(()=>{state.currentTrack=single;renderNow();});
  assert.equal(await song.getAttribute("aria-pressed"),"true");
};
