"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { promisify } = require("node:util");
const scrypt = promisify(crypto.scrypt);
const MAX = 8 * 1024 * 1024;
function fault(code) {
  return Object.assign(new Error(code), { code });
}
function clean(value) {
  const json = JSON.stringify(value, (key, item) => /cookie|authorization|token|password|secret|private.?key|api.?key|headers|streamurl|signature/i.test(key) ? void 0 : item);
  if (!json || Buffer.byteLength(json) > MAX) throw fault("BACKUP_TOO_LARGE");
  const data = JSON.parse(json);
  if (!data || data.version !== 1 || !Array.isArray(data.queue) || !Array.isArray(data.playlists) || !data.workspace || data.queue.length > 2e4 || data.playlists.length > 5e3) throw fault("INVALID_BACKUP");
  if (data.workspace.version !== 1 || !Array.isArray(data.workspace.accounts) || data.workspace.accounts.length > 100) throw fault("INVALID_LISTENING_BACKUP");
  for (const account of data.workspace.accounts) {
    if (typeof account.key !== "string" || !account.key || account.key.length > 256 || account.data?.version !== 1 || !Array.isArray(account.data.records) || !Array.isArray(account.data.rules) || account.data.records.length > 5e5) throw fault("INVALID_LISTENING_BACKUP");
    for (const record of account.data.records) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(record.day) || !Number.isFinite(record.seconds) || record.seconds < 0 || !Number.isFinite(record.plays) || record.plays < 0 || !Number.isFinite(record.lastPlayed) || !record.track || typeof record.track !== "object") throw fault("INVALID_LISTENING_BACKUP");
      for (const [id, counter] of Object.entries(record.sources || {})) if (!["__proto__", "constructor", "prototype"].includes(id) && /^[\w-]{1,80}$/.test(id) && Number.isFinite(counter?.seconds) && counter.seconds >= 0 && Number.isFinite(counter?.plays) && counter.plays >= 0 && Number.isFinite(counter?.lastPlayed)) continue;
      else throw fault("INVALID_LISTENING_BACKUP");
    }
  }
  return data;
}
async function pack(snapshot, password = "", deviceId = "") {
  const body = zlib.gzipSync(Buffer.from(JSON.stringify({ format: "auralane-data", version: 1, deviceId, created: Date.now(), data: clean(snapshot) })));
  if (!password) return Buffer.concat([Buffer.from("ALB1"), body]);
  if (password.length < 12 || password.length > 1024) throw fault("BACKUP_PASSWORD_TOO_SHORT");
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), key = await scrypt(password, salt, 32);
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv), encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([Buffer.from("ALE1"), salt, iv, cipher.getAuthTag(), encrypted]);
  } finally {
    key.fill(0);
  }
}
async function unpack(bytes, password = "") {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8 || bytes.length > MAX) throw fault("INVALID_BACKUP");
  let body;
  if (bytes.subarray(0, 4).toString() === "ALB1") body = bytes.subarray(4);
  else if (bytes.subarray(0, 4).toString() === "ALE1" && bytes.length > 48) {
    const key = await scrypt(password, bytes.subarray(4, 20), 32);
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(20, 32));
      decipher.setAuthTag(bytes.subarray(32, 48));
      body = Buffer.concat([decipher.update(bytes.subarray(48)), decipher.final()]);
    } catch {
      throw fault("BACKUP_PASSWORD_INVALID");
    } finally {
      key.fill(0);
    }
  } else throw fault("INVALID_BACKUP");
  const envelope = JSON.parse(zlib.gunzipSync(body, { maxOutputLength: MAX }).toString());
  if (envelope.format !== "auralane-data" || envelope.version !== 1 || typeof envelope.deviceId !== "string") throw fault("INVALID_BACKUP");
  return { ...envelope, data: clean(envelope.data) };
}
function counters(record, deviceId) {
  if (!/^[\w-]{1,80}$/.test(deviceId) || ["__proto__", "constructor", "prototype"].includes(deviceId)) throw fault("INVALID_DEVICE_ID");
  const sources = structuredClone(record.sources || {});
  const others = Object.entries(sources).filter(([id]) => id !== deviceId).map(([, value]) => value);
  sources[deviceId] = {
    seconds: Math.max(0, record.seconds - others.reduce((n, v) => n + (Number(v.seconds) || 0), 0)),
    plays: Math.max(0, record.plays - others.reduce((n, v) => n + (Number(v.plays) || 0), 0)),
    lastPlayed: record.lastPlayed
  };
  return sources;
}
function mergeWorkspace(local, incoming, localId, remoteId) {
  if (local?.version !== 1 || incoming?.version !== 1 || !Array.isArray(local.accounts) || !Array.isArray(incoming.accounts)) throw fault("INVALID_LISTENING_BACKUP");
  const accounts = new Map(local.accounts.map((account) => [account.key, structuredClone(account)]));
  for (const remote of incoming.accounts) {
    if (!remote.data || !Array.isArray(remote.data.records) || remote.data.records.length > 5e5) throw fault("INVALID_LISTENING_BACKUP");
    const target = accounts.get(remote.key) || { key: remote.key, data: { ...remote.data, records: [] } };
    const key = (record) => record.day + "|" + String(record.track?.id || record.track?.videoId || "");
    const records = new Map(target.data.records.map((record) => [key(record), { ...record, sources: counters(record, localId) }]));
    for (const record of remote.data.records) {
      if (!Number.isFinite(record.seconds) || record.seconds < 0 || !Number.isFinite(record.plays) || record.plays < 0) throw fault("INVALID_LISTENING_BACKUP");
      const previous = records.get(key(record)), sources = previous?.sources || {};
      for (const [id, value] of Object.entries(record.sources || counters(record, remoteId))) {
        if (!/^[\w-]{1,80}$/.test(id) || ["__proto__", "constructor", "prototype"].includes(id)) throw fault("INVALID_DEVICE_ID");
        const old = sources[id] || {};
        sources[id] = { seconds: Math.max(Number(old.seconds) || 0, Number(value.seconds) || 0), plays: Math.max(Number(old.plays) || 0, Number(value.plays) || 0), lastPlayed: Math.max(Number(old.lastPlayed) || 0, Number(value.lastPlayed) || 0) };
      }
      const values = Object.values(sources);
      records.set(key(record), { ...record, ...previous, sources, seconds: values.reduce((n, value) => n + value.seconds, 0), plays: values.reduce((n, value) => n + value.plays, 0), lastPlayed: Math.max(...values.map((value) => value.lastPlayed)) });
    }
    target.data.records = [...records.values()];
    accounts.set(remote.key, target);
  }
  return { version: 1, accounts: [...accounts.values()] };
}
function parseImport(text, name = "") {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX) throw fault("IMPORT_TOO_LARGE");
  let rows, title = path.basename(name).replace(/\.[^.]+$/, "") || "Imported playlist";
  if (/\.m3u8?$/i.test(name) || text.trimStart().startsWith("#EXTM3U")) {
    rows = [];
    let pending = {};
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("#EXTINF:")) {
        const label = line.slice(line.indexOf(",") + 1), split = label.indexOf(" - ");
        pending = { title: split >= 0 ? label.slice(split + 3) : label, artist: split >= 0 ? label.slice(0, split) : "" };
      } else if (line.trim() && !line.startsWith("#")) {
        rows.push({ ...pending, url: line.trim() });
        pending = {};
      }
    }
  } else if (/\.csv$/i.test(name) || !/^[\[{]/.test(text.trimStart())) {
    rows = require("csv-parse/sync").parse(text, { columns: true, bom: true, skip_empty_lines: true, max_record_size: 65536, relax_column_count: true });
  } else {
    const parsed = JSON.parse(text);
    title = parsed.name || parsed.title || title;
    rows = Array.isArray(parsed) ? parsed : parsed.tracks || parsed.items || parsed.songs || parsed.playlists?.[0]?.tracks;
    if (Array.isArray(rows)) rows = rows.map((value) => value.track || value);
  }
  if (!Array.isArray(rows) || rows.length > 5e3) throw fault("UNSUPPORTED_IMPORT_FORMAT");
  const tracks = rows.map((row) => {
    const lower = Object.fromEntries(Object.entries(row || {}).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ""), value]));
    const artists = lower.artists || lower.artist || lower.artistname || lower.artistnames || "";
    const artist = Array.isArray(artists) ? artists.map((value) => value.name || value).join(", ") : String(artists);
    const url = String(lower.url || lower.trackuri || lower.trackurl || lower.uri || lower.videoid || lower.id || "");
    let id = /^[\w-]{11}$/.test(url) ? url : "";
    try {
      const u = new URL(url);
      if (["music.youtube.com", "www.youtube.com", "youtube.com"].includes(u.hostname)) id = u.searchParams.get("v") || "";
      else if (u.hostname === "youtu.be") id = u.pathname.slice(1);
    } catch {
    }
    return { title: String(lower.title || lower.name || lower.trackname || lower.songtitle || "").slice(0, 512), artist: artist.slice(0, 512), .../^[\w-]{11}$/.test(id) ? { id, videoId: id } : {}, durationSeconds: Number(lower.durationseconds || lower.lengthseconds || lower.durationms / 1e3 || lower.duration / 1e3) || void 0 };
  }).filter((track) => track.title || track.id);
  return { name: String(title).slice(0, 200), tracks };
}
async function atomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, value, { flag: "wx", mode: 384 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
module.exports = { MAX, fault, clean, pack, unpack, counters, mergeWorkspace, parseImport, atomic };
