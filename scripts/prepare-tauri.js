"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const esbuild = require("esbuild");
const root = path.resolve(__dirname, "..");

async function prepare() {
  require("./build-hls");
  if (process.platform !== "win32") throw new Error("The Windows runtime must be packaged on Windows.");
  const web = path.join(root, ".tauri-web");
  const service = path.join(root, ".tauri-service");
  await fs.mkdir(web, { recursive: true });
  await fs.mkdir(service, { recursive: true });
  await fs.cp(path.join(root, "src/renderer"), web, { recursive: true });
  const testMeter=path.join(web,"__mix_test_meter.js");
  if(process.argv.includes("--test-audio-meter"))await fs.copyFile(path.join(root,"scripts/fixtures/mix-audio-meter.js"),testMeter);
  else await fs.rm(testMeter,{force:true});
  // The renderer includes its own icon. Do not embed design originals or macOS assets.
  for (const name of ["auralane-icon-source.png", "auralane-icon.icns", "auralane-icon.ico", "auralane-icon.png"]) {
    await fs.rm(path.join(web, "assets", name), { force: true });
  }
  // Only the staged copy changes transport; Electron retains its original local server.
  const appFile = path.join(web, "app.js");
  const appSource = await fs.readFile(appFile, "utf8");
  const localAudio = '`${window.location.origin}/local-music-audio/${encodeURIComponent(track.id)}`';
  if (appSource.split(localAudio).length !== 4) throw new Error("Local audio transport contract changed; review Tauri staging.");
  let stagedApp = appSource.replaceAll(localAudio, `(track.streamUrl || ${localAudio})`);
  const thumbnailCheck = '/^(https:|data:|blob:|auralane-cache:)/i.test(url)';
  if (!stagedApp.includes(thumbnailCheck)) throw new Error("Thumbnail transport contract changed; review Tauri staging.");
  stagedApp = stagedApp.replace(thumbnailCheck, `(${thumbnailCheck} || globalThis.AuralaneNativeMedia.isLocal(url))`);
  for (const name of ["setupMediaSession", "updateMediaSession"]) {
    const declaration = `function ${name}() {`;
    if (!stagedApp.includes(declaration)) throw new Error("Media session contract changed; review Tauri staging.");
    stagedApp = stagedApp.replace(declaration, declaration + '\n  if (window.__TAURI__) { syncMiniPlayerSoon(); return; }');
  }
  const webPlayback = 'els.embedPlayer.src = `https://music.youtube.com/watch?v=${encodeURIComponent(track.id)}`;';
  const webStop = 'els.embedPlayer.src = "about:blank";';
  if (!stagedApp.includes(webPlayback) || !stagedApp.includes(webStop)) throw new Error("Web playback contract changed; review Tauri staging.");
  stagedApp = stagedApp.replace(webPlayback, 'els.embedShell.classList.add("hidden"); void window.__TAURI__.core.invoke("dispatch", { channel: "web-player:open", args: [{ videoId: track.id }] }).catch(error => { stopEmbedPlayer(); state.playing = false; state.playbackMode = "idle"; renderNow(); toast(String(error), true); });');
  stagedApp = stagedApp.replace(webStop, webStop + '\n  void window.__TAURI__.core.invoke("dispatch", { channel: "web-player:close", args: [] }).catch(console.error);');
  await fs.writeFile(appFile, stagedApp);
  const performanceFile = path.join(web, "performanceTools.js");
  let performanceSource = await fs.readFile(performanceFile, "utf8");
  const artworkValidation = 'if(/^\\/artwork-video\\/[a-f0-9-]{36}$/.test(value.trim()))return value.trim();';
  if (!performanceSource.includes(artworkValidation)) throw new Error("Artwork URL validation contract changed; review Tauri staging.");
  performanceSource = performanceSource.replace(artworkValidation, artworkValidation + '\n    if(globalThis.AuralaneNativeMedia.isLocal(value.trim()))return value.trim();');
  performanceSource = performanceSource.replaceAll('settings.artworkUrl.startsWith("/artwork-video/")', '(settings.artworkUrl.startsWith("/artwork-video/") || globalThis.AuralaneNativeMedia.isLocal(settings.artworkUrl))');
  performanceSource = performanceSource.replaceAll('valid.startsWith("/artwork-video/")', '(valid.startsWith("/artwork-video/") || globalThis.AuralaneNativeMedia.isLocal(valid))');
  const downloadedCheck = '/^\\/artwork-video\\/[a-f0-9-]{36}$/.test(local?.url||"")';
  if (!performanceSource.includes(downloadedCheck)) throw new Error("Downloaded artwork contract changed; review Tauri staging.");
  performanceSource = performanceSource.replace(downloadedCheck, `(${downloadedCheck} || globalThis.AuralaneNativeMedia.isLocal(local?.url))`);
  await fs.writeFile(performanceFile, performanceSource);
  const cardFile = path.join(web, "lyricsCard.js");
  let card = await fs.readFile(cardFile, "utf8");
  const copy = 'await root.navigator.clipboard.write([new root.ClipboardItem({ "image/png": png })]);';
  if (!card.includes(copy)) throw new Error("Lyrics image clipboard contract changed; review Tauri staging.");
  card = card.replace(copy, 'await root.__TAURI__.core.invoke("dispatch", { channel: "image:copy", args: [{ bytes: Array.from(new Uint8Array(await png.arrayBuffer())) }] });');
  const download = 'const url = URL.createObjectURL(await blob()), anchor = doc.createElement("a");';
  if (!card.includes(download)) throw new Error("Lyrics download contract changed; review Tauri staging.");
  card = card.replace(download, 'await root.__TAURI__.core.invoke("dispatch", { channel: "image:save", args: [{ bytes: Array.from(new Uint8Array(await (await blob()).arrayBuffer())), name: model.title.replace(/[\\\\/:*?"<>|]+/g, "_") + "-lyrics.png" }] }); return; ' + download);
  await fs.writeFile(cardFile, card);
  await fs.copyFile(path.join(root, "src/tauri/window-controls.js"), path.join(web, "tauri-window-controls.js"));
  await fs.copyFile(path.join(root, "src/tauri/window-controls.css"), path.join(web, "tauri-window-controls.css"));
  await fs.copyFile(path.join(root, "src/tauri/native-media.js"), path.join(web, "tauri-native-media.js"));
  await esbuild.build({
    entryPoints: [path.join(root, "src/preload.js")], bundle: true, platform: "browser",
    outfile: path.join(web, "tauri-preload.js"),
    plugins: [{ name: "tauri-ipc", setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(root, "src/tauri/electron-adapter.js") }));
    } }]
  });
  for (const filename of ["index.html", "tray.html"]) {
    const file = path.join(web, filename);
    let html = await fs.readFile(file, "utf8");
    html = html.replace("<head>", '<head>\n  <script src="tauri-native-media.js"></script>\n  <script src="tauri-preload.js"></script>');
    if (filename === "index.html") html = html.replace("</head>", '<link rel="stylesheet" href="tauri-window-controls.css">\n<script defer src="tauri-window-controls.js"></script>\n</head>');
    await fs.writeFile(file, html);
  }
  await esbuild.build({
    entryPoints: [path.join(root, "src/tauri/service.js")], bundle: true, platform: "node",
    target: "node24", minify: true, outfile: path.join(service, "service.cjs"), external: ["electron"]
  });
  await esbuild.build({
    entryPoints: [path.join(root,"src/tauri/upgrade.js")], bundle:true, platform:"node",
    target:"node24", minify:true, outfile:path.join(service,"upgrade.cjs"),
    plugins:[{ name:"leveldb-native", setup(build) {
      build.onResolve({filter:/^node-gyp-build$/},()=>({path:"level-binding",namespace:"bridge"}));
      build.onLoad({filter:/.*/,namespace:"bridge"},()=>({contents:'module.exports = () => require("node:module").createRequire(__filename)("./classic-level.node");'}));
    }}]
  });
  const levelRoot = path.dirname(require.resolve("classic-level"));
  await fs.copyFile(path.join(levelRoot,"prebuilds/win32-x64/classic-level.node"),path.join(service,"classic-level.node"));
  await fs.copyFile(path.join(levelRoot,"LICENSE"),path.join(service,"CLASSIC-LEVEL-LICENSE.txt"));
  await esbuild.build({entryPoints:[path.join(root,"src/main/automixModelWorker.js")],bundle:true,platform:"node",target:"node24",minify:true,outfile:path.join(service,"automixModelWorker.cjs")});
  await fs.copyFile(path.join(root,"src/main/automix-models.NOTICE.txt"),path.join(service,"automix-models.NOTICE.txt"));
  const recognitionRoot = path.dirname(require.resolve("shazamio-core"));
  const castRoot = path.dirname(require.resolve("castv2"));
  await fs.copyFile(path.join(castRoot, "lib/cast_channel.proto"), path.join(service, "cast_channel.proto"));
  const notices = ["@jlaramie/chromecast-client/LICENSE.md", "csv-parse/LICENSE", "multicast-dns/LICENSE", "protobufjs/LICENSE", "fast-xml-parser/LICENSE", "fft.js/README.md"];
  for (const name of notices) await fs.copyFile(path.join(root, "node_modules", name), path.join(service, name.replaceAll("/", "-").replace("@", "") + ".txt"));
  await fs.copyFile(path.join(recognitionRoot, "shazamio-core_bg.wasm"), path.join(service, "shazamio-core_bg.wasm"));
  await fs.copyFile(path.join(recognitionRoot, "../LICENSE"), path.join(service, "SHAZAMIO-LICENSE.txt"));
  const electronRoot = path.dirname(require("electron"));
  const runtime = path.join(service, "runtime");
  const executable = path.join(electronRoot, "electron.exe");
  const helper = path.join(runtime, "auralane-helper.exe");
  async function digest(file) {
    const hash = require("node:crypto").createHash("sha256");
    for await (const chunk of require("node:fs").createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
  }
  const sameRuntime = await digest(executable) === await digest(helper).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (process.argv.includes("--reuse-runtime")) {
    if (!sameRuntime) throw new Error("Existing runtime differs; close Auralane and prepare normally.");
  } else {
    await fs.mkdir(runtime, { recursive: true });
    if (!sameRuntime) await fs.copyFile(executable, helper);
    await fs.cp(electronRoot, runtime, { recursive: true, filter: file => {
      const relative = path.relative(electronRoot, file).replaceAll("\\", "/");
      return !["version", "electron.exe"].includes(relative) && (!relative.startsWith("locales/") || relative === "locales/en-US.pak");
    } });
  }
  await fs.rm(path.join(runtime, "electron.exe"), { force: true });
  const auxiliary = path.join(service, "auxiliary");
  await fs.mkdir(auxiliary, { recursive: true });
  for (const filename of ["mini.html", "mini.css", "mini.js", "lyrics.html", "lyrics.js", "auxiliaryLight.css", "lyricColors.css", "lyricColors.js", "i18n.generated.js"]) {
    await fs.copyFile(path.join(root, "src/renderer", filename), path.join(auxiliary, filename));
  }
  for (const filename of ["mini.html", "lyrics.html"]) {
    const file = path.join(auxiliary, filename);
    const html = await fs.readFile(file, "utf8");
    await fs.writeFile(file, html.replace(/<head>/i, '<head>\n<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' https: http://127.0.0.1:* data: blob:; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'">'));
  }
  for (const name of ["auxiliary-host", "auxiliary-preload"]) {
    await esbuild.build({ entryPoints: [path.join(root, "src/tauri", name + ".js")], bundle: true, platform: "node", target: "node24", outfile: path.join(service, name + ".cjs"), external: ["electron"] });
  }
  await fs.copyFile(path.join(root, "src/assets/auralane-icon.ico"), path.join(service, "auralane-icon.ico"));
  for (const filename of ["mini.html", "mini.css", "mini.js", "lyrics.html", "lyrics.js", "auxiliaryLight.css"]) await fs.rm(path.join(web, filename), { force: true });
  // Remove only superseded generated payloads, never profiles or user-selected files.
  for (const filename of ["auralane-node.exe", "NODE-LICENSE.txt"]) await fs.rm(path.join(service, filename), { force: true });
  console.log("Prepared Tauri main UI and original Electron auxiliary pages. One shared Electron/Node runtime; no standalone Node payload.");
}
if (require.main === module) prepare().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { prepare };
