"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { InnerTubeClient } = require("../src/main/innertube.legacy");
const MV = require("../src/main/musicVideo");
const Decks = require("../src/renderer/automixDecks");
const { createService } = require("../src/tauri/service");
const { create: createManifest } = require("./create-tauri-update-manifest");
const os = require("node:os");
const path = require("node:path");

function row(id) { return { musicResponsiveListItemRenderer: { playlistItemData: { videoId: id }, flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: id }] } } }] } }; }
const continuation = token => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } });

test("cloud playlist reads exclude recommendations and follow only the playlist continuation", async () => {
  const client = new InnerTubeClient({}); const calls = [];
  client.request = async (endpoint, body) => {
    calls.push([endpoint, body]);
    if (body.continuation) { assert.equal(body.continuation, "playlist-next"); return { continuationContents: { musicPlaylistShelfContinuation: { contents: [row("bbbbbbbbbbb")] } } }; }
    return { contents: [{ musicPlaylistShelfRenderer: { contents: [row("aaaaaaaaaaa"), continuation("playlist-next")] } },
      { musicShelfRenderer: { title: { runs: [{ text: "Recommended" }] }, contents: [row("xxxxxxxxxxx"), continuation("recommendation-next")] } }] };
  };
  const result = await client.playlistCollection("VLPLfixture");
  assert.deepEqual(result.tracks.map(track => track.id), ["aaaaaaaaaaa", "bbbbbbbbbbb"]);
  assert.deepEqual(result.sections, []);
  assert.ok(calls.every(([endpoint]) => endpoint === "browse"), "Reading a playlist must never issue a write");
});

test("an empty cloud playlist is not replaced by its recommended songs", async () => {
  const client = new InnerTubeClient({});
  client.request = async () => ({ contents: [{ musicPlaylistShelfRenderer: { contents: [] } }, { musicShelfRenderer: { contents: [row("xxxxxxxxxxx")] } }] });
  assert.deepEqual((await client.playlist("PLfixture")).tracks, []);
  assert.deepEqual((await client.playlistCollection("VLPLfixture")).tracks, []);
});

test("new generic playlist shelves are recognized by membership IDs, not recommended rows", async () => {
  const client = new InnerTubeClient({}), member = row("aaaaaaaaaaa");
  member.musicResponsiveListItemRenderer.playlistItemData.playlistSetVideoId = "member-set-id";
  client.request = async () => ({ contents: [{ musicShelfRenderer: { contents: [member] } }, { musicShelfRenderer: { contents: [row("xxxxxxxxxxx")] } }] });
  assert.deepEqual((await client.playlistCollection("VLPLfixture")).tracks.map(track => track.id), ["aaaaaaaaaaa"]);
});

test("playlist writes require explicit outbox retry and async menu actions snapshot their target", () => {
  const source = fs.readFileSync(require.resolve("../src/renderer/app.js"), "utf8");
  const start = source.indexOf("async function processSyncOutbox(");
  const end = source.indexOf("function renderSyncOutbox", start);
  const action = source.slice(start, end);
  const scope = { state: { syncOutbox: [{ type: "playlist-add", attempts: 0, status: "error" }], auth: { signedIn: true } }, navigator: { onLine: true }, renderSyncOutbox() {}, accountStorageId: () => "test" };
  vm.runInNewContext(action + ";processSyncOutbox()", scope);
  assert.equal(scope.state.syncOutboxProcessing, undefined, "No automatic playlist write may start");
  assert.match(source, /const target = \{ \.\.\.state\.playlistTarget \};/);
});

test("MV matching rejects different artists, covers and unrelated songs", async () => {
  const track = { id: "aaaaaaaaaaa", title: "Let Me Love You (合作演出：Justin Bieber)", artist: "DJ Snake" };
  const good = { id: "bbbbbbbbbbb", title: "Let Me Love You (Official Video)", artist: "DJ Snake VEVO", duration: "3:30" };
  assert.equal(MV.matches(track, good), true);
  for (const candidate of [{ ...good, artist: "Other" }, { ...good, title: "Let Me Love You (Cover)" }, { ...good, title: "Let Me Love You (Acoustic)" }, { ...good, title: "Let Me Love You (One Night in Malibu)" }, { ...good, title: "Another song" }]) assert.equal(MV.matches(track, candidate), false);
  let payload;
  const result = await MV.resolve({ search: async () => ({ tracks: [good] }), playback: async (...args) => { payload = args; return { streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "https://r.googlevideo.com/video" }; } }, { track, videoQuality: 1080 });
  assert.equal(result.logicalTrackId, track.id); assert.equal(result.musicVideoId, good.id); assert.equal(payload[3].musicVideo, true); assert.equal(payload[3].videoQuality, 1080);
  await assert.rejects(MV.resolve({ search: async () => ({ tracks: [] }) }, { track }), /No matching/);
});

test("official counterpart mapping precedes title/version search and is cached", async () => {
  let lookups = 0;
  const youtube = { musicVideoCounterpart: async id => { lookups++; assert.equal(id, "aaaaaaaaaaa"); return "bbbbbbbbbbb"; },
    search: async () => { throw new Error("Search must not replace the official pair"); }, playback: async id => { assert.equal(id, "bbbbbbbbbbb"); return { streamUrl: "https://r.googlevideo.com/audio" }; } };
  const payload = { videoId: "aaaaaaaaaaa", track: { title: "Animals (Radio Edit)", artist: "Martin Garrix" }, includeVideo: false };
  await MV.resolve(youtube, payload); await MV.resolve(youtube, payload); assert.equal(lookups, 1);
});

test("MV title normalization removes a verified artist prefix without changing the recording", () => {
  const track = { title: "Happy Now", artist: "Kygo", duration: "3:31" };
  assert.equal(MV.matches(track, { title: "Kygo - Happy Now (Official Video)", artist: "Kygo", duration: "3:44" }), true);
  assert.equal(MV.matches(track, { title: "Other Artist - Happy Now (Official Video)", artist: "Kygo", duration: "3:44" }), false);
  assert.equal(MV.matches(track, { title: "Kygo - Happy Now (Cover)", artist: "Kygo", duration: "3:31" }), false);
});

test("official video flags survive search normalization and use the existing video directly", async () => {
  const client = new InnerTubeClient({});
  const item = row("aaaaaaaaaaa");
  item.musicResponsiveListItemRenderer.navigationEndpoint = { watchEndpoint: { videoId: "aaaaaaaaaaa", watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_OMV" } } } };
  client.request = async () => ({ contents: [item] });
  const track = (await client.search("Fixture", "videos")).tracks[0];
  assert.equal(track.isVideo, true);
  assert.equal(track.musicVideoType, "MUSIC_VIDEO_TYPE_OMV");
  const result = await MV.resolve({ search: async () => { throw new Error("Do not search again for an existing MV"); }, playback: async id => { assert.equal(id, track.id); return { streamUrl: "https://r.googlevideo.com/audio" }; } }, { track, includeVideo: false });
  assert.equal(result.musicVideoId, track.id);
});

test("radio edit can map to an official MV, but never a remix, wrong artist or unbounded version", () => {
  const track = { title: "Animals (Radio Edit)", artist: "Martin Garrix", duration: "2:56" };
  const official = { id: "IPYTxAHeR_o", title: "Martin Garrix - Animals (Official Video)", artist: "Martin Garrix", duration: "3:08" };
  assert.equal(MV.matches(track, official), false);
  assert.equal(MV.selectCandidate(track, [official])?.id, official.id);
  const regional = { ...official, id: "gCYcHz2k5x0", title: "Animals", duration: "3:12", musicVideoType: "MUSIC_VIDEO_TYPE_OMV", isVideo: true };
  assert.equal(MV.selectCandidate(track, [regional])?.id, regional.id);
  const audioOnly = { ...regional, title: track.title, duration: track.duration, musicVideoType: "MUSIC_VIDEO_TYPE_ATV", isVideo: false };
  assert.equal(MV.selectCandidate(track, [audioOnly]), undefined);
  assert.equal(MV.selectCandidate(track, [audioOnly, regional])?.id, regional.id);
  for (const candidate of [ { ...official, title: "Animals (Live) (Official Video)" }, { ...official, title: "Animals (Remix) (Official Video)" },
    { ...official, artist: "Other Artist" }, { ...official, duration: "8:00" }, { ...official, title: "Martin Garrix - Animals" }, { ...official, duration: undefined },
    { ...official, title: "Animals (Official Audio)" }, { ...official, title: "Animals (Official Lyric Video)" } ]) assert.equal(MV.selectCandidate(track, [candidate]), undefined);
  const exact = { ...official, id: "CkRyaG4Mjik", title: "Martin Garrix - Animals (Radio Edit)", duration: "2:57" };
  assert.equal(MV.selectCandidate(track, [official, exact])?.id, exact.id);
  assert.equal(track.title, "Animals (Radio Edit)");
});

test("counterpart parser accepts only the wrapper paired to the requested recording", async () => {
  const { YouTube } = require("../src/main/innertube"); const client = new YouTube({});
  const wrapper = (original, other) => ({ playlistPanelVideoWrapperRenderer: { primaryRenderer: { playlistPanelVideoRenderer: { videoId: original } }, counterpart: [{ counterpartRenderer: { playlistPanelVideoRenderer: { videoId: other } } }] } });
  client._client.request = async () => ({ contents: [wrapper("xxxxxxxxxxx", "yyyyyyyyyyy"), wrapper("aaaaaaaaaaa", "bbbbbbbbbbb")] });
  assert.equal(await client.musicVideoCounterpart("aaaaaaaaaaa"), "bbbbbbbbbbb");
  assert.equal(await client.musicVideoCounterpart("ccccccccccc"), null);
});

test("direct MV resolves one response into audio and a bounded video quality", async () => {
  const client = new InnerTubeClient({});
  client.request = async () => ({ playabilityStatus: { status: "OK" }, streamingData: { adaptiveFormats: [
    { url: "https://r.googlevideo.com/audio", mimeType: "audio/mp4", bitrate: 128000, itag: 140 },
    { url: "https://r.googlevideo.com/360", mimeType: "video/mp4", height: 360 },
    { url: "https://r.googlevideo.com/720", mimeType: "video/mp4", height: 720 },
    { url: "https://r.googlevideo.com/1080", mimeType: "video/mp4", height: 1080 }
  ] } });
  const result = await client.playback("aaaaaaaaaaa", null, "auto", { musicVideo: true, videoQuality: 720 });
  assert.equal(result.streamUrl, "https://r.googlevideo.com/audio"); assert.equal(result.videoHeight, 720);
  assert.equal(result.videoStreamUrl, "https://r.googlevideo.com/720");
});

test("MV lookup uses canonical artist names for search but the authenticated client for streams", async () => {
  const queries = []; let plays = 0;
  const youtube = { playback: async () => { plays++; return { streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "https://r.googlevideo.com/video" }; } };
  const searcher = { artist: async () => ({ header: { title: "OneRepublic" } }), search: async value => { queries.push(value); return { tracks: [
    { id: "bbbbbbbbbbb", title: "Song (Acoustic)", artist: "OneRepublic", duration: "3:30" },
    { id: "ccccccccccc", title: "Song (Official Video)", artist: "OneRepublic", duration: "4:00" }
  ] }; } };
  const result = await MV.resolve(youtube, { track: { id: "aaaaaaaaaaa", title: "Song", artist: "共和世代", artistBrowseId: "UCartist", lengthSeconds: 210 } }, { searcher });
  assert.ok(queries.some(query => query.includes("OneRepublic"))); assert.ok(queries.every(query => !query.includes("共和世代"))); assert.equal(plays, 1); assert.equal(result.musicVideoId, "ccccccccccc");
});

test("Tauri release manifest contains only the signed Tauri channel assets", async () => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "auralane-manifest-test-")), output = path.join(directory, "output");
  try {
    await fs.promises.writeFile(path.join(directory, "Built.exe"), "test installer bytes");
    await fs.promises.writeFile(path.join(directory, "Built.exe.sig"), "test-signature-forwarding-only");
    const manifest = await createManifest({ directory, output, repository: "owner/repo", version: "1.2.3", notes: "Notes" });
    assert.equal(manifest.version, "1.2.3"); assert.equal(manifest.notes, "Notes");
    assert.equal(manifest.platforms["windows-x86_64"].url, "https://github.com/owner/repo/releases/download/tauri-v1.2.3/Auralane-Tauri-1.2.3-x64-setup.exe");
    assert.match(await fs.promises.readFile(path.join(output, "SHA256SUMS.txt"), "utf8"), /^[a-f0-9]{64}  Auralane-Tauri/);
    await assert.rejects(createManifest({ directory, output, repository: "owner/repo", version: "v1.2.3" }), /Invalid release/);
    const release = { directory, output, repository: "owner/repo", version: "1.2.3", productName: "Auralane Tauri Preview" };
    await assert.rejects(createManifest(release), /Exactly one signed/);
    const expected = path.join(directory, "Auralane Tauri Preview_1.2.3_x64-setup.exe");
    await fs.promises.writeFile(expected, "release installer bytes");
    await fs.promises.writeFile(expected + ".sig", "release-signature-fixture");
    assert.equal((await createManifest(release)).platforms["windows-x86_64"].signature, "release-signature-fixture");
    const binary = path.join(directory, "app.exe");
    await fs.promises.writeFile(binary, Buffer.from(path.resolve(__dirname, ".."), "utf16le"));
    await assert.rejects(createManifest({ ...release, binary }), /Local build path/);
  } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
});

test("Tauri video stream is separately tokenized and unapproved video origins fail closed", async () => {
  const youtube = { playback: async () => ({ mode: "direct", streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "https://r.googlevideo.com/video" }) };
  const service = createService({ youtube });
  try {
    const result = await service.dispatch("ytm:playback", [{ videoId: "aaaaaaaaaaa", mediaType: "video", track: { isVideo: true } }]);
    assert.match(result.videoStreamUrl, /^http:\/\/127\.0\.0\.1:\d+\/audio\/[a-f0-9]{64}$/);
    assert.notEqual(result.streamUrl, result.videoStreamUrl);
    youtube.playback = async () => ({ streamUrl: "https://r.googlevideo.com/audio", videoStreamUrl: "http://127.0.0.1/private" });
    await assert.rejects(service.dispatch("ytm:playback", [{ videoId: "aaaaaaaaaaa", mediaType: "video", track: { isVideo: true } }]), /Rejected unexpected video/);
  } finally { await service.close(); }
});

function djAnalysis(bpm,duration=180){const samples=new Float32Array(duration*128).fill(.2);return{bpm,duration,offset:0,trusted:true,sung:[[25,120]],regionStart:0,region:{duration,sampleRate:128,getChannelData:()=>samples}};}
test("DJ half-time folding changes the beat grid, not the normal recording speed", () => {
  const plan = Decks.plan(djAnalysis(120),djAnalysis(60),180,8);
  assert.equal(plan.incomingBpm, 120); assert.equal(plan.rate, 1); assert.equal(plan.loopBeatsB, 32);
  assert.ok(Math.abs(Decks.position(plan, 1) - 1) < .001);
});

test("DJ loops share one tempo curve and preserve beat phase through the transition", () => {
  const a=djAnalysis(120),b=djAnalysis(124);
  const plan = Decks.plan(a,b,180,8); assert.equal(plan.kind, "dj"); assert.equal(plan.beats % 4, 0);
  for (let time = 0; time < plan.release; time += .07) {
    const phaseA = Decks.position(plan, time, false) * a.bpm / 60;
    const phaseB = Decks.position(plan, time, true) * b.bpm / 60;
    const delta=((phaseA-phaseB)%Math.min(plan.loopBeatsA,plan.loopBeatsB)+Math.min(plan.loopBeatsA,plan.loopBeatsB))%Math.min(plan.loopBeatsA,plan.loopBeatsB);
    assert.ok(Math.min(delta,Math.min(plan.loopBeatsA,plan.loopBeatsB)-delta)<1e-6);
  }
  assert.equal(Decks.plan({ ...a, trusted: false }, b, 60), null);
  assert.ok(Decks.plan(a,{...b,bpm:160},180));
  assert.equal(Decks.plan(a,{...b,sung:null},180),null);
});
