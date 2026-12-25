"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {YouTube}=require("../src/main/innertube"),lyrics=require("../src/main/lyrics"),{createLyricsLookup}=require("../src/tauri/lyrics-lookup");
const track={id:"abcdefghijk",title:"Example",artist:"Artist"};
const response={contents:{timedLyricsModel:{lyricsData:{timedLyricsData:[
  {lyricLine:"Producer: Someone",cueRange:{startTimeMilliseconds:"0",endTimeMilliseconds:"1000"}},
  {lyricLine:"Original words",cueRange:{startTimeMilliseconds:"1250",endTimeMilliseconds:"3450"}}
]}}}};
test("YouTube Music preserves real line timing and removes credits",()=>{
  const value=lyrics.lyricsFromMusicResponse(response,track);assert.equal(value.providerKey,"youtube-music");assert.equal(value.synced,true);
  assert.deepEqual(value.lines,[{text:"Original words",time:1.25,end:3.45}]);assert.equal(lyrics.lyricsFromMusicResponse(null,track).found,false);
});
test("music tab is requested as mobile first and falls back to its web shelf",async()=>{
  const client=new YouTube(),calls=[];client._client={request:async(type,body,options)=>{
    calls.push({type,body,client:options.client.clientName});
    if(type==="next")return {tabs:[{tabRenderer:{title:{simpleText:"Lyrics"},endpoint:{browseEndpoint:{browseId:"MPLYtest"}}}}]};
    if(options.client.clientName==="ANDROID_MUSIC")throw new Error("Unsupported mobile client");
    return {musicDescriptionShelfRenderer:{description:{runs:[{text:"First line\nSecond line\nThird line\nFourth line"}]}}};
  }};
  const value=await client.getMusicLyrics(track.id);assert.ok(value.musicDescriptionShelfRenderer);
  assert.deepEqual(calls.map(call=>call.client),["WEB_REMIX","ANDROID_MUSIC","WEB_REMIX"]);
  await assert.rejects(client.getMusicLyrics("invalid"),/Invalid/);
});
test("lookup separates captions and music, obeys flags and searches only the requested endpoint",async()=>{
  let music=0,captions=0;
  const lookup=createLyricsLookup({youtube:{getMusicLyrics:async()=>{music++;return response;},getTranscript:async()=>{captions++;return null;}},lyrics:{...lyrics,searchLyricsCandidates:async()=>({candidates:[],attemptedProviders:[],errors:[]}),findLyrics:async()=>({found:false,attemptedProviders:[]})}});
  const result=await lookup.search({track,options:{providers:["youtube-music"],includeYouTube:true}});
  assert.equal(result.candidates[0].providerKey,"youtube-music");assert.equal(music,1);assert.equal(captions,0);
  const blocked=await lookup.find({track,options:{provider:"youtube-music",providers:[]}});assert.equal(blocked.found,false);assert.equal(music,1);
  const direct=await lookup.find({track,options:{provider:"youtube-music",providers:["youtube-music"]}});assert.equal(direct.found,true);
});
