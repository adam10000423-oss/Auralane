"use strict";
const path = require("node:path"), fs = require("node:fs");
const root = path.resolve(__dirname, "..");
require("esbuild").buildSync({ entryPoints: [path.join(__dirname, "player-icons.mjs")], bundle: true, minify: true,
  platform: "browser", target: "chrome120", format: "iife", globalName: "AuralanePlayerIcons", legalComments: "none",
  banner: { js: "/*! Lucide 1.88.0 - ISC; see player-icons.generated.LICENSE.txt */" }, outfile: path.join(root, "src/renderer/player-icons.generated.js") });
fs.copyFileSync(path.join(root, "node_modules/lucide/LICENSE"), path.join(root, "src/renderer/player-icons.generated.LICENSE.txt"));
