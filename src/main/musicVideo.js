"use strict";
const { YouTube } = require("./innertube");
const { matchTrack } = require("./sourceManager");
const publicClients = /* @__PURE__ */ new WeakMap();
const states = /* @__PURE__ */ new WeakMap();
const Timeline = require("../renderer/mvTimeline");
function stateFor(youtube) {
  if (!states.has(youtube)) states.set(youtube, { cache: /* @__PURE__ */ new Map(), pending: /* @__PURE__ */ new Map(), generation: 0 });
  return states.get(youtube);
}
function invalidate(youtube) {
  const state = stateFor(youtube);
  state.generation++;
  state.cache.clear();
  state.pending.clear();
  publicClients.delete(youtube);
}
function fault(code, message, stage = "lookup") {
  return Object.assign(new Error(JSON.stringify({ code, stage, message })), { code });
}
function timeout(promise, milliseconds) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(fault("MV_LOOKUP_TIMEOUT", "MV lookup timed out. Song playback is unchanged.")), milliseconds);
  })]).finally(() => clearTimeout(timer));
}
function artistIds(track) {
  return new Set((track.artists || []).map((item) => item.id || item.browseId).concat(track.artistBrowseId).filter((id) => /^UC[\w-]+$/.test(id || "")));
}
function sameArtistId(a, b) {
  const ids = artistIds(a);
  return [...artistIds(b)].some((id) => ids.has(id));
}
function normalize(value) {
  return String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
function cleanTitle(value) {
  return String(value || "").replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）/g, (part) => {
    const label = part.slice(1, -1).trim();
    return /^(?:(?:feat\.?|ft\.?|featuring|with)\s|合作演出\s*[:：]|共同演出\s*[:：])/i.test(label) || /^(?:(?:official\s+)?(?:music\s+video|video|audio|lyrics?(?:\s+video)?|visualizer)|hd|4k)$/i.test(label) ? " " : part;
  }).replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, "").trim();
}
function artistName(value) {
  return normalize(String(value || "").replace(/(?:VEVO|\s+-\s+Topic)$/i, ""));
}
function artistNames(track) {
  const values = [track.artist, track.uploader, track.author, ...(track.artists || []).map((item) => typeof item === "string" ? item : item.name || item.title)];
  return [...new Set(values.filter((value) => typeof value === "string").flatMap((value) => [value, ...value.split(/,|\s+(?:&|and|with|x|和)\s+/i)]).map(artistName).filter((value) => value.length >= 2))];
}
function recordingTitle(value, artists, bridgeRadioEdit = false) {
  let title = String(value || "");
  const prefix = title.match(/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/);
  if (prefix && artists.includes(artistName(prefix[1].replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, "")))) title = prefix[2];
  title = cleanTitle(title);
  if (bridgeRadioEdit) title = title.replace(/\(\s*radio\s+edit\s*\)|\[\s*radio\s+edit\s*\]|（\s*radio\s+edit\s*）|\s+[-\u2013\u2014]\s*radio\s+edit\s*$/gi, " ").trim();
  return title;
}
function duration(track) {
  const value = track.lengthSeconds || track.durationSeconds || track.duration;
  if (typeof value === "string" && /^\d+(?::[0-5]\d){1,2}$/.test(value)) return value.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return Number(value) || 0;
}
function matches(track, candidate, { bridgeRadioEdit = false } = {}) {
  const artists = artistNames(track), others = artistNames(candidate);
  const names = [...artists, ...others];
  const expectedTitle = recordingTitle(track.title, names, bridgeRadioEdit), candidateTitle = recordingTitle(candidate.title, names, bridgeRadioEdit);
  const title = normalize(expectedTitle), name = normalize(candidateTitle);
  if (!title || title !== name || !sameArtistId(track, candidate) && !artists.some((artist) => others.includes(artist))) return false;
  if (title.length < 2 && !sameArtistId(track, candidate) && candidate.musicVideoType !== "MUSIC_VIDEO_TYPE_OMV") return false;
  const version = (value) => bridgeRadioEdit && /^radio\s*edit$/i.test(String(value || "")) ? void 0 : value;
  if (matchTrack({ ...track, title: expectedTitle, version: version(track.version), explicit: void 0 }, { ...candidate, title: candidateTitle, version: version(candidate.version), explicit: void 0 }).reasons.includes("version")) return false;
  const a = duration(track), b = duration(candidate);
  if (bridgeRadioEdit && (!a || !b || Math.abs(a - b) > Math.max(30, Math.min(45, a * 0.25)))) return false;
  return !a || !b || b - a >= -Math.max(30, a * 0.15) && b - a <= 180;
}
function eligibleVideo(candidate) {
  return candidate.musicVideoType !== "MUSIC_VIDEO_TYPE_ATV" && candidate.isVideo !== false && /^[\w-]{11}$/.test(candidate.id || "") && Boolean(duration(candidate) || candidate.isVideo) && !/\b(official\s+audio|lyric(?:s|\s+video)|visualizer|audio\s+only)\b/i.test(candidate.title || "");
}
function selectCandidate(reference, candidates) {
  const eligible = candidates.filter(eligibleVideo);
  const strict = eligible.filter((candidate) => matches(reference, candidate));
  const bridged = strict.length ? [] : eligible.filter((candidate) => /\bradio\s+edit\b/i.test(`${reference.title || ""} ${reference.version || ""}`) && (candidate.musicVideoType === "MUSIC_VIDEO_TYPE_OMV" || /\bofficial\s+(?:(?:music\s+)?video|mv)\b/i.test(candidate.title || "")) && matches(reference, candidate, { bridgeRadioEdit: true }));
  const officialScore = (candidate) => (candidate.musicVideoType === "MUSIC_VIDEO_TYPE_OMV" ? 2 : Number(/official.*(?:video|mv)/i.test(candidate.title))) + Number(sameArtistId(reference, candidate)) * 3;
  return [...strict, ...bridged].sort((a, b) => officialScore(b) - officialScore(a) || (duration(reference) ? Math.abs(duration(a) - duration(reference)) - Math.abs(duration(b) - duration(reference)) : 0))[0];
}
function recordingFromVideo(track) {
  // A performance can be posted by a sponsor rather than by the artist.
  const title = String(track.title || "").replace(/\s+(?:(?:official|live)\s+)?(?:music |performance )?video(?:\s*\|\s*[^|]+)?\s*$/i,"").trim();
  const credit = title.match(/^(.+?)\s+[-\u2013\u2014|]\s+(.+)$/);
  const names = credit ? credit[1].split(/\s+(?:x|&|and)\s+|,\s*/i) : [];
  const artists = [...(track.artists || []),...names];
  const clean = cleanTitle(credit?.[2] || title).replace(/^["“「](.*)["”」]$/,"$1").trim();
  return {...track,title:clean,artists,artist:names.at(-1) || track.artist};
}

async function findSong(track, originalId, searcher, attempt, failures) {
  const recording = recordingFromVideo(track);
  const queries = new Set([[recording.title,recording.artist].filter(Boolean).join(" "),track.title]);
  for (const query of queries) {
    if (!query?.trim()) continue;
    const page = await attempt(() => searcher.search(query.trim(),"songs"));
    if (!page || page.onlineSearchFailed || page.error) { failures.push(new Error("Song search unavailable")); continue; }
    const candidates = [...page.tracks || [], ...(page.sections || []).flatMap(s => s.tracks || [])];
    const selected = candidates.filter(item => item && /^[\w-]{11}$/.test(item.id) && item.id !== originalId &&
      !item.isVideo && item.type !== "video" && (!item.musicVideoType || item.musicVideoType === "MUSIC_VIDEO_TYPE_ATV") &&
      (matches(item,recording) || matches(item,track)))
      .sort((a,b) => Number(sameArtistId(b,track))-Number(sameArtistId(a,track)) ||
        Math.abs(duration(a)-duration(track))-Math.abs(duration(b)-duration(track)))[0];
    if (selected) return {videoId:selected.id,songTrack:selected,positionMap:null,source:"search"};
  }
  if (failures.length) throw fault("MV_LOOKUP_FAILED","Song lookup is temporarily unavailable.");
  throw fault("MV_SONG_NOT_FOUND","No matching song was found. Video playback is unchanged.");
}

async function lookup(youtube, track, originalId, searcher, timeoutMs = 25e3, target = "video") {
  const state = stateFor(youtube), generation = state.generation;
  const key = JSON.stringify([target,originalId, track.title, track.artist, track.artists, track.version, track.duration || track.durationSeconds || track.lengthSeconds, track.album?.id || track.album?.browseId, youtube.locale]);
  const existing = state.cache.get(key);
  if (existing?.until > Date.now()) {
    if (existing.error) throw fault("MV_NOT_FOUND", "No matching official MV was found. Song playback is unchanged.");
    return existing.link;
  }
  if (state.pending.has(key)) return state.pending.get(key);
  const deadline = Date.now() + timeoutMs;
  const check = () => {
    if (generation !== state.generation) throw fault("MV_LOOKUP_CANCELLED", "MV lookup canceled after account change.");
    if (Date.now() >= deadline) throw fault("MV_LOOKUP_TIMEOUT", "MV lookup timed out.");
  };
  const task = timeout((async () => {
    const failures = [];
    const attempt = async (run) => {
      check();
      try {
        const value = await run();
        check();
        return value;
      } catch (error) {
        if (error.code === "MV_LOOKUP_CANCELLED" || error.code === "MV_LOOKUP_TIMEOUT") throw error;
        failures.push(error);
        return null;
      }
    };
    const official = youtube.musicVideoLink ? await attempt(() => youtube.musicVideoLink(originalId,target)) : target === "video" && youtube.musicVideoCounterpart ? await attempt(() => youtube.musicVideoCounterpart(originalId)) : null;
    const paired = typeof official === "string" ? { videoId: official } : official;
    if (/^[\w-]{11}$/.test(paired?.videoId || "") && paired.videoId !== originalId) return { videoId: paired.videoId, positionMap: Timeline.normalize(paired.positionMap), source: "counterpart", songTrack:paired.songTrack };
    if (target === "song") return findSong(track,originalId,searcher || youtube,attempt,failures);
    let reference = track;
    if (!reference.album && youtube.musicVideoMetadata) {
      const metadata = await attempt(() => youtube.musicVideoMetadata(originalId));
      if (metadata?.id === originalId && metadata.isVideo === true) return { videoId: originalId, positionMap: null, source: "metadata" };
      if (metadata) reference = { ...metadata, ...track, album: track.album || metadata.album, artists: track.artists?.length ? track.artists : metadata.artists, artist: track.artist || metadata.artist };
    }
    const albumId = reference.album?.browseId || reference.album?.id;
    if (/^MPRE[\w-]{1,160}$/.test(albumId || "") && youtube.musicVideoAlbum) {
      const albums = [albumId], seen = /* @__PURE__ */ new Set();
      for (let i = 0; i < albums.length && i < 3; i++) {
        if (seen.has(albums[i])) continue;
        seen.add(albums[i]);
        const page = await attempt(() => youtube.musicVideoAlbum(albums[i]));
        if (!page) continue;
        const candidate = selectCandidate(reference, (page.tracks || []).filter((item) => item.id !== originalId && item.musicVideoType === "MUSIC_VIDEO_TYPE_OMV"));
        if (candidate) return { videoId: candidate.id, positionMap: null, source: "album" };
        albums.push(...(page.alternateAlbums || []).filter((id) => /^MPRE[\w-]{1,160}$/.test(id)).slice(0, 2));
      }
    }
    if (!searcher && youtube instanceof YouTube) {
      if (!publicClients.has(youtube)) {
        const client = new YouTube({});
        client.locale = { gl: youtube.locale?.gl || "US", hl: "en" };
        publicClients.set(youtube, client);
      }
      searcher = publicClients.get(youtube);
    }
    searcher ||= youtube;
    const artistId = reference.artistBrowseId || reference.artists?.[0]?.browseId || reference.artists?.[0]?.id;
    if (searcher !== youtube && artistId && searcher.artist) {
      const artist2 = await attempt(() => searcher.artist(artistId));
      if (artist2?.header?.title) reference = { ...reference, artist: artist2.header.title };
    }
    const artist = reference.artist || reference.artists?.[0]?.name || reference.artists?.[0]?.title || reference.uploader || "";
    const title = cleanTitle(reference.title), core = recordingTitle(reference.title, [artistName(artist)], true);
    const queries = [...new Set([`${title} ${artist} official music video`, `${core} ${artist} official music video`, `${core} ${artist}`, core])].filter((value) => value.trim()).slice(0, 4);
    const candidates = /* @__PURE__ */ new Map();
    let best;
    for (const query of queries) {
      const result = await attempt(() => searcher.search(query.trim(), "videos"));
      if (!result) continue;
      if (result.onlineSearchFailed || result.error) {
        failures.push(new Error("Search unavailable"));
        continue;
      }
      for (const candidate of [...result.tracks || [], ...(result.sections || []).flatMap((section) => section.tracks || [])].slice(0, 80)) if (candidate?.id) candidates.set(candidate.id, candidate);
      best = selectCandidate(reference, [...candidates.values()]);
      if (best?.musicVideoType === "MUSIC_VIDEO_TYPE_OMV") return { videoId: best.id, positionMap: null, source: "search" };
    }
    if (best) return { videoId: best.id, positionMap: null, source: "search" };
    if (failures.length) throw fault("MV_LOOKUP_FAILED", "MV lookup is temporarily unavailable. Song playback is unchanged.");
    throw fault("MV_NOT_FOUND", "No matching official MV was found. Song playback is unchanged.");
  })(), timeoutMs).then((link) => {
    check();
    state.cache.set(key, { link, until: Date.now() + 216e5 });
    return link;
  }, (error) => {
    if (generation === state.generation && error.code === "MV_NOT_FOUND") state.cache.set(key, { error: true, until: Date.now() + 3e5 });
    throw error;
  }).finally(() => {
    if (state.pending.get(key) === task) state.pending.delete(key);
    while (state.cache.size > 256) state.cache.delete(state.cache.keys().next().value);
  });
  state.pending.set(key, task);
  return task;
}
async function resolveSong(youtube, payload, {searcher, timeoutMs} = {}) {
  const {track,videoId} = payload;
  if (!track || !/^[\w-]{11}$/.test(videoId || "")) throw new Error("Invalid video ID");
  const link = await lookup(youtube,track,videoId,searcher,timeoutMs,"song");
  const result = await youtube.playback(link.videoId,null,payload.quality || "auto",{});
  if (!result?.streamUrl) throw fault("MV_SONG_UNAVAILABLE","Song audio unavailable.");
  const songTrack = {...link.songTrack,id:link.videoId,videoId:link.videoId,isVideo:false};
  return {...result,songTrack,positionMap:link.positionMap,mappingSource:link.source};
}
async function resolve(youtube, payload, { searcher, timeoutMs } = {}) {
  const track = payload.track || {};
  const originalId = String(payload.videoId || track.videoId || track.id || "");
  if (!/^[\w-]{11}$/.test(originalId)) throw new Error("Invalid music video ID");
  const direct = track.type === "video" || track.isVideo ? originalId : /^[\w-]{11}$/.test(track.musicVideoId || "") ? track.musicVideoId : null;
  const link = direct ? { videoId: direct, positionMap: null, source: "selected" } : await lookup(youtube, track, originalId, searcher, timeoutMs);
  const videoId = link.videoId;
  const includeVideo = payload.includeVideo !== false;
  const result = await youtube.playback(videoId, null, payload.quality || "auto", {
    musicVideo: includeVideo,
    videoQuality: payload.videoQuality,
    excludeClients: payload.excludeClients || [],
    excludeItags: payload.excludeItags || [],
    excludeVideoItags: payload.excludeVideoItags || [],
    videoMimeTypes: payload.videoMimeTypes
  });
  if (!result.streamUrl || includeVideo && !result.videoStreamUrl) throw fault(includeVideo ? "MV_STREAM_UNAVAILABLE" : "MV_AUDIO_UNAVAILABLE", includeVideo ? "This MV has no supported direct video stream. Song playback is unchanged." : "This MV audio is temporarily unavailable. Song playback is unchanged.", includeVideo ? "video" : "audio");
  return { ...result, musicVideoId: videoId, logicalTrackId: originalId, positionMap: link.positionMap, mappingSource: link.source };
}
module.exports = { resolve, resolveSong, matches, selectCandidate, invalidate };
