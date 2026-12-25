"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const text=require("../src/renderer/lyricText"),lyrics=require("../src/main/lyrics");
const source=fs.readFileSync(path.join(__dirname,"../src/renderer/app.js"),"utf8");
function declaration(name){const start=source.indexOf(`function ${name}(`),tail=source.slice(start),end=tail.slice(1).search(/\n(?:async )?function /);return tail.slice(0,end+1);}
const full={id:"complete",trackDuration:180,synced:true,tier:2,lines:Array.from({length:12},(_,i)=>({time:5+i*14,text:`Actual lyric number ${i}`}))};
const partial={id:"partial",trackDuration:180,synced:true,tier:3,lines:Array.from({length:6},(_,i)=>({time:5+i*2,text:`Snippet ${i}`,words:[{text:`Snippet ${i}`,start:5+i*2,end:6+i*2}]}))};
function renderer(){
  const scope={window:{AuralaneLyricText:text},state:{currentTrack:{title:"Example",duration:180},lyricsSearchCandidates:[],lyricsSelectedCandidateIndex:-1},lyricsTimingTier:c=>c.tier,lyricsWordTimingQuality:()=>({lineCoverage:1,wordValidity:1,textCoverage:1}),lyricsLineTimingCoverage:()=>1,lyricsContainTrackTitle:c=>c.id==="partial",compareNetEaseFirst:()=>0,lyricsAgentTier:()=>0,wordTimedLineCount:c=>c.lines.filter(line=>line.words?.length).length,lyricsCandidateKey:c=>c.id||"",lyricsContentKey:c=>c.id||""};
  vm.createContext(scope);for(const name of ["lyricsCompleteness","lyricsCoverageScore","lyricsLikelyIncomplete","compareLyricsCandidateQuality","compareAutomaticLyricsSelection","lyricsCacheQuality","appendLyricsSearchCandidates"])vm.runInContext(declaration(name),scope);
  return scope;
}
test("multilingual role credits disappear without shifting real word times or deleting names in lyrics",()=>{
  const credits=["Artist: Avicii","Producer: Example","Produced by Example","作詞：某人","作曲: 某人","編曲: 某人","製作人：某人","演唱：某人","作詞: Someone","작사: Someone","편곡: Someone","[ar:Someone]","Writer(s): Someone"];
  for(const credit of credits)assert.equal(text.isCredit(credit),true,credit);
  for(const line of ["Music makes me feel alive","Written in the stars","Singing by the river","Adam, can you hear me?","[Verse 1]","作詞的人也會流淚"])assert.equal(text.isCredit(line),false,line);
  const raw=credits.map((line,i)=>`[00:0${i%10}.00]${line}`).join("\n")+"\n[00:10.00]{v2}Actual lyric\n<Actual:10:11|lyric:11:12>";
  const result=lyrics.parseLyrics(raw);assert.equal(result.length,1);assert.equal(result[0].time,10);assert.equal(result[0].agent,"v2");assert.equal(result[0].words[1].end,12);
  assert.equal(text.lines([{time:0,text:"作詞：某人"},result[0]]).length,1);
});
test("a removed credit's word block never overwrites the preceding lyric timing",()=>{
  const result=lyrics.parseLyrics("[00:01.00]Real lyric\n<Real:1:2|lyric:2:3>\n[00:04.00]Producer: Someone\n<Producer:4:5|Someone:5:6>");
  assert.equal(result.length,1);assert.equal(result[0].words[0].start,1);
});
test("partial word timing cannot outrank complete lyrics in backend, automatic selection, search or cache",()=>{
  assert.ok(lyrics.compareLyricsQuality(full,partial)<0);
  const scope=renderer();
  assert.ok(scope.compareLyricsCandidateQuality(full,partial)<0);assert.ok(scope.compareAutomaticLyricsSelection(full,partial)<0);
  assert.ok(scope.lyricsCacheQuality(full)>scope.lyricsCacheQuality(partial));
  scope.appendLyricsSearchCandidates([partial,full]);assert.equal(scope.state.lyricsSearchCandidates[0].id,"complete");
  assert.ok(scope.compareLyricsCandidateQuality({...full,tier:1,incomplete:true},full)>0);
});
test("trailing credits cannot make a short snippet appear to cover the whole recording",()=>{
  const withCredit={...partial,lines:[...partial.lines,{time:179,text:"Producer: Someone"}]};
  const scope=renderer();assert.equal(scope.lyricsLikelyIncomplete(withCredit),true);assert.ok(lyrics.compareLyricsQuality(full,withCredit)<0);
});
