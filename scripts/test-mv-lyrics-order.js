"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const mv = require("../src/renderer/mvLyrics");
const {createLyricsLookup} = require("../src/main/lyricsLookup");
const {query} = require("../src/main/lyricsProviders");

const track = {id:"aaaaaaaaaaa", lyricsMediaType:"video", musicVideoId:"bbbbbbbbbbb",
  title:"Example (Live) [Official Music Video] (合作演出：Guest)", artist:"Artist - Topic",
  musicVideoDuration:192, recordingDuration:180, lengthSeconds:180, isrc:"USABC0100001"};
const result = (providerKey, tier = 2, extras = {}) => ({candidates:[{
  providerKey, synced:tier > 1, tier, lyricsClock:"video", lines:[{text:"Example line", time:tier > 1 ? 12 : null}], ...extras
}]});
const search = options => mv.search({track, current:() => true, rank:c => c.tier, timeout:150, ...options});
const captions = "youtube-transcript", tab = "youtube-music";

test("MV source priority, version and cache identity are independent of the song", () => {
  const providers = mv.order(["genius","lrclib",tab,"betterlyrics",captions,"lrc-red"]);
  assert.deepEqual(providers, ["lrc-red","betterlyrics",captions,tab,"lrclib","genius"]);
  assert.deepEqual(mv.order([tab,captions], true), [tab,captions]);
  const query = mv.identity(track);
  assert.deepEqual(query, {title:"Example (Live)", artist:"Artist", album:""});
  const opts = {owner:"one", providers, query, preferWords:false};
  const key = mv.cacheKey(track, opts);
  const entry = {mvQuery:key,mvSavedAt:1000};
  assert.ok(mv.fresh(entry,key,1001));
  assert.ok(!mv.fresh(entry,key,1000 + 12*3600*1000));
  for (const change of [{owner:"two"}, {providers:[tab]}, {query:{...query,title:"Other"}}, {preferWords:true}]) {
    assert.notEqual(key,mv.cacheKey(track,{...opts,...change}));
  }
  for (const change of [{musicVideoId:"ccccccccccc"}, {musicVideoDuration:180}, {musicVideoMapped:true}]) {
    assert.notEqual(key,mv.cacheKey({...track,...change},opts));
  }
});

test("all six arrival orders choose the same timed cut, not a fast plain tab", async () => {
  const providers = ["lrc-red",captions,tab];
  for (const permutation of ["012","021","102","120","201","210"]) {
    const pending = new Map(), previews = [];
    const work = search({providers, preview:item => previews.push(item.providerKey),
      fetchSource:key => new Promise(resolve => pending.set(key,resolve))});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending.size,3);
    for (const n of permutation) {
      const key = providers[n];
      pending.get(key)(result(key, key === tab ? 1 : 2));
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal((await work).winner.providerKey,"lrc-red");
    assert.ok(previews.length <= 1 && previews.every(key => key === captions));
  }
});

test("word preference, lazy Genius, stale selections, timeouts and no disabled lookups", async () => {
  for (const preferWords of [true,false]) {
    const calls = [];
    const value = await search({providers:[captions,tab,"genius"],preferWords,fetchSource:key => {
      calls.push(key);
      return result(key,key === tab ? 3 : 2);
    }});
    assert.equal(value.winner.providerKey,preferWords ? tab : captions);
    assert.deepEqual(calls,[captions,tab]);
  }
  const fallback = await search({providers:[tab,"genius"],fetchSource:key => key === tab ? {candidates:[]} : result(key,1)});
  assert.equal(fallback.winner.providerKey,"genius");
  let current = true;
  const work = search({providers:[captions], current:() => current, preview:() => assert.fail("stale preview"),
    fetchSource:() => result(captions)});
  current = false;
  assert.equal(await work,null);
  const partial = await search({providers:[tab,captions],timeout:20,fetchSource:key =>
    key === tab ? new Promise(()=>{}) : result(key)});
  assert.equal(partial.winner.providerKey,captions);
  assert.ok(partial.partial);
});

test("video ISRC identification is bounded and cannot delay a higher priority caption", async () => {
  const codes = [];
  const identified = await search({providers:["lrc-red","binilyrics"],fetchSource:(key,phase,code) => {
    codes.push([key,code]);
    return result(key,2,{recordingIsrc:"USABC0100002"});
  }});
  assert.equal(identified.winner.providerKey,"lrc-red");
  assert.deepEqual(codes,[["binilyrics",undefined],["lrc-red","USABC0100002"]]);
  let release;
  const stalled = new Promise(resolve => { release=resolve; });
  const outcome = await search({providers:[captions,"binilyrics"],identifyTimeout:80,
    fetchSource:key => key === captions ? result(key) : stalled});
  release(result("binilyrics"));
  assert.deepEqual(outcome.candidates.map(c => c.providerKey),[captions]);
});

test("third-party searches use the real cut first and require reliable evidence to keep timestamps", async () => {
  const seen = [];
  let document;
  const lookup = createLyricsLookup({youtube:{},lyrics:{searchLyricsCandidates:async data => {
    seen.push([data.id,data.videoId,data.lengthSeconds,data.isrc]);
    return {candidates:[document,{lines:[{text:"[Music]"}]}]};
  }}});
  const lookupCut = async (extras, mapped=true, mvPhase="cut") => {
    document = {...result("lrc-red").candidates[0], ...extras};
    const response = await lookup.search({track:{...track,musicVideoMapped:mapped},options:{providers:["lrc-red"],mvPhase}});
    assert.equal(response.candidates.length,1);
    return response.candidates[0];
  };
  assert.equal((await lookupCut({linkedVideoId:track.musicVideoId})).lyricsClock,"video");
  assert.deepEqual(seen[0],[track.musicVideoId,track.musicVideoId,192,""]);
  assert.equal((await lookupCut({duration:180,sourceDuration:null})).lyricsClock,"approximate");
  assert.equal((await lookupCut({linkedVideoId:"ccccccccccc",duration:180})).lyricsClock,"plain");
  const timed = await lookupCut({duration:180},false,"recording");
  assert.equal(timed.lines[0].time,12);
  assert.equal(timed.synced,true);
  assert.equal(timed.lyricsClock,"approximate");
  assert.equal((await lookupCut({duration:180},true,"recording")).lyricsClock,"mapped");
  assert.equal(seen.at(-1)[2],180);
  assert.equal(seen.at(-1)[3],track.isrc);
});

test("recording time advances as an explicitly unaligned fallback, never outranking an MV or a mapped recording", async () => {
  for (const clock of ["plain","video","mapped"]) {
    const found = await search({providers:["lrc-red",tab,"lrclib"],fetchSource:key => {
      if (key === "lrc-red") return result(key,3,{lyricsClock:"approximate"});
      if (key === tab) return result(key,clock === "video" ? 2 : 1);
      return clock === "mapped" ? result(key,2,{lyricsClock:"mapped"}) : {candidates:[]};
    }});
    assert.equal(found.winner.lyricsClock,clock === "plain" ? "approximate" : clock);
  }
});

test("one TTML request per MV lookup when Bini and lrc.red share the document", async () => {
  const isrc = "USABC0100002";
  const url = "https://lrc.red/s/" + isrc + ".ttml";
  let documents = 0;
  const fetch = async address => {
    if (String(address) === url) {
      documents++;
      return new Response('<tt><body><p begin="00:00:12.000" end="00:00:13.000">Example line</p></body></tt>');
    }
    return Response.json({results:[{title:"Example",artist:"Artist",duration:192,isrc,lyricsUrl:url,videoId:track.musicVideoId}]});
  };
  const input = {title:"Example",artist:"Artist",durationSeconds:192,isrc};
  const first = await query("binilyrics",input,{mvRound:"test-a",fetch});
  assert.equal(first.metadata.linkedVideoId,track.musicVideoId);
  await query("lrc-red",input,{mvRound:"test-a",fetch});
  assert.equal(documents,1);
  await query("lrc-red",input,{mvRound:"test-b",fetch});
  assert.equal(documents,2);
});
