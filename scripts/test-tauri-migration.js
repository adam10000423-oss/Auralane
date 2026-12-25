"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const { createService, isMediaUrl } = require("../src/tauri/service");
const { secretStorage } = require("../src/tauri/features");
const { createNativeSpotify } = require("../src/tauri/spotify");
const { createLyricsLookup } = require("../src/tauri/lyrics-lookup");
const { dominantColor } = require("../src/tauri/artwork-color");
const root = path.resolve(__dirname, "..");

test("artwork color preserves RGB and ignores transparent or white pixels", () => {
  assert.deepEqual(dominantColor(new Uint8Array([210, 30, 40, 255, 255, 255, 255, 255, 0, 100, 255, 0])), [210, 30, 40]);
  assert.equal(dominantColor(new Uint8Array([255, 255, 255, 255])), null);
});

test("artwork fetch rejects unrelated URLs and returns bounded image data", async () => {
  const service = createService({ fetchImpl: async () => new Response("image", { headers: { "content-type": "image/png" } }) });
  try {
    assert.match(await service.dispatch("artwork:fetch-image", ["https://i.ytimg.com/vi/test/default.jpg"]), /^data:image\/png;base64,/);
    for (const url of ["http://i.ytimg.com/test", "https://i.ytimg.com.evil.test/test", "http://127.0.0.1/test", "file:///C:/test"]) await assert.rejects(service.dispatch("artwork:fetch-image", [url]));
  } finally { await service.close(); }
});

test("recognition transports Float32 audio without losing binary samples", async () => {
  let captured;
  const service = createService({ recognize: async payload => { captured = payload; return { title: "Test" }; } });
  try {
    const samples = new Float32Array([.25, -.5, .75]);
    assert.equal((await service.dispatch("music:recognize", [{ samplesBase64: Buffer.from(samples.buffer).toString("base64"), sampleRate: 16000 }])).title, "Test");
    assert.deepEqual(new Float32Array(captured.samples), samples);
    await assert.rejects(service.dispatch("music:recognize", [{ samplesBase64: "invalid!" }]), /Invalid recorded audio/);
  } finally { await service.close(); }
});

test("lyric lookup uses canonical artist metadata but preserves explicit manual search", async () => {
  const calls = []; let metadataCalls = 0;
  const lookup = createLyricsLookup({ youtube: {}, canonicalYoutube: { artist: async () => { metadataCalls++; return { header: { title: "Original Artist" } }; } },
    lyrics: { findLyrics: async (track, options) => { calls.push({ track, options }); return { found: true, lines: [{ text: "line" }] }; } } });
  const track = { title: "Original Title", artist: "Localized name", artistBrowseId: "UCtest" };
  await lookup.find({ track });
  await lookup.find({ track });
  assert.equal(metadataCalls, 1);
  assert.equal(calls[0].track.artist, "Original Artist");
  assert.equal(calls[0].track.title, "Original Title");
  await lookup.find({ track, options: { artist: "Manual Artist" } });
  assert.equal(calls[2].options.artist, "Manual Artist");
  assert.equal(calls[2].track.artist, "Localized name");
});

test("lyric lookup falls back to original transcript parser only when provider settings permit", async () => {
  let transcripts = 0;
  const lookup = createLyricsLookup({ youtube: { getTranscript: async () => { transcripts++; return "response"; } }, lyrics: {
    findLyrics: async () => ({ found: false, lines: [], attemptedProviders: ["LRCLIB"] }),
    lyricsFromTranscriptResponse: value => ({ found: Boolean(value), provider: "YouTube transcript", lines: value ? [{ text: "Lyrics" }] : [] })
  } });
  const track = { id: "abcdefghijk", title: "Test" };
  const result = await lookup.find({ track });
  assert.equal(result.found, true);
  assert.deepEqual(result.attemptedProviders, ["LRCLIB", "YouTube transcript"]);
  assert.equal((await lookup.find({ track, options: { includeYouTube: false } })).found, false);
  assert.equal((await lookup.find({ track, options: { provider: "youtube-transcript", providers: ["lrclib"] } })).found, false);
  assert.equal(transcripts, 1);
});

test("Spotify verifies identity, reports account name, and disconnects without persisting credentials", async () => {
  const calls = [], events = [];
  const spotify = createNativeSpotify({ youtube: {}, emit: (...args) => events.push(args), fetcher: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ id: "test-user", display_name: "Test account" });
  } });
  const library = spotify.factory();
  try {
    await assert.rejects(spotify.capture({ authorization: "invalid" }), /SPOTIFY_INVALID_SESSION/);
    const pending = library.signIn();
    assert.equal(library.state().signingIn, true);
    assert.deepEqual(events[0], ["native:spotify-login", { visible: true }]);
    await spotify.capture({ authorization: "Bearer " + "x".repeat(40) });
    assert.equal((await pending).displayName, "Test account");
    assert.equal(calls[0].url, "https://api.spotify.com/v1/me");
    assert.equal(library.state().connected, true);
    await library.disconnect();
    assert.deepEqual(library.state(), { connected: false, signingIn: false, displayName: "" });
  } finally { library.dispose(); spotify.close(); }
});

test("Spotify cancellation and disposal settle pending sign-in without waiting for timeout", async () => {
  const spotify = createNativeSpotify({ youtube: {} });
  const first = spotify.factory(), second = spotify.factory();
  try {
    const pending = first.signIn();
    const rejected = assert.rejects(pending, /SPOTIFY_LOGIN_CANCELLED/);
    first.cancel();
    await rejected;
    assert.equal(first.state().signingIn, false);
    const next = second.signIn();
    const closed = assert.rejects(next, /SPOTIFY_CLOSED/);
    second.dispose();
    await closed;
    await assert.rejects(second.signIn(), /SPOTIFY_CLOSED/);
  } finally { first.dispose(); second.dispose(); spotify.close(); }
});

test("Spotify official user cookie completes login independently of player tokens", async () => {
  const events = [];
  const spotify = createNativeSpotify({ youtube: {}, emit: (...args) => events.push(args), fetcher: async url => {
    if (url === "https://api.spotify.com/v1/me") return Response.json({ id: "listener", display_name: "Actual listener" });
    return Response.json({ data: { me: { libraryV3: { items: [], totalCount: 0 } } } });
  } });
  const library = spotify.factory();
  try {
    const login = library.signIn();
    spotify.session({ displayName: "Actual listener" });
    assert.equal((await login).connected, true);
    assert.equal(library.state().signingIn, false);
    const page = library.page("library", 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events.at(-1), ["native:spotify-login", { visible: false }]);
    spotify.session({});
    assert.equal(library.state().signingIn, false);
    await spotify.capture({ authorization: "Bearer " + "x".repeat(40) });
    assert.deepEqual((await page).items, []);
  } finally { library.dispose(); spotify.close(); }
});

test("Spotify profile rate limits do not discard a natively validated browser session", async () => {
  let profileRequests = 0;
  const spotify = createNativeSpotify({ youtube: {}, fetcher: async url => {
    if (url === "https://api.spotify.com/v1/me") { profileRequests++; return new Response("", { status: 429, headers: { "retry-after": "60" } }); }
    return Response.json({ data: { me: { libraryV3: { items: [], totalCount: 0 } } } });
  } });
  const library = spotify.factory();
  try {
    spotify.session({ displayName: "Actual listener" });
    await spotify.capture({ authorization: "Bearer " + "x".repeat(40) });
    assert.equal((await library.page("library", 0)).items.length, 0);
    await spotify.capture({ authorization: "Bearer " + "y".repeat(40) });
    assert.equal(profileRequests, 1);
    assert.equal(library.state().connected, true);
    assert.equal(library.state().displayName, "Actual listener");
  } finally { library.dispose(); spotify.close(); }
});

test("native Spotify session capture reads official bootstrap JSON and refreshes a late client token", async () => {
  const calls = [], ready = [];
  function Request() {}
  Request.prototype.open = function () {};
  Request.prototype.setRequestHeader = function () {};
  const window = { __TAURI__: { core: { invoke: async (command, payload) => { calls.push({ command, payload }); return {}; } } },
    fetch: async url => String(url).includes("clienttoken.spotify.com") ? Response.json({ granted_token: { token: "late-client-token" } }) : Response.json({}) };
  window.top = window;
  const document = { addEventListener: (_event, callback) => ready.push(callback),
    getElementById: () => ({ textContent: JSON.stringify({ accessToken: "x".repeat(40), isAnonymous: false }) }),
    querySelector: () => ({ getAttribute: () => "Actual listener", textContent: "Actual listener" }) };
  const context = vm.createContext({ window, document, location: { origin: "https://open.spotify.com", href: "https://open.spotify.com/" },
    XMLHttpRequest: Request, URL, Headers, AbortSignal, setInterval: () => 1, clearInterval() {} });
  vm.runInContext(fs.readFileSync(path.join(root, "src/tauri/spotify-capture.js"), "utf8"), context);
  ready.forEach(callback => callback());
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.command === "spotify_session"));
  assert.ok(calls.some(call => call.command === "spotify_capture"));
  await window.fetch("https://clienttoken.spotify.com/v1/clienttoken");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.command === "spotify_capture" && call.payload.payload.clientToken === "late-client-token"));
});

test("YouTube requests retain official visitor, delegated account and current browser client version", async () => {
  const { InnerTubeClient } = require("../src/main/innertube.legacy");
  const original = global.fetch;
  let request;
  global.fetch = async (_url, options) => { request = options; return Response.json({}); };
  try {
    const client = new InnerTubeClient({});
    client.setAuth({ cookie: "SAPISID=test", visitorData: "official-visitor", dataSyncId: "official-account", webClientVersion: "1.20261203.01.00" });
    await client.request("player", { videoId: "abcdefghijk" }, { login: true });
    assert.equal(request.headers["X-YouTube-Client-Version"], "1.20261203.01.00");
    const body = JSON.parse(request.body);
    assert.equal(body.context.client.visitorData, "official-visitor");
    assert.equal(body.context.user.onBehalfOfUser, "official-account");
    client.setAuth({ webClientVersion: "invalid-value" });
    assert.equal(client.webClientVersion, "");
  } finally { global.fetch = original; }
});

test("Spotify resolves restored queue metadata once and rejects unmatched songs", async () => {
  const source = { id: "a".repeat(22), name: "Test Song", artists: [{ name: "Test Artist" }], duration_ms: 180000 };
  let count = 0;
  const spotify = createNativeSpotify({ youtube: { search: async () => { count++; return [{ id: "abcdefghijk", videoId: "abcdefghijk", title: "Test Song", artist: "Test Artist", durationSeconds: 180 }]; } } });
  const library = spotify.factory();
  try {
    const [first, second] = await Promise.all([library.resolve(source.id, source), library.resolve(source.id, source)]);
    assert.equal(first.id, "abcdefghijk"); assert.equal(first.spotifyOrigin, source.id);
    assert.deepEqual(first, second); assert.equal(count, 1);
    await assert.rejects(library.resolve("b".repeat(22), { ...source, id: "b".repeat(22), name: "Unrelated Song", artists: [{ name: "Unrelated Artist" }] }), /SPOTIFY_NO_MATCH/);
    await assert.rejects(library.resolve("bad", source), /INVALID_REQUEST/);
  } finally { library.dispose(); spotify.close(); }
});

test("native service credentials fail closed without a key and detect modified ciphertext", () => {
  const crypto = require("node:crypto");
  assert.throws(() => secretStorage().encryptString("secret"), /SECURE_STORAGE_UNAVAILABLE/);
  const store = secretStorage(crypto.randomBytes(32));
  const encrypted = store.encryptString("private-token");
  assert.equal(encrypted.includes(Buffer.from("private-token")), false);
  assert.equal(store.decryptString(encrypted), "private-token");
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => store.decryptString(encrypted));
});

test("original feature host runs without Electron: sources, room lifecycle, online status and pack status", async () => {
  const os = require("node:os"), fsp = require("node:fs/promises");
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "auralane-tauri-features-"));
  const events = [];
  const service = createService({ dataDirectory: directory, key: require("node:crypto").randomBytes(32), emit: (...args) => events.push(args) });
  const request = (type, payload = {}) => service.dispatch("features:request", [{ type, payload }]);
  try {
    const sources = await request("sources.list");
    assert.equal(sources.ok, true);
    assert.deepEqual(sources.value, []);
    assert.equal((await request("online.status")).ok, true);
    assert.equal((await request("translation.status")).ok, true);
    const room = await request("room.enable", { host: "127.0.0.1", port: 0, allowLan: false });
    assert.equal(room.ok, true, JSON.stringify(room));
    assert.equal((await request("room.disable")).ok, true);
    assert.ok(events.some(([event, value]) => event === "features:event" && value.type === "room.disabled"));
    const unknown = await request("execute.shell", { command: "not permitted" });
    assert.equal(unknown.ok, false);
  } finally { await service.close(); await fsp.rm(directory, { recursive: true, force: true }); }
});

test("selected local files stream through private URLs and survive service restart", async () => {
  const os = require("node:os"), fsp = require("node:fs/promises");
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "auralane-tauri-files-"));
  const file = path.join(directory, "background.png");
  await fsp.writeFile(file, Buffer.from("89504e470d0a1a0a", "hex"));
  let service = createService({ dataDirectory: directory });
  try {
    const result = await service.dispatch("native:import-artwork", [file]);
    assert.equal(result.name, "background.png");
    const response = await fetch(result.url, { headers: { Origin: "http://tauri.localhost" } });
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal((await response.arrayBuffer()).byteLength, 8);
    await service.close();
    service = createService({ dataDirectory: directory });
    const restored = await service.dispatch("native:current-artwork");
    assert.equal((await fetch(restored.url)).status, 200);
    await assert.rejects(service.dispatch("local-music:rescan", ["C:\\not-approved"]), /native picker/);
    assert.equal((await service.dispatch("cache:list")).count, 0);
  } finally { await service.close(); await fsp.rm(directory, { recursive: true, force: true }); }
});

test("local library preserves folder picker contracts and streams approved audio with ranges", async () => {
  const os = require("node:os"), fsp = require("node:fs/promises");
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "auralane-tauri-audio-"));
  const folder = path.join(directory, "music");
  await fsp.mkdir(folder);
  await fsp.writeFile(path.join(folder, "test.mp3"), Buffer.from("ID3test-audio"));
  const service = createService({ dataDirectory: path.join(directory, "state") });
  try {
    const result = await service.dispatch("native:import-folder", [folder]);
    assert.equal(result.canceled, false);
    assert.equal(result.activeFolder, folder);
    assert.deepEqual(result.folders, [{ path: folder, name: "music", count: 1 }]);
    assert.equal(result.tracks[0].local, true);
    const response = await fetch(result.tracks[0].streamUrl, { headers: { Range: "bytes=0-2" } });
    assert.equal(response.status, 206);
    assert.equal(await response.text(), "ID3");
    const rescanned = await service.dispatch("local-music:rescan", [result.folders[0].path]);
    assert.equal(rescanned.tracks.length, 1);
  } finally { await service.close(); await fsp.rm(directory, { recursive: true, force: true }); }
});

test("account library calls require sign in and original playlist arguments are preserved", async () => {
  const calls = [];
  const service = createService({ youtube: {
    setAuth() {}, accountInfo: async () => ({ name: "Test account" }),
    renamePlaylist: async (...args) => { calls.push(args); return { ok: true }; },
    moveSongInPlaylist: async (...args) => { calls.push(args); return { ok: true }; }
  } });
  try {
    await assert.rejects(service.dispatch("ytm:liked-songs"), /Sign in/);
    await service.dispatch("native:auth", [{ cookie: "test" }]);
    await service.dispatch("ytm:rename-playlist", [{ playlistId: "test", name: "Renamed" }]);
    await service.dispatch("ytm:move-song-in-playlist", [{ playlistId: "test", setVideoId: "song", successorSetVideoId: "after" }]);
    assert.deepEqual(calls, [["test", "Renamed"], ["test", "song", "after"]]);
  } finally { await service.close(); }
});

test("account requests wait for native authentication refresh instead of failing during restore", async () => {
  let finish, libraryCalls = 0;
  const service = createService({ youtube: {
    setAuth() {}, accountInfo: () => new Promise(resolve => { finish = resolve; }),
    collectLibrary: async () => { libraryCalls++; return { tracks: [] }; }
  } });
  try {
    const signingIn = service.dispatch("native:auth", [{ cookie: "session-cookie" }]);
    const library = service.dispatch("ytm:liked-songs");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(libraryCalls, 0);
    finish({ name: "Native listener" });
    await signingIn;
    assert.deepEqual(await library, { tracks: [] });
    assert.equal(libraryCalls, 1);
  } finally { await service.close(); }
});

test("service reuses original search, browse and lyric contracts without Electron", async () => {
  const calls = [];
  const service = createService({
    youtube: { search: async (...args) => { calls.push(args); return { sections: [] }; }, home: async (...args) => args },
    lyricsApi: { searchLyricsCandidates: async (...args) => args }
  });
  assert.deepEqual(await service.dispatch("ytm:search", [{ query: "OneRepublic", filter: "songs" }]), { sections: [] });
  assert.deepEqual(calls, [["OneRepublic", "songs"]]);
  assert.deepEqual(await service.dispatch("ytm:home", [{ browseId: "mood", params: "exact" }]), ["exact", "mood", undefined, undefined]);
  assert.deepEqual(await service.dispatch("ytm:home", [{ continuation: "page2", language: "ja" }]), [null, "FEmusic_home", "page2", "ja"]);
  assert.deepEqual(await service.dispatch("lyrics:search", [{ track: { title: "Test" }, options: { providers: ["lrclib"] } }]), [{ title: "Test" }, { providers: ["lrclib"] }]);
  assert.equal((await service.dispatch("lyrics:romanize", [[{ text: "hello" }]])).lines[0].text, "hello");
  await assert.rejects(service.dispatch("auth:login"), /TAURI_NOT_MIGRATED/);
  await assert.rejects(service.dispatch("constructor"), /TAURI_NOT_MIGRATED/);
  await service.close();
});

test("playback uses tokenized loopback media proxy and preserves range/status headers", async () => {
  let forwarded;
  const service = createService({
    youtube: { playback: async () => ({ mode: "direct", streamUrl: "https://r1.googlevideo.com/videoplayback?secret=test" }) },
    fetchImpl: async (url, options) => {
      forwarded = { url, options };
      return new Response("audio", { status: 206, headers: { "content-type": "audio/mp4", "content-range": "bytes 0-4/10", "accept-ranges": "bytes" } });
    }
  });
  try {
    const result = await service.dispatch("ytm:playback", [{ videoId: "abcdefghijk" }]);
    assert.match(result.streamUrl, /^http:\/\/127\.0\.0\.1:\d+\/audio\/[a-f0-9]{64}$/);
    const response = await fetch(result.streamUrl, { headers: { Range: "bytes=0-4", Origin: "http://tauri.localhost" } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "bytes 0-4/10");
    assert.equal(response.headers.get("access-control-allow-origin"), "http://tauri.localhost");
    assert.equal(await response.text(), "audio");
    assert.equal(forwarded.options.headers.Range, "bytes=0-4");
    assert.equal(forwarded.options.redirect, "manual");
    assert.equal((await fetch(result.streamUrl, { headers: { Origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(result.streamUrl.replace(/audio\/.+/, "audio/missing"))).status, 404);
    assert.equal((await fetch(result.streamUrl, { method: "POST" })).status, 405);
  } finally { await service.close(); }
});

test("playback rejects unrelated hosts and invalid IDs while preserving web fallback results", async () => {
  for (const url of ["http://r.googlevideo.com/a", "https://googlevideo.com.evil.example/a", "file:///etc/passwd", "https://user:pass@googlevideo.com/a"]) assert.equal(isMediaUrl(url), false);
  const service = createService({ youtube: { playback: async () => ({ mode: "webview" }) } });
  await assert.rejects(service.dispatch("ytm:playback", [{ videoId: "invalid" }]), /Invalid video ID/);
  assert.equal((await service.dispatch("ytm:playback", [{ videoId: "abcdefghijk" }])).mode, "webview");
  await service.close();
});

test("existing preload exports the identical API and registers events before invoking ready", async () => {
  const exported = {};
  const handlers = new Map();
  const calls = [];
  let release;
  let removed = false;
  const subscribed = new Promise(resolve => { release = () => resolve(() => { removed = true; }); });
  const local = new Map();
  const context = vm.createContext({
    module: { exports: {} }, console, performance,
    localStorage: { setItem: (key, value) => local.set(key, value), getItem: key => local.get(key), removeItem: key => local.delete(key) },
    window: { __TAURI__: {
      core: { invoke: async (_command, payload) => { calls.push(payload); return { active: true }; } },
      event: { listen: (event, handler) => { handlers.set(event, handler); return subscribed; } }
    } }
  });
  vm.runInContext(fs.readFileSync(path.join(root, "src/tauri/electron-adapter.js"), "utf8"), context);
  const electron = context.module.exports;
  const expose = electron.contextBridge.exposeInMainWorld;
  electron.contextBridge.exposeInMainWorld = (name, api) => { exported[name] = api; expose(name, api); };
  const preloadContext = vm.createContext({ require: () => electron, performance, console });
  vm.runInContext(fs.readFileSync(path.join(root, "src/preload.js"), "utf8"), preloadContext);
  assert.ok(Object.keys(exported.metro).length > 100);
  assert.ok(Object.isFrozen(context.window.metro));
  let state;
  exported.metro.onMiniPlayerState(value => { state = value; });
  const ready = exported.metro.miniPlayerReady();
  await Promise.resolve();
  assert.equal(calls.length, 0);
  release();
  await ready;
  handlers.get("mini-state")({ payload: { title: "Test" } });
  assert.equal(state.title, "Test");
  const handler = () => {};
  electron.ipcRenderer.on("mini:state", handler).removeListener("mini:state", handler);
  assert.equal(removed, false); // Original listener is still registered.
  assert.equal(calls[0].channel, "mini:ready");
});

test("stdio is multiplexed and returns explicit errors without executing arbitrary methods", async () => {
  const child = spawn(process.execPath, [path.join(root, "src/tauri/service.js")], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  const lines = [];
  child.stdout.on("data", data => {
    output += data;
    for (;;) {
      const end = output.indexOf("\n");
      if (end < 0) break;
      lines.push(JSON.parse(output.slice(0, end))); output = output.slice(end + 1);
    }
    if (lines.length === 2) child.stdin.end();
  });
  const deadline = setTimeout(() => child.kill(), 10000);
  const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
  child.stdin.write(JSON.stringify({ id: 1, channel: "constructor", args: [] }) + "\n");
  child.stdin.write(JSON.stringify({ id: 2, channel: "lyrics:romanize", args: [[{ text: "Hello" }]] }) + "\n");
  try {
    assert.equal(await exited, 0);
    assert.match(lines.find(line => line.id === 1).error, /TAURI_NOT_MIGRATED/);
    assert.equal(lines.find(line => line.id === 2).value.lines[0].text, "Hello");
  } finally { clearTimeout(deadline); child.kill(); }
});
