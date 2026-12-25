(function (root, make) {
  const api = make();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AuralaneMvLyrics = api;
})(typeof window === "object" ? window : null, function () {
  "use strict";
  const direct = ["youtube-transcript", "youtube-music"];
  const defaults = ["lrc-red", "binilyrics", "betterlyrics", "betterlyrics-portato",
    "lyricsplus", "unison", ...direct, "kugou", "lrclib"];
  const ttl = 12 * 60 * 60 * 1000;

  function order(enabled, custom) {
    if (custom) return [...new Set(enabled)];
    return [...new Set([...defaults, ...enabled.filter(key => key !== "genius"), "genius"])]
      .filter(key => enabled.includes(key));
  }

  function identity(track) {
    const original = String(track.originalTitle || track.recordingTitle || track.title || "").trim();
    const title = original
      .replace(/[(（\[]\s*(?:(?:feat(?:uring)?|ft|with)\b|合作演出|合作歌手)[^)\]）]*[)\]）]/gi, " ")
      .replace(/[(（\[]\s*(?:official\s*)?(?:(?:music|lyrics?)\s*)?(?:video|audio|visuali[sz]er|m\/?v|lyrics?|hd|hq|4k|full song|official)\s*[)\]）]/gi, " ")
      .replace(/\s+(?:feat(?:uring)?|ft)\.?\s+.*$/i, "")
      .replace(/\s+/g, " ").trim().replace(/[,\s–—-]+$/, "");
    const artist = String(track.originalArtist || track.artist || track.artists?.[0]?.name || track.artists?.[0]?.title || "")
      .replace(/\s+-\s+Topic$/i, "").trim();
    return { title: title || original, artist, album: track.album?.name || track.album?.title || (typeof track.album === "string" ? track.album : "") };
  }

  function cacheKey(track, { owner, providers, preferWords, query }) {
    return JSON.stringify([3, owner, track.id, track.musicVideoId, Number(track.musicVideoDuration) || null,
      track.musicVideoMapped, track.recordingDuration, track.musicVideoIsrc || "", query.title, query.artist,
      query.album, track.localPath || "", providers, preferWords]);
  }

  function fresh(value, key, now = Date.now()) {
    const age = now - Number(value?.mvSavedAt);
    return value?.mvQuery === key && age >= 0 && age < ttl;
  }

  async function bounded(promise, ms, fallback) {
    let timer;
    try {
      return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]);
    } finally { clearTimeout(timer); }
  }

  // Start the network operations together, but consume their results in priority order.
  // A preview is never a saved choice. A slow lower priority job cannot replace a winner.
  async function search({ track, providers, preferWords, fetchSource, current, rank, preview, report,
    all = false, timeout = 11000, identifyTimeout = 2500 }) {
    let done = false, shown = false, partial = false;
    const active = () => !done && current();
    const batches = new Map();
    const timed = candidate => candidate.synced && !candidate.unverifiedIdentity &&
      candidate.lines.some(line => line.time != null && Number.isFinite(line.time));
    const usable = candidate => candidate?.lines?.length && candidate.found !== false &&
      (!candidate.musicVideoId || candidate.musicVideoId === track.musicVideoId);
    const run = async (key, phase, isrc) => {
      if (!active()) return [];
      let result;
      try {
        result = await bounded(fetchSource(key, phase, isrc), timeout, { errors: [{ message: "Lyrics lookup timed out" }] });
      } catch (error) { result = { errors: [{ message: error.message }] }; }
      if (!active()) return [];
      const list = (result?.candidates || []).filter(usable);
      const error = result?.errors?.[0]?.message;
      if (error) partial = true;
      const merged = [...(batches.get(key) || []), ...list];
      batches.set(key, merged);
      report?.(key, merged, error);
      if (!shown && preview && direct.includes(key)) {
        const exact = list.find(item => item.lyricsClock === "video" && timed(item));
        if (exact) { shown = true; preview(exact); }
      }
      return list;
    };
    const jobs = new Map();
    for (const key of providers.filter(k => direct.includes(k))) jobs.set(key, run(key, "cut"));
    let identify = Promise.resolve(track.musicVideoIsrc || "");
    if (providers.includes("binilyrics") && !track.musicVideoIsrc) {
      const bini = run("binilyrics", "cut");
      jobs.set("binilyrics", bini);
      identify = bounded(bini, identifyTimeout, []).then(items =>
        items.find(item => !item.unverifiedIdentity && item.recordingIsrc)?.recordingIsrc || "");
    }
    for (const key of providers) {
      if (!jobs.has(key) && key !== "genius") jobs.set(key, identify.then(code => run(key, "cut", code)));
    }

    let winner, line, plain;
    function consider(list, clock) {
      for (const item of list) {
        if (item.unverifiedIdentity) continue;
        if (!timed(item)) { plain ??= item; continue; }
        if (item.lyricsClock !== clock) continue;
        if (!preferWords || rank(item) === 3) { winner ??= item; break; }
        line ??= item;
      }
    }
    for (const key of providers) {
      if (!active()) return null;
      if (key === "genius" && (winner || line || plain)) continue;
      const list = await (jobs.get(key) || run(key, "cut"));
      consider(list, "video");
      if (winner && !all) break;
    }
    winner ??= line;
    if (!winner && active()) {
      // Only a trusted song-to-video map can turn recording timing into a usable fallback.
      const retry = new Map();
      if (track.recordingDuration && Number(track.recordingDuration) !== Number(track.musicVideoDuration)) {
        for (const key of providers) {
          if (direct.includes(key) || key === "genius" || batches.get(key)?.some(c => c.lyricsClock === "mapped")) continue;
          retry.set(key, run(key, "recording"));
        }
      }
      for (const key of providers) {
        if (!active()) return null;
        if (retry.has(key)) await retry.get(key);
        consider(batches.get(key) || [], "mapped");
        if (winner && !all) break;
      }
      winner ??= line;
      if (!winner) {
        for (const key of providers) {
          consider(batches.get(key) || [], "approximate");
          if (winner) break;
        }
        winner ??= line || plain;
      }
    }
    if (!active()) return null;
    done = true;
    return { winner, candidates: providers.flatMap(key => batches.get(key) || []), partial };
  }

  return { order, identity, cacheKey, fresh, search };
});
