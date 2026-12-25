"use strict";

function createLyricsLookup({ youtube, canonicalYoutube = youtube, lyrics }) {
  const names = new Map();
  async function canonical(track, options) {
    if ((track.originalTitle || track.recordingTitle || track.originalArtist) && (!options.title || options.title === track.title)) {
      if (track.originalArtist && (!options.artist || options.artist === track.artist)) options = { ...options, artist:track.originalArtist };
      track = { ...track, title: track.originalTitle || track.recordingTitle || track.title,
        artist: track.originalArtist || track.artist };
      if (options.title) options = { ...options, title: track.title };
    }
    const requested = String(options.artist || "").trim().toLocaleLowerCase();
    const artists = Array.isArray(track.artists) ? track.artists : [];
    const originalNames = [track.artist, ...artists.map(artist => artist.title || artist.name)]
      .map(name => String(name || "").trim().toLocaleLowerCase());
    // A manual search must keep the artist explicitly entered by the user.
    if (requested && !originalNames.includes(requested)) return { track, options };
    const references = artists.map(artist => ({ id: String(artist.browseId || artist.id || ""), name: artist.title || artist.name || "" }))
      .filter(artist => artist.id.startsWith("UC"));
    const direct = String(track.artistBrowseId || track.channelId || "");
    if (!references.length && direct.startsWith("UC")) references.push({ id: direct, name: track.artist || "" });
    const resolved = await Promise.all(references.map(async reference => {
      if (!names.has(reference.id)) {
        names.set(reference.id, Promise.resolve().then(() => canonicalYoutube.artist(reference.id))
          .then(result => { const title = String(result?.header?.title || "").trim(); return title === "Artist" ? "" : title; }).catch(() => ""));
        if (names.size > 256) names.delete(names.keys().next().value);
      }
      return { ...reference, canonical: await names.get(reference.id) };
    }));
    if (!resolved.some(artist => artist.canonical)) return { track, options };
    const byId = new Map(resolved.map(artist => [artist.id, artist.canonical || artist.name]));
    const artist = [...new Set(byId.values())].filter(Boolean).join(", ");
    return { track: { ...track, artist, artists: artists.map(entry => {
      const name = byId.get(entry.browseId || entry.id);
      return name ? { ...entry, title: name, name } : entry;
    }) }, options: { ...options, artist } };
  }
  const permitted = (options,provider="youtube-transcript") => options.includeYouTube !== false && (!Array.isArray(options.providers) || options.providers.includes(provider));
  async function music(track) {
    const id=track.id||track.videoId;
    const page = id ? await youtube.getMusicLyrics(id) : null;
    const value = lyrics.lyricsFromMusicResponse(page, track);
    return track.lyricsMediaType === "video" ? { ...value, linkedVideoId: page?.lyricsVideoId, lyricsBrowseId: page?.lyricsBrowseId } : value;
  }
  async function transcript(track) {
    const id = track.id || track.videoId;
    return lyrics.lyricsFromTranscriptResponse(id ? await youtube.getTranscript(id, { captionsOnly: track.lyricsMediaType === "video" }) : null, track);
  }
  async function findRecording(payload) {
    const track = payload.track || payload, options = payload.options || {};
    if(options.provider==="youtube-music")return permitted(options,"youtube-music")?music(track):lyrics.lyricsFromMusicResponse(null,track);
    if (options.provider === "youtube-transcript") return permitted(options) ? transcript(track) : lyrics.lyricsFromTranscriptResponse(null, track);
    const lookup = await canonical(track, options);
    const result = await lyrics.findLyrics(lookup.track, lookup.options);
    if ((options.provider || "auto") !== "auto" || result?.found && result.lines?.length) return result;
    if(permitted(options,"youtube-music")&&youtube.getMusicLyrics){try{const value=await music(track);if(value.found&&value.lines?.length)return {...value,attemptedProviders:[...(result.attemptedProviders||[]),"YouTube Music"]};}catch{}}
    if(!permitted(options))return result;
    try {
      const fallback = await transcript(track);
      const attemptedProviders = [...(result?.attemptedProviders || []), fallback.provider || "YouTube transcript"];
      return fallback.found && fallback.lines?.length ? { ...fallback, attemptedProviders } : { ...result, attemptedProviders };
    } catch { return result; }
  }
  async function searchRecording(payload) {
    const track = payload.track || payload, options = payload.options || {};
    let musicTimer;
    const musicPending=permitted(options,"youtube-music")&&youtube.getMusicLyrics&&(track.id||track.videoId)?Promise.race([
      music(track),...(options.noTimeout?[]:[new Promise((_,reject)=>{musicTimer=setTimeout(()=>reject(new Error("YouTube Music timed out")),4200);})])
    ]).then(value=>({value}),error=>({error})).finally(()=>clearTimeout(musicTimer)):null;
    let timer;
    // Attach the rejection handler immediately, even while canonical metadata loads.
    const pending = permitted(options) && (track.id || track.videoId) ? Promise.race([
      transcript(track),
      ...(options.noTimeout ? [] : [new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("YouTube transcript timed out")), 4200); })])
    ]).then(value => ({ value }), error => ({ error })).finally(() => clearTimeout(timer)) : null;
    const lookup = await canonical(track, options);
    const result = await lyrics.searchLyricsCandidates(lookup.track, lookup.options);
    if(musicPending){
      const outcome=await musicPending,value=outcome.value;result.candidates||=[];result.attemptedProviders||=[];result.errors||=[];result.attemptedProviders.push("YouTube Music");
      if(value?.found&&value.lines?.length)result.candidates.push({...value,sourceId:`youtube-music:${track.id||track.videoId}`,lineCount:value.lines.length,trackDuration:Number(track.duration||value.duration||0)||null,preview:value.lines.slice(0,3).map(line=>line.text).join(" / "),score:.5});
      else if(outcome.error)result.errors.push({provider:"YouTube Music",message:outcome.error.message});
    }
    if (!pending) return result;
    const outcome = await pending;
    result.candidates ||= []; result.attemptedProviders ||= []; result.errors ||= [];
    result.attemptedProviders.push(outcome.value?.provider || "YouTube transcript");
    const value = outcome.value;
    if (value?.found && value.lines?.length) result.candidates.push({ ...value,
      trackDuration: Number(track.duration || value.duration || 0) || null,
      sourceId: `youtube-transcript:${track.id || track.videoId}`, lineCount: value.lines.length,
      rawLyrics: value.rawLyrics || lyrics.lyricsTextFromLines(value.lines),
      preview: value.lines.map(line => String(line.text || "").trim()).filter(Boolean).slice(0, 3).join(" / "), score: 0.5
    });
    else if (outcome.error) result.errors.push({ provider: "YouTube transcript", message: outcome.error.message });
    const limit = Number(options.limit);
    result.candidates = result.candidates.slice(0, Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.floor(limit)) : 50);
    return result;
  }
  const isMV = track => track?.lyricsMediaType === "video" && /^[\w-]{11}$/.test(track.musicVideoId || "");
  const videoTrack = track => ({ ...track, id: track.musicVideoId, videoId: track.musicVideoId,
    isrc: track.musicVideoIsrc || "", lengthSeconds: track.musicVideoDuration || null,
    duration: track.musicVideoDuration || null, durationSeconds: track.musicVideoDuration || null });
  const recordingTrack = track => ({ ...track, lyricsMediaType: "song", lengthSeconds: track.recordingDuration || track.lengthSeconds,
    duration: track.recordingDuration || track.duration, durationSeconds: track.recordingDuration || track.durationSeconds });
  function backup(value, track, allowRecordingTime = false) {
    if (!value?.found && !value?.lines?.length) return value;
    // Only a verified recording may claim alignment with the MV.
    const duration = Number(Object.hasOwn(value,"sourceDuration") ? value.sourceDuration : value.duration);
    if (track?.musicVideoMapped && value.synced && !value.unverifiedIdentity &&
        duration > 0 && Math.abs(duration - Number(track.recordingDuration)) <= 2) {
      return { ...value, provider: `${value.provider || "Lyrics"} · Song fallback (aligned)`,
        mediaType: "song", mvFallback: true, lyricsClock: "mapped", musicVideoId: track.musicVideoId };
    }
    if (allowRecordingTime && value.lines?.some(line => Number.isFinite(line.time))) {
      return {...value, synced:true, mediaType:"song", mvFallback:true,
        musicVideoId:track.musicVideoId, lyricsClock:"approximate"};
    }
    const lines = (value.lines || []).map(line => ({ text: line.text, time: null }));
    return { ...value, provider: `${value.provider || "Lyrics"} · Song fallback (not MV-synced)`,
      mediaType: "song", mvFallback: true, musicVideoId:track?.musicVideoId, lyricsClock: "plain", synced: false, wordSynced: false, lines,
      rawLyrics: lines.map(line => line.text).join("\n") };
  }
  async function bounded(task) {
    let timer;
    try { return await Promise.race([task(), new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Video lyrics timed out")),4200);})]); }
    finally { clearTimeout(timer); }
  }
  const videoProviders = ["youtube-transcript", "youtube-music"];
  const onlyVideo = options => videoProviders.includes(options.provider) ||
    (options.providers?.length && options.providers.every(key => videoProviders.includes(key)));
  function usefulLyrics(value) {
    return value?.lines?.some(line => {
      const text = String(line.text || "").trim();
      return /[\p{L}\p{N}]/u.test(text) && !/^(?:\[.*\]|【.*】|\((?:music|applause|instrumental|音樂)\)|(?:lyrics?|produced|music|written) by\b|(?:作詞|作曲|製作人)[:：])/i.test(text);
    });
  }
  async function videoLyrics(track, options, errors) {
    const actual = videoTrack(track);
    const providers = videoProviders.filter(key => permitted(options, key) &&
      (!options.provider || options.provider === "auto" || options.provider === key));
    const uncertain = [], plain = [];
    const lookups = providers.map(async key => {
      const captions = key === "youtube-transcript";
      let value;
      try { value = await bounded(() => captions ? transcript(actual) : music(actual)); }
      catch (error) { errors?.push({provider:key, message:error.message}); throw error; }
      if (!value?.found || !usefulLyrics(value)) throw new Error("No usable lyrics");
      const tab = !captions || value.provider === "YouTube Music" || value.providerKey === "youtube-music";
      if (tab && value.linkedVideoId !== actual.id) {
        uncertain.push(backup(value));
        throw new Error("Unverified lyrics tab");
      }
      if (value.lines.some(line => Number(line.time) > Number(actual.duration) + 2 && actual.duration > 0)) {
        uncertain.push(backup(value));
        throw new Error("Timing exceeds video");
      }
      const exact = { ...value, providerKey: key, mediaType: "video", musicVideoId: actual.id,
        lyricsClock: "video", mvFallback: false, evidence: tab ? "linked-tab" : "captions" };
      if (!value.synced || !value.lines.some(line => line.time != null && Number.isFinite(line.time))) {
        plain.push({...exact, synced:false});
        throw new Error("Untimed lyrics");
      }
      return exact;
    });
    try { return await Promise.any(lookups); } catch { return plain[0] || uncertain[0] || null; }
  }
  function recordingPayload(payload) {
    const track = payload.track || payload;
    if (track.lyricsMediaType !== "song" || !/^[\w-]{11}$/.test(track.recordingVideoId || "")) return payload;
    const recording = {...track,id:track.recordingVideoId,videoId:track.recordingVideoId};
    return payload.track ? {...payload,track:recording} : recording;
  }
  async function find(payload) {
    const track = payload.track || payload, options = payload.options || {};
    if (track.lyricsMediaType !== "video") return findRecording(recordingPayload(payload));
    const empty = { found:false, lines:[], synced:false, provider:options.provider, mediaType:"video" };
    if (!isMV(track)) return empty;
    const exact = await videoLyrics(track, options);
    if (exact || onlyVideo(options)) return exact || empty;
    return backup(await findRecording({ track:recordingTrack(track), options:{...options,includeYouTube:false} }), track);
  }
  async function search(payload) {
    const track = payload.track || payload, options = payload.options || {};
    if (track.lyricsMediaType !== "video") return searchRecording(recordingPayload(payload));
    const empty = { candidates:[], attemptedProviders:[], errors:[], searchMediaType:"video" };
    if (!isMV(track)) return empty;
    // The player requests each provider separately so network latency cannot choose the source.
    if (options.mvPhase && !onlyVideo(options)) {
      const cut = options.mvPhase === "cut";
      const query = cut ? videoTrack(track) : recordingTrack(track);
      const result = await lyrics.searchLyricsCandidates(query, { ...options, includeYouTube:false });
      const candidates = (result.candidates || []).filter(usefulLyrics).map(item => {
        const sameCut = cut && item.linkedVideoId === track.musicVideoId && !item.unverifiedIdentity;
        const inRange = !query.durationSeconds || item.lines.every(line => !(Number(line.time) > Number(query.durationSeconds) + 2));
        if (sameCut && inRange) return { ...item, musicVideoId:track.musicVideoId, mediaType:"video",
          lyricsClock:"video", mvFallback:false, evidence:"linked-provider" };
        if (item.linkedVideoId) return backup(item, {...track, musicVideoMapped:false});
        return backup(item, track, true);
      });
      return { ...result, candidates, searchMediaType:"video" };
    }
    const exact = await videoLyrics(track, options, options.mvPhase ? empty.errors : undefined);
    const result = onlyVideo(options) || (exact && !exact.mvFallback)
      ? empty : await searchRecording({ track:recordingTrack(track), options:{...options,includeYouTube:false} });
    result.candidates = (result.candidates || []).map(value => backup(value, track));
    if (exact) result.candidates.unshift({ ...exact, sourceId:`mv:${track.musicVideoId}:${exact.providerKey || "youtube"}`,
      lineCount:exact.lines.length, score:exact.mvFallback ? 0 : 1000, preview:exact.lines.slice(0,3).map(line=>line.text).join(" / ") });
    result.searchMediaType = "video";
    return result;
  }
  return { find, search };
}

module.exports = { createLyricsLookup };
