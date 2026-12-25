"use strict";
const { parsePage, variables } = require("../main/spotifyLibrary");
const { matchTrack } = require("../main/musicIntegrations");
const hashes = {
  libraryV3: "973e511ca44261fda7eebac8b653155e7caee3675abb4fb110cc1b8c78b091c3",
  fetchPlaylist: "346811f856fb0b7e4f6c59f8ebea78dd081c6e2fb01b77c954b26259d5fc6763",
  fetchLibraryTracks: "087278b20b743578a6262c2b0b4bcd20d879c503cc359a2285baf083ef944240"
};
const fault = code => Object.assign(new Error(code), { code });

function createNativeSpotify({ youtube, emit = () => {}, fetcher = fetch }) {
  let credentials = null, displayName = "", revision = 0, cookieConnected = false;
  let profileStatus = null, queryStatus = null;
  let profileBlockedUntil = 0;
  let pageDiagnostics = {};
  const waiters = new Set(), libraries = new Set();
  function notify() { for (const library of libraries) library.notify(); }
  function session(value = {}) {
    cookieConnected = true;
    if (value.diagnostics && Object.keys(value.diagnostics).length) pageDiagnostics = value.diagnostics;
    if (typeof value.displayName === "string" && value.displayName.trim()) displayName = value.displayName.trim().slice(0, 200);
    for (const waiter of waiters) {
      if (!waiter.visible) continue;
      clearTimeout(waiter.timer); waiters.delete(waiter); waiter.resolve();
    }
    notify();
    return { connected: true, displayName };
  }
  async function capture(value) {
    if (!/^Bearer [^\s]{20,8192}$/.test(value?.authorization || "")) throw fault("SPOTIFY_INVALID_SESSION");
    if (credentials?.authorization === value.authorization && credentials.expires > Date.now()) {
      if (value.clientToken) credentials.clientToken = String(value.clientToken).slice(0, 8192);
      return { connected: true, displayName };
    }
    const stamp = revision;
    let profile = {};
    if (Date.now() >= profileBlockedUntil) {
      const response = await fetcher("https://api.spotify.com/v1/me", { headers: { Authorization: value.authorization }, signal: AbortSignal.timeout(10000) });
      profileStatus = response.status;
      if ((response.status === 429 || response.status === 403) && cookieConnected) {
        // Native cookie validation already established the session. Profile API
        // quotas must not prevent the independently authorized library request.
        const retry = Number(response.headers.get("retry-after"));
        profileBlockedUntil = Date.now() + Math.max(60, Math.min(3600, retry || 60)) * 1000;
        await response.body?.cancel();
      } else {
        if (!response.ok) throw fault(response.status === 429 ? "SPOTIFY_RATE_LIMITED" : "SPOTIFY_SIGN_IN_REQUIRED");
        const text = await response.text();
        if (text.length > 65536) throw fault("SPOTIFY_RESPONSE_TOO_LARGE");
        profile = JSON.parse(text);
      }
    }
    if (revision !== stamp) throw fault("SPOTIFY_CANCELLED");
    displayName = String(profile.display_name || profile.id || displayName || "").slice(0, 200);
    credentials = { authorization: value.authorization, clientToken: String(value.clientToken || "").slice(0, 8192), expires: Date.now() + 40 * 60000 };
    cookieConnected = true;
    for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.resolve(); }
    waiters.clear(); notify();
    return { connected: true, displayName };
  }
  function waitForLogin(visible) {
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null, visible };
      waiter.timer = setTimeout(() => { waiters.delete(waiter); notify(); reject(fault(visible ? "SPOTIFY_LOGIN_TIMEOUT" : "SPOTIFY_SIGN_IN_REQUIRED")); }, visible ? 120000 : 15000);
      waiters.add(waiter);
      emit("native:spotify-login", { visible }); notify();
    });
  }
  function factory(options = {}) {
    const cache = new Map(), resolved = new Map(), resolving = new Map(), ownWaiters = new Set();
    let disposed = false, canceled = 0, matching = false;
    const state = () => ({ connected: Boolean(credentials || cookieConnected), signingIn: [...waiters].some(waiter => waiter.visible), displayName });
    const library = { notify: () => options.emit?.("spotify.state", state()) };
    libraries.add(library);
    async function query(operation, vars) {
      if (disposed) throw fault("SPOTIFY_CLOSED");
      if (!credentials || credentials.expires < Date.now()) await login(false);
      if (disposed) throw fault("SPOTIFY_CLOSED");
      const stamp = revision;
      const response = await fetcher("https://api-partner.spotify.com/pathfinder/v2/query", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { "Content-Type": "application/json", Authorization: credentials.authorization,
          ...(credentials.clientToken ? { "Client-Token": credentials.clientToken } : {}), "app-platform": "WebPlayer", Origin: "https://open.spotify.com", Referer: "https://open.spotify.com/" },
        body: JSON.stringify({ operationName: operation, variables: vars, extensions: { persistedQuery: { version: 1, sha256Hash: hashes[operation] } } })
      });
      queryStatus = response.status;
      if (stamp !== revision || disposed) throw fault("SPOTIFY_CANCELLED");
      if (response.status === 401) { credentials = null; notify(); throw fault("SPOTIFY_SIGN_IN_REQUIRED"); }
      if (response.status === 429) throw fault("SPOTIFY_RATE_LIMITED");
      if (!response.ok) throw fault("SPOTIFY_NETWORK");
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 8 * 1024 * 1024) throw fault("SPOTIFY_RESPONSE_TOO_LARGE"); chunks.push(Buffer.from(chunk)); }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }
    async function page(id, offset) {
      if (id !== "library" && id !== "liked" && !/^[A-Za-z0-9]{22}$/.test(id)) throw fault("INVALID_REQUEST");
      if (!Number.isInteger(offset) || offset < 0 || offset > 1000000) throw fault("INVALID_REQUEST");
      const operation = id === "library" ? "libraryV3" : id === "liked" ? "fetchLibraryTracks" : "fetchPlaylist";
      const raw = await query(operation, variables(operation, id, offset)), result = parsePage(operation, raw);
      if (id !== "library") for (const source of result.items) { cache.set(source.id, source); if (cache.size > 10000) cache.delete(cache.keys().next().value); }
      const images = raw.data?.playlistV2?.images;
      const sources = images?.items?.[0]?.sources || images?.sources || [];
      const image = [...sources].sort((a, b) => (b.width || 0) - (a.width || 0)).find(source => /^https:\/\//.test(source.url || ""))?.url || "";
      return { ...result, image, next: result.rawCount && (result.total === null ? result.rawCount === (id === "library" ? 50 : 100) : offset + result.rawCount < result.total) ? offset + result.rawCount : null };
    }
    async function resolve(id, fallback) {
      if (disposed) throw fault("SPOTIFY_CLOSED");
      if (!/^[A-Za-z0-9]{22}$/.test(id || "")) throw fault("INVALID_REQUEST");
      if (resolved.has(id)) return resolved.get(id);
      if (resolving.has(id)) return resolving.get(id);
      const source = cache.get(id) || fallback;
      if (!source || source.id !== id || typeof source.name !== "string" || !source.name.trim() || source.name.length > 512
        || !Array.isArray(source.artists) || source.artists.length > 12 || source.artists.some(artist => !artist || typeof artist.name !== "string" || artist.name.length > 128)
        || !Number.isFinite(source.duration_ms) || source.duration_ms < 0 || source.duration_ms > 86400000) throw fault("INVALID_REQUEST");
      const stamp = canceled, generation = revision;
      const task = (async () => {
        let timer;
        try {
          const result = await Promise.race([
            Promise.resolve().then(() => youtube.search(`${source.name} ${source.artists.map(artist => artist.name).join(" ")}`, "songs")),
            new Promise((_, reject) => { timer = setTimeout(() => reject(fault("SPOTIFY_NETWORK")), 12000); })
          ]);
          if (disposed || stamp !== canceled || generation !== revision) throw fault("SPOTIFY_CANCELLED");
          const tracks = (Array.isArray(result) ? result : result.tracks || []).filter(track => matchTrack(source, [track]));
          const duration = track => Number(track.durationSeconds || track.lengthSeconds || (typeof track.duration === "number" ? track.duration : String(track.duration || "").split(":").reduce((total, part) => total * 60 + Number(part), 0)));
          tracks.sort((a, b) => Math.abs(duration(a) - source.duration_ms / 1000) - Math.abs(duration(b) - source.duration_ms / 1000));
          const track = tracks[0];
          if (!track) throw fault("SPOTIFY_NO_MATCH");
          const value = { ...track, id: track.videoId || track.id, videoId: track.videoId || track.id, title: source.name, artist: source.artists.map(artist => artist.name).join(", "), thumbnail: source.image || track.thumbnail, spotifyOrigin: id };
          resolved.set(id, value); if (resolved.size > 1000) resolved.delete(resolved.keys().next().value);
          return value;
        } finally { clearTimeout(timer); if (resolving.get(id) === task) resolving.delete(id); }
      })();
      resolving.set(id, task); return task;
    }
    async function login(visible) {
      if (disposed) throw fault("SPOTIFY_CLOSED");
      const pending = waitForLogin(visible);
      const waiter = [...waiters].at(-1);
      ownWaiters.add(waiter);
      try { await pending; } finally { ownWaiters.delete(waiter); }
    }
    function cancelLogin(code) {
      for (const waiter of ownWaiters) {
        clearTimeout(waiter.timer); waiters.delete(waiter); waiter.reject(fault(code));
      }
      ownWaiters.clear(); notify();
    }
    return {
      state, status: async () => state(), page, resolve,
      async signIn() { await login(true); return state(); },
      async disconnect() {
        revision++; canceled++; credentials = null; cookieConnected = false; displayName = ""; cache.clear(); resolved.clear();
        for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.reject(fault("SPOTIFY_LOGIN_CANCELLED")); }
        waiters.clear(); emit("native:spotify-disconnect", {}); notify(); return state();
      },
      async match(ids, onProgress = () => {}) {
        if (matching) throw fault("SPOTIFY_BUSY");
        if (!Array.isArray(ids) || ids.length > 10000 || ids.some(id => !cache.has(id))) throw fault("INVALID_REQUEST");
        matching = true; const stamp = canceled;
        const matched = [], unmatched = [];
        try {
        for (const [index, id] of ids.entries()) {
          if (disposed || stamp !== canceled) throw fault("SPOTIFY_CANCELLED");
          try { matched.push({ index, source: cache.get(id), track: await resolve(id) }); }
          catch (error) { if (error.code === "SPOTIFY_CANCELLED") throw error; unmatched.push({ index, source: cache.get(id) }); }
          onProgress({ completed: index + 1, total: ids.length, matched: matched.length });
        }
        return { matched, unmatched };
        } finally { matching = false; }
      },
      cancel() { canceled++; cancelLogin("SPOTIFY_LOGIN_CANCELLED"); },
      dispose() { disposed = true; canceled++; libraries.delete(library); cancelLogin("SPOTIFY_CLOSED"); }
    };
  }
  let canvasLogin = null;
  const canvas = require("../main/spotifyCanvas").createSpotifyCanvas({ fetcher, credentials: async () => {
    if (!credentials || credentials.expires <= Date.now()) {
      if (!canvasLogin) canvasLogin = waitForLogin(false).finally(() => { canvasLogin = null; });
      await canvasLogin;
    }
    return credentials;
  } });
  return { factory, capture, session,
    canvas,
    diagnostics: () => ({ cookieConnected, hasAccessToken: Boolean(credentials), hasClientToken: Boolean(credentials?.clientToken), profileStatus, queryStatus, page: pageDiagnostics }),
    cancelLogin() {
    for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.reject(fault("SPOTIFY_LOGIN_CANCELLED")); }
    waiters.clear(); notify();
  }, close() {
    for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.reject(fault("SPOTIFY_CLOSED")); }
    waiters.clear(); credentials = null; cookieConnected = false;
  } };
}
module.exports = { createNativeSpotify };
