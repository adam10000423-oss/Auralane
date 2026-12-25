"use strict";
const assert = require("node:assert/strict");

// Uses the silent, 20-second WAV playback adapter installed by check-video-favorites.
module.exports = async function checkRepeatQueue(page) {
  const prepare = await page.evaluate(async () => {
    state.shuffleEnabled=false;
    state.settings.crossfadeSeconds=0;
    state.settings.queueLock=false;
    state.settings.smartQueue=false;
    state.repeatMode="off";
    state.sleepFinishMode=null;
    switchSidePanel("queue");
    const [a,b,c]=["a","b","c"].map(id=>({id,title:id,artist:"Test",musicVideoType:"MUSIC_VIDEO_TYPE_ATV"}));
    await setQueue([a,c],{source:null});
    await playQueueIndex(0);
    await Promise.all([playNext(b),playNext(b)]);
    return [state.queue.map(t=>t.id),new Set(state.queue.map(queueKey)).size];
  });
  assert.deepEqual(prepare,[["a","b","b","c"],4]);
  const playThrough = async index => {
    await page.waitForFunction(()=>Number.isFinite(els.audio.duration) && els.audio.readyState>=2 && !els.audio.paused);
    const old = await page.evaluate(()=>{els.audio.currentTime=els.audio.duration-0.18;return els.audio.src;});
    await page.waitForFunction(([i,previous])=>state.currentIndex===i && els.audio.src!==previous &&
      els.audio.readyState>=2 && !els.audio.paused && els.audio.currentTime<10,[index,old],{timeout:12000});
    const selected=await page.evaluate(()=>[...els.queueList.querySelectorAll(".queue-row.active")].map(n=>Number(n.dataset.index)));
    assert.deepEqual(selected,[index]);
  };
  await playThrough(1);
  await playThrough(2);
  const saved=await page.evaluate(()=>playbackSessionSnapshot());
  assert.equal(saved.currentIndex,2);
  await playThrough(3);
  const result=await page.evaluate(async snapshot=>{
    els.audio.pause();
    state.queue = JSON.parse(JSON.stringify(state.queue));
    restorePlaybackSession(snapshot);
    const restored = currentQueueIndex();
    const selectedKey=queueKey(state.currentTrack);
    await removeQueueItem(1);
    const afterRemoval=[currentQueueIndex(),queueKey(state.currentTrack)===selectedKey];
    await reorderQueueItem(1,3);
    const afterMove=currentQueueIndex();
    await addToQueue(state.currentTrack);
    await addToQueue(state.currentTrack);
    const added=state.queue.map(t=>t.id);
    state.shuffleEnabled=true;
    await playNext(state.currentTrack);
    await playNext(state.currentTrack);
    const shuffled=[nextQueueIndex(),new Set(ensureShuffleOrder()).size,state.queue.length];
    state.shuffleEnabled=false;
    const [a,c,b] = state.queue;
    await setQueue([a,c,b,{id:"radio",autoplay:true}]);
    state.currentTrack=a;
    await playNext(b);
    await playNext(b);
    await addToQueue(b);
    const copies = state.queue.map(t=>t.id);
    return {restored,afterRemoval,afterMove,added,shuffled,copies};
  },saved);
  assert.deepEqual(result,{restored:2,afterRemoval:[1,true],afterMove:2,added:["a","c","b","b","b"],shuffled:[3,7,7],
    copies:["a","b","b","c","b","b","radio"]});
};
