"use strict";
const { fault } = require("./libraryData");
function normalized(value) {
  return String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
function assetUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && ["scdn.co", "mzstatic.com", "googlevideo.com"].some((host) => url.hostname === host || url.hostname.endsWith("." + host)) ? url.href : null;
  } catch {
    return null;
  }
}
async function textResponse(response, max = 8 * 1024 * 1024) {
  if (!response.ok || Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw fault("MEDIA_LOOKUP_UNAVAILABLE");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body || []) {
    bytes += chunk.length;
    if (bytes > max) throw fault("MEDIA_LOOKUP_TOO_LARGE");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString();
}
function extractJSON(text, marker) {
  const at = text.indexOf(marker);
  if (at < 0) return null;
  let start = text.indexOf("{", at + marker.length), depth = 0, quoted = false, escaped = false;
  if (start < 0) return null;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      if (--depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
function heatmap(root, videoId, includeCurve = false) {
  const pending = [root], markers = [];
  let visited = 0;
  while (pending.length && visited++ < 1e5) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    const entity=item.macroMarkersListEntity;
    if(entity && (!videoId || entity.externalVideoId===videoId) &&
        entity.markersList?.markerType==="MARKER_TYPE_HEATMAP" && Array.isArray(entity.markersList.markers)){
      for(const marker of entity.markersList.markers.slice(0,2048)){
        if (marker?.startMillis == null || marker.intensityScoreNormalized == null) continue;
        const seconds=Number(marker.startMillis)/1000,score=Number(marker.intensityScoreNormalized);
        if(Number.isFinite(seconds)&&seconds>=0&&score>=0&&score<=1)markers.push({seconds,score,length:Number(marker.durationMillis)/1000});
      }
    }
    if (item.heatMarkerRenderer) {
      const marker = item.heatMarkerRenderer, seconds = Number(marker.timeRangeStartMillis) / 1e3, score = Number(marker.heatMarkerIntensityScoreNormalized);
      if (Number.isFinite(seconds) && seconds >= 0 && score>=0 && score<=1) markers.push({ seconds, score, length:Number(marker.markerDurationMillis)/1000 });
    }
    if (Array.isArray(item)) pending.push(...item);
    else pending.push(...Object.values(item));
  }
  if (!markers.length) return null;
  markers.sort((a,b) => a.seconds-b.seconds);
  const {seconds,score} = markers.reduce((a,b) => b.score > a.score ? b : a);
  if (!includeCurve || markers.length < 10) return {seconds,score};
  const points = [...new Map(markers.map(m => [m.seconds,m])).values()].slice(0,2048);
  const lengths = points.map((p,i) => p.length || points[i+1]?.seconds - p.seconds)
    .filter(n => Number.isFinite(n) && n>0).sort((a,b) => a-b);
  return {seconds,score,curve:{step:lengths[Math.floor(lengths.length/2)],values:points.map(p => p.score)}};
}
function createMediaDiscovery({ fetcher = fetch, spotifyCanvas: spotifyCanvas2 = async () => null } = {}) {
  const cache = /* @__PURE__ */ new Map();
  async function cached(key, run) {
    const existing = cache.get(key);
    if (existing?.until > Date.now()) return existing.value;
    const value = await run();
    cache.set(key, { value, until: Date.now() + (value ? 36e5 : 3e5) });
    while (cache.size > 256) cache.delete(cache.keys().next().value);
    return value;
  }
  async function canvas(track) {
    if (!track || typeof track.title !== "string" || track.title.length > 512 || typeof track.artist !== "string") throw fault("INVALID_TRACK");
    return cached("canvas:" + [track.spotifyOrigin || track.id || "", normalized(track.title), normalized(track.artist)].join("|"), async () => {
      for (const field of ["canvasUrl", "animatedArtworkUrl", "motionArtworkUrl"]) if (assetUrl(track[field])) return { url: assetUrl(track[field]), provider: "track" };
      const url = assetUrl(await spotifyCanvas2(track.spotifyOrigin || "", track));
      if (url) return { url, provider: "spotify" };
      return null;
    });
  }
  async function bestPart(videoId) {
    if (!/^[\w-]{11}$/.test(videoId || "")) throw fault("INVALID_VIDEO_ID");
    return cached("heat:" + videoId, async () => {
      const signal = AbortSignal.timeout(8000);
      let result;
      try {
        const text = await textResponse(await fetcher("https://www.youtube.com/watch?v=" + videoId,
          {redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(3200)]),headers:{"User-Agent":"Mozilla/5.0"}}));
        result = heatmap(extractJSON(text,"ytInitialData"),videoId,true) || heatmap(extractJSON(text,"ytInitialPlayerResponse"),videoId,true);
      } catch { /* The metadata endpoint can still work if the watch page is unavailable. */ }
      if(!result?.curve){
        const {WEB}=require("./innertube/constants");
        const response=await fetcher("https://www.youtube.com/youtubei/v1/next?prettyPrint=false",{
          method:"POST",redirect:"error",signal,
          headers:{"Content-Type":"application/json",Origin:"https://www.youtube.com","User-Agent":WEB.userAgent},
          body:JSON.stringify({context:{client:{clientName:WEB.clientName,clientVersion:WEB.clientVersion,hl:"en",gl:"US"}},videoId,contentCheckOk:true,racyCheckOk:true})
        });
        let data;try{data=JSON.parse(await textResponse(response));}catch{throw fault("MEDIA_LOOKUP_UNAVAILABLE");}
        result=heatmap(data,videoId,true);
      }
      return result ? { ...result, videoId } : null;
    });
  }
  return { canvas, bestPart, clear: () => cache.clear() };
}
async function spotifyCanvas(fetcher, credentials, id) {
  if (!credentials?.authorization || credentials.expires <= Date.now() || !/^[A-Za-z0-9]{22}$/.test(id)) return null;
  const { Writer, Reader } = require("protobufjs/minimal");
  const body = Writer.create().uint32(10).fork().uint32(10).string("spotify:track:" + id).ldelim().finish();
  const response = await fetcher("https://spclient.wg.spotify.com/canvaz-cache/v0/canvases", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(1e4),
    headers: { Authorization: credentials.authorization, "Content-Type": "application/protobuf", Accept: "application/protobuf", ...credentials.clientToken ? { "Client-Token": credentials.clientToken } : {} },
    body
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > 262144) throw fault("MEDIA_LOOKUP_TOO_LARGE");
    chunks.push(Buffer.from(chunk));
  }
  const reader = Reader.create(Buffer.concat(chunks));
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag >>> 3 !== 1 || (tag & 7) !== 2) {
      reader.skipType(tag & 7);
      continue;
    }
    const end = reader.uint32() + reader.pos;
    let url = null, uri = "";
    if (end > reader.len) return null;
    while (reader.pos < end) {
      const field = reader.uint32();
      if (field >>> 3 === 2 && (field & 7) === 2) url = assetUrl(reader.string());
      else if (field >>> 3 === 5 && (field & 7) === 2) uri = reader.string();
      else reader.skipType(field & 7);
    }
    if (url && uri === "spotify:track:" + id) return url;
  }
  return null;
}
module.exports = { createMediaDiscovery, heatmap, extractJSON, assetUrl, spotifyCanvas, textResponse };
