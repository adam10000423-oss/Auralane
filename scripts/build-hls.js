"use strict";
const fs=require("node:fs"),path=require("node:path");
const source=require.resolve("hls.js/dist/hls.min.js"),directory=path.dirname(path.dirname(source));
fs.copyFileSync(source,path.resolve(__dirname,"../src/renderer/hls.generated.js"));
fs.copyFileSync(path.join(directory,"LICENSE"),path.resolve(__dirname,"../src/renderer/hls.generated.LICENSE.txt"));
console.log(`Lazy HLS engine: ${fs.statSync(source).size} bytes; no source maps or native codecs bundled.`);
