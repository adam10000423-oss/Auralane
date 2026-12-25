"use strict";
const { chromium } = require("playwright-core"), { launchFixture } = require("./test-tauri-native"), assert = require("node:assert/strict");
async function main() {
  let fixture, browser, page;
  try {
    fixture = await launchFixture({ video: true });
    browser = await chromium.connectOverCDP("http://127.0.0.1:9423");
    for (let i = 0; i < 60; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith("http://tauri.localhost"));
      if (page) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.ok(page);
    await page.waitForFunction(() => window.metro && window.AuralaneMusicVideo && window.AuralaneMVTimeline, null, { timeout: 45e3 });
    await page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "mini:show-main", args: [] }));
    await page.bringToFront();
    await page.waitForFunction(() => document.querySelector("#mediaBackground video")?.videoWidth > 0, null, { timeout: 3e4 });
    const result = await page.evaluate(async () => {
      const track = (await metro.localMusic()).tracks[0], clip = document.querySelector("#mediaBackground video").currentSrc;
      const wait = async (condition) => {
        const deadline = Date.now() + 12e3;
        while (!condition()) {
          if (Date.now() > deadline) throw new Error("Native pipeline timeout");
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
      };
      async function create(resolve) {
        const audio = new Audio();
        audio.muted = true;
        document.body.append(audio);
        audio.src = track.streamUrl;
        audio.load();
        await wait(() => audio.readyState >= 2);
        audio.currentTime = 1;
        await wait(() => !audio.seeking);
        let expanded = false;
        const requests = [], messages = [], state = { settings: { language: "en", musicVideoQuality: 1080 }, currentTrack: { id: "abcdefghijk", title: "Fixture", artist: "Auralane" } };
        const container = document.createElement("div");
        container.style.cssText = "position:fixed;left:-2000px;width:640px;height:360px";
        document.body.append(container);
        const mv = AuralaneMusicVideo.init({ audio, state, controls: document.createElement("div"), container, isExpanded: () => expanded, setIconButton, toast: (message) => messages.push(message), resolve: (payload) => {
          requests.push(payload);
          return resolve(payload);
        } });
        return { audio, mv, state, requests, messages, expand(value) {
          expanded = value;
          mv.refresh();
        }, close() {
          mv.destroy();
          audio.pause();
          audio.remove();
          container.remove();
        } };
      }
      const stream = { streamUrl: track.streamUrl, videoStreamUrl: clip, musicVideoId: "abcdefghijk", client: "good-client", videoMimeType: "video/mp4", videoHeight: 480, videoItag: 135 };
      const mapped = await create(async () => ({ ...stream, positionMap: [{ sourceStart: 0, targetStart: 2, duration: 7 }] }));
      await mapped.mv.switchMode("video");
      if (Math.abs(mapped.audio.currentTime - 3) > 0.1 || Math.abs(mapped.mv.songTime(3) - 1) > 0.01) throw new Error("Song to MV position not mapped");
      mapped.audio.currentTime = 1;
      await wait(() => !mapped.audio.seeking);
      if (mapped.mv.lyricsRunning()) throw new Error("Lyrics clock must hold during MV intro");
      mapped.audio.currentTime = 3;
      await wait(() => !mapped.audio.seeking);
      await mapped.mv.switchMode("song");
      if (Math.abs(mapped.audio.currentTime - 1) > 0.1) throw new Error("MV to song position not reversed");
      mapped.close();
      let pictureCalls = 0;
      const fallback = await create(async (payload) => payload.includeVideo ? ++pictureCalls === 1 ? { ...stream, videoStreamUrl: "data:video/mp4;base64,AAAA", videoItag: 137, videoHeight: 1080 } : stream : stream);
      await fallback.mv.switchMode("video");
      const audioSource = fallback.audio.src;
      fallback.expand(true);
      await wait(() => fallback.mv.getState().videoWidth > 0);
      if (pictureCalls !== 2 || !fallback.requests.find((p) => p.includeVideo && p.excludeVideoItags.includes(137)) || fallback.audio.src !== audioSource) throw new Error("Codec fallback did not preserve audio");
      if (fallback.requests.filter((p) => p.includeVideo).at(-1).videoQuality !== 480) throw new Error("Video quality did not step down");
      fallback.close();
      let rejected = 0;
      const network = await create(async (payload) => {
        if (payload.includeVideo && rejected++ === 0) throw JSON.stringify({ code: "MV_HTTP_403", stage: "video", client: "bad-client" });
        return stream;
      });
      await network.mv.switchMode("video");
      network.expand(true);
      await wait(() => network.mv.getState().videoWidth > 0);
      if (!network.requests.find((p) => p.includeVideo && p.excludeClients.includes("bad-client"))) throw new Error("Rejected video client was not excluded");
      network.close();
      let failures = 0;
      const exhausted = await create(async (payload) => {
        if (payload.includeVideo && failures++ < 3) throw JSON.stringify({ code: "MV_HTTP_404", stage: "video", client: "missing-client" });
        return stream;
      });
      await exhausted.mv.switchMode("video");
      await exhausted.audio.play();
      const source = exhausted.audio.src;
      exhausted.expand(true);
      await wait(() => exhausted.messages.length > 0);
      if (failures !== 3 || exhausted.audio.paused || exhausted.audio.src !== source || exhausted.mv.getState().mode !== "video") throw new Error("Video failure interrupted MV audio");
      await exhausted.mv.switchMode("video");
      await wait(() => exhausted.mv.getState().videoWidth > 0);
      if (exhausted.audio.src !== source) throw new Error("Picture retry replaced MV audio");
      exhausted.close();
      let resume;
      const stale = await create(async (payload) => payload.includeVideo ? new Promise((resolve) => {
        resume = resolve;
      }) : stream);
      await stale.mv.switchMode("video");
      stale.expand(true);
      await wait(() => Boolean(resume));
      stale.expand(false);
      resume(stream);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (stale.mv.getState().visible) throw new Error("Collapsed view accepted a stale video");
      stale.close();
      let failedLookups = 0;
      const unavailable = await create(async () => {
        failedLookups++;
        throw JSON.stringify({ code: "MV_LOOKUP_FAILED", stage: "lookup", message: "Temporary lookup failure" });
      });
      const original = unavailable.audio.src;
      await unavailable.mv.switchMode("video");
      if (failedLookups !== 1 || unavailable.audio.src !== original || unavailable.mv.getState().mode !== "song") throw new Error("Transient lookup error was treated as a source switch");
      unavailable.close();
      let answer;
      const paused = await create(async () => new Promise((resolve) => {
        answer = resolve;
      }));
      await paused.audio.play();
      const pending = paused.mv.switchMode("video");
      await wait(() => Boolean(answer));
      paused.audio.pause();
      paused.audio.currentTime = 2;
      await wait(() => !paused.audio.seeking);
      answer(stream);
      await pending;
      if (!paused.audio.paused || Math.abs(paused.audio.currentTime - 2) > 0.1) throw new Error("Source lookup lost a user pause or seek");
      paused.close();
      const blob = URL.createObjectURL(await (await fetch(track.streamUrl)).blob()); let broken = false;
      const expired = await create(async payload => payload.mediaType === "song" ? stream : { ...stream, streamUrl: broken ? "data:audio/wav;base64,AAAA" : blob });
      await expired.mv.switchMode("video"); await expired.audio.play(); URL.revokeObjectURL(blob); broken = true;
      expired.audio.dispatchEvent(new Event("error")); await wait(() => expired.mv.getState().mode === "song" && !expired.audio.paused && expired.audio.readyState >= 2); expired.close();
      return { mappedSwitchBothDirections: true, lyricsHoldDuringIntro: true, codecFallback: true, clientFallback: true, videoFailureKeepsAudio: true, pictureRetryWithoutAudioRestart: true, staleVideoRejected: true, transientErrorPreservesSong: true, pauseAndSeekDuringLookupPreserved: true, expiredRestoreGetsFreshSong: true, headsetCommandsSent: false };
    });
    console.log(JSON.stringify(result));
  } finally {
    if (page && !page.isClosed()) await page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "app:close-window", args: [] })).catch(() => {
    });
    await browser?.close();
    if (fixture) {
      fixture.child.kill();
      await fixture.exited;
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
