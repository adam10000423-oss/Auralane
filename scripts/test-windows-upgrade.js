"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const {ClassicLevel} = require("classic-level");
const {migrate} = require("../src/main/bridgeMigration");
const {readBrowserRecords} = require("../src/main/bridgeRecords");
const {upgrade} = require("../src/tauri/upgrade");
const {createOfflineCache} = require("../src/main/offlineCache");

async function temp(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"auralane-bridge-test-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}
const write = (file,obj) => fs.writeFile(file,JSON.stringify(obj));
const read = async file=>JSON.parse(await fs.readFile(file,"utf8"));
const pref = "auralane:lyricsOffsets:guest";
const snapshot = { [pref]:'{"example":300}', "auralane:localLyrics:guest":'{"example":{"rawLyrics":"Test fixture"}}',
  "auralane:searchHistory:guest":'["old query"]',"auralane:localPlaylists:guest":'[{"id":"playlist"}]',
  "auralane:session":"DO_NOT_COPY","auralane:syncOutbox:guest":"DO_NOT_COPY" };

async function seed(source) {
  const cache = path.join(source,"offline-cache");
  await fs.mkdir(cache,{recursive:true});
  await fs.mkdir(path.join(source,"lyrics-cache"));
  const data = Buffer.from("not music - test bytes");
  await fs.writeFile(path.join(cache,"example.m4a"),data);
  const record = {track:{id:"example",title:"Test fixture",streamUrl:"DO_NOT_COPY"},size:data.length,videoId:"example",fileName:"example.m4a",mimeType:"audio/mp4"};
  await write(path.join(cache,"index.json"),{version:1,items:{example:record,bad:{fileName:"../bad.mp3",videoId:"bad"}}});
  const art = path.join(source,"original.webp");
  await fs.writeFile(art,"art fixture");
  const lyricsFile = crypto.createHash("sha256").update("example").digest("hex")+".json";
  await write(path.join(source,"lyrics-cache",lyricsFile),{trackId:"example",result:{found:true,synced:true,lines:[{time:1,text:"Test fixture"}]}});
  return {
    source,target:path.join(source,"new"),snapshot,checkClosed:async()=>{},
    state:{cookie:"DO_NOT_COPY",account:{name:"demo"},preferences:{
      artworkFiles:{demo:{path:art}},workspaceProfiles:{demo:{material:"glass",colorScheme:"dark",volume:.42,glassTransparency:22,language:"zh-TW",performance:{video:true}}}},
      playbackSession:{track:record.track,currentTime:12,wasPlaying:true},queue:[record.track,record.track],recognitionHistory:[{id:"rec"}]}
  };
}

test("keeps old data, copies media, duplicate queue entries, position, lyrics and preferences, without credentials",async t=>{
  const options = await seed(await temp(t));
  const {target,source} = options;
  const r = await migrate(options);
  assert.equal(r.songs,1);assert.equal(r.skipped,1);
  const profile = await read(path.join(target,"preview-state.json"));
  assert.equal(profile.session.currentTime,12);
  assert.equal(profile.session.wasPlaying,false);
  assert.equal(profile.queue.length,2);
  assert.equal(profile.preferences.workspaceProfiles.guest.material,"glass");
  assert.equal(profile.preferences.workspaceProfiles.demo.volume,.42);
  assert.equal(profile.lyrics.example.result.lines[0].time,1);
  assert.equal(profile.lyrics.example.result.title,"Test fixture");
  const file = (await read(path.join(target,"selected-files.json"))).artwork.file;
  assert.notEqual(file,path.join(source,"original.webp"));
  assert.equal(await fs.readFile(file,"utf8"),"art fixture");
  const backup = await read(r.backup);
  assert.equal(backup.format,"auralane-backup");assert.equal(backup.version,1);
  assert.equal(backup.storage[pref],snapshot[pref]);
  const index = await read(path.join(target,"offline-cache/index.json"));
  assert(!JSON.stringify([index,profile,backup]).includes("DO_NOT_COPY"));
  const cache = createOfflineCache({getPath:()=>target});
  const {tracks} = await cache.list();
  assert.equal(tracks.length,1);
  assert.deepEqual(await fs.readFile(new URL(tracks[0].fileUrl)),await fs.readFile(path.join(source,"offline-cache/example.m4a")));
  profile.preferences.workspaceProfiles.guest.volume=.71;
  await write(path.join(target,"preview-state.json"),profile);
  const again = await migrate(options);
  assert.equal(again.songs,0);
  assert.equal(again.lyrics,0);
  assert.equal((await read(path.join(target,"preview-state.json"))).preferences.workspaceProfiles.guest.volume,.71);
});

test("user selections precede automatic cached results for the exact same account and track",async t=>{
  const options = await seed(await temp(t));
  options.snapshot = { ...snapshot, "auralane:lyricsSourceMemory:demo":JSON.stringify({example:{rawLyrics:"[00:02.00]Test fixture",title:"Test fixture"}}) };
  await migrate(options);
  const profile = await read(path.join(options.target,"preview-state.json"));
  const result = profile.lyrics.example.result;
  assert.equal(result.manualChoice,true);
  assert.equal(result.lyricsOwner,"demo");
  assert.equal(result.lines[0].time,2);
});

test("aborts on app restart during copy and refuses damaged destination",async t=>{
  const options = await seed(await temp(t));
  let checks = 0;
  await assert.rejects(migrate({...options,checkClosed:()=>{ if (++checks>1) throw Error("running"); }}),/running/);
  assert.deepEqual(await fs.readdir(path.join(options.target,"offline-cache")),[]);
  const profile = path.join(options.target,"preview-state.json");
  await fs.writeFile(profile,"bad");
  await assert.rejects(migrate(options));
  assert.equal(await fs.readFile(profile,"utf8"),"bad");
});

test("merges only app-owned records across loopback ports in chronological order, including Unicode",async t=>{
  const root=await temp(t);
  const db = new ClassicLevel(path.join(root,"Local Storage","leveldb"),{keyEncoding:"buffer",valueEncoding:"buffer"});
  await db.open();
  try {
    for (const [origin,stamp,data] of [["http://127.0.0.1:4142",1,{a:1,b:1}],["http://127.0.0.1:3132",2,{a:2}],["https://unrelated.invalid",3,{a:6}]]){
      await db.put(Buffer.from("META:"+origin),Buffer.from([8,stamp]));
      await db.put(Buffer.from("_"+origin+"\0\x01"+pref),Buffer.concat([Buffer.from([0]),Buffer.from(JSON.stringify(data),"utf16le")]));
    }
  } finally { await db.close(); }
  const stored = await readBrowserRecords(root,snapshot);
  assert.deepEqual(JSON.parse(stored[pref]),{a:2,b:1,example:300});
  assert(!JSON.stringify(stored).includes("DO_NOT_COPY"));
});


test("installer stages browser data only after complete migration, never removes source",async t=>{
  const fixture = await seed(await temp(t));
  const {source,target,state}=fixture;
  const stateFile = path.join(source,"metromusic-state.json");
  await write(stateFile,state);
  const indexFile = path.join(source,"offline-cache/index.json");
  const index = await read(indexFile);
  const db = new ClassicLevel(path.join(source,"Local Storage","leveldb"),{keyEncoding:"buffer",valueEncoding:"buffer"});
  const origin = "http://127.0.0.1:4127";
  await db.open();
  try {
    await db.put(Buffer.from("META:"+origin),Buffer.from([8,10]));
    await db.put(Buffer.from("_"+origin+"\0\x01"+pref),Buffer.from("\x01"+snapshot[pref]));
  } finally {await db.close();}
  await assert.rejects(upgrade({source,target}),/Incomplete import/);
  assert.deepEqual(await read(stateFile),state);
  delete index.items.bad;
  await write(indexFile,index);
  await upgrade({source,target});
  assert.equal((await read(path.join(target,"pending-electron.json")))[pref],snapshot[pref]);
  assert.deepEqual(await read(stateFile),state);
  const next = await read(path.join(target,"preview-state.json"));
  assert(!JSON.stringify(next).includes("DO_NOT_COPY"));
  assert.equal(next.lyrics.example.result.title,"Test fixture");
  assert.equal((await fs.stat(path.join(source,"offline-cache/example.m4a"))).size,index.items.example.size);
});

test("missing Electron data and damaged metadata are distinct",async t=>{
  const root = await temp(t);
  const options = {source:path.join(root,"missing"),target:path.join(root,"new")};
  await upgrade(options);
  assert.deepEqual(await fs.readdir(root),[]);
  await fs.mkdir(options.source);
  await fs.writeFile(path.join(options.source,"metromusic-state.json"),"broken");
  await assert.rejects(upgrade(options));
  assert.deepEqual(await fs.readdir(root),["missing"]);
});
