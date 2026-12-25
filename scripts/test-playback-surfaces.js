"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createOutputRoute} = require("../src/renderer/outputRoute");
const {createLyricsLookup} = require("../src/main/lyricsLookup");
const cut = { id:"abcdefghijk", lyricsMediaType:"video", musicVideoId:"12345678901", recordingDuration:180, musicVideoDuration:192 };
const demo = { found:true, duration:180, synced:true, lines:[{text:"Test cue", time:0}], provider:"Test" };

test("the latest device wins even while an earlier switch is in flight", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const context = {sinkId:"", async setSinkId(value) {
    calls.push(value);
    if (value === "first") await pending.promise;
    this.sinkId = value;
  }};
  const route = createOutputRoute(() => context);
  const first = route.select("first");
  await Promise.resolve();
  const second = route.select("second");
  pending.resolve();
  assert.deepEqual(await first, {stale:true});
  assert.deepEqual(await second, {id:"second"});
  assert.deepEqual(calls, ["first","second"]);
  assert.deepEqual(await route.select("default"), {id:"default"});
  assert.equal(context.sinkId,"");
});

test("confirm the active node only, roll back rejection or wrong readback", async () => {
  const element = {sinkId:"original",async setSinkId(id) {
    if (id === "restricted") throw new DOMException("denied","NotAllowedError");
    this.sinkId = id === "bad" ? "other" : id;
  }};
  let context = null;
  const route = createOutputRoute(() => context || element);
  assert.equal(route.supported(),true);
  assert.deepEqual(await route.select("restricted"), {id:"original",error:"NotAllowedError"});
  assert.deepEqual(await route.select("bad"), {id:"original",error:"InvalidStateError"});
  context = {};
  assert.equal(route.supported(),false);
  assert.equal((await route.select("other")).error,"NotSupportedError");
  assert.equal(route.read(),null);
  context = {sinkId:"",setSinkId:element.setSinkId};
  assert.equal((await route.select("new")).id,"new");
  assert.equal(element.sinkId,"original");
});

test("actual MV lyrics tab is returned before slow captions, without a recording lookup", async () => {
  const gate = Promise.withResolvers();
  const ids = [];
  const lookup = createLyricsLookup({
    youtube: {getTranscript:()=>gate.promise, getMusicLyrics:async id => {ids.push(id);return {lyricsVideoId:id,lyricsBrowseId:"tab"};}},
    lyrics: {lyricsFromMusicResponse:()=>({...demo,provider:"YouTube Music"}),lyricsFromTranscriptResponse:()=>({found:false}),
      searchLyricsCandidates:()=>assert.fail("unexpected recording lookup")}
  });
  let alarm;
  try {
    const result = await Promise.race([lookup.search({track:cut}),
      new Promise((_,reject)=>{alarm=setTimeout(()=>reject(new Error("Blocked by captions")),500);})]);
    assert.deepEqual(ids,[cut.musicVideoId]);
    assert.equal(result.candidates[0].lyricsClock,"video");
    assert.equal(result.candidates[0].lines[0].time,0);
  } finally { clearTimeout(alarm); gate.resolve(null); }
});

test("non-vocal captions do not mask a pure text tab; wrong ID cannot supply MV time", async () => {
  let linked = cut.musicVideoId;
  const lookup = createLyricsLookup({
    youtube:{getTranscript:async()=>({}),getMusicLyrics:async()=>({lyricsVideoId:linked})},
    lyrics:{lyricsFromTranscriptResponse:()=>({...demo,lines:[{text:"[Music]",time:0}]}),
      lyricsFromMusicResponse:()=>linked === cut.musicVideoId ? {...demo,synced:false,lines:[{text:"Plain demo",time:null}]} : demo}
  });
  const plain = await lookup.find({track:cut});
  assert.equal(plain.mvFallback,false);
  assert.equal(plain.synced,false);
  linked = cut.id;
  const unrelated = await lookup.find({track:cut});
  assert.equal(unrelated.mvFallback,true);
  assert.equal(unrelated.lines[0].time,null);
  assert.equal((await lookup.find({track:{...cut,musicVideoId:""}})).found,false);
});

test("only a mapped, matching recording can use a recording timebase", async () => {
  const options = {includeYouTube:false, providers:["test"]};
  const lookup = createLyricsLookup({youtube:{},lyrics:{findLyrics:async()=>demo}});
  const plain = await lookup.find({track:cut,options});
  assert.equal(plain.synced,false);
  const aligned = await lookup.find({track:{...cut,musicVideoMapped:true},options});
  assert.equal(aligned.lyricsClock,"mapped");
  assert.equal(aligned.lines[0].time,0);
  assert.equal((await lookup.find({track:{...cut,musicVideoMapped:true,recordingDuration:155},options})).synced,false);
});
