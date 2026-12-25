"use strict";
const { chromium } = require("playwright-core");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { spawn, execFile } = require("node:child_process");
const { createService } = require("../src/tauri/service");

async function launchFixture({ video = process.argv.includes("--video"), dj = false, beforeLaunch, captureErrors = false, port=Number(process.env.AURALANE_TEST_CDP_PORT)||9423 } = {}) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (response.ok) throw new Error("Close the existing debug Tauri instance before running the isolated native test");
  } catch (error) { if (error.message.startsWith("Close the existing")) throw error; }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "auralane-native-test-"));
  const music = path.join(directory, "music");
  await fs.mkdir(music);
  const rate = 16000, samples = rate * 10, wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i / rate * Math.PI * 880) * 1000), 44 + i * 2);
  await fs.writeFile(path.join(music, "Native audio test.wav"), wav);
  if (dj) for (const bpm of [120, 124]) {
    const count = rate * 65, clip = Buffer.alloc(44 + count * 2); wav.copy(clip, 0, 0, 44);
    clip.writeUInt32LE(clip.length - 8, 4); clip.writeUInt32LE(count * 2, 40);
    for (let i = 0; i < count; i++) {
      const seconds = i / rate, phase = seconds % (60 / bpm);
      const sample = phase < .06 ? .9 : Math.sin(seconds * Math.PI * 440) * .01;
      clip.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
    }
    await fs.writeFile(path.join(music, `DJ ${bpm}.wav`), clip);
  }
  const service = createService({ dataDirectory: directory });
  try {
    await service.dispatch("native:import-folder", [music]);
    const artwork = await service.dispatch("native:import-artwork", [path.resolve(__dirname, video ? "../docs/screenshots/15-liquid-glass-demo.mp4" : "../src/assets/auralane-icon.png")]);
    await fs.writeFile(path.join(directory, "preview-state.json"), JSON.stringify({ queue: [], preferences: { workspaceProfiles: {
      guest: { material: "glass", colorScheme: "dark", volume: .42, glassTransparency: 55,
        performance: { video: true, artworkUrl: artwork.url, artworkName: artwork.name } }
    } }, session: null, lyrics: {} }));
  } finally { await service.close(); }
  if(process.env.AURALANE_MODEL_TEST_CACHE){
    const {VERSION}=require('../src/main/automixModelAssets'),source=path.resolve(process.env.AURALANE_MODEL_TEST_CACHE),target=path.join(directory,'automix-analysis',VERSION);await fs.mkdir(target,{recursive:true});
    for(const name of (await fs.readdir(source)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name)).slice(0,120)){
      const file=path.join(source,name),data=JSON.parse(await fs.readFile(file,'utf8'));if(data.version!==VERSION||!Array.isArray(data.beats)||!Array.isArray(data.vocals))throw Error('Invalid isolated model evidence cache');await fs.copyFile(file,path.join(target,name));
    }
  }
  if (beforeLaunch) await beforeLaunch(directory);
  let errors = "";
  const child = spawn(path.resolve(__dirname, "../src-tauri/target/debug/auralane-tauri-preview.exe"), [], {
    cwd: path.resolve(__dirname, ".."), env: { ...process.env, AURALANE_TAURI_TEST_DATA: directory,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` }, stdio: captureErrors ? ["ignore", "ignore", "pipe"] : "ignore"
  });
  child.stderr?.on("data", chunk => { errors = (errors + chunk).slice(-6000); });
  const exited = new Promise(resolve => child.once("exit", resolve));
  let closing;
  function close(){
    if(closing)return closing;
    closing=(async()=>{
      if(child.exitCode===null&&process.platform==="win32")await new Promise(resolve=>execFile("taskkill",["/PID",String(child.pid),"/T","/F"],resolve));
      if(child.exitCode===null)child.kill();
      await exited;child.stderr?.destroy();
    })();
    return closing;
  }
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error("Native test process exited before WebView2 started");
    try { if ((await fetch(`http://127.0.0.1:${port}/json/list`)).ok) return { child, exited, directory, close, errors: () => errors }; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await close();
  throw new Error("Native test window did not expose its debug endpoint");
}

async function main() {
  const fixture = process.argv.includes("--launch") ? await launchFixture() : null;
  let browser, page;
  try {
    browser = await chromium.connectOverCDP(process.env.AURALANE_NATIVE_CDP || "http://127.0.0.1:9423");
    for (let i = 0; i < 60; i++) {
      page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith("http://tauri.localhost"));
      if (page) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.ok(page, "Run the debug Tauri executable with WebView2 remote debugging first");
    await page.waitForFunction(() => window.metro && document.querySelector(".player"), { timeout: 30000 });
    const snapshot = await page.evaluate(async () => ({
      title: document.title, url: location.href,
      status: document.querySelector("#homeStatus")?.textContent,
      controls: document.querySelectorAll(".tauri-window-controls button").length,
      frozen: Object.isFrozen(window.metro),
      queueCount: (await window.metro.getQueue()).length,
      localTrackCount: (await window.metro.localMusic()).tracks.length,
      update: await window.metro.updateStatus()
    }));
    assert.equal(snapshot.controls, 3);
    assert.equal(snapshot.frozen, true);
    assert.equal(typeof snapshot.queueCount, "number");
    assert.equal(typeof snapshot.localTrackCount, "number");
    if (fixture) {
      assert.equal(snapshot.localTrackCount, 1);
      const video = process.argv.includes("--video");
      await page.waitForFunction(video => {
        const image = document.querySelector("#mediaBackground img"), clip = document.querySelector("#mediaBackground video");
        return document.body.dataset.material === "glass" && (video ? clip?.videoWidth > 0 && clip.currentTime > .1 : image?.naturalWidth > 0);
      }, video, { timeout: 30000 });
      snapshot.glassAndBackground = true;
      snapshot.backgroundKind = video ? "video" : "image";
      assert.ok(Math.abs(await page.evaluate(() => document.querySelector("#audio").volume) - .42) < .001, "Saved volume was not restored");
      await page.evaluate(async () => {
        document.querySelector("#audio").muted = true;
        const library = await window.metro.localMusic();
        await playTrack(library.tracks[0]);
      });
      await page.waitForFunction(() => { const audio = document.querySelector("#audio"); return audio.currentTime > .25 && !audio.paused && audio.readyState >= 2; }, { timeout: 15000 });
      snapshot.localPlayback = await page.evaluate(() => {
        const audio = document.querySelector("#audio"); audio.pause();
        return { currentTime: audio.currentTime, duration: audio.duration, error: audio.error?.code || null };
      });
      assert.equal(snapshot.localPlayback.error, null);
      console.log("Native local audio decoded and playback time advanced.");
      snapshot.auxiliaryEngine = "Electron; verified by test-tauri-electron-auxiliary.js";
      await page.evaluate(async () => {
        const preferences = await window.metro.getPreferences();
        await window.metro.setPreference({ key: "workspace", account: preferences.workspaceAccount, value: { ...preferences.workspace, volume: .37 } });
      });
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.material === "glass" && Math.abs(document.querySelector("#audio")?.volume - .37) < .001, { timeout: 30000 });
      snapshot.settingsReload = true;
    }
    await page.screenshot({ path: path.join(os.tmpdir(), "auralane-tauri-native-main.png") });
    console.log(JSON.stringify({ native: true, ...snapshot }, null, 2));
  } finally {
    if (fixture && page && !page.isClosed()) await page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "app:close-window", args: [] })).catch(() => {});
    await browser?.close();
    if (fixture) await fixture.close();
    if (fixture && path.dirname(path.resolve(fixture.directory)) === path.resolve(os.tmpdir()) && path.basename(fixture.directory).startsWith("auralane-native-test-")) {
      await fs.rm(fixture.directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(error => console.warn("Temporary WebView profile is still locked:", error.code));
    }
  }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { launchFixture };
