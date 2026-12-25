"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {qualityLevels}=require("../src/renderer/musicVideo"),{InnerTubeClient}=require("../src/main/innertube.legacy");
test("MV quality choices come only from available decodable formats, not a static resolution ladder",()=>{
  const result={videoHeight:360,availableVideoFormats:[{height:360,mimeType:"video/mp4"},{height:720,mimeType:"video/mp4"},{height:720,mimeType:"video/mp4"},{height:2160,mimeType:"video/unsupported"},{height:NaN,mimeType:"video/mp4"}]};
  assert.deepEqual(qualityLevels(result,type=>type==="video/mp4"),[360,720]);
  assert.deepEqual(qualityLevels({videoHeight:480},()=>true),[480]);
  assert.deepEqual(qualityLevels({availableVideoFormats:[]},()=>true),[]);
});
test("MV advertises only direct, allowed formats and excludes failed itags without exposing signed URLs",async()=>{
  const client=new InnerTubeClient({});client.request=async()=>({playabilityStatus:{status:"OK"},streamingData:{adaptiveFormats:[
    {url:"https://r.googlevideo.com/audio",mimeType:"audio/mp4",bitrate:128000,itag:140},
    {url:"https://r.googlevideo.com/144",mimeType:"video/mp4",height:144,itag:160},
    {url:"https://r.googlevideo.com/720",mimeType:"video/mp4",height:720,itag:136},
    {url:"https://r.googlevideo.com/1080",mimeType:"video/mp4",height:1080,itag:137},
    {signatureCipher:"private",mimeType:"video/mp4",height:2160,itag:138},
    {url:"https://r.googlevideo.com/4k",mimeType:"video/webm",height:2160,itag:313}
  ]}});
  const result=await client.playback("aaaaaaaaaaa",null,"auto",{musicVideo:true,videoQuality:144,videoMimeTypes:["video/mp4"],excludeVideoItags:[137]});
  assert.equal(result.videoHeight,144);assert.deepEqual(result.availableVideoQualities,[144,720]);
  assert.ok(result.availableVideoFormats.every(format=>Object.keys(format).sort().join(",")==="height,itag,mimeType"));
});
test("normal expansion never requests fullscreen; fullscreen exits keep the player expanded",()=>{
  const source=fs.readFileSync(require.resolve("../src/renderer/app.js"),"utf8"),start=source.indexOf("function setLyricsExpanded("),end=source.indexOf("\nfunction ",start+1);
  assert.doesNotMatch(source.slice(start,end),/requestFullscreen|setWindowFullscreen/);
  const handler=source.slice(source.indexOf('document.addEventListener("fullscreenchange"'),source.indexOf("// Click focus lyrics line"));
  assert.match(handler,/setTheater\(false, \{ manageFullscreen: false \}\)/);assert.doesNotMatch(handler,/setLyricsExpanded\(false/);
  const icons=fs.readFileSync(require.resolve("./player-icons.mjs"),"utf8");assert.match(icons,/"video-collapse": Minimize2/);assert.match(icons,/collapse: Minimize,/);assert.match(icons,/"player-close": Minimize,/);
});
