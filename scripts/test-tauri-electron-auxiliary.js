"use strict";
const { chromium } = require("playwright-core");
const { launchFixture } = require("./test-tauri-native");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function testTransport(page, mini, lyrics) {
  const cmd = id => mini.locator("#" + id).click({ timeout: 6000 });
  const title = value => mini.waitForFunction(value => document.querySelector("#miniTitle").textContent.includes(value), value, { timeout: 8000 });
  await cmd("playButton");
  await page.waitForFunction(() => !els.audio.paused && els.audio.currentTime > .1);
  await cmd("playButton");
  await page.waitForFunction(() => els.audio.paused);
  await mini.locator("#miniSeek").evaluate(el => {
    el.value = "400";
    for (const name of ["input", "change"]) el.dispatchEvent(new Event(name, { bubbles: true }));
  });
  await page.waitForFunction(() => els.audio.paused && Math.abs(els.audio.currentTime - 4) < .1);
  await cmd("nextButton");
  await title("DJ 120");
  await page.evaluate(() => { els.audio.pause(); els.audio.currentTime = 0; });
  await cmd("previousButton");
  await title("Native audio test");
  await page.evaluate(() => { els.audio.pause(); });
  console.log("PASS: Mini playback, pause, seek, next and previous.");

  // Hold both the first byte and a mid-track range. Real media events drive both windows.
  const bytesPerSecond = 48000 * 4;
  const sample = Buffer.alloc(44 + bytesPerSecond * 24);
  sample.write("RIFF"); sample.writeUInt32LE(sample.length - 8, 4); sample.write("WAVEfmt ", 8);
  sample.writeUInt32LE(16, 16); sample.writeUInt16LE(1, 20); sample.writeUInt16LE(2, 22);
  sample.writeUInt32LE(48000, 24); sample.writeUInt32LE(bytesPerSecond, 28); sample.writeUInt16LE(4, 32);
  sample.writeUInt16LE(16, 34); sample.write("data", 36); sample.writeUInt32LE(sample.length - 44, 40);
  const pending = new Map();
  let limit = 0;
  function release(bytes) {
    limit = bytes;
    for (const [res, start] of pending) {
      if (start >= limit) continue;
      res.write(sample.subarray(start, limit));
      if (limit === sample.length) res.end();
      else pending.set(res, limit);
    }
  }
  const server = require("node:http").createServer((req, res) => {
    const start = Number(req.headers.range?.match(/^bytes=(\d+)-/)?.[1] || 0);
    console.log("Audio request", start);
    res.writeHead(206, { "Content-Type": "audio/wav", "Access-Control-Allow-Origin": "*",
      "Accept-Ranges": "bytes", "Content-Length": sample.length - start,
      "Content-Range": `bytes ${start}-${sample.length-1}/${sample.length}` });
    if (start > sample.length - bytesPerSecond) return res.end(sample.subarray(start));
    pending.set(res, start);
    res.on("close", () => pending.delete(res));
    release(limit);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const clocks = async () => ({
    audio: await page.evaluate(() => els.audio.currentTime),
    mini: await mini.evaluate(() => timelineNow()),
    lyrics: await lyrics.evaluate(() => timelineNow()),
    fill: await lyrics.evaluate(() => document.querySelector(".karaoke-word")?.style.getPropertyValue("--word-progress"))
  });
  async function frozen(reason) {
    await sleep(380);
    const a = await clocks();
    await sleep(850);
    const b = await clocks();
    console.log(reason, a, b);
    for (const key of ["mini", "lyrics", "audio"]) {
      assert.ok(Math.abs(a[key] - b[key]) < .05, reason + " drift: " + key);
      assert.ok(Math.abs(b[key] - b.audio) < .12, reason + " offset: " + key);
    }
    assert.equal(a.fill, b.fill);
    assert.ok(a.fill, "No timed words in floating lyrics");
  }
  try {
    await page.evaluate(url => {
      els.audio.src = url;
      window.streamEvents = [];
      for (const name of ["play","playing","loadedmetadata","canplay","waiting","pause","error","stalled","suspend"]) {
        els.audio.addEventListener(name, () => streamEvents.push([name, els.audio.readyState, els.audio.currentTime]));
      }
      els.audio.muted = true;
      state.lyricsOffsetMs = 0;
      state.lyrics = { found: true, synced: true, lines: [0, 3, 8].map((time, i) => ({
        time, text: "Marker" + i, words: [{ text: "Marker" + i, start: time, end: [3,8,24][i] }]
      })) };
      state.activeLyricIndex = 0;
      lyricWidgetActive = true;
      syncLyricWidget();
      void els.audio.play().catch(e => streamEvents.push(e.name));
    }, "http://127.0.0.1:" + server.address().port + "/stream.wav");
    await lyrics.waitForFunction(() => document.querySelector(".karaoke-word")?.dataset.start === "0", null, { timeout: 7000 });
    await frozen("Initial network delay");
    assert.ok(pending.size);
    release(44 + bytesPerSecond * 5);
    await page.waitForFunction(() => els.audio.currentTime > .4, null, { timeout: 8500 });
    await cmd("playButton");
    await page.waitForFunction(() => els.audio.paused);
    await frozen("Paused");
    await cmd("playButton");
    await page.waitForFunction(() => !els.audio.paused && els.audio.currentTime > 4 && els.audio.readyState < 3, null, { timeout: 12000 });
    await frozen("Buffer empty");
    assert.equal(await lyrics.evaluate(() => document.querySelector(".karaoke-word").dataset.start), "3");
    release(44 + bytesPerSecond * 10);
    await page.waitForFunction(() => els.audio.currentTime > 5.7, null, { timeout: 8000 });
    const automatic = await clocks();
    console.log("Automatic recovery", automatic);
    for (const key of ["mini", "lyrics"]) assert.ok(Math.abs(automatic[key] - automatic.audio) < .25, "Recovery offset " + key);
    await page.waitForFunction(() => !els.audio.paused && els.audio.currentTime > 9 && els.audio.readyState < 3, null, { timeout: 12000 });
    await frozen("Second buffer empty");
    await cmd("playButton");
    await page.waitForFunction(() => els.audio.paused);
    release(sample.length);
    await page.waitForFunction(() => els.audio.readyState >= 3);
    await frozen("Data returned while paused");
    await cmd("playButton");
    await page.waitForFunction(() => els.audio.currentTime > 10.7);
    const moving = await clocks();
    console.log("Resumed", moving);
    for (const key of ["mini", "lyrics"]) assert.ok(Math.abs(moving[key] - moving.audio) < .25, "Running offset " + key);
    await page.evaluate(() => { els.audio.pause(); els.audio.currentTime = 4; });
    await lyrics.waitForFunction(() => document.querySelector(".karaoke-word")?.dataset.start === "3");
    await frozen("Paused seek");
    console.log("PASS: synchronized startup, pause, buffering, recovery, seek and timed word fill.");
  } catch (err) {
    console.log("Timeline failure", err.message, await page.evaluate(() => ({
      events: window.streamEvents, time: els.audio.currentTime, ready: els.audio.readyState,
      buffered: els.audio.buffered.length ? els.audio.buffered.end(0) : null, error: els.audio.error?.code
    })));
    throw err;
  } finally {
    server.closeAllConnections();
    server.close();
    await page.evaluate(() => { lyricWidgetActive = false; els.audio.pause(); }).catch(() => {});
  }
}
async function main() {
  let fixture, native, electron, page;
  process.env.AURALANE_AUX_TEST_PORT = "9424";
  try {
    fixture = await launchFixture({ captureErrors: true, dj: true });
    native = await chromium.connectOverCDP("http://127.0.0.1:9423");
    for (let i = 0; i < 60; i++) {
      page = native.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("http://tauri.localhost"));
      if (page) break; await sleep(500);
    }
    await page.waitForFunction(() => window.metro && document.body.dataset.material === "glass", undefined, { timeout: 45000 });
    assert.equal((await page.evaluate(() => window.metro.localMusic())).tracks.length, 3);
    await page.evaluate(async () => {
      const tracks = (await window.metro.localMusic()).tracks;
      const track = tracks.find(t => t.title.includes("Native audio test"));
      await setQueue([track, tracks.find(t => t.title.includes("120"))]);
      document.querySelector("#audio").muted = true;
      await playTrack(track);
      document.querySelector("#audio").pause();
      await window.metro.openMiniPlayer(miniPlayerStateSnapshot());
      await window.metro.updateLyricText({ trackId: "aux-test", currentLine: "Original Electron lyrics", nextLine: "Next lyric line", playing: false });
      await window.metro.toggleLyricWindow();
    });
    for (let i = 0; i < 60; i++) {
      try { electron = await chromium.connectOverCDP("http://127.0.0.1:9424"); break; } catch {} await sleep(500);
    }
    assert.ok(electron, "Electron helper did not start");
    const pages = () => electron.contexts().flatMap(c => c.pages());
    let mini, lyrics;
    for (let i = 0; i < 60; i++) {
      mini = pages().find(p => p.url().endsWith("/mini.html")); lyrics = pages().find(p => p.url().endsWith("/lyrics.html"));
      if (mini && lyrics) break; await sleep(500);
    }
    assert.ok(mini); assert.ok(lyrics);
    console.log("Electron mini player and floating lyrics opened.");
    assert.match(await mini.evaluate(() => navigator.userAgent), /Electron\/44\.9\.3/);
    assert.equal(native.contexts().flatMap(c => c.pages()).filter(p => /\/(mini|lyrics)\.html/.test(p.url())).length, 0);
    await mini.waitForFunction(() => document.querySelector("#miniTitle")?.textContent.includes("Native audio test"));
    await lyrics.waitForFunction(() => document.querySelector("#currentLine")?.textContent.includes("Original Electron lyrics"));
    assert.ok(Math.abs(await mini.evaluate(() => innerWidth) - 380) <= 8);
    assert.ok(await lyrics.evaluate(() => innerHeight >= 56 && innerHeight <= 110));
    assert.equal(await mini.evaluate(() => typeof window.require), "undefined");
    assert.equal(await mini.evaluate(async () => { try { await window.metro.sendMiniPlayerCommand({ command: "shell" }); return false; } catch { return true; } }), true);
    await page.evaluate(() => { window.metro.onMiniPlayerCommand(value => { window.auxTestCommand = value; }); });
    await sleep(200);
    await mini.locator("#volumeButton").evaluate(el => el.click());
    await mini.locator("#volumeRange").evaluate(el => { el.value = ".31"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.waitForFunction(() => window.auxTestCommand?.command === "volume", undefined, { timeout: 10000 });
    assert.deepEqual(await page.evaluate(() => window.auxTestCommand), { command: "volume", volume: .31 });
    console.log("Mini-player command reached the Tauri main window.");
    await mini.locator("#pinButton").evaluate(el => el.click());
    await page.waitForFunction(async () => (await window.metro.miniPlayerStatus()).alwaysOnTop === false);
    const before = await mini.evaluate(() => ({ x: screenX, y: screenY }));
    await mini.evaluate(() => { window.metro.startMiniDrag({ screenX: 100, screenY: 100 }); window.metro.moveMiniDrag({ screenX: 124, screenY: 116 }); window.metro.endMiniDrag(); });
    await mini.waitForFunction(before => Math.abs(screenX - before.x - 24) <= 2 && Math.abs(screenY - before.y - 16) <= 2, before);
    await lyrics.locator("#modeButton").evaluate(el => el.click());
    await lyrics.locator("#dockButton").evaluate(el => el.click());
    await page.evaluate(() => window.metro.updateLyricText({ trackId: "aux-test", currentLine: "Updated synchronized lyrics", playing: false }));
    await lyrics.waitForFunction(() => document.querySelector("#currentLine")?.textContent.includes("Updated synchronized lyrics"));
    await page.evaluate(() => window.metro.updateLyricText({ trackId: "aux-test", clockOnly: true, position: 2, playing: false }));
    await lyrics.reload();
    await lyrics.waitForFunction(() => document.querySelector("#currentLine")?.textContent.includes("Updated synchronized lyrics"));
    await mini.screenshot({ path: path.join(os.tmpdir(), "auralane-electron-mini.png") });
    await lyrics.screenshot({ path: path.join(os.tmpdir(), "auralane-electron-lyrics.png") });
    console.log("Pin, drag and synchronized lyrics passed.");
    assert.ok(await lyrics.evaluate(() => Array.from(document.styleSheets).some(sheet => sheet.href?.endsWith("/lyricColors.css"))));
    await testTransport(page, mini, lyrics);
    await mini.locator("#closeButton").evaluate(el => el.click());
    await lyrics.locator("#closeButton").evaluate(el => el.click());
    await page.waitForFunction(async () => !(await window.metro.miniPlayerStatus()).active && !(await window.metro.lyricWindowStatus()).active);
    await sleep(1000);
    await page.evaluate(() => window.metro.openMiniPlayer());
    await sleep(500);
    mini = await new Promise(async resolve => { for (let i = 0; i < 40; i++) { const p = electron.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith("/mini.html")); if (p) { resolve(p); return; } await sleep(250); } resolve(null); });
    assert.ok(mini);
    await page.waitForFunction(async () => (await window.metro.miniPlayerStatus()).alwaysOnTop === false);
    const saved = JSON.parse(await fs.readFile(path.join(fixture.directory, "preview-state.json"), "utf8"));
    assert.equal(saved.miniAlwaysOnTop, false);
    assert.ok(saved.miniWindowBounds);
    await mini.waitForFunction(() => document.querySelector("#miniTitle").textContent.includes("Native audio test"));
    await mini.locator("#closeButton").evaluate(el => el.click());
    await page.waitForFunction(async () => !(await window.metro.miniPlayerStatus()).active);
    await electron.close();
    // Let the idle helper exit, then reopen through the same actions as the main UI.
    await sleep(5000);
    await page.evaluate(async () => { await toggleLyricWidget(); await toggleMiniPlayer(); });
    for (let i = 0; i < 40; i++) {
      try { electron = await chromium.connectOverCDP("http://127.0.0.1:9424"); break; } catch { await sleep(250); }
    }
    assert.ok(electron.isConnected());
    for (let i = 0; i < 40; i++) {
      mini = pages().find(p => p.url().endsWith("/mini.html"));
      lyrics = pages().find(p => p.url().endsWith("/lyrics.html"));
      if (mini && lyrics) break;
      await sleep(250);
    }
    assert.ok(mini && lyrics);
    await mini.waitForFunction(() => document.querySelector("#miniCurrentTime").textContent === "0:04");
    await lyrics.waitForFunction(() => document.querySelector(".karaoke-word")?.dataset.start === "3");
    await page.evaluate(() => { els.audio.playbackRate = 1.5; });
    await mini.locator("#playButton").click();
    await page.waitForFunction(() => els.audio.currentTime > 5);
    await mini.locator("#playButton").click();
    await page.waitForFunction(() => els.audio.paused);
    await sleep(350);
    const position = await page.evaluate(() => els.audio.currentTime);
    assert.ok(Math.abs(await mini.evaluate(() => timelineNow()) - position) < .05);
    assert.ok(Math.abs(await lyrics.evaluate(() => timelineNow()) - position) < .05);
    console.log("PASS: cold reopen of both windows, 1.5x playback and pause at", position);
    console.log("PASS: actual Tauri main + Electron mini/lyrics; original dimensions, isolated preload, commands, volume, pin, drag, lyrics sync, close/reopen and saved bounds. No headset commands tested.");
  } catch (error) {
    console.error(fixture?.errors?.() || ""); throw error;
  } finally {
    delete process.env.AURALANE_AUX_TEST_PORT;
    if (page && !page.isClosed()) await Promise.race([page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "app:close-window", args: [] })).catch(() => {}), sleep(1800)]);
    await Promise.race([electron?.close().catch(() => {}), sleep(3000)]);
    await Promise.race([native?.close().catch(() => {}), sleep(3000)]);
    if (fixture) await fixture.close();
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
