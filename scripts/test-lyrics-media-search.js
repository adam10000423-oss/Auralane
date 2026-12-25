"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {createLyricsLookup}=require("../src/main/lyricsLookup");
const track={id:"abcdefghijk",title:"Song",artist:"Artist",lyricsMediaType:"video",musicVideoId:"12345678901",musicVideoDuration:240,recordingDuration:210};
const line={time:10,text:"Original lyric",words:[{text:"Original",start:10,end:12}]};
test("MV uses actual video ID first and never searches the recording when captions exist",async()=>{
  const ids=[];const lookup=createLyricsLookup({youtube:{getTranscript:async id=>{ids.push(id);return {}; }},lyrics:{lyricsFromTranscriptResponse:()=>({found:true,synced:true,lines:[line]}),findLyrics:async()=>{throw new Error("Wrong recording searched");}}});
  const value=await lookup.find({track});assert.deepEqual(ids,[track.musicVideoId]);assert.equal(value.mediaType,"video");assert.equal(value.synced,true);assert.equal(value.mvFallback,false);
});
test("recording fallback for MV is labeled and all timing is removed",async()=>{
  let context;const lookup=createLyricsLookup({youtube:{getTranscript:async()=>null},lyrics:{lyricsFromTranscriptResponse:()=>({found:false}),findLyrics:async value=>{context=value;return {found:true,synced:true,provider:"LRCLIB",lines:[line]};},searchLyricsCandidates:async()=>({candidates:[{found:true,provider:"LRCLIB",lines:[line]}]})}});
  const value=await lookup.find({track});assert.equal(context.id,track.id);assert.equal(context.durationSeconds,210);assert.equal(value.synced,false);assert.equal(value.mvFallback,true);assert.equal(value.lines[0].time,null);assert.equal(value.lines[0].words,undefined);assert.doesNotMatch(value.rawLyrics,/\[\d/);
  const search=await lookup.search({track});assert.equal(search.candidates[0].mvFallback,true);assert.match(search.candidates[0].provider,/not MV-synced/);
});

test("legacy transcript endpoint's Music-tab fallback is never labeled an exact MV transcript",async()=>{
  const lookup=createLyricsLookup({youtube:{getTranscript:async()=>({})},lyrics:{lyricsFromTranscriptResponse:()=>({found:true,synced:true,provider:"YouTube Music",lines:[line]})}});
  const result=await lookup.find({track});assert.equal(result.mvFallback,true);assert.equal(result.synced,false);assert.equal(result.lines[0].time,null);assert.match(result.provider,/not MV-synced/);
});
test("original recording metadata is used without overriding a manual title",async()=>{
  const calls=[];const lookup=createLyricsLookup({youtube:{},lyrics:{findLyrics:async(track,options)=>{calls.push({track,options});return {found:false};}}});
  const value={id:"a",title:"Localized",originalTitle:"Original (Radio Edit)",artist:"Localized artist",originalArtist:"Original artist",isrc:"XX0000000001",durationSeconds:210};
  await lookup.find({track:value,options:{provider:"lrclib",title:value.title,artist:value.artist}});
  assert.equal(calls[0].track.title,"Original (Radio Edit)");assert.equal(calls[0].options.artist,"Original artist");assert.equal(calls[0].track.isrc,value.isrc);
  await lookup.find({track:value,options:{provider:"lrclib",title:"Manual title"}});assert.equal(calls[1].options.title,"Manual title");
});
