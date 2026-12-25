"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const MV = require("../src/main/musicVideo"), Time = require("../src/renderer/mvTimeline"), { YouTube } = require("../src/main/innertube"), { InnerTubeClient } = require("../src/main/innertube.legacy"), { createService } = require("../src/tauri/service");
const track = { id: "aaaaaaaaaaa", title: "Song", artist: "Artist", duration: "3:20", album: { id: "MPREfixture" } };
test("renderer reads structured native and Electron errors without exposing arbitrary fields", () => {
  const {errorInfo}=require("../src/renderer/musicVideo");
  assert.equal(errorInfo(new Error('Error invoking remote method: Error: {"code":"MV_LOOKUP_FAILED","stage":"lookup","message":"Unavailable"}')).code,"MV_LOOKUP_FAILED");
  assert.equal(errorInfo({code:"MV_URL_EXPIRED",message:"Expired"}).code,"MV_URL_EXPIRED");
  assert.equal(errorInfo('{"code":"OTHER","message":"Untrusted"}').code,undefined);
  assert.equal(errorInfo('{"code":"MV_HTTP_403","cookie":"private","stage":"video"}').cookie,undefined);
});
const video = { id: "bbbbbbbbbbb", title: "Song", artist: "Artist", duration: "3:30", musicVideoType: "MUSIC_VIDEO_TYPE_OMV", isVideo: true };
const playback = async (id) => ({ streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "https://r.googlevideo.com/video", musicVideoId: id });
test("radio-edit search retains an official query for the undecorated title before broadening",async()=>{
  const queries=[],official={...video,title:"Animals",artist:"Martin Garrix",duration:"3:12"};
  const y={playback,search:async query=>{queries.push(query);return{tracks:query==="Animals Martin Garrix official music video"?[official]:[]};}};
  const result=await MV.resolve(y,{track:{id:track.id,title:"Animals (Radio Edit)",artist:"Martin Garrix",duration:"2:57"}});
  assert.equal(result.musicVideoId,video.id);assert.deepEqual(queries,["Animals (Radio Edit) Martin Garrix official music video","Animals Martin Garrix official music video"]);
});
test("short original titles are supported with official identity evidence, not loose artist substrings",()=>{
  const short={...track,title:"光",artist:"陳綺貞"};
  assert.equal(MV.matches(short,{...video,title:"光",artist:"陳綺貞"}),true);
  assert.equal(MV.matches(short,{...video,title:"光",artist:"陳綺貞",musicVideoType:"MUSIC_VIDEO_TYPE_UGC"}),false);
  assert.equal(MV.matches({...track,artist:"Air"},{...video,artist:"Air Supply"}),false);
});
test("restored video rows recover their own official type instead of searching for a different upload",async()=>{
  const y={playback,musicVideoMetadata:async()=>({...video,id:track.id}),search:async()=>{throw new Error("Must not search a known video");}};
  const result=await MV.resolve(y,{track:{...track,album:null}});assert.equal(result.musicVideoId,track.id);assert.equal(result.mappingSource,"metadata");
});
test("official timing maps handle intro, gaps, reverse switches and malformed data", () => {
  const map = Time.fromRaw([{ primaryVideoStartTimeMilliseconds: "0", counterpartVideoStartTimeMilliseconds: "7000", durationMilliseconds: "10000" }, { primaryVideoStartTimeMilliseconds: "10000", counterpartVideoStartTimeMilliseconds: "20000", durationMilliseconds: "15000" }]);
  assert.equal(Time.position(3, map), 10);
  assert.equal(Time.position(10, map, true), 3);
  assert.equal(Time.position(18, map, true), 10);
  assert.equal(Time.position(1e3, map), 35);
  assert.equal(Time.fromRaw([null]), null);
  assert.equal(Time.fromRaw([{ primaryVideoStartTimeMilliseconds: null, counterpartVideoStartTimeMilliseconds: 1, durationMilliseconds: 1 }]), null);
  assert.equal(Time.normalize([{ sourceStart: 0, targetStart: 0, duration: 5 }, { sourceStart: 3, targetStart: 7, duration: 5 }]), null);
  assert.equal(Time.position(5, null), 5);
});
test("counterpart parser retains and reverses a paired segment map", async () => {
  const y = new YouTube({});
  y._client.request = async () => ({ playlistPanelVideoWrapperRenderer: { primaryRenderer: { playlistPanelVideoRenderer: { videoId: track.id } }, counterpart: [{ counterpartRenderer: { playlistPanelVideoRenderer: { videoId: video.id } }, segmentMap: { segment: [{ primaryVideoStartTimeMilliseconds: "0", counterpartVideoStartTimeMilliseconds: "5000", durationMilliseconds: "20000" }] } }] } });
  assert.equal(Time.position(3, (await y.musicVideoLink(track.id)).positionMap), 8);
  assert.equal(Time.position(8, (await y.musicVideoLink(video.id)).positionMap), 3);
});
test("authoritative map and concurrent lookup are shared, but stream URLs are freshly resolved", async () => {
  let pairs = 0, streams = 0, release;
  const y = { musicVideoLink: async () => {
    pairs++;
    await new Promise((resolve) => {
      release = resolve;
    });
    return { videoId: video.id, positionMap: [{ sourceStart: 0, targetStart: 7, duration: 100 }] };
  }, playback: async (id) => {
    streams++;
    return playback(id);
  } };
  const first = MV.resolve(y, { track }), second = MV.resolve(y, { track });
  release();
  const results = await Promise.all([first, second]);
  assert.equal(pairs, 1);
  assert.equal(streams, 2);
  assert.equal(results[0].mappingSource, "counterpart");
  assert.equal(Time.position(1, results[0].positionMap), 8);
});
test("album video and alternate album lookup precede search and reject unrelated songs", async () => {
  const albums = [];
  const y = { musicVideoAlbum: async (id) => {
    albums.push(id);
    return id === "MPREfixture" ? { tracks: [{ ...video, title: "Other Song" }], alternateAlbums: ["MPREalternate"] } : { tracks: [video] };
  }, search: async () => {
    throw new Error("Should not search");
  }, playback };
  const result = await MV.resolve(y, { track });
  assert.equal(result.mappingSource, "album");
  assert.equal(result.musicVideoId, video.id);
  assert.deepEqual(albums, ["MPREfixture", "MPREalternate"]);
});
test("album parser uses only release shelves, never recommendation carousels", async () => {
  const row = (id) => ({ musicResponsiveListItemRenderer: { playlistItemData: { videoId: id }, navigationEndpoint: { watchEndpoint: { videoId: id, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_OMV" } } } }, flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Song" }] } } }] } });
  const y = new InnerTubeClient({});
  y.request = async () => ({ contents: { twoColumnBrowseResultsRenderer: { secondaryContents: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: [row(video.id)] } }, { musicCarouselShelfRenderer: { contents: [row("ccccccccccc")] } }] } } } } });
  assert.deepEqual((await y.albumVideoPage("MPREfixture")).tracks.map((track2) => track2.id), [video.id]);
});
test("broad search retries without official wording and does not cache transient errors", async () => {
  const queries = [];
  const y = { search: async (query) => {
    queries.push(query);
    if (query.includes("official")) throw new Error("Temporary network problem");
    return { tracks: [video] };
  }, playback };
  const result = await MV.resolve(y, { track: { ...track, album: null } });
  assert.equal(result.musicVideoId, video.id);
  assert.equal(queries.length, 2);
  assert.ok(!queries[1].includes("official"));
  let failed = 0;
  const offline = { search: async () => {
    failed++;
    throw new Error("Offline");
  }, playback };
  for (let i = 0; i < 2; i++) await assert.rejects(MV.resolve(offline, { track }), (error) => error.code === "MV_LOOKUP_FAILED");
  assert.equal(failed, 6);
});
test("confirmed absence is cached briefly and invalidated after an account change", async () => {
  let calls = 0;
  const y = { search: async () => {
    calls++;
    return { tracks: [] };
  }, playback };
  for (let i = 0; i < 2; i++) await assert.rejects(MV.resolve(y, { track }), (error) => error.code === "MV_NOT_FOUND");
  assert.equal(calls, 3);
  MV.invalidate(y);
  await assert.rejects(MV.resolve(y, { track }), (error) => error.code === "MV_NOT_FOUND");
  assert.equal(calls, 6);
});
test("stale in-flight lookup cannot publish a result after session invalidation", async () => {
  let release;
  const y = { musicVideoLink: () => new Promise((resolve) => {
    release = resolve;
  }), playback };
  const pending = assert.rejects(MV.resolve(y, { track }), (error) => error.code === "MV_LOOKUP_CANCELLED");
  MV.invalidate(y);
  release({ videoId: video.id });
  await pending;
});
test("lookup deadline reports timeout rather than no MV", async () => {
  const y = { musicVideoLink: () => new Promise(() => {
  }), playback };
  await assert.rejects(MV.resolve(y, { track }, { timeoutMs: 15 }), (error) => error.code === "MV_LOOKUP_TIMEOUT");
});
test("video probe preserves failure stage and video itag; expired URLs do not blacklist a client", async () => {
  let expired = false;
  const y = { playback: async () => ({ mode: "direct", client: "Fixture", itag: 140, videoItag: 137, streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "https://r.googlevideo.com/video?expire=" + (expired ? "1" : "9999999999") }) };
  const service = createService({ youtube: y, fetchImpl: async (url) => new Response("", { status: url.includes("/video") ? 403 : 206, headers: { "content-type": "video/mp4" } }) });
  try {
    const payload = { videoId: track.id, mediaType: "video", probe: true, track: { isVideo: true } };
    await assert.rejects(service.dispatch("ytm:playback", [payload]), (error) => {
      const value = JSON.parse(error.message);
      return value.stage === "video" && value.itag === 137 && value.code === "MV_HTTP_403";
    });
    expired = true;
    await assert.rejects(service.dispatch("ytm:playback", [payload]), (error) => JSON.parse(error.message).code === "MV_URL_EXPIRED");
  } finally {
    await service.close();
  }
});

test("MV picture probe verifies actual video bytes without probing an unused replacement audio URL",async()=>{
  const calls=[];let empty=false;
  const y={playback:async()=>({mode:"direct",client:"Fixture",streamUrl:"https://r.googlevideo.com/audio",videoStreamUrl:"https://r.googlevideo.com/video",videoItag:137})};
  const service=createService({youtube:y,fetchImpl:async url=>{calls.push(url);return new Response(empty?null:new Uint8Array([1,2]),{status:206,headers:{"content-type":"video/mp4"}});}});
  try{
    const payload={videoId:track.id,mediaType:"video",includeVideo:true,probe:true,track:{isVideo:true}};
    assert.ok((await service.dispatch("ytm:playback",[payload])).videoStreamUrl);assert.deepEqual(calls,["https://r.googlevideo.com/video"]);
    empty=true;await assert.rejects(service.dispatch("ytm:playback",[payload]),error=>JSON.parse(error.message).code==="MV_EMPTY_STREAM");
  }finally{await service.close();}
});

test("MV CDN redirects are restricted to HTTPS googlevideo hosts for probes and actual playback",async()=>{
  let evil=false;const calls=[];
  const y={playback:async()=>({mode:"direct",client:"Fixture",streamUrl:"https://r.googlevideo.com/audio",videoStreamUrl:"https://r.googlevideo.com/video"})};
  const service=createService({youtube:y,fetchImpl:async(url,options)=>{calls.push(url);assert.equal(options.redirect,"manual");return url.startsWith("https://r.googlevideo.com")?new Response(null,{status:302,headers:{Location:evil?"https://evil.example/secret":"https://next.googlevideo.com/data"}}):new Response(new Uint8Array([1]),{status:206,headers:{"content-type":"video/mp4"}});}});
  try{
    const payload={videoId:track.id,mediaType:"video",includeVideo:true,probe:true,track:{isVideo:true}};
    const result=await service.dispatch("ytm:playback",[payload]);assert.equal((await fetch(result.videoStreamUrl)).status,206);assert.ok(calls.includes("https://next.googlevideo.com/data"));
    evil=true;await assert.rejects(service.dispatch("ytm:playback",[payload]),error=>JSON.parse(error.message).networkReason==="REDIRECT");assert.ok(!calls.some(url=>url.includes("evil.example")));
  }finally{await service.close();}
});
