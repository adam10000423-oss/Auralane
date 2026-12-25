"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {parseLyrics}=require("../src/main/lyrics");
const source=fs.readFileSync(path.join(__dirname,"../src/renderer/app.js"),"utf8");
function declaration(name){const start=source.search(new RegExp(`(?:async )?function ${name}\\(`)),tail=source.slice(start),end=tail.slice(1).search(/\n(?:async )?function /);return tail.slice(0,end+1);}
function fixture(){
  const stores=new Map(),disk=[],media={mode:"song",trackId:"aaaaaaaaaaa",videoId:"bbbbbbbbbbb"};
  const scope={state:{currentTrack:{id:"aaaaaaaaaaa",title:"Example",artist:"Artist"},settings:{lyricsSource:"auto"},musicVideo:{getState:()=>media},lyricsSearchRequest:0},window:{metro:{cacheLyrics:async(key,result)=>disk.push({key,result})}},console,
    readStoredObject:key=>JSON.parse(JSON.stringify(stores.get(key)||{})),writeStoredObject:(key,value)=>stores.set(key,value),parseLocalLyricsText:parseLyrics,lyricsFingerprint:result=>JSON.stringify(result.lines),lyricsSourceLabel:String,lyricsResultToEditableText:result=>result.rawLyrics||"",normalizeLyricsProviderOrder:()=>["lrclib"],updateLyricsOffsetControls:()=>{},updateLyricsActive:()=>{},updateFocusLyricsActive:()=>{}};
  vm.createContext(scope);vm.runInContext('const LOCAL_LYRICS_KEY="local",LYRICS_SOURCE_MEMORY_KEY="memory",LYRICS_OFFSET_KEY="offset",LYRICS_OFFSET_LIMIT_MS=100000;\n'+["localLyricsKey","lyricsContextTrack","lyricsContextIsCurrent","readLyricsOffsetMs","writeLyricsOffsetMs","selectedLyricsMemoryForTrack","saveLyricsMemoryForTrack","localLyricsResultForTrack","saveLocalLyricsForTrack","cacheHighQualityLyrics","lyricsCacheKey","translationCacheKey","romanizationCacheKey"].map(declaration).join("\n"),scope);
  scope.accountStorageId = () => "test-account";
  vm.runInContext(["lyricsProvenance","usableVideoCache"].map(declaration).join("\n"),scope);
  return {scope,stores,disk,media};
}
test("song and MV keep separate versions, edit histories, offsets, translation and prefetch keys",async()=>{
  const {scope:s,media,stores,disk}=fixture(),song=s.state.currentTrack;
  const songTrack=s.lyricsContextTrack();s.saveLocalLyricsForTrack(songTrack,"[00:01.00]Song words");s.saveLyricsMemoryForTrack(songTrack,{providerKey:"lrclib"},"[00:01.00]Song words");s.writeLyricsOffsetMs(songTrack,250);
  const songCache=s.lyricsCacheKey(songTrack),songTranslation=s.translationCacheKey({lines:[]});
  media.mode="video";const mvTrack=s.lyricsContextTrack();assert.equal(s.localLyricsKey(mvTrack),"aaaaaaaaaaa:mv:bbbbbbbbbbb");
  s.saveLocalLyricsForTrack(mvTrack,"[00:08.00]MV words");s.saveLyricsMemoryForTrack(mvTrack,{providerKey:"netease"},"[00:08.00]MV words");s.writeLyricsOffsetMs(mvTrack,-500);
  s.saveLocalLyricsForTrack(mvTrack,"[00:09.00]Edited MV words");
  assert.equal(s.readLyricsOffsetMs(),-500);assert.equal(s.localLyricsResultForTrack().lines[0].text,"Edited MV words");assert.notEqual(s.lyricsCacheKey(mvTrack),songCache);assert.notEqual(s.translationCacheKey({lines:[]}),songTranslation);
  assert.equal(stores.get("local")[s.localLyricsKey(mvTrack)].history.length,1);assert.equal(stores.get("local")[song.id].history.length,0);
  media.mode="song";assert.equal(s.readLyricsOffsetMs(),250);assert.equal(s.selectedLyricsMemoryForTrack().providerKey,"lrclib");assert.equal(s.localLyricsResultForTrack().lines[0].text,"Song words");
  await s.cacheHighQualityLyrics(mvTrack,{found:true,lines:[{text:"MV"}]},{force:true});assert.equal(disk[0].key,"aaaaaaaaaaa:mv:bbbbbbbbbbb");
  assert.equal(s.localLyricsKey({id:"ccccccccccc"}),"ccccccccccc");
});
test("a late disk restore for the other media version cannot render or persist into the active version",async()=>{
  const {scope:s,media}=fixture();let resolve,rendered=0;
  s.window.metro.cachedLyrics=()=>new Promise(done=>{resolve=done;});s.savedLyricsCandidateForTrack=()=>null;s.localLyricsCandidateForTrack=()=>null;s.cachedLyricsMatchTrackIdentity=()=>true;s.renderLyrics=()=>{rendered++;};
  vm.runInContext(declaration("loadLyricsForTrack"),s);
  const work=s.loadLyricsForTrack(s.state.currentTrack);media.mode="video";
  resolve({result:{found:true,lines:[{text:"Old song"}]}});await work;assert.equal(rendered,0);
});
test("media changes reload lyrics once; video recovery and show/hide do not restart the lookup",()=>{
  const {scope:s,media}=fixture();let loads=0;
  Object.assign(s,{renderNow:()=>{},syncLyricWidget:()=>{},loadLyricsForTrack:async()=>{loads++;s.state.lyricsMediaKey=s.localLyricsKey();}});
  s.state.lyricsSelectionRevision=0;s.state.lyricsMediaKey=s.localLyricsKey();vm.runInContext(declaration("handleMusicVideoChanged"),s);
  s.handleMusicVideoChanged();assert.equal(loads,0);media.mode="video";s.handleMusicVideoChanged();assert.equal(loads,1);s.handleMusicVideoChanged();assert.equal(loads,1);
  media.mode="song";s.handleMusicVideoChanged();assert.equal(loads,2);
});
test("reloading a song never clears the other MV recording's cache or saved choice",async()=>{
  const {scope:s,media,stores}=fixture();media.mode="video";
  s.saveLocalLyricsForTrack(s.state.currentTrack,"[00:01.00]MV saved");s.saveLyricsMemoryForTrack(s.state.currentTrack,{providerKey:"lrclib"},"[00:01.00]MV saved");
  const mvKey=s.localLyricsKey(),mvPrefetch=s.lyricsCacheKey(s.state.currentTrack);media.mode="song";
  s.state.lyricsSearchCache=new Map();s.state.lyricsPrefetchCache=new Map([[mvPrefetch,{}],[s.lyricsCacheKey(s.state.currentTrack),{}]]);s.state.lyricsPrefetchCandidates=new Map(s.state.lyricsPrefetchCache);
  vm.runInContext('const LYRICS_TRANSLATION_KEY="translations",LYRICS_ROMANIZATION_KEY="romanized";\n'+declaration("clearLyricsSelectionForTrack"),s);
  await s.clearLyricsSelectionForTrack();assert.ok(stores.get("local")[mvKey]);assert.ok(stores.get("memory")[mvKey]);assert.equal(s.state.lyricsPrefetchCache.size,1);assert.ok(s.state.lyricsPrefetchCache.has(mvPrefetch));
});
