"use strict";
const { chromium } = require("playwright-core");
const { launchFixture } = require("./test-tauri-native");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

async function updaterFixture(directory) {
  const artifact = path.join(directory, "signed-update-fixture.bin"), key = path.join(directory, "test-only-signing.key");
  const cli = path.resolve(__dirname, "../node_modules/@tauri-apps/cli/tauri.js");
  await fs.writeFile(artifact, Buffer.from("Auralane signed download test. This is deliberately NOT an installer."));
  const run = args => {
    try { execFileSync(process.execPath, [cli, ...args], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, CI: "true", TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }, stdio: "pipe" }); }
    catch { throw new Error("Test-only update signing failed"); }
  };
  run(["signer", "generate", "--ci", "--write-keys", key]);
  run(["signer", "sign", "--private-key-path", key, "--app-version", "1.1.1", artifact]);
  const pubkey = (await fs.readFile(key + ".pub", "utf8")).trim(), signature = (await fs.readFile(artifact + ".sig", "utf8")).trim();
  const bytes = await fs.readFile(artifact);
  let mode = "valid", base;
  const server = http.createServer((request, response) => {
    if (request.url === "/latest.json") {
      const platform = { signature, url: base + "/fixture.bin" };
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ version: mode === "old" ? "1.0.0" : mode === "version-mismatch" ? "9.9.9" : "1.1.1",
        notes: "Signed native update fixture", pub_date: "2026-12-04T00:00:00Z",
        platforms: { "windows-x86_64": platform, "windows-x86_64-nsis": platform } }));
    } else {
      const content = Buffer.from(bytes); if (mode === "tampered") content[0] ^= 1;
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": content.length }); response.end(content);
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await fs.writeFile(path.join(directory, "test-updater.json"), JSON.stringify({ pubkey, endpoint: base + "/latest.json" }));
  return { server, setMode: value => { mode = value; }, digest: crypto.createHash("sha256").update(bytes).digest("hex") };
}

async function main() {
  let update, fixture, browser;
  try {
    fixture = await launchFixture({ video: true, dj: true, beforeLaunch: async directory => { update = await updaterFixture(directory); } });
    browser = await chromium.connectOverCDP("http://127.0.0.1:9423");
    let page;
    for (let attempt = 0; attempt < 60; attempt++) {
      page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith("http://tauri.localhost") && !/\/(mini|lyrics)\.html/.test(page.url()));
      if (page) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.ok(page);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.waitForFunction(() => window.metro && state.musicVideo && state.automix, { timeout: 45000 });
    await page.waitForFunction(() => document.querySelector("#mediaBackground video")?.videoWidth > 0, { timeout: 30000 });

    await page.waitForFunction(async () => (await window.metro.updateStatus()).availableRelease?.version === "1.1.1", { timeout: 20000 });
    assert.equal((await page.evaluate(async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await window.metro.downloadUpdate(false); }
        catch (error) {
          if (attempt >= 40 || !/An update operation is already running/.test(String(error))) throw error;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    })).downloaded, true);
    const cache = path.join(fixture.directory, "verified-update.bin");
    const hash = async () => crypto.createHash("sha256").update(await fs.readFile(cache)).digest("hex");
    assert.equal(await hash(), update.digest);
    update.setMode("tampered");
    const tamper = await page.evaluate(async () => { try { await window.metro.downloadUpdate(false); return "accepted"; } catch (error) { return String(error); } });
    assert.notEqual(tamper, "accepted"); assert.match(tamper, /signature|verify|verification/i); assert.equal(await hash(), update.digest);
    update.setMode("version-mismatch"); await page.evaluate(() => window.metro.checkForUpdates("adam10000423-oss/Auralane"));
    const mismatch = await page.evaluate(async () => { try { await window.metro.downloadUpdate(false); return "accepted"; } catch (error) { return String(error); } });
    assert.notEqual(mismatch, "accepted");
    update.setMode("old");
    assert.equal((await page.evaluate(() => window.metro.checkForUpdates("adam10000423-oss/Auralane"))).availableRelease, null);
    while (await page.locator(".startup-update-dialog[open]").count()) await page.locator(".startup-update-dialog[open] .startup-update-close").last().click();
    console.log("Native updater: startup check, signed download, tamper rejection, signed-version mismatch and downgrade rejection passed. Installer execution intentionally not performed.");

    await page.evaluate(async () => {
      const library = await window.metro.localMusic(), track = library.tracks.find(track => /Native audio test/.test(track.title));
      const audio = new Audio(); document.body.append(audio); audio.volume = .02; audio.src = track.streamUrl; await audio.play(); audio.currentTime = 2;
      const state = { settings: { language: "en" }, currentTrack: { id: "fixturemv01", title: "MV fixture", artist: "Auralane" } };
      window.featureAudio = audio;
      window.featureMV = AuralaneMusicVideo.init({ audio, state, isExpanded: () => true, controls: document.createElement("div"), container: document.querySelector(".main"),
        setIconButton, toast: message => { window.featureMVError = message; },
        resolve: async () => ({ streamUrl: track.streamUrl, videoStreamUrl: document.querySelector("#mediaBackground video").currentSrc, musicVideoId: "fixturemv01" }) });
      await featureMV.switchMode("video");
    });
    await page.waitForFunction(() => featureMV.getState().videoWidth > 0 && !featureMV.getState().paused && featureAudio.currentTime > 2.2, { timeout: 15000 });
    await page.evaluate(() => featureAudio.pause());
    await page.waitForFunction(() => featureMV.getState().paused);
    await page.evaluate(() => { featureAudio.currentTime = 3; });
    await page.waitForFunction(() => Math.abs(featureMV.getState().position - 3) < .2);
    await page.evaluate(() => featureMV.switchMode("song"));
    assert.equal(await page.evaluate(() => featureMV.getState().mode), "song");
    assert.ok(Math.abs(await page.evaluate(() => featureAudio.currentTime) - 3) < .2);
    await page.evaluate(() => { featureMV.destroy(); featureAudio.pause(); featureAudio.remove(); });
    console.log("Native MV: actual video decode, synchronized play/pause/seek and return to Song at the same position passed.");
    const restored = await page.evaluate(async () => {
      const library = await window.metro.localMusic(), track = library.tracks.find(track => /Native audio test/.test(track.title));
      const audio = new Audio(), requests = [], settings = { settings: { language: "en" }, currentTrack: { id: "fixturemv01", title: "Restored MV" }, playbackMode: "idle", restoredPlaybackTime: 3 };
      document.body.append(audio);
      const mv = AuralaneMusicVideo.init({ audio, state: settings, controls: document.createElement("div"), container: document.querySelector(".main"), setIconButton,
        resolve: async payload => { requests.push(payload.mediaType); return { streamUrl: track.streamUrl, videoStreamUrl: document.querySelector("#mediaBackground video").currentSrc }; } });
      await mv.switchMode("video");
      const result = { position: audio.currentTime, playbackMode: settings.playbackMode, requests, paused: audio.paused };
      await mv.switchMode("song"); result.songPosition = audio.currentTime; mv.destroy(); audio.pause(); audio.remove(); return result;
    });
    assert.ok(Math.abs(restored.position - 3) < .2 && Math.abs(restored.songPosition - 3) < .2); assert.equal(restored.playbackMode, "direct");
    assert.deepEqual(restored.requests, ["video", "song"]); assert.equal(restored.paused, true);

    const analysisProbe = await page.evaluate(async () => {
      const library = await window.metro.localMusic(), track = library.tracks.find(track => track.title === "DJ 120");
      const context = new OfflineAudioContext(1, 1, 24000), response = await fetch(track.streamUrl), bytes = await response.arrayBuffer();
      const buffer = await context.decodeAudioData(bytes);
      const worker = await new Promise(resolve => {
        const url = URL.createObjectURL(new Blob(['postMessage("ready")'], { type: "application/javascript" }));
        let instance;
        const timer = setTimeout(() => done("timeout"), 3000);
        function done(result) { clearTimeout(timer); instance?.terminate(); URL.revokeObjectURL(url); resolve(result); }
        try { instance = new Worker(url); instance.onmessage = () => done("ready"); instance.onerror = () => done("worker-error"); } catch (error) { done(error.name); }
      });
      const beat = await Promise.race([AuralaneBeatDetector.guess(buffer, 0, 14).then(result => ({ bpm: result.bpm, offset: result.offset })).catch(error => ({ error: error.name })), new Promise(resolve => setTimeout(() => resolve({ error: "timeout" }), 6500))]);
      return { worker, beat, decoded: buffer.duration };
    });
    console.log("Native beat detector probe", analysisProbe);
    await page.evaluate(() => state.performanceTools?.loadSettings({ ...state.performanceTools.getSettings(), video: false }));

    await page.evaluate(async () => {
      const library = await window.metro.localMusic(), tracks = [120,124].map(bpm => library.tracks.find(track => track.title === `DJ ${bpm}`));
      if (tracks.some(track => !track)) throw new Error("DJ fixture tracks missing");
      state.settings.automixMode = "dj"; state.settings.crossfadeSeconds = 8;
      state.settings.smartQueue = false; state.settings.skipSilence = false; state.settings.dspSpeed = 1;
      await setQueue(tracks, { source: { type: "local-music", title: "DJ fixture", continuations: [] } });
      await playTrack(tracks[0]); document.querySelector("#audio").volume = .04;
      window.featureMixAnalyser = audioCtx.createAnalyser(); window.featureMixSilent = audioCtx.createGain(); featureMixSilent.gain.value = 0;
      eqNodes[0].connect(featureMixAnalyser); featureMixAnalyser.connect(featureMixSilent); featureMixSilent.connect(audioCtx.destination);
      document.querySelector("#audio").currentTime = 8;
      window.featureMixTick = setInterval(() => state.automix.tick(), 80);
    });
    await page.waitForFunction(() => state.automix.getState().prepared && !state.automix.getState().preparing, null, { timeout: 45000 }).catch(async error => {
      console.log("DJ fixture diagnostics", await page.evaluate(() => ({ mix: state.automix.getState(), playing: state.playing,
        paused: els.audio.paused, seeking: els.audio.seeking, muted: els.audio.muted, time: els.audio.currentTime, duration: els.audio.duration,
        mode: state.settings.automixMode, playback: state.playbackMode, lowPower: state.performancePolicy?.lowPower,
        mv: state.musicVideo?.active(), room: state.onlineTogether?.isActive(), next: nextQueueIndex({manual:false}), context: audioCtx?.state })));
      throw error;
    });
    assert.equal(await page.evaluate(() => state.automix.getState().kind), "dj", "DJ analysis/worklet was not prepared; a fallback is not a DJ success");
    await page.evaluate(() => persistQueue());
    assert.equal(await page.evaluate(() => state.automix.getState().kind), "dj", "Saving an unchanged queue discarded its DJ preparation");
    // Seeking invalidates preparation; prepare again before the final eight beats.
    await page.evaluate(() => { document.querySelector("#audio").currentTime = 54; });
    await page.waitForFunction(() => state.automix.getState().dj, { timeout: 25000 });
    await page.evaluate(() => persistQueue());
    assert.equal(await page.evaluate(() => state.automix.getState().dj), true, "Queue persistence interrupted an active mix");
    if (await page.locator("body.compact-player").count()) await page.locator(".compact-more-button").click();
    await page.locator(".automix-status").click();
    await page.waitForFunction(() => document.querySelector(".automix-monitor progress")?.value > .05);
    assert.equal(await page.evaluate(()=>document.body.classList.contains("automix-blending")),true);
    assert.equal(await page.evaluate(()=>getComputedStyle(els.seekBar).animationName),"mixBarBeat");
    await page.waitForFunction(() => {
      const samples = new Float32Array(featureMixAnalyser.fftSize); featureMixAnalyser.getFloatTimeDomainData(samples);
      window.featureMixRMS = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      return featureMixRMS > 1e-6 && automixGainNode.gain.value < .001;
    }, null, { timeout: 4000 });
    console.log("Native DJ decoded RMS", await page.evaluate(() => featureMixRMS));
    await page.screenshot({ path: path.join(os.tmpdir(), "auralane-native-dj-fixture.png") });
    await page.waitForFunction(() => !state.automix.isTransitioning() && state.currentTrack?.title === "DJ 124", { timeout: 25000 });
    assert.ok(Math.abs(await page.evaluate(() => document.querySelector("#audio").playbackRate) - 1) < .001);
    assert.equal(await page.evaluate(() => state.queue.length), 2);
    assert.equal(await page.evaluate(()=>document.body.classList.contains("automix-blending")),false);
    await page.evaluate(() => { clearInterval(featureMixTick); document.querySelector("#audio").pause(); });
    await page.evaluate(() => { eqNodes[0].disconnect(featureMixAnalyser); featureMixAnalyser.disconnect(); featureMixSilent.disconnect(); });
    await page.evaluate(async () => {
      const track = state.queue.find(track => track.title === "DJ 120");
      await playTrack(track); els.audio.currentTime = 54; window.featureMixTick = setInterval(() => state.automix.tick(), 80);
    });
    await page.waitForFunction(() => state.automix.getState().dj, null, { timeout: 20000 });
    await page.evaluate(() => els.audio.pause());
    await page.waitForFunction(() => !state.automix.getState().dj && !state.automix.isTransitioning() && Math.abs(automixGainNode.gain.value - 1) < 1e-6);
    await page.evaluate(() => clearInterval(featureMixTick));
    assert.equal(await page.evaluate(() => els.audio.playbackRate), 1);
    assert.deepEqual(errors, []);
    console.log("Native Automix DJ: measured 120/124 BPM, real AudioWorklet dual loops, tempo ramp, mix monitor, single queue handoff and restored normal rate passed. No headset/media key commands were sent.");
  } finally {
    await browser?.close();
    if (fixture) { fixture.child.kill(); await fixture.exited; }
    if (update) await new Promise(resolve => update.server.close(resolve));
    if (fixture && path.dirname(path.resolve(fixture.directory)) === path.resolve(os.tmpdir()) && path.basename(fixture.directory).startsWith("auralane-native-test-")) {
      await fs.rm(fixture.directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(error => console.warn("Test-only profile remains locked:", error.code));
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
