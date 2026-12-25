"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {InnerTubeClient,mediaKind}=require("../src/main/innertube.legacy");
const {YouTube}=require("../src/main/innertube");
const {resolveSong}=require("../src/main/musicVideo");
const {isVideoTrack}=require("../src/renderer/musicVideo");

const video = {id:"LTrxmjhVDmU",title:'PUBG MOBILE x OneRepublic - "LEAN (PUBG MOBILE 2026 Theme Song)" Performance Video',
  artist:"PUBG MOBILE",duration:"3:00",musicVideoType:"MUSIC_VIDEO_TYPE_UGC",isVideo:true};
const song = {id:"yA6hBr_ggcc",title:"Lean (PUBG MOBILE 2026 THEME SONG)",artist:"OneRepublic",
  duration:"3:01",musicVideoType:"MUSIC_VIDEO_TYPE_ATV",isVideo:false};
const endpoint = item => ({videoId:item.id,watchEndpointMusicSupportedConfigs:{
  watchEndpointMusicConfig:{musicVideoType:item.musicVideoType}
}});
const row = item => ({musicResponsiveListItemRenderer:{
  navigationEndpoint:{watchEndpoint:endpoint(item)},playlistItemData:{videoId:item.id},
  flexColumns:[{musicResponsiveListItemFlexColumnRenderer:{text:{runs:[{text:item.title}]}}}]
}});

test("Liked Music adds its video members across pages without importing recommendations or duplicate songs",async()=>{
  const client=new InnerTubeClient({});
  client.request=async(_,payload,options)=>{
    assert.equal(options.login,true);
    if(payload.browseId==="FEmusic_liked_videos")return {musicShelfRenderer:{contents:[row(song)]}};
    if(payload.continuation==="more")return {continuationContents:{musicPlaylistShelfContinuation:{contents:[row(video)]}}};
    assert.equal(payload.browseId,"VLLM");
    return {contents:[
      {musicPlaylistShelfRenderer:{contents:[row(song)],continuations:[{nextContinuationData:{continuation:"more"}}]}},
      {musicCarouselShelfRenderer:{contents:[row({...video,id:"unrelated00"})]}}
    ]};
  };
  const data=await client.collectLibrary("FEmusic_liked_videos");
  assert.deepEqual(data.tracks.map(t=>[t.id,isVideoTrack(t)]),[[song.id,false],[video.id,true]]);
  assert.equal(data.pagesLoaded,2);
  client.collectPlaylistTracks=async()=>{throw Error("missing")};
  assert.equal((await client.collectLibrary("FEmusic_liked_videos")).tracks[0].id,song.id);
});

test("YouTube version metadata beats wide thumbnails and types from other IDs",()=>{
  const art={thumbnail:{thumbnails:[{width:640,height:360}]}};
  assert.equal(mediaKind({...art,navigationEndpoint:{watchEndpoint:endpoint(song)}},{videoId:song.id}).isVideo,false);
  assert.equal(mediaKind(art,{}).isVideo,true);
  assert.equal(mediaKind({navigationEndpoint:{watchEndpoint:endpoint(video)}},{videoId:song.id}).isVideo,undefined);
  assert.equal(isVideoTrack({...video,local:true}),false);
});

test("Version mapping is always normalized from song time to video time, even starting from the video",async()=>{
  const y=new YouTube({});
  const entry=t=>({playlistPanelVideoRenderer:{videoId:t.id,title:{runs:[{text:t.title}]},navigationEndpoint:{watchEndpoint:endpoint(t)}}});
  y._client.request=async()=>({playlistPanelVideoWrapperRenderer:{primaryRenderer:entry(song),
    counterpart:[{counterpartRenderer:entry(video),segmentMap:{segment:[{
      primaryVideoStartTimeMilliseconds:"0",counterpartVideoStartTimeMilliseconds:"6000",durationMilliseconds:"170000"
    }]}}]}});
  y.search=async()=>{throw Error("Unexpected search")};
  y.playback=async id=>({streamUrl:"mock:"+id});
  const result=await resolveSong(y,{videoId:video.id,track:video});
  assert.equal(result.streamUrl,"mock:"+song.id);
  assert.equal(result.songTrack.title,song.title);
  assert.deepEqual(result.positionMap,[{sourceStart:0,targetStart:6,duration:170}]);
});

test("Video search matches the performing artist, rejects covers and does not resolve unrelated audio",async()=>{
  const payload={videoId:video.id,track:video};
  const other={...song,id:"wrongartist",artist:"Unrelated"};
  const calls=[];
  const y={musicVideoLink:async()=>null,search:async(q,filter)=>{
    assert.equal(filter,"songs");
    return {tracks:[video,other,{...song,title:"Lean (Cover)"},song]};
  },playback:async id=>{calls.push(id);return {streamUrl:"mock:"+id}}};
  const result=await resolveSong(y,payload);
  assert.equal(result.songTrack.id,song.id);
  await assert.rejects(resolveSong({...y,search:async()=>({tracks:[other,video]})},payload),{code:"MV_SONG_NOT_FOUND"});
  assert.deepEqual(calls,[song.id]);
});
