"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const D = require("../src/main/libraryData"), { createLibraryExtensions } = require("../src/main/libraryExtensions"), Media = require("../src/main/mediaDiscovery"), UI = require("../src/renderer/libraryExtensions");
const snapshot = () => ({ version: 1, queue: [{ id: "abcdefghijk", title: "Song", streamUrl: "private", authorization: "private" }], playlists: [], workspace: { version: 1, accounts: [{ key: "guest", data: { version: 1, rules: [], records: [{ day: "2026-12-01", seconds: 12, plays: 1, lastPlayed: 12, track: { id: "abcdefghijk", title: "Song", artist: "Artist" } }] } }] } });
test("Drive PKCE uses minimal scope and rejects a mismatched callback state",async()=>{
  const {createDrive}=require("../src/main/driveSync");let saved="{}",authorization;
  const drive=createDrive({vault:{get:async()=>saved,set:async(_,value)=>{saved=value;}},openExternal:async value=>{authorization=new URL(value);},fetcher:async(url,options)=>{
    assert.equal(String(url),"https://oauth2.googleapis.com/token");assert.equal(options.redirect,"error");assert.ok(options.body.get("code_verifier").length>=43);
    return new Response(JSON.stringify({access_token:"fixture-only",refresh_token:"fixture-refresh",expires_in:3600}),{headers:{"content-type":"application/json"}});
  }});
  try{
    await drive.begin("fixtureclient.apps.googleusercontent.com");assert.equal(authorization.searchParams.get("scope"),"https://www.googleapis.com/auth/drive.appdata");assert.equal(authorization.searchParams.get("code_challenge_method"),"S256");
    const callback=new URL(authorization.searchParams.get("redirect_uri"));callback.searchParams.set("code","fixture-code");callback.searchParams.set("state","wrong");assert.equal((await fetch(callback)).status,403);
    callback.searchParams.set("state",authorization.searchParams.get("state"));assert.equal((await fetch(callback)).status,200);
    for(let i=0;i<30&&!(await drive.status()).connected;i++)await new Promise(resolve=>setTimeout(resolve,10));assert.equal((await drive.status()).connected,true);assert.equal((await drive.status()).refreshToken,undefined);
    await drive.disconnect();assert.equal((await drive.status()).connected,false);
  }finally{drive.cancel();}
});
test("encrypted backup is authenticated, bounded and omits credentials", async () => {
  const bytes = await D.pack(snapshot(), "long password example", "device-a");
  assert.equal(bytes.subarray(0, 4).toString(), "ALE1");
  const result = await D.unpack(bytes, "long password example");
  assert.equal(result.data.queue[0].streamUrl, void 0);
  assert.equal(result.data.queue[0].authorization, void 0);
  await assert.rejects(D.unpack(bytes, "wrong password"), /PASSWORD_INVALID/);
  const altered = Buffer.from(bytes);
  altered[altered.length - 1] ^= 1;
  await assert.rejects(D.unpack(altered, "long password example"), /PASSWORD_INVALID/);
  await assert.rejects(D.pack(snapshot(), "short"), /TOO_SHORT/);
});
test("listening merge sums devices once and remains idempotent", () => {
  const a = snapshot().workspace, b = snapshot().workspace;
  b.accounts[0].data.records[0].seconds = 20;
  const once = D.mergeWorkspace(a, b, "a", "b"), twice = D.mergeWorkspace(once, b, "a", "b");
  assert.equal(once.accounts[0].data.records[0].seconds, 32);
  assert.deepEqual(twice, once);
});
test("backup validation rejects poisoned device identifiers", () => {
  const value = snapshot();
  value.workspace.accounts[0].data.records[0].sources = JSON.parse('{"__proto__":{"seconds":1,"plays":1,"lastPlayed":1}}');
  assert.throws(() => D.clean(value), /INVALID_LISTENING_BACKUP/);
});
test("CSV quoting, Spotify metadata and M3U YouTube links parse without reading paths", () => {
  const csv = D.parseImport('Track Name,Artist Name(s),Duration (ms)\n"Song, Part 1",Artist,210000\n', "Spotify.csv");
  assert.equal(csv.tracks[0].title, "Song, Part 1");
  const m = D.parseImport("#EXTM3U\n#EXTINF:1,Artist - Song\nhttps://youtu.be/abcdefghijk\n", "a.m3u");
  assert.equal(m.tracks[0].id, "abcdefghijk");
  assert.equal(m.tracks[0].artist, "Artist");
});
test("data settings validate atomically and backups restore only through preview", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "auralane-extension-test-"));
  let secrets = "{}";
  const extension = await createLibraryExtensions({ root, vault: { get: async () => secrets, set: async (_, v) => {
    secrets = v;
  } }, youtube: { search: async () => ({ tracks: [] }) }, openExternal: async () => {
  } });
  try {
    await extension.stage(snapshot());
    await assert.rejects(extension.configure({ canvas: true, retain: 1 }), /INVALID_DATA_SETTINGS/);
    assert.equal((await extension.status()).canvas, false);
    await extension.configure({ backupPassword: "long password example", intervalHours: 24 });
    const saved = await extension.backup();
    const restored = await extension.restore(saved.id);
    assert.equal(restored.snapshot.queue.length, 1);
    assert.equal((await extension.status()).backups.length, 1);
    assert.equal((await extension.status()).backupPassword, void 0);
    await assert.rejects(extension.restore("../../settings.json"), /INVALID_BACKUP_ID/);
  } finally {
    await extension.dispose();
    assert.equal(path.dirname(root), os.tmpdir());
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("content filters use explicit metadata, never guess AI from names", () => {
  assert.equal(UI.allows({ title: "AI Song" }, { hideAI: true }), true);
  assert.equal(UI.allows({ isAI: true }, { hideAI: true }), false);
  assert.equal(UI.allows({ explicit: true }, { explicit: "clean" }), false);
  assert.equal(UI.allows({}, { explicit: "clean" }), true);
});
test("annual story is derived from the selected calendar year", () => {
  assert.equal(UI.annual(snapshot().workspace.accounts[0].data.records, 2026).seconds, 12);
  assert.equal(UI.annual(snapshot().workspace.accounts[0].data.records, 2025).seconds, 0);
});
test("heatmap parses structured public data and missing data stays unavailable", () => {
  const text = 'var ytInitialData = {"a":[{"heatMarkerRenderer":{"timeRangeStartMillis":12000,"heatMarkerIntensityScoreNormalized":0.9}}]};';
  assert.equal(Media.heatmap(Media.extractJSON(text, "ytInitialData")).seconds, 12);
  assert.equal(Media.heatmap({}), null);
  assert.equal(Media.assetUrl("http://localhost/test.mp4"), null);
  assert.equal(Media.assetUrl("https://scdn.co.evil.test/a.mp4"), null);
});

test("new replay heatmap entities are scoped to the requested video and ignore malformed scores",async()=>{
  const entity=(id,markers)=>({macroMarkersListEntity:{externalVideoId:id,markersList:{markerType:"MARKER_TYPE_HEATMAP",markers}}});
  const data={items:[entity("other000000",[{startMillis:"100",intensityScoreNormalized:1}]),entity("abcdefghijk",[{startMillis:"20000",intensityScoreNormalized:.8},{startMillis:"30000",intensityScoreNormalized:2},{startMillis:"oops",intensityScoreNormalized:1}])]};
  assert.deepEqual(Media.heatmap(data,"abcdefghijk"),{seconds:20,score:.8});
  let count=0;
  const service=Media.createMediaDiscovery({fetcher:async(url,init)=>{
    if(++count===1)return new Response('var ytInitialData = {};');
    assert.equal(url,"https://www.youtube.com/youtubei/v1/next?prettyPrint=false");assert.equal(init.method,"POST");assert.equal(JSON.parse(init.body).videoId,"abcdefghijk");assert.equal(init.redirect,"error");return Response.json(data);
  }});
  assert.deepEqual(await service.bestPart("abcdefghijk"),{seconds:20,score:.8,videoId:"abcdefghijk"});assert.equal(count,2);
  await service.bestPart("abcdefghijk");assert.equal(count,2);
});
test("casting accepts LAN receivers only and frames FCast packets within protocol bounds", () => {
  const C = require("../src/main/casting");
  for (const ip of ["8.8.8.8", "127.0.0.1", "169.254.169.254", "localhost", "192.168.1.2.evil.test"]) assert.equal(C.lan(ip), false);
  assert.equal(C.lan("192.168.1.2"), true);
  const data = C.packet(1, { url: "http://192.168.1.2/test" });
  assert.equal(data.readUInt32LE(), data.length - 4);
  assert.equal(data[4], 1);
  assert.throws(() => C.packet(1, { url: "x".repeat(33e3) }), /TOO_LARGE/);
  assert.equal(C.deviceUrl("http://192.168.1.3/control", "192.168.1.2"), null);
});
test("FCast local receiver simulation plays through an IP-scoped capability relay", async (t) => {
  const net = require("node:net"), { createCasting, lan } = require("../src/main/casting"), host = Object.values(os.networkInterfaces()).flat().find((value) => value.family === "IPv4" && lan(value.address))?.address;
  if (!host) {
    t.skip("No private IPv4 interface available");
    return;
  }
  const sockets = /* @__PURE__ */ new Set(), messages = [];
  let gotPlay;
  const received = new Promise((resolve) => {
    gotPlay = resolve;
  });
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let bytes = Buffer.alloc(0);
    socket.on("data", (data) => {
      bytes = Buffer.concat([bytes, data]);
      while (bytes.length >= 5) {
        const n = bytes.readUInt32LE();
        if (bytes.length < n + 4) break;
        const opcode = bytes[4], body = bytes.subarray(5, 4 + n).toString();
        messages.push(opcode);
        if (opcode === 1) gotPlay(JSON.parse(body));
        bytes = bytes.subarray(n + 4);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, host, resolve));
  const casting = createCasting({ youtube: { playback: async () => ({ streamUrl: "https://r.googlevideo.com/audio", mimeType: "audio/mp4" }) }, discoverySeeds: [{ host, port: server.address().port, name: "Test receiver", protocol: "fcast" }], fetcher: async () => new Response(Buffer.from("audio-test"), { headers: { "content-type": "audio/mp4" } }) });
  try {
    const device = casting.devices()[0];
    const state = await casting.start(device.id, { id: "abcdefghijk", title: "Fixture" });
    assert.equal(state.active, true);
    const play = await Promise.race([received, new Promise((_, reject) => setTimeout(() => reject(new Error("Receiver timeout")), 5e3))]);
    const valid = await fetch(play.url);
    assert.equal(await valid.text(), "audio-test");
    const wrong = new URL(play.url);
    wrong.pathname = "/wrong";
    assert.equal((await fetch(wrong)).status, 403);
    await casting.command("pause");
    await casting.command("seek", 2);
    await casting.command("stop");
    assert.equal(casting.status().active, false);
    assert.ok(messages.includes(1));
  } finally {
    await casting.dispose();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
