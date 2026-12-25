"use strict";

// Called locally by the Windows installer, before the new player opens its store.
const fs = require("node:fs/promises");
const path = require("node:path");
const { migrate, backupStorage } = require("../main/bridgeMigration");
const { readBrowserRecords } = require("../main/bridgeRecords");

async function read(file, fallback) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 64 * 1024 ** 2) throw Error("Invalid import file");
    return JSON.parse(await fs.readFile(file,"utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}

async function upgrade({source, target}) {
  const info = await fs.lstat(source).catch(e=>{ if (e.code!=="ENOENT") throw e; });
  if (!info) return;
  if (!info.isDirectory()) throw Error("Unsafe Electron profile");
  const state = await read(path.join(source,"metromusic-state.json"),{});
  const snapshot = await readBrowserRecords(source,{});
  const result = await migrate({source,target,state,snapshot,checkClosed:async()=>{}});
  // Keep the old installation when references cannot be validated.
  if (result.skipped) throw Error("Incomplete import");
  const next = await read(path.join(target,"preview-state.json"),null);
  if (!next || !Array.isArray(next.queue)) throw Error("Invalid profile");
  const pending = path.join(target,"pending-electron.json");
  if (result.backup) {
    const backup = await read(result.backup,null);
    if (backup?.format !== "auralane-backup") throw Error("Invalid browser data");
    const storage = backupStorage(backup.storage);
    const tmp = pending + ".tmp-" + require("node:crypto").randomUUID();
    await fs.writeFile(tmp, JSON.stringify(storage),{flag:"wx"});
    await fs.rename(tmp,pending);
  }
  return result;
}

if (require.main === module) {
  const root = process.env.APPDATA;
  if (!root || !path.isAbsolute(root)) throw Error("Missing user profile");
  upgrade({source:path.join(root,"Auralane"),target:path.join(root,"com.auralane.tauri.preview")})
    .catch(()=>{ console.error("Local import did not finish. Keep the previous player."); process.exitCode=1; });
}
module.exports = {upgrade};
