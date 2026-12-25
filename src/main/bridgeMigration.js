"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const workspace = require("./workspacePreferences");

const MAX_STORE = 12 * 1024 * 1024; // Leave room for the next save under Tauri's 16 MiB ceiling.
const allowed = /^auralane:(?:appearance|queueHistory|searchHistory|localLyrics|lyricsTranslations|lyricsRomanizations|lyricsOffsets|lyricsSourceMemory|playbackStats|homeListeningHistory|homePlaybackStats|localPlaylists|listening-tools|layout|performance)(?::[a-z0-9_-]+)*$/i;
const media = { ".mp4":"video/mp4", ".m4v":"video/mp4", ".webm":"video/webm", ".mov":"video/quicktime",
  ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".png":"image/png", ".webp":"image/webp", ".gif":"image/gif", ".avif":"image/avif" };
const audio = /^\.(?:m4a|webm|mp3|ogg|opus|aac|wav|flac|mp4|oga|mka|weba)$/i;
const plain = v => v && typeof v === "object" && !Array.isArray(v);
const digest = data => crypto.createHash("sha256").update(data).digest("hex");
const optional = async fn => { try { return await fn(); } catch (e) { if (e.code !== "ENOENT") throw e; } };
const safeKey = key => !["constructor","prototype","__proto__"].includes(key);

function clean(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (!safeKey(key) || /cookie|password|secret|token|authorization|credentials|visitorData|dataSyncId|streamUrl|fileUrl|playbackUrl|signedUrl|headers|apiKey/i.test(key)) return undefined;
    if (typeof item === "string" && /^https?:\/\/(?:[^/]*@|(?:localhost|127\.0\.0\.1)[:/]|[^/]*googlevideo\.com\/)/i.test(item)) return undefined;
    return item;
  }));
}

function backupStorage(snapshot) {
  const storage = {};
  for (const [key, raw] of Object.entries(snapshot || {})) {
    if (!allowed.test(key) || typeof raw !== "string") continue;
    try { storage[key] = JSON.stringify(clean(JSON.parse(raw))); }
    catch { if (["grid","list"].includes(raw)) storage[key] = raw; }
  }
  return storage;
}

async function regular(file) {
  const stat = await optional(() => fs.lstat(file));
  return stat?.isFile() && stat.size ? stat : null;
}

async function folder(dir, create = false) {
  if (create) await fs.mkdir(dir, { recursive:true });
  const stat = await optional(() => fs.lstat(dir));
  if (stat && !stat.isDirectory()) throw new Error("Unsafe migration directory");
  return Boolean(stat);
}

async function readJson(file, fallback) {
  const stat = await optional(() => fs.lstat(file));
  if (!stat) return fallback;
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error("Invalid migration input");
  const value = JSON.parse(await fs.readFile(file, "utf8"));
  if (!plain(value)) throw new Error("Invalid migration data");
  return value;
}

async function migrate({ source, target, state, snapshot, checkClosed, progress = () => {} }) {
  await checkClosed();
  await folder(target, true);
  if (path.resolve(source).toLowerCase() === path.resolve(target).toLowerCase()) throw new Error("Invalid destination");
  const result = { songs:0, lyrics:0, skipped:0, extraLyrics:0, existing:false, background:false };
  const profile = path.join(target, "preview-state.json");
  const selected = path.join(target, "selected-files.json");
  const cache = path.join(target, "offline-cache");
  const oldCache = path.join(source, "offline-cache");
  const index = path.join(cache, "index.json");
  const original = new Map();
  async function open(file, fallback) {
    const data = await readJson(file, null);
    original.set(file, data && JSON.stringify(data));
    return data || fallback;
  }
  const next = await open(profile, { queue:[], session:null, lyrics:{}, preferences:{} });
  result.existing = !!original.get(profile);
  const files = await open(selected, { folders:[], tracks:[], artwork:null });
  await folder(cache);
  await folder(oldCache);
  const offline = await open(index, { version:1, items:{} });
  const oldIndex = await readJson(path.join(oldCache, "index.json"), { items:{} });
  if (!plain(offline.items) || !plain(oldIndex.items) || !Array.isArray(files.folders) || !Array.isArray(files.tracks)) throw new Error("Invalid library");
  const storage = backupStorage(snapshot);
  const prefs = state.preferences || {};
  const existingProfiles = new Set(Object.keys(next.preferences?.workspaceProfiles || {}));
  const active = workspace.read(state).workspaceAccount;
  next.preferences ??= {};
  const profiles = next.preferences.workspaceProfiles ??= {};
  if (!plain(profiles)) throw new Error("Invalid preferences");
  for (const [key, value] of Object.entries(prefs.workspaceProfiles || {})) {
    if (!/^[a-z0-9-]{1,60}$/.test(key) || !safeKey(key) || !plain(value) || Object.hasOwn(profiles,key)) continue;
    const settings = workspace.normalize(value);
    const saved = JSON.parse(storage["auralane:appearance:"+key] || "{}");
    if (["off","standard","smart","dj"].includes(saved?.automixMode)) settings.automixMode = saved.automixMode;
    if (Number.isFinite(saved?.crossfadeSeconds)) settings.crossfadeSeconds = Math.max(0, Math.min(12, saved.crossfadeSeconds));
    profiles[key] = settings;
  }
  if (!result.existing && profiles[active]) profiles.guest = structuredClone(profiles[active]);
  if (typeof prefs.lyricsAutoTranslate === "boolean") next.preferences.lyricsAutoTranslate ??= prefs.lyricsAutoTranslate;
  if (!next.queue?.length && Array.isArray(state.queue)) next.queue = clean(state.queue.slice(0,10000));
  if (!next.session && plain(state.playbackSession)) next.session = { ...clean(state.playbackSession), wasPlaying:false };
  if (!next.recognitionHistory?.length && Array.isArray(state.recognitionHistory)) next.recognitionHistory = clean(state.recognitionHistory.slice(0,50));
  if (!next.shortcuts && plain(state.shortcuts)) next.shortcuts = clean(state.shortcuts);
  next.lyrics ??= {};
  if (!plain(next.lyrics)) throw new Error("Invalid lyric store");
  const copies = [];
  const artwork = prefs.artworkFiles?.[active] || prefs.artworkFiles?.guest;
  if (!files.artwork && typeof artwork?.path === "string" && path.isAbsolute(artwork.path)) {
    const ext = path.extname(artwork.path).toLowerCase();
    const stat = media[ext] && await regular(artwork.path);
    if (stat && stat.size <= 1024 ** 3) {
      const file = path.join(target, "bridge-background-" + crypto.randomUUID() + ext);
      files.artwork = { file, name:path.basename(artwork.path), mime:media[ext] };
      copies.push({ from:artwork.path, to:file, size:stat.size });
      result.background = true;
    } else result.skipped++;
  }
  for (const [key, entry] of Object.entries(profiles)) {
    const perf = entry?.performance;
    if (perf?.artworkUrl?.startsWith("/artwork-video/") && !existingProfiles.has(key)) {
      perf.artworkUrl = "";
      if (!result.background || (key !== active && key !== "guest")) perf.video = false;
    }
  }
  const locals = new Set(files.tracks.map(t=>t.localPath));
  for (const t of state.localMusicLibrary || []) {
    if (typeof t?.localPath !== "string" || !path.isAbsolute(t.localPath) || !audio.test(path.extname(t.localPath)) || locals.has(t.localPath)) continue;
    if (!await regular(t.localPath)) { result.skipped++; continue; }
    const dir = (state.localMusicFolders || []).map(f=>f?.path || f).find(f=>typeof f==="string" && path.isAbsolute(f) && t.localPath.startsWith(f + path.sep)) || path.dirname(t.localPath);
    if (!files.folders.includes(dir)) files.folders.push(dir);
    files.tracks.push({ ...clean(t), folder:dir, coverPath:"" });
    locals.add(t.localPath);
  }
  const names = new Set((await optional(()=>fs.readdir(cache)) || []).map(name=>name.toLowerCase()));
  for (const [id, row] of Object.entries(oldIndex.items)) {
    if (Object.hasOwn(offline.items,id)) continue;
    let name = row?.fileName;
    if (!safeKey(id) || row?.videoId !== id || typeof name !== "string" || /[\\/:]/.test(name) || !audio.test(path.extname(name))) {
      result.skipped++; continue;
    }
    const from = path.join(oldCache,name);
    const stat = await regular(from);
    if (!stat || (row.size > 0 && Number(row.size) !== stat.size)) { result.skipped++; continue; }
    if (names.has(name.toLowerCase())) name = crypto.randomUUID() + path.extname(name);
    names.add(name.toLowerCase());
    copies.push({ from, to:path.join(cache,name), size:stat.size });
    offline.items[id] = { ...clean(row), fileName:name, size:stat.size };
    result.songs++;
  }
  const lyricDir = path.join(source,"lyrics-cache");
  const entries = [];
  if (await folder(lyricDir)) {
    for (const name of await fs.readdir(lyricDir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const file = path.join(lyricDir,name);
      const stat = await regular(file);
      if (stat) entries.push({ file, name, time:stat.mtimeMs, size:stat.size });
    }
  }
  const tracks = new Map();
  for (const track of [state.playbackSession?.track, ...(state.queue || []), ...Object.values(oldIndex.items).map(row=>row?.track)]) {
    const id = track?.id || track?.videoId;
    if (id && track.title && !tracks.has(id)) tracks.set(id,track);
  }
  let remaining = MAX_STORE - Buffer.byteLength(JSON.stringify(next));
  if (remaining < 0 && !result.existing) throw new Error("Profile too large");
  let available = 200 - Object.keys(next.lyrics).length;
  // Per-track edits take precedence over the network cache. Keep all versions
  // in the restore file even when the destination's cache limit is reached.
  const local = JSON.parse(storage["auralane:localLyrics:"+active] || "{}") || {};
  const chosen = JSON.parse(storage["auralane:lyricsSourceMemory:"+active] || "{}") || {};
  const preferred = Object.keys({...local,...chosen}).filter(safeKey).map(id=>{
    const choice = chosen[id], edit = local[id];
    const latest = choice && (!edit || (choice.updatedAt || "") > (edit.updatedAt || "")) ? choice : edit;
    return { id,latest,time:Date.parse(latest?.updatedAt) || 0 };
  }).sort((a,b)=>b.time-a.time);
  for (const {id,latest} of preferred) {
    if (!available || !plain(latest) || Object.hasOwn(next.lyrics,id)) continue;
    const track = tracks.get(id);
    const title = latest.title || track?.title;
    if (!title) continue;
    const lines = Array.isArray(latest.lines) && latest.lines.length ? latest.lines :
      typeof latest.rawLyrics === "string" ? require("./lyrics").parseLyrics(latest.rawLyrics) : [];
    if (!lines.length) continue;
    const data = {trackId:id, result:{found:true,manualChoice:true,title,artist:latest.artist || track?.artist || "",
      lyricsOwner:active,provider:latest.provider || "Local LRC",providerKey:latest.providerKey || "local",
      sourceId:latest.sourceId || "",rawLyrics:latest.rawLyrics || "",lines,synced:lines.some(line=>line?.time!=null)}};
    const size = Buffer.byteLength(JSON.stringify(data)) + Buffer.byteLength(JSON.stringify(id)) + 2;
    if (size > remaining) continue;
    next.lyrics[id] = data;
    remaining -= size;
    available--;
    result.lyrics++;
  }
  for (const e of entries.sort((a,b)=>b.time-a.time)) {
    if (available <= 0 || e.size > MAX_STORE) { result.extraLyrics++; continue; }
    const entry = await readJson(e.file, null).catch(()=>null);
    const id = entry?.trackId;
    if (typeof id !== "string" || !safeKey(id) || digest(id)+".json" !== e.name || !entry.result?.found || !Array.isArray(entry.result.lines)) {
      result.skipped++; continue;
    }
    if (Object.hasOwn(next.lyrics,id)) continue;
    const data = clean(entry);
    // The 1.2.0 reader discards cached lyrics without matching track metadata.
    const track = tracks.get(id);
    if (track) {
      if (!data.result.title) data.result.title = track.title;
      if (!data.result.artist && !data.result.sourceArtist && typeof track.artist === "string") data.result.artist = track.artist;
    }
    const size = Buffer.byteLength(JSON.stringify(data)) + Buffer.byteLength(JSON.stringify(id)) + 2;
    if (size > remaining) { result.extraLyrics++; continue; }
    next.lyrics[id] = data;
    remaining -= size;
    available--;
    result.lyrics++;
  }
  const job = await fs.mkdtemp(path.join(target,"electron-import-"));
  const backup = path.join(job,"Auralane-backup.json");
  const writes = [[profile,next],[selected,files],[index,offline]].filter(([file,value])=>original.get(file)!==JSON.stringify(value));
  const total = copies.reduce((n,c)=>n+c.size,0);
  const disk = await fs.statfs(target);
  if (disk.bavail * disk.bsize < total + 480 * 1024 ** 2) throw new Error("Insufficient disk space");
  if (Buffer.byteLength(JSON.stringify(next)) > 16 * 1024 ** 2) throw new Error("Profile too large");
  const committed = [], created = [];
  try {
    if (Object.keys(storage).length) {
      await fs.writeFile(backup,JSON.stringify({ format:"auralane-backup",version:1,exportedAt:new Date().toISOString(),storage }),{ flag:"wx" });
      result.backup = backup;
    }
    await folder(cache,true);
    let done = 0;
    for (const { from,to,size } of copies) {
      await fs.copyFile(from,to,fs.constants.COPYFILE_EXCL);
      created.push(to);
      if ((await fs.stat(to)).size !== size) throw new Error("Incomplete copy");
      done += size;
      progress(done/total);
    }
    await checkClosed();
    // Never replace a profile that changed while the offline library was copying.
    for (const [file,value] of writes) {
      const current = await readJson(file,null);
      if ((current && JSON.stringify(current)) !== original.get(file)) throw new Error("Destination changed");
      const temp = path.join(job,path.basename(file)+".new");
      const prior = path.join(job,path.basename(file)+".previous");
      await fs.writeFile(temp,JSON.stringify(value),{flag:"wx"});
      if (current) await fs.copyFile(file,prior,fs.constants.COPYFILE_EXCL);
      await fs.rename(temp,file);
      committed.push({file,prior,current});
    }
    return result;
  } catch (error) {
    for (const {file,prior,current} of committed.reverse()) {
      if (current) await fs.rename(prior,file);
      else await fs.unlink(file);
    }
    for (const file of created) await fs.unlink(file).catch(()=>{});
    throw error;
  }
}

module.exports = { migrate, backupStorage };
