"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { ClassicLevel } = require("classic-level");
const { backupStorage } = require("./bridgeMigration");

// Chromium prefixes strings with their encoding (Latin-1 or UTF-16LE).
function decode(buf) {
  return buf[0] === 1 ? buf.subarray(1).toString("latin1") :
    buf[0] === 0 ? buf.subarray(1).toString("utf16le") : "";
}

function modified(buf) {
  if (buf?.[0] !== 8) return 0;
  let value = 0;
  for (let i=1; i<Math.min(11,buf.length); i++) {
    value += (buf[i] & 127) * 128 ** (i-1);
    if (buf[i] < 128) return value;
  }
  return 0;
}

function merge(storage, incoming) {
  for (const [key, raw] of Object.entries(backupStorage(incoming))) {
    if (!storage[key] || /^auralane:(appearance|layout|performance):?/.test(key)) {
      storage[key] = raw;
      continue;
    }
    const previous = JSON.parse(storage[key]), current = JSON.parse(raw);
    if (current && previous && typeof current==="object" && typeof previous==="object") {
      if (Array.isArray(current) && Array.isArray(previous)) {
        const known = new Set();
        storage[key] = JSON.stringify([...current,...previous].filter(v=>{
          const id = v?.id || JSON.stringify(v);
          if (known.has(id)) return false;
          known.add(id);
          return true;
        }));
      } else if (!Array.isArray(current) && !Array.isArray(previous)) {
        storage[key] = JSON.stringify({...previous,...current});
      }
    }
  }
}

// Each Electron launch used a new loopback port. Read only Auralane keys from
// this app's own profile, never open the live Chromium database with LevelDB.
async function readBrowserRecords(source, live) {
  const dir = path.join(source,"Local Storage","leveldb");
  const stat = await fs.lstat(dir).catch(e=>{ if(e.code!=="ENOENT") throw e; });
  if (!stat) return backupStorage(live);
  if (!stat.isDirectory() || !(await fs.lstat(path.dirname(dir))).isDirectory()) throw new Error("Invalid storage directory");
  const copy = await fs.mkdtemp(path.join(source,"migration-temp-"));
  let db;
  try {
    for (const name of await fs.readdir(dir)) {
      if (!/^(?:CURRENT|MANIFEST-\d+|\d+\.(?:log|ldb|sst))$/.test(name)) continue;
      const from = path.join(dir,name);
      if (!(await fs.lstat(from)).isFile()) throw new Error("Invalid database file");
      await fs.copyFile(from,path.join(copy,name),fs.constants.COPYFILE_EXCL);
    }
    db = new ClassicLevel(copy,{ createIfMissing:false,keyEncoding:"buffer",valueEncoding:"buffer" });
    await db.open();
    const storage = {};
    const origins = [];
    for await (const [key,value] of db.iterator({gte:Buffer.from("META:"),lt:Buffer.from("META;")})) {
      const origin = key.subarray(5).toString();
      if (/^(?:http:\/\/127\.0\.0\.1:\d{1,5}|file:\/\/)$/.test(origin)) origins.push({origin,time:modified(value)});
    }
    for (const {origin} of origins.sort((a,b)=>a.time-b.time)) {
      const prefix = Buffer.from("_"+origin+"\0");
      const end = Buffer.from("_"+origin+"\x01");
      for await (const [k,v] of db.iterator({gte:prefix,lt:end})) {
        const key = decode(k.subarray(prefix.length));
        if (key.startsWith("auralane:")) merge(storage,{[key]:decode(v)});
      }
    }
    merge(storage,live);
    return storage;
  } finally {
    await db?.close().catch(()=>{});
    // Only remove the private directory created by mkdtemp above.
    if (path.dirname(copy)===source && path.basename(copy).startsWith("migration-temp-")) await fs.rm(copy,{recursive:true,force:true});
  }
}

module.exports = {readBrowserRecords};
