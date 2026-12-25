"use strict";
const { assetUrl, textResponse, spotifyCanvas: legacyCanvas } = require("./mediaDiscovery");
const { fault } = require("./libraryData");
const KNOWN = {
  canvas: "575138ab27cd5c1b3e54da54d0a7cc8d85485402de26340c2145f0f6bb5e7a9f",
  searchTracks: "bc1ca2fcd0ba1013a0fc88e6cc4f190af501851e3dafd3e1ef85840297694428"
};
const norm = value => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function verifiedId(track, items) {
  const wanted = String(track.artist || "").split(/\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b)\s*/i).map(norm).filter(Boolean);
  const matches = items.filter(item => {
    const artists = item.artists?.items?.map(a => a.profile?.name) || item.artists?.map?.(a => a.name) || [];
    const duration = (item.trackDuration?.totalMilliseconds || item.duration_ms || 0) / 1000;
    const expected = Number(track.lengthSeconds || track.durationSeconds) || 0;
    return norm(item.name) === norm(track.title) && wanted.length && wanted.every(name => artists.some(artist => norm(artist) === name))
      && (!expected || !duration || Math.abs(duration - expected) <= 5);
  });
  const ids = [...new Set(matches.map(item => (item.uri || "").match(/^spotify:track:([A-Za-z0-9]{22})$/)?.[1] || item.id).filter(id => /^[A-Za-z0-9]{22}$/.test(id || "")))];
  return ids.length === 1 ? ids[0] : null;
}
function createSpotifyCanvas({ fetcher = fetch, credentials }) {
  let hashes = { ...KNOWN }, checkedAt = 0, refreshing = null;
  async function refreshHashes() {
    if (refreshing) return refreshing;
    if (Date.now() - checkedAt < 30 * 60000) return;
    checkedAt = Date.now();
    refreshing = (async () => {
      const get = url => fetcher(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
      const html = await textResponse(await get("https://open.spotify.com/"), 2 * 1024 ** 2);
      const scripts = [...new Set(html.match(/https:\/\/open\.spotifycdn\.com\/cdn\/build\/web-player\/[\w.~-]+\.js/g) || [])].slice(0, 4);
      for (const script of scripts) {
        const text = await textResponse(await get(script), 8 * 1024 ** 2);
        for (const match of text.matchAll(/["'](canvas|searchTracks)["']\s*,\s*["']query["']\s*,\s*["']([a-f0-9]{64})["']/g)) hashes[match[1]] = match[2];
      }
    })().catch(() => {}).finally(() => { refreshing = null; });
    return refreshing;
  }
  async function query(operation, variables, auth, retry = true) {
    const response = await fetcher("https://api-partner.spotify.com/pathfinder/v2/query", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { Authorization: auth.authorization, "Content-Type": "application/json", "app-platform": "WebPlayer",
        ...(auth.clientToken ? { "Client-Token": auth.clientToken } : {}) },
      body: JSON.stringify({ operationName: operation, variables, extensions: { persistedQuery: { version: 1, sha256Hash: hashes[operation] } } })
    });
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      await response.body?.cancel();
      throw fault(response.status === 429 ? "SPOTIFY_RATE_LIMITED" : "SPOTIFY_SIGN_IN_REQUIRED");
    }
    const result = JSON.parse(await textResponse(response, 512 * 1024));
    if (result.errors?.some(e => /PersistedQueryNotFound/i.test(e.message)) && retry) {
      await refreshHashes(); return query(operation, variables, auth, false);
    }
    if (result.errors?.length || !result.data) throw fault("SPOTIFY_CANVAS_UNAVAILABLE");
    return result.data;
  }
  return async function canvas(id, track = {}) {
    const auth = await credentials();
    if (!auth?.authorization || auth.expires <= Date.now()) throw fault("SPOTIFY_SIGN_IN_REQUIRED");
    if (!/^[A-Za-z0-9]{22}$/.test(id || "")) {
      if (!track.title || !track.artist) return null;
      const data = await query("searchTracks", { searchTerm: `${track.title} ${track.artist}`, offset: 0, limit: 10, numberOfTopResults: 5, includeAudiobooks: false, includePreReleases: false }, auth);
      id = verifiedId(track, (data.searchV2?.tracksV2?.items || []).map(row => row.item?.data).filter(Boolean));
      if (!id) return null;
    }
    let lookupError;
    try {
      const data = await query("canvas", { trackUri: `spotify:track:${id}` }, auth);
      const url = assetUrl(data.trackUnion?.canvas?.url);
      if (url && /\.mp4(?:[?#]|$)/i.test(url)) return url;
    } catch (error) {
      if (["SPOTIFY_SIGN_IN_REQUIRED", "SPOTIFY_RATE_LIMITED"].includes(error.code)) throw error;
      lookupError = error;
    }
    const result = await legacyCanvas(fetcher, auth, id);
    if (!result && lookupError) throw lookupError;
    return result;
  };
}
module.exports = { createSpotifyCanvas, verifiedId };
