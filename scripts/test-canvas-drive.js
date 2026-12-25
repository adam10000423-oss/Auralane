"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const { Writer } = require("protobufjs/minimal");
const { createSpotifyCanvas, verifiedId } = require("../src/main/spotifyCanvas");
const { createMediaDiscovery, spotifyCanvas } = require("../src/main/mediaDiscovery");
const auth = { authorization: "Bearer fixture-only-token", expires: Date.now() + 60000 };
const id = "0VjIjW4GlUZAMYd2vXMi3b", clip = "https://canvaz.scdn.co/test.cnvs.mp4";
const json = data => new Response(JSON.stringify(data));
test("lyric video formats do not silently substitute an explicitly selected container", () => {
  const { videoTypes } = require("../src/renderer/lyricsCard");
  assert.ok(videoTypes("mp4").every(type => type.startsWith("video/mp4")));
  assert.ok(videoTypes("webm").every(type => type.startsWith("video/webm")));
  assert.ok(videoTypes("auto")[0].startsWith("video/mp4"));
});
test("Canvas uses current query and never exports bearer tokens", async () => {
  const client = createSpotifyCanvas({ credentials: async () => auth, fetcher: async (url, options) => {
    assert.equal(url, "https://api-partner.spotify.com/pathfinder/v2/query");
    const body = JSON.parse(options.body); assert.equal(body.operationName, "canvas");
    assert.equal(body.variables.trackUri, `spotify:track:${id}`); assert.equal(options.redirect, "error");
    return json({ data: { trackUnion: { canvas: { url: clip, type: "VIDEO" } } } });
  } });
  assert.equal(await client(id), clip);
});
test("legacy Canvas checks field 5 track URI and rejects other recordings", async () => {
  const bytes = uri => Writer.create().uint32(10).fork().uint32(18).string(clip).uint32(42).string(uri).ldelim().finish();
  assert.equal(await spotifyCanvas(async () => new Response(bytes(`spotify:track:${id}`)), auth, id), clip);
  assert.equal(await spotifyCanvas(async () => new Response(bytes("spotify:track:another-recording")), auth, id), null);
});
test("Canvas query falls back to structured protobuf for unavailable plain URL", async () => {
  let fallback = 0;
  const client = createSpotifyCanvas({ credentials: async () => auth, fetcher: async url => {
    if (url.includes("pathfinder")) return json({ data: { trackUnion: { canvas: { fileId: "opaque-video" } } } });
    fallback++;
    return new Response(Writer.create().uint32(10).fork().uint32(18).string(clip).uint32(42).string(`spotify:track:${id}`).ldelim().finish());
  } });
  assert.equal(await client(id), clip); assert.equal(fallback, 1);
});
test("stale Canvas query hash refresh is bounded to official scripts", async () => {
  let calls = 0;
  const hash = "a".repeat(64);
  const client = createSpotifyCanvas({ credentials: async () => auth, fetcher: async (url, options) => {
    if (url === "https://open.spotify.com/") return new Response('https://open.spotifycdn.com/cdn/build/web-player/main.js https://evil.test/script.js');
    if (url === "https://open.spotifycdn.com/cdn/build/web-player/main.js") return new Response(`"canvas","query","${hash}"`);
    assert.equal(url, "https://api-partner.spotify.com/pathfinder/v2/query");
    if (++calls === 1) return json({ errors: [{ message: "PersistedQueryNotFound" }] });
    assert.equal(JSON.parse(options.body).extensions.persistedQuery.sha256Hash, hash);
    return json({ data: { trackUnion: { canvas: { url: clip } } } });
  } });
  assert.equal(await client(id), clip); assert.equal(calls, 2);
});
test("Canvas matching requires complete artist, recording and unambiguous ID", () => {
  const track = { title: "Song", artist: "Air", lengthSeconds: 200 };
  const hit = { id, name: "Song", artists: [{ name: "Air" }], duration_ms: 200000 };
  assert.equal(verifiedId(track, [hit]), id);
  assert.equal(verifiedId(track, [{ ...hit, artists: [{ name: "Air Supply" }] }]), null);
  assert.equal(verifiedId(track, [{ ...hit, name: "Song (Live)" }]), null);
  assert.equal(verifiedId(track, [hit, { ...hit, id: "a".repeat(22) }]), null);
});
test("Canvas transient errors are retryable and same titles do not share recording cache", async () => {
  let fail = true, calls = 0;
  const media = createMediaDiscovery({ spotifyCanvas: async () => { calls++; if (fail) throw new Error("SPOTIFY_SIGN_IN_REQUIRED"); return clip; } });
  const track = { id: "video-one", title: "Song", artist: "Artist" };
  await assert.rejects(media.canvas(track)); fail = false;
  assert.equal((await media.canvas(track)).url, clip);
  await media.canvas({ ...track, id: "video-two" }); assert.equal(calls, 3);
});
test("Drive refresh, multipart bytes, cloud download and disconnect use minimal app data", async () => {
  const { createDrive } = require("../src/main/driveSync");
  let saved = JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", refreshToken: "fixture-refresh" });
  let uploaded, refreshes = 0;
  const bytes = Buffer.from([0, 13, 10, 255]);
  const drive = createDrive({ vault: { get: async () => saved, set: async (_, value) => { saved = value; } }, openExternal: async () => {}, fetcher: async (url, options) => {
    if (url.includes("oauth2.googleapis.com")) { refreshes++; return json({ access_token: "fixture-access", expires_in: 3600 }); }
    assert.equal(options.headers.Authorization, "Bearer fixture-access");
    if (url.includes("upload/")) {
      uploaded = options.body;
      const boundary = options.headers["Content-Type"].split("boundary=")[1];
      const start = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`);
      assert.ok(uploaded.subarray(0, start.length).equals(start));
      assert.ok(uploaded.includes(Buffer.from('"parents":["appDataFolder"]')));
      assert.ok(uploaded.includes(bytes)); assert.ok(uploaded.toString("latin1").endsWith(`\r\n--${boundary}--\r\n`));
      return json({ id: "file-id" });
    }
    if (url.endsWith("alt=media")) return new Response(bytes);
    assert.equal(new URL(url).searchParams.get("spaces"), "appDataFolder");
    return json({ files: uploaded ? [{ id: "file-id", name: "auralane-device.albk" }] : [] });
  } });
  await drive.upload(bytes, "device"); assert.ok((await drive.download("file-id")).equals(bytes));
  assert.equal(refreshes, 1); await drive.disconnect(); assert.equal((await drive.status()).connected, false);
});
