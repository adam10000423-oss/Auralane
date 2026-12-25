"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const D = require("./libraryData");
const { createDrive } = require("./driveSync");
const { matchTrack } = require("./sourceManager");
const NAME = /^backup-\d{13}-[a-f0-9-]{36}\.albk$/;
const DEFAULTS = { version: 1, intervalHours: 0, retain: 5, autoSync: false, clientId: "", autoDownload: false, downloadLiked: false, downloadPlaylists: [], downloadMiB: 512, explicit: "all", hideAI: false, canvas: false };
async function createLibraryExtensions({ root, vault, youtube, openExternal, emit = () => {
}, fetcher = fetch }) {
  const directory = path.join(root, "data-tools"), backups = path.join(directory, "backups"), configFile = path.join(directory, "settings.json");
  let config = { ...DEFAULTS, deviceId: crypto.randomUUID() }, snapshot = null, digest = "", disposed = false, working = false, lastError = "", importGeneration = 0;
  try {
    const saved = JSON.parse(await fs.readFile(configFile, "utf8"));
    if (saved.version === 1) config = { ...config, ...saved };
  } catch (error) {
    if (error.code !== "ENOENT") throw D.fault("DATA_SETTINGS_INVALID");
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(config.deviceId)) throw D.fault("DATA_SETTINGS_INVALID");
  await D.atomic(configFile, JSON.stringify(config));
  const secret = async () => JSON.parse(await vault.get() || "{}");
  const saveConfig = () => D.atomic(configFile, JSON.stringify(config));
  const notify = () => emit("extensions.state", { working, error: lastError, lastBackup: config.lastBackup || 0, lastSync: config.lastSync || 0 });
  const drive = createDrive({ vault, openExternal, fetcher, changed: notify });
  function attributed(value) {
    const next = structuredClone(value);
    for (const account of next.workspace.accounts) for (const record of account.data.records) record.sources = D.counters(record, config.deviceId);
    return next;
  }
  try {
    snapshot = D.clean(JSON.parse(await fs.readFile(path.join(directory, "snapshot.json"), "utf8")));
  } catch {
    snapshot = null;
  }
  async function listBackups() {
    let names;
    try {
      names = await fs.readdir(backups);
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    return Promise.all(names.filter((name) => NAME.test(name)).sort().reverse().map(async (id) => {
      const info = await fs.stat(path.join(backups, id));
      return { id, size: info.size, created: Number(id.slice(7, 20)) };
    }));
  }
  async function backup() {
    if (!snapshot) throw D.fault("BACKUP_SNAPSHOT_REQUIRED");
    const id = `backup-${Date.now()}-${crypto.randomUUID()}.albk`, password = (await secret()).backupPassword || "";
    if (password.length < 12) throw D.fault("BACKUP_PASSWORD_REQUIRED");
    await D.atomic(path.join(backups, id), await D.pack(attributed(snapshot), password, config.deviceId));
    config.lastBackup = Date.now();
    await saveConfig();
    for (const stale of (await listBackups()).slice(config.retain)) await fs.rm(path.join(backups, stale.id));
    notify();
    return { id, created: config.lastBackup };
  }
  async function sync() {
    if (!snapshot) throw D.fault("BACKUP_SNAPSHOT_REQUIRED");
    const password = (await secret()).backupPassword;
    if (!password || password.length < 12) throw D.fault("CLOUD_BACKUP_PASSWORD_REQUIRED");
    const next = structuredClone(snapshot);
    let merged = next.workspace;
    for (const file of await drive.list()) {
      if (file.name === `auralane-${config.deviceId}.albk`) continue;
      const remote = await D.unpack(await drive.download(file.id), password);
      merged = D.mergeWorkspace(merged, remote.data.workspace, config.deviceId, remote.deviceId);
    }
    next.workspace = merged;
    for (const account of next.workspace?.accounts || []) for (const record of account.data?.records || []) record.sources = D.counters(record, config.deviceId);
    await drive.upload(await D.pack(next, password, config.deviceId), config.deviceId);
    await stage(next);
    emit("extensions.listening", merged);
    config.lastSync = Date.now();
    await saveConfig();
    notify();
    return { uploaded: true, files: await drive.list() };
  }
  async function runJob(fn) {
    if (working) throw D.fault("DATA_JOB_RUNNING");
    working = true;
    lastError = "";
    notify();
    try {
      return await fn();
    } catch (error) {
      lastError = error.code || "DATA_JOB_FAILED";
      throw error;
    } finally {
      working = false;
      notify();
    }
  }
  const timer = setInterval(() => {
    if (disposed || working || !snapshot) return;
    if (config.intervalHours > 0 && Date.now() - (config.lastBackup || 0) >= config.intervalHours * 36e5) void runJob(backup).catch(() => {
    });
    else if (config.autoSync && Date.now() - (config.lastSync || 0) > 9e5) void runJob(sync).catch(() => {
    });
  }, 6e4);
  timer.unref?.();
  async function configure(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw D.fault("INVALID_DATA_SETTINGS");
    const next = { ...config };
    let password;
    for (const [key, item] of Object.entries(value)) {
      if (["autoSync", "autoDownload", "downloadLiked", "hideAI", "canvas"].includes(key)) {
        if (typeof item !== "boolean") throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "intervalHours") {
        if (![0, 6, 24, 168].includes(item)) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "retain") {
        if (!Number.isInteger(item) || item < 2 || item > 30) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "downloadMiB") {
        if (!Number.isInteger(item) || item < 128 || item > 4096) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "downloadPlaylists") {
        if (!Array.isArray(item) || item.length > 50 || item.some((id) => typeof id !== "string" || !/^[\w-]{1,160}$/.test(id))) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "explicit") {
        if (!["all", "clean", "explicit"].includes(item)) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "clientId") {
        if (typeof item !== "string" || item.length > 256 || item && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(item)) throw D.fault("INVALID_DATA_SETTINGS");
      } else if (key === "backupPassword") {
        if (typeof item !== "string" || item && (item.length < 12 || item.length > 1024)) throw D.fault("BACKUP_PASSWORD_TOO_SHORT");
        password = item;
        continue;
      } else throw D.fault("INVALID_DATA_SETTINGS");
      next[key] = item;
    }
    if (password !== void 0) await vault.set(null, JSON.stringify({ ...await secret(), backupPassword: password }));
    await D.atomic(configFile, JSON.stringify(next));
    config = next;
    return status();
  }
  async function status() {
    return { ...config, working, error: lastError, hasSnapshot: Boolean(snapshot), passwordSet: Boolean((await secret()).backupPassword), drive: await drive.status(), backups: await listBackups() };
  }
  async function stage(value) {
    const next = D.clean(value), json = JSON.stringify(next), hash = crypto.createHash("sha256").update(json).digest("hex");
    if (hash !== digest) {
      await D.atomic(path.join(directory, "snapshot.json"), json);
      snapshot = next;
      digest = hash;
    }
    return { saved: true };
  }
  async function restore(id, password) {
    if (!NAME.test(id || "")) throw D.fault("INVALID_BACKUP_ID");
    const result = await D.unpack(await fs.readFile(path.join(backups, id)), password || (await secret()).backupPassword || "");
    return { snapshot: result.data, deviceId: result.deviceId, created: result.created };
  }
  async function cloudRestore(id, password) {
    const result = await D.unpack(await drive.download(id), password || (await secret()).backupPassword || "");
    if (snapshot) result.data.workspace = D.mergeWorkspace(snapshot.workspace, result.data.workspace, config.deviceId, result.deviceId);
    return { snapshot: result.data, deviceId: result.deviceId, created: result.created, mergedListening: true };
  }
  async function matchImport(text, name) {
    const generation = ++importGeneration, parsed = D.parseImport(text, name), matched = [], unmatched = [];
    for (const [index, track] of parsed.tracks.entries()) {
      if (disposed || generation !== importGeneration) throw D.fault("IMPORT_CANCELLED");
      if (track.id) matched.push(track);
      else if (!track.title || !track.artist) unmatched.push({ ...track, reason: "Metadata incomplete" });
      else {
        try {
          const found = await youtube.search(`${track.title} ${track.artist}`, "songs"), candidates = found.tracks || [];
          const result = candidates.filter((candidate) => matchTrack({ ...track, duration: track.durationSeconds }, candidate).matches);
          if (result.length === 1) matched.push(result[0]);
          else unmatched.push({ ...track, reason: result.length ? "Ambiguous match" : "No verified match" });
        } catch {
          unmatched.push({ ...track, reason: "Search unavailable" });
        }
      }
      if (index % 5 === 0) emit("extensions.import", { done: index + 1, total: parsed.tracks.length });
    }
    return { name: parsed.name, matched, unmatched, total: parsed.tracks.length };
  }
  return {
    status,
    configure,
    stage,
    mergeListening: (local, incoming) => D.mergeWorkspace(D.clean({ version: 1, queue: [], playlists: [], workspace: local }).workspace, D.clean({ version: 1, queue: [], playlists: [], workspace: incoming }).workspace, config.deviceId, "remote"),
    backup: () => runJob(backup),
    restore,
    sync: () => runJob(sync),
    cloudRestore,
    cloudList: () => drive.list(),
    connect: async (secret2) => drive.begin(config.clientId, secret2 || ""),
    disconnect: () => drive.disconnect(),
    matchImport: (text, name) => runJob(() => matchImport(text, name)),
    cancelImport: () => {
      importGeneration++;
    },
    async exportBackup() {
      if (!snapshot) throw D.fault("BACKUP_SNAPSHOT_REQUIRED");
      const password = (await secret()).backupPassword || "";
      if (password.length < 12) throw D.fault("BACKUP_PASSWORD_REQUIRED");
      return { base64: (await D.pack(attributed(snapshot), password, config.deviceId)).toString("base64") };
    },
    async importBackup(base64, password) {
      if (typeof base64 !== "string" || base64.length > D.MAX * 1.4) throw D.fault("INVALID_BACKUP");
      const value = await D.unpack(Buffer.from(base64, "base64"), password || "");
      return { snapshot: value.data, deviceId: value.deviceId };
    },
    async dispose() {
      disposed = true;
      importGeneration++;
      clearInterval(timer);
      drive.cancel();
    }
  };
}
module.exports = { createLibraryExtensions, DEFAULTS };
