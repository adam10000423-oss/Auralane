"use strict";
// electron-winstaller only needs track() and callback-style mkdir(). Never glob temporary paths.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const owned = new Set();
let tracking = false, registered = false;
function track(value = true) {
  tracking = Boolean(value);
  if (!registered) {
    registered = true;
    process.once("exit", () => {
      for (const directory of owned) {
        try { fs.rmSync(directory, { recursive: true, force: true }); } catch {}
      }
    });
  }
  return module.exports;
}
function mkdir(affix, callback) {
  if (typeof affix === "function") { callback = affix; affix = undefined; }
  const options = typeof affix === "string" ? { prefix: affix } : affix || {};
  const prefix = options.prefix || "auralane-winstaller-";
  if (typeof prefix !== "string" || path.basename(prefix) !== prefix || /[\\/\0]/.test(prefix)) {
    return process.nextTick(callback, new Error("Invalid temporary-directory prefix"));
  }
  fs.mkdtemp(path.join(options.dir || os.tmpdir(), prefix), (error, directory) => {
    if (!error && tracking) owned.add(directory);
    callback(error, directory);
  });
}
module.exports = { track, mkdir };
