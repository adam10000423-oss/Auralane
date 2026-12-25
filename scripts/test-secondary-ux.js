"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../src/renderer/app.js"),"utf8");
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function element(){return {textContent:"",innerHTML:"",style:{},attrs:{},classList:{add(){}},setAttribute(k,v){this.attrs[k]=v;},replaceChildren(child){this.child=child;this.innerHTML="";},append(child){this.child=child;}};}
function searchFixture(){const pending=[],els={searchLoadMoreButton:element(),searchResults:element(),searchStatus:element()};const context={state:{searchHistory:[]},els,account:"guest",accountStorageId:()=>context.account,switchView(){},persistQueueMemory(){},renderSearchTabs(){},componentText:v=>v,toast(v){els.searchStatus.textContent=v;},tracksFromResult:r=>r.tracks||[],asPageResult:r=>r,uniqueBrowseItems:r=>r,renderSearchResults(r){context.rendered=r;},mergePageResult:(a,b)=>({...a,tracks:[...a.tracks,...b.tracks]}),document:{createElement:element},window:{metro:{search(){const task=deferred();pending.push(task);return task.promise;},continue(){const task=deferred();pending.push(task);return task.promise;}}}};vm.createContext(context);vm.runInContext(source.slice(source.indexOf("let searchRequestRevision"),source.indexOf("async function loadDiscovery(")),context);return {context,pending,els};}
test("a slow search cannot overwrite a newer query or its busy state",async()=>{const{context:c,pending:p,els}=searchFixture();const first=c.doSearch("old"),second=c.doSearch("new");p[1].resolve({tracks:[{id:"new"}]});await second;p[0].resolve({tracks:[{id:"old"}]});await first;assert.equal(c.state.searchResult.tracks[0].id,"new");assert.equal(els.searchResults.attrs["aria-busy"],"false");assert.match(els.searchStatus.textContent,/new/);});
test("search errors provide retry without exposing raw transport errors",async()=>{const{context:c,pending:p,els}=searchFixture();const task=c.doSearch("query");p[0].reject(Error("secret transport detail"));await task;assert.match(els.searchStatus.textContent,/retry/);assert.doesNotMatch(els.searchResults.innerHTML,/secret/);assert.equal(typeof els.searchResults.child.onclick,"function");});
test("pagination failures keep a retryable button and hide raw transport details",async()=>{const{context:c,pending:p,els}=searchFixture();const initial=c.doSearch("query");p[0].resolve({tracks:[]});await initial;c.els.searchLoadMoreButton._continuation={token:"page"};const more=c.loadMoreSearch();p[1].reject(Error("private request token"));await more;assert.match(els.searchStatus.textContent,/connection and retry/);assert.doesNotMatch(els.searchStatus.textContent,/private/);assert.equal(els.searchLoadMoreButton.disabled,false);});
test("old pagination and account-switched results cannot mutate the new search",async()=>{const{context:c,pending:p}=searchFixture();let task=c.doSearch("initial");p[0].resolve({tracks:[{id:"initial"}]});await task;c.els.searchLoadMoreButton._continuation={token:"old"};const more=c.loadMoreSearch();task=c.doSearch("next");p[2].resolve({tracks:[{id:"next"}]});await task;p[1].resolve({tracks:[{id:"stale-page"}]});await more;assert.equal(c.state.searchResult.tracks.length,1);task=c.doSearch("other-account");c.account="changed";p[3].resolve({tracks:[{id:"private"}]});await task;assert.equal(c.state.searchResult,null);});
test("artist requests are revision-bound, preserve the current page and clear busy",async()=>{const pending=[],els={};for(const key of ["artistTitle","artistSubtitle","artistMeta","artistDescription","artistArt","artistHero","artistFollowButton","artistRadioButton","artistShuffleButton","artistStatus","artistResults"])els[key]=element();const view=element(),c={els,state:{},accountStorageId:()=>"guest",switchView(){},thumbnailBackground:()=>"",skeletonHtml:()=>"",refreshOfflineCache:async()=>{},downloadedTracksForArtist:()=>[],componentText:v=>v,document:{getElementById:()=>view,createElement:element},renderArtist(result,item){c.visible=item.browseId;},window:{metro:{artist(){const task=deferred();pending.push(task);return task.promise;}}}};vm.createContext(c);vm.runInContext(source.slice(source.indexOf("let artistRequestRevision"),source.indexOf("function podcastInfo(")),c);const a=c.loadArtist({browseId:"old"});await new Promise(setImmediate);const b=c.loadArtist({browseId:"new"});await new Promise(setImmediate);pending[1].resolve({});await b;pending[0].resolve({});await a;assert.equal(c.visible,"new");assert.equal(view.attrs["aria-busy"],"false");});
test("Best part uses the actual MV, drops late results and never guesses a missing result", async () => {
  const pending=[], media={mode:"video",videoId:"abcdefghijk"};
  const c={state:{settings:{},currentTrack:{id:"recording"},musicVideo:{getState:()=>media}},
    els:{audio:{currentTime:0,duration:100}},accountStorageId:()=>"guest",componentText:v=>v,
    toast(v){c.message=v;},usesAudioTimeline:()=>true,localLyricsKey:()=>"test",updateProgress(){},schedulePlaybackSessionSave(){},
    window:{AuralaneBestPart:require("../src/renderer/bestPart"),metro:{featureRequest(request){
      c.request=request;const task=deferred();pending.push(task);return task.promise;
    }}}};
  vm.createContext(c);
  vm.runInContext(source.slice(source.indexOf("function bestPartContext("),source.indexOf("function sleep(ms)")),c);
  const curve={step:1,values:Array.from({length:100},(_,i)=>i>=43 && i<=54 ? .9 : .1)};
  const hit={ok:true,value:{videoId:media.videoId,curve}};
  const flush = () => new Promise(resolve=>setImmediate(resolve));
  c.refreshBestPart();
  assert.equal(c.bestPartAvailable(c.state.currentTrack),false);
  assert.equal(c.request.payload.id,"abcdefghijk");
  pending[0].resolve(hit);await flush();
  assert.equal(c.bestPartAvailable(c.state.currentTrack),true);
  await c.runMoreAction("best-part",c.state.currentTrack);
  assert.equal(c.els.audio.currentTime,42);
  c.state.bestPart=null;
  c.refreshBestPart();
  c.state.currentTrack={id:"new"};c.els.audio.currentTime=0;
  c.refreshBestPart();
  pending[1].resolve(hit);await flush();assert.equal(c.bestPartAvailable(c.state.currentTrack),false);
  media.mode="song";c.refreshBestPart();
  pending[2].resolve(hit);await flush();assert.equal(c.els.audio.currentTime,0);
  assert.equal(c.bestPartAvailable(c.state.currentTrack),true);
  media.mode="video";c.refreshBestPart();
  c.state.lyrics={synced:true,lyricsStorageKey:"test",lyricsClock:"mapped",
    lines:[{time:8,text:"intro"},{time:21,text:"hook"},{time:41,text:"verse"},{time:61,text:"hook"}]};
  c.state.lyricsOffsetMs=500;c.state.musicVideo.mediaTime=t=>t+12;c.validLyricTime=Number.isFinite;
  pending[3].resolve({ok:true,value:null});await flush();
  assert.equal(c.bestPartAvailable(c.state.currentTrack),false);
  await c.runMoreAction("best-part",c.state.currentTrack);
  assert.equal(c.els.audio.currentTime,0);
  media.videoId="bbbbbbbbbbb";c.refreshBestPart();
  pending[4].resolve(hit);await flush();
  assert.equal(c.bestPartAvailable(c.state.currentTrack),false);
  media.mode="song";c.refreshBestPart();c.state.lyrics.lyricsClock="song";
  await c.runMoreAction("best-part",c.state.currentTrack);
  assert.equal(c.els.audio.currentTime,20.25);
});
test("curated library and recovery translations survive incremental generation",()=>{const sandbox={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../src/renderer/i18n.generated.js"),"utf8"),sandbox);const d=sandbox.window.AURALANE_COMPONENT_I18N;assert.equal(d["zh-TW"].Library,"音樂庫");assert.equal(d["zh-CN"].Library,"音乐库");for(const lang of ["en","zh-TW","zh-CN","ja","ko"])for(const key of ["Unfollow","{count} results: {query}","Search failed. Check your connection and retry.","Finding the most replayed part..."])assert.ok(d[lang][key],lang+" "+key);});
