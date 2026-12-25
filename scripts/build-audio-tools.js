"use strict";
const path = require("node:path");
const fs = require("node:fs");
const result = require("esbuild").buildSync({ stdin: { contents: 'export { guess } from "web-audio-beat-detector";', resolveDir: path.resolve(__dirname, "..") },
  bundle: true, format: "iife", globalName: "AuralaneBeatDetector", platform: "browser", target: "chrome120", minify: true,
  metafile: true, banner: { js: "/*! Third-party notices: audio-tools.generated.LICENSE.txt */" },
  legalComments: "inline", outfile: path.resolve(__dirname, "../src/renderer/audio-tools.generated.js") });
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.includes("node_modules/")) continue;
  let directory = path.dirname(path.resolve(input));
  while (!fs.existsSync(path.join(directory, "package.json")) && path.dirname(directory) !== directory) directory = path.dirname(directory);
  packages.add(directory);
}
const notices = [...packages].sort().map(directory => {
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
  const file = fs.readdirSync(directory).find(name => /^licen[cs]e(?:\.md|\.txt)?$/i.test(name));
  if (!file) throw new Error(`Missing bundled license for ${pkg.name}`);
  return `${pkg.name} ${pkg.version}\n${"=".repeat(60)}\n${fs.readFileSync(path.join(directory, file), "utf8")}`;
});
fs.writeFileSync(path.resolve(__dirname, "../src/renderer/audio-tools.generated.LICENSE.txt"), notices.join("\n\n"));

require("esbuild").buildSync({ stdin: { contents: 'export { SoundTouchNode } from "@soundtouchjs/audio-worklet";', resolveDir: path.resolve(__dirname, "..") },
  bundle: true, format: "iife", globalName: "AuralaneMixAudio", platform: "browser", target: "chrome120",
  legalComments: "inline", outfile: path.resolve(__dirname, "../src/renderer/automix-audio.generated.js") });
fs.copyFileSync(require.resolve("@soundtouchjs/audio-worklet/processor"), path.resolve(__dirname, "../src/renderer/automix-processor.generated.js"));
const soundtouchPackages = ["audio-worklet", "core", "worklet-base", "interpolation-strategy-lanczos"];
const soundtouchNotices = soundtouchPackages.map(name => {
  const directory = path.resolve(__dirname, "../node_modules/@soundtouchjs", name);
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
  return `${pkg.name} ${pkg.version}\nUnmodified source: https://github.com/cutterbl/SoundTouchJS/tree/v${pkg.version}/packages/${name}\n${fs.readFileSync(path.join(directory, "LICENSE"), "utf8")}`;
});
fs.writeFileSync(path.resolve(__dirname, "../src/renderer/automix-audio.generated.LICENSE.txt"), soundtouchNotices.join("\n\n"));
require("./build-hls");
