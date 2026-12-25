"use strict";

const readline = require("node:readline");
const http = require("node:http");
const crypto = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { YouTube } = require("../main/innertube");
const lyrics = require("../main/lyrics");
const { fetchPlayerArtwork } = require("../main/playerArtwork");
const { transliterate } = require("transliteration");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createOfflineCache } = require("../main/offlineCache");
const { streamFile, scanLocalMusic } = require("../main/localMusic");
const { createFeatures } = require("./features");
const { createBackgroundCache } = require("../main/backgroundCache");
const { createNativeSpotify } = require("./spotify");
const workspacePreferences = require("../main/workspacePreferences");
const { createLyricsLookup } = require("./lyrics-lookup");
const { LocalTranslationService } = require("../main/localTranslation");
const musicVideo = require("../main/musicVideo");

function unsupported(channel) {
  throw new Error(`TAURI_NOT_MIGRATED: ${channel}. Use the Electron edition for this feature.`);
}

function isMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      (url.hostname === "googlevideo.com" || url.hostname.endsWith(".googlevideo.com"));
  } catch { return false; }
}

function createService({ youtube = new YouTube({}), lyricsApi = lyrics, fetchImpl = fetch, recognize, dataDirectory, key, emit = () => {} } = {}) {
  async function mediaRequest(url,options){
    for(let redirects=0;redirects<4;redirects++){
      if(!isMediaUrl(url))throw new Error("Rejected unexpected media redirect origin");
      const response=await fetchImpl(url,{...options,redirect:"manual"});
      if(![301,302,303,307,308].includes(response.status))return response;
      try{const location=response.headers.get("location");if(!location)throw new Error("Missing media redirect location");url=new URL(location,url).href;}finally{await response.body?.cancel().catch(()=>{});}
    }
    throw new Error("Media redirect limit reached");
  }
  const streams = new Map();
  let server;
  let lastPlayback = null;
  let origin;
  let starting;
  const root = dataDirectory && path.resolve(dataDirectory);
  const offline = root ? createOfflineCache({ getPath: () => root }) : null;
  const localTranslation = root ? new LocalTranslationService({ getPath: () => root, isPackaged: true }) : null;
  let features;
  const spotify = createNativeSpotify({ youtube, emit, fetcher: fetchImpl });
  const canonicalYoutube = youtube instanceof YouTube ? new YouTube({}) : youtube;
  if (canonicalYoutube !== youtube) canonicalYoutube.locale = { gl: youtube.locale?.gl || "US", hl: "en" };
  const lyricLookup = createLyricsLookup({ youtube, canonicalYoutube, lyrics: lyricsApi });
  let authenticated = false;
  let authMutation = Promise.resolve();
  let offlineMutation = Promise.resolve();
  let filesState;
  const fileStatePath = root && path.join(root, "selected-files.json");
  async function selectedFiles() {
    if (!root) throw new Error("Private data directory missing");
    if (!filesState) {
      try { filesState = JSON.parse(await fs.readFile(fileStatePath, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; filesState = { folders: [], tracks: [], artwork: null }; }
    }
    return filesState;
  }
  async function saveSelected() {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(fileStatePath + ".tmp", JSON.stringify(filesState));
    await fs.rename(fileStatePath + ".tmp", fileStatePath);
  }
  const backgroundCache = root && createBackgroundCache({ root: path.join(root, "background-videos"), resolveVideo: id => youtube.playback(id, null, "balanced", { videoOnly: true }) });
  function serialOffline(fn) {
    const result = offlineMutation.then(fn);
    offlineMutation = result.catch(() => {});
    return result;
  }

  async function streamProxy() {
    if (origin) return origin;
    if (starting) return starting;
    starting = new Promise((resolve, reject) => {
      server = http.createServer(async (request, response) => {
        const key = request.url?.split("?")[0];
        const entry = streams.get(key);
        const allowedOrigins = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"];
        const requestOrigin = request.headers.origin;
        if (requestOrigin && !allowedOrigins.includes(requestOrigin)) {
          response.writeHead(403).end(); return;
        }
        if (!entry || !entry.file && Date.now() - entry.created > 6 * 3600 * 1000) {
          response.writeHead(404).end(); return;
        }
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
          response.writeHead(405).end(); return;
        }
        if (requestOrigin) response.setHeader("Access-Control-Allow-Origin", requestOrigin);
        response.setHeader("Vary", "Origin");
        response.setHeader("Access-Control-Allow-Headers", "Range");
        response.setHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length");
        if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
        if (entry.file) {
          try { streamFile(entry.file, request, response, entry.mime || ""); }
          catch { if (!response.headersSent) response.writeHead(404); response.end(); }
          return;
        }
        const abort = new AbortController();
        let deadline = setTimeout(() => abort.abort(), 15000);
        response.once("close", () => abort.abort());
        try {
          const headers = { "User-Agent": "Mozilla/5.0", Referer: "https://music.youtube.com/", ...entry.headers };
          if (request.headers.range) headers.Range = request.headers.range;
          const upstream = await mediaRequest(entry.url, {
            method: request.method, headers, signal: abort.signal
          });
          clearTimeout(deadline);
          for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
            if (upstream.headers.has(name)) response.setHeader(name, upstream.headers.get(name));
          }
          response.writeHead(upstream.status);
          if (request.method === "HEAD" || !upstream.body) response.end();
          else {
            // Limit inactivity, not total MV duration; backpressure must not time out a paused reader.
            const activity = new Transform({ transform(chunk, _encoding, done) {
              clearTimeout(deadline);
              deadline = setTimeout(() => { if (response.writableNeedDrain) return; abort.abort(); }, 60000);
              done(null, chunk);
            } });
            await pipeline(Readable.fromWeb(upstream.body), activity, response);
          }
        } catch {
          if (!response.headersSent) response.writeHead(502);
          response.end();
        } finally { clearTimeout(deadline); }
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        origin = `http://127.0.0.1:${server.address().port}`;
        resolve(origin);
      });
    });
    return starting;
  }

  async function fileUrl(file, mime = "") {
    const base = await streamProxy();
    const found = [...streams].find(([, entry]) => entry.file === file);
    if (found) { found[1].created = Date.now(); return base + found[0]; }
    const key = `/audio/${crypto.randomBytes(32).toString("hex")}`;
    streams.set(key, { file, mime, created: Date.now() });
    return base + key;
  }
  async function cachedTrack(track) {
    if (!track || !offline) return null;
    const file = await offline.filePath(track.id);
    if (!file) return null;
    const { fileUrl: ignored, ...safe } = track;
    return { ...safe, streamUrl: await fileUrl(file, track.mimeType || "") };
  }
  function requireOffline() { if (!offline) throw new Error("Private data directory missing"); return offline; }
  async function localLibrary() {
    const state = await selectedFiles();
    const tracks = await Promise.all(state.tracks.map(async track => ({ ...track,
      streamUrl: await fileUrl(track.localPath),
      thumbnail: track.coverPath ? await fileUrl(track.coverPath, track.coverMime) : ""
    })));
    return { folders: state.folders.map(folder => ({ path: folder, name: path.basename(folder), count: state.tracks.filter(track => track.folder === folder).length })), tracks };
  }
  async function scanFolder(folder) {
    const state = await selectedFiles();
    const coverRoot = path.join(root, "local-music-covers");
    const tracks = await scanLocalMusic(folder, coverRoot, progress => emit("local-music:progress", progress));
    state.tracks = state.tracks.filter(track => track.folder !== folder);
    for (const track of tracks) {
      const cover = track.thumbnail?.startsWith("/local-music-cover/") ? decodeURIComponent(track.thumbnail.split("/").pop()) : "";
      state.tracks.push({ ...track, folder, coverPath: cover ? path.join(coverRoot, path.basename(cover)) : "", coverMime: cover.endsWith(".png") ? "image/png" : cover.endsWith(".webp") ? "image/webp" : "image/jpeg" });
    }
    if (!state.folders.includes(folder)) state.folders.push(folder);
    await saveSelected();
    return { ...await localLibrary(), canceled: false, activeFolder: folder };
  }
  async function artworkResult() {
    const artwork = (await selectedFiles()).artwork;
    return artwork ? { url: await fileUrl(artwork.file, artwork.mime), name: artwork.name } : { canceled: true };
  }

  const routes = {
    "native:playback-diagnostics": () => ({ authenticated,
      hasVisitorData: Boolean(youtube._client?.visitorData), hasDataSyncId: Boolean(youtube._client?.dataSyncId),
      hasBrowserClientVersion: Boolean(youtube._client?.webClientVersion), lastPlayback, spotify: spotify.diagnostics() }),
    "native:locale": () => {
      const language = Intl.DateTimeFormat().resolvedOptions().locale || "en-US";
      return { systemLanguages: [language], country: new Intl.Locale(language).maximize().region || "US" };
    },
    "native:clear-data": async () => {
      spotify.close();
      if (features) { await (await features).dispose(); features = null; }
      await serialOffline(() => requireOffline().clear());
      filesState = { folders: [], tracks: [], artwork: null };
      await saveSelected();
      streams.clear();
      youtube.setAuth({}); musicVideo.invalidate(youtube); authenticated = false;
      return { cleared: true };
    },
    "music:recognize": async payload => {
      if (typeof payload?.samplesBase64 !== "string" || payload.samplesBase64.length > 16 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload.samplesBase64)) throw new Error("Invalid recorded audio");
      const bytes = Buffer.from(payload.samplesBase64, "base64");
      if (!bytes.length || bytes.length % 4 || bytes.length > 192000 * 15 * 4) throw new Error("Invalid recorded audio size");
      const samples = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return (recognize || require("../main/musicRecognition").recognizeMusic)({ ...payload, samples });
    },
    "artwork:fetch-image": value => fetchPlayerArtwork(value, fetchImpl),
    "native:workspace-key": value => workspacePreferences.accountId(value?.account, value?.signedIn),
    "native:workspace-normalize": async value => {
      const normalized = workspacePreferences.normalize(value);
      if (value?.performance?.artworkUrl && value.performance.artworkUrl === (await artworkResult()).url) normalized.performance.artworkUrl = value.performance.artworkUrl;
      return normalized;
    },
    "native:spotify-auth": value => spotify.capture(value),
    "native:spotify-session": value => spotify.session(value),
    "native:spotify-cancel": () => { spotify.cancelLogin(); return { canceled: true }; },
    "native:import-folder": async folder => scanFolder(await fs.realpath(folder)),
    "local-music:list": localLibrary,
    "local-music:clear": async () => {
      const state = await selectedFiles(); state.folders = []; state.tracks = []; await saveSelected(); return localLibrary();
    },
    "local-music:rescan": async folder => {
      const state = await selectedFiles();
      if (!state.folders.includes(folder)) throw new Error("Folder must be selected using the native picker first");
      return scanFolder(folder);
    },
    "native:import-artwork": async file => {
      const selected = await fs.realpath(file), stat = await fs.stat(selected);
      const mime = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif" }[path.extname(selected).toLowerCase()];
      if (!mime || !stat.isFile() || stat.size === 0 || stat.size > 1024 * 1024 * 1024) throw new Error("Unsupported or oversized background file");
      (await selectedFiles()).artwork = { file: selected, mime, name: path.basename(selected) };
      await saveSelected(); return artworkResult();
    },
    "native:current-artwork": artworkResult,
    "artwork:clear-local": async () => { (await selectedFiles()).artwork = null; await saveSelected(); return { cleared: true }; },
    "artwork:download-youtube": async payload => {
      if (!backgroundCache) throw new Error("Private data directory missing");
      const result = await backgroundCache.download(payload.url, { onProgress: value => emit("artwork:download-progress", { ...value, requestId: payload.requestId }) });
      return routes["native:import-artwork"](result.path);
    },
    "native:auth": auth => {
      const next = authMutation.then(async () => {
        youtube.setAuth(auth || {}); musicVideo.invalidate(youtube); authenticated = false;
        if (!auth?.cookie) return { signedIn: false, account: null, profiles: [] };
        const result = await youtube.accountInfo();
        if (!result?.name && !result?.email && !result?.account?.name) throw new Error("Account has not completed sign in");
        authenticated = true;
        return { signedIn: true, account: result?.account || result, profiles: [] };
      });
      authMutation = next.catch(() => {});
      return next;
    },
    "features:request": async request => {
      if (!root) throw new Error("Private data directory missing");
      if (!features) features = createFeatures({ root, youtube, key, emit, spotifyFactory: spotify.factory, spotifyCanvas: spotify.canvas, localTranslation,
        openExternal: async url => emit("native:drive-auth", { url }) });
      return (await features).request(request);
    },
    "cache:list": async () => {
      const result = await requireOffline().list();
      const tracks = (await Promise.all(result.tracks.map(cachedTrack))).filter(Boolean);
      return { ...result, tracks, items: tracks };
    },
    "cache:get": async id => cachedTrack(await requireOffline().get(id)),
    "cache:remove": id => serialOffline(() => requireOffline().remove(id)),
    "cache:clear": () => serialOffline(() => requireOffline().clear()),
    "cache:save-track": payload => serialOffline(async () => {
      // Never allow the renderer to turn the download manager into an arbitrary URL fetcher.
      const id = payload?.track?.videoId || payload?.track?.id;
      if (!/^[\w-]{11}$/.test(id || "")) throw new Error("Invalid video ID");
      const playback = await youtube.playback(id, payload.track.playlistId || null, payload.quality || "auto");
      if (!isMediaUrl(playback?.streamUrl)) throw new Error("No approved downloadable audio stream");
      const result = await requireOffline().saveTrack({ ...payload, playback, maxBytes: Math.max(128, Math.min(4096, Number(payload.cacheSizeMb) || 512)) * 1024 * 1024 });
      return { ...result, track: await cachedTrack(result.track) };
    }),
    "ytm:search": payload => youtube.search(typeof payload === "string" ? payload : payload?.query || "", payload?.filter || "top"),
    "ytm:search-artists": query => youtube.searchArtists(query),
    "ytm:search-suggestions": query => youtube.searchSuggestions(query),
    "ytm:home": (payload = {}) => youtube.home(payload.params || null, payload.browseId || "FEmusic_home", payload.continuation, payload.language),
    "ytm:explore": () => youtube.explore(),
    "ytm:charts": () => youtube.charts(),
    "ytm:new-releases": () => youtube.newReleases(),
    "ytm:moods": () => youtube.moods(),
    "ytm:browse": payload => youtube.browse(payload.browseId, payload.params || null, Boolean(payload.login)),
    "ytm:artist": payload => youtube.artist(payload.browseId, payload.params || null),
    "ytm:collection": payload => payload.artistItems ? youtube.artistItems(payload.browseId, payload.params || null, payload.title || "") : youtube.collection(payload.browseId, payload.params || null),
    "ytm:playlist": id => youtube.playlist(id),
    "ytm:queue": payload => youtube.queue(payload || {}),
    "ytm:continue": payload => youtube.continuation(payload.token, payload.endpoint || "browse"),
    "ytm:podcast": id => youtube.podcast(id),
    "ytm:podcast-continue": token => youtube.podcastContinuation(token),
    "ytm:get-transcript": id => youtube.getTranscript(id),
    "ytm:liked-songs": () => youtube.collectLibrary("FEmusic_liked_videos"),
    "ytm:library-songs": () => youtube.library("FEmusic_liked_videos"),
    "ytm:library-overview": () => youtube.libraryOverview(),
    "ytm:saved-playlists": () => youtube.library("FEmusic_liked_playlists"),
    "ytm:history": () => youtube.history(),
    "ytm:history-remove": token => youtube.removeFromHistory(token),
    "ytm:feedback": payload => youtube.feedback(payload.tokens || payload),
    "ytm:like-video": id => youtube.likeVideo(id),
    "ytm:unlike-video": id => youtube.unlikeVideo(id),
    "ytm:subscribe-channel": async payload => {
      let channelId = String(payload.channelId || "").trim();
      const browseId = String(payload.browseId || "").trim();
      if (browseId) { try { channelId = (await youtube.artist(browseId))?.header?.channelId || channelId; } catch {} }
      if (!channelId.startsWith("UC") && browseId.startsWith("UC")) channelId = browseId;
      return youtube.subscribeChannel(channelId, payload.subscribe !== false, payload.params || null);
    },
    "ytm:add-to-playlist": payload => youtube.addToPlaylist(payload.playlistId, payload.videoId),
    "ytm:create-playlist": payload => youtube.createPlaylist(payload.title, payload.videoIds || []),
    "ytm:remove-from-playlist": payload => youtube.removeFromPlaylist(payload.playlistId, payload.videoId, payload.setVideoId),
    "ytm:rename-playlist": payload => youtube.renamePlaylist(payload.playlistId, payload.name),
    "ytm:delete-playlist": id => youtube.deletePlaylist(id),
    "ytm:move-song-in-playlist": payload => youtube.moveSongInPlaylist(payload.playlistId, payload.setVideoId, payload.successorSetVideoId),
    "ytm:playback": async payload => {
      if (!/^[\w-]{11}$/.test(payload?.videoId || "")) throw new Error("Invalid video ID.");
      await authMutation;
      const result = payload.mediaType === "video" ? await musicVideo.resolve(youtube, payload, { searcher: canonicalYoutube }) :
        payload.mediaType === "song" && payload.fromVideo ? await musicVideo.resolveSong(youtube,payload,{searcher:canonicalYoutube}) :
        await youtube.playback(payload.videoId, payload.playlistId || null, payload.quality || "auto", {
        excludeItags: payload.excludeItags || [], excludeClients: payload.excludeClients || []
      });
      if (payload.mediaType === "video" && payload.probe === true) {
        // The picture uses the already-playing MV audio, not this resolve's new audio URL.
        for (const [stage, url] of payload.includeVideo === false ? [["audio", result.streamUrl]] : [["video", result.videoStreamUrl]]) {
          if (!isMediaUrl(url)) throw new Error("Rejected unexpected media origin");
          let response;
          try {
            for(let retry=0;retry<2;retry++){
              try{response=await mediaRequest(url,{headers:{...result.requestHeaders,Range:"bytes=0-0"},signal:AbortSignal.timeout(8000)});break;}
              catch(error){if(retry||/redirect origin|redirect limit|Missing media/.test(error.message))throw error;await new Promise(resolve=>setTimeout(resolve,200));}
            }
            let ok = [200, 206].includes(response.status) && !/text\/|application\/json/i.test(response.headers.get("content-type") || "");
            if(ok){const reader=response.body?.getReader();try{const first=await reader?.read();ok=Boolean(first?.value?.byteLength);}finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}}
            else await response.body?.cancel();
            if (!ok) {
              const expired = Number(new URL(url).searchParams.get("expire")) * 1000;
              throw new Error(JSON.stringify({ code: response.status === 403 && expired > 0 && expired <= Date.now() ? "MV_URL_EXPIRED" : [200,206].includes(response.status)?"MV_EMPTY_STREAM":`MV_HTTP_${response.status}`, stage, client: result.client || "", itag: (stage === "video" ? result.videoItag : result.itag) || 0 }));
            }
          } catch (error) {
            if (error.message?.startsWith('{"code":')) throw error;
            const reason=String(error.cause?.code||error.code||(/redirect/i.test(error.cause?.message||error.message)?"REDIRECT":error.name)||"UNKNOWN");
            throw new Error(JSON.stringify({ code: "MV_NETWORK", stage, client: result.client || "",networkReason:/^[A-Za-z0-9_:-]{1,60}$/.test(reason)?reason:"NETWORK" }));
          }
        }
      }
      lastPlayback = { mode: result?.mode, client: result?.client || "", itag: result?.itag || null,
        attempts: (result?.attempts || []).map(attempt => ({ client: attempt.client, status: attempt.status, reason: String(attempt.reason || "").slice(0, 200) })) };
      if (!result?.streamUrl || result.mode === "webview") {
        return { ...result, mode: "webview", reason: result?.reason || "Direct audio is unavailable; use signed-in YouTube Music web playback." };
      }
      if (!isMediaUrl(result.streamUrl)) throw new Error("Rejected unexpected media origin.");
      const base = await streamProxy();
      const key = `/audio/${crypto.randomBytes(32).toString("hex")}`;
      const headers = Object.fromEntries(Object.entries(result.requestHeaders || {}).filter(([name, value]) => ["user-agent", "origin", "referer"].includes(name.toLowerCase()) && typeof value === "string"));
      streams.set(key, { url: result.streamUrl, headers, created: Date.now() });
      let videoStreamUrl;
      if (result.videoStreamUrl) {
        if (!isMediaUrl(result.videoStreamUrl)) throw new Error("Rejected unexpected video origin");
        const videoKey = `/audio/${crypto.randomBytes(32).toString("hex")}`;
        streams.set(videoKey, { url: result.videoStreamUrl, headers, created: Date.now() });
        videoStreamUrl = base + videoKey;
      }
      const remote = [...streams].filter(([, entry]) => !entry.file);
      for (const [expired] of remote.slice(0, Math.max(0, remote.length - 100))) streams.delete(expired);
      const expiry = [result.streamUrl, result.videoStreamUrl].filter(Boolean).map(url => Number(new URL(url).searchParams.get("expire")) * 1000).filter(value => value > Date.now());
      const expiresAt = expiry.length ? Math.min(...expiry) : result.expiresInSeconds > 0 ? Date.now() + Number(result.expiresInSeconds) * 1000 : null;
      return { ...result, streamUrl: base + key, expiresAt, ...(videoStreamUrl ? { videoStreamUrl } : {}) };
    },
    "lyrics:find": payload => lyricLookup.find(payload),
    "lyrics:search": payload => lyricLookup.search(payload),
    "lyrics:translate": async payload => {
      const lines = payload.lines || [], options = payload.options || {};
      const bounded = operation => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Translation timed out")), 6000);
        Promise.resolve().then(operation).then(result => {
          const clean = lyricsApi.sanitizeTranslationResult ? lyricsApi.sanitizeTranslationResult(lines, result) : result;
          if (!clean?.lines?.some(line => line.text)) throw new Error("Translation returned no usable lines");
          return clean;
        }).then(resolve, reject).finally(() => clearTimeout(timer));
      });
      const requests = [];
      if (process.env.AURALANE_FORCE_OFFLINE_TRANSLATION !== "1") requests.push(bounded(() => lyricsApi.translateLyrics(lines, options)));
      if (localTranslation) requests.push(bounded(() => localTranslation.translateLyrics(lines, options)));
      try { return await Promise.any(requests); }
      catch (error) { throw new Error(`Translation unavailable: ${error.errors?.[0]?.message || error.message}`); }
    },
    "lyrics:romanize": payload => ({
      provider: "Auralane transliteration",
      lines: (Array.isArray(payload) ? payload : payload?.lines || []).map(line => ({
        text: transliterate(String(line?.text || ""), { unknown: "?", replace: [["&", " and "]] }).replace(/\s+/g, " ").trim()
      }))
    })
  };

  return {
    async dispatch(channel, args = []) {
      if (!Object.hasOwn(routes, channel)) return unsupported(channel);
      const privateChannels = ["ytm:liked-songs", "ytm:library-songs", "ytm:library-overview", "ytm:saved-playlists", "ytm:history", "ytm:history-remove", "ytm:feedback", "ytm:like-video", "ytm:unlike-video", "ytm:subscribe-channel", "ytm:add-to-playlist", "ytm:create-playlist", "ytm:remove-from-playlist", "ytm:rename-playlist", "ytm:delete-playlist", "ytm:move-song-in-playlist"];
      if (privateChannels.includes(channel)) await authMutation;
      if (privateChannels.includes(channel) && !authenticated) throw new Error("Sign in to YouTube Music first");
      return routes[channel](...args);
    },
    async close() {
      spotify.close();
      localTranslation?.close();
      if (features) await (await features).dispose();
      await offlineMutation;
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    },
    channels: Object.keys(routes)
  };
}

async function runStdio() {
  // stdout is a private JSON-lines protocol; library diagnostics belong on stderr.
  console.log = (...args) => console.error(...args);
  const key = process.env.AURALANE_TAURI_SECRET_KEY ? Buffer.from(process.env.AURALANE_TAURI_SECRET_KEY, "hex") : undefined;
  delete process.env.AURALANE_TAURI_SECRET_KEY;
  const service = createService({ dataDirectory: process.env.AURALANE_TAURI_DATA_DIRECTORY, key,
    emit: (event, payload) => process.stdout.write(JSON.stringify({ event, payload }) + "\n") });
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", line => {
    void (async () => {
      let message;
      try {
        if (line.length > 16 * 1024 * 1024) throw new Error("Request too large.");
        message = JSON.parse(line);
        if (!Number.isSafeInteger(message.id) || !Array.isArray(message.args)) throw new Error("Invalid request.");
        const value = await service.dispatch(message.channel, message.args);
        process.stdout.write(JSON.stringify({ id: message.id, value: value ?? null }) + "\n");
      } catch (error) {
        process.stdout.write(JSON.stringify({ id: message?.id, error: error.message }) + "\n");
      }
    })();
  });
  input.once("close", () => { void service.close().finally(() => process.exit(0)); });
}

if (require.main === module) void runStdio();
module.exports = { createService, isMediaUrl };
