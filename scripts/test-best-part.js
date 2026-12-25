"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createMediaDiscovery} = require("../src/main/mediaDiscovery");
const {replayStart,choose,offered} = require("../src/renderer/bestPart");

test("ignore the first spike and outro, then seek to the start of the local replay bump", async () => {
  const videoId = "abcdefghijk";
  const markers = Array.from({length:90},(_,i) => ({
    startMillis:String(i*2000),durationMillis:"2000",
    intensityScoreNormalized:i===0 || i>84 ? 1 : i>=28 && i<=38 ? .6 : .15
  }));
  const data = {macroMarkersListEntity:{externalVideoId:videoId,
    markersList:{markerType:"MARKER_TYPE_HEATMAP",markers:markers.reverse()}}};
  const api = createMediaDiscovery({fetcher:async url => {
    if (url.includes("/watch")) throw Error("No page");
    return Response.json(data);
  }});
  const {curve} = await api.bestPart(videoId);
  const time = replayStart(curve,180);
  assert.equal(time,56);
  assert.equal(choose(time,[],180).seconds,55);
  assert.equal(choose(time,[{time:55,text:"before"},{time:56.1,text:"after"}],180).seconds,54.75);
  assert.equal(replayStart(curve,50),null);
});

test("flat heatmap falls back to a multi-line chorus, never a guessed timestamp", () => {
  assert.equal(replayStart({step:2,values:Array(96).fill(.43)},192),null);
  assert.equal(replayStart({step:12,values:[1,.1,.2,.6,.9,.1]},72),null);
  const lines = ["opening","intro","a refrain","Hook!","verse","A refrain","hook","hook"].map((text,i)=>({time:10*i,text}));
  assert.deepEqual(choose(null,lines,180),{source:"lyrics",seconds:19.75});
  assert.equal(choose(null,lines,59),null);
  assert.equal(choose(null,lines.map(line => ({...line,time:null})),180),null);
  assert.equal(choose(null,[],180),null);
});

test("skipping past the highlight allows a later return, hearing it clears the offer", () => {
  const entry = {part:{seconds:54}};
  assert.equal(offered(entry,5,true),false);
  assert.equal(offered(entry,90,false),false);
  assert.equal(offered(entry,20,false),true);
  assert.equal(offered(entry,53.7,false),false);
  assert.equal(offered(entry,20,false),false);
});
