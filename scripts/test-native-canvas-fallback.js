"use strict";
const { chromium } = require("playwright-core"), { launchFixture } = require("./test-tauri-native"), assert = require("node:assert/strict");
async function main() {
  let fixture, browser, page;
  try {
    fixture = await launchFixture({ video: true, dj: true });
    browser = await chromium.connectOverCDP("http://127.0.0.1:9423");
    for (let i = 0; i < 60; i++) {
      page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("http://tauri.localhost"));
      if (page) break; await new Promise(resolve => setTimeout(resolve, 500));
    }
    await page.waitForFunction(() => state.libraryExtensions && state.musicWorkspace && document.querySelector("#mediaBackground video")?.videoWidth > 0, null, { timeout: 45000 });
    await page.evaluate(() => __TAURI__.core.invoke("dispatch", { channel: "mini:show-main", args: [] }));
    await page.bringToFront();
    const canvas = await page.evaluate(async () => {
      const track = (await metro.localMusic()).tracks[0], videoUrl = document.querySelector("#mediaBackground video").currentSrc;
      const audio = new Audio(); audio.muted = true; audio.src = track.streamUrl; document.body.append(audio); await audio.play();
      const s = { settings: { language: "en" }, localPlaylists: [], currentTrack: { id: "fixture", title: "Canvas fixture", artist: "Auralane" }, lyricsExpanded: true };
      let count = 0;
      const defaults = { canvas: true, drive: {}, backups: [], downloadPlaylists: [] };
      window.canvasFixture = AuralaneLibraryExtensions.init({ state: s, audio, toast: message => { throw new Error(message); }, snapshot: async () => ({}),
        request: async type => type === "media.canvas" ? (++count, { url: videoUrl }) : defaults });
      window.canvasFixtureAudio = audio; window.canvasFixtureState = s; window.canvasFixtureRequests = () => count;
      await canvasFixture.ready; await canvasFixture.canvasTick();
      return true;
    });
    assert.ok(canvas);
    await page.waitForFunction(() => canvasFixture.canvasState().width > 0 && !canvasFixture.canvasState().paused);
    await page.evaluate(() => canvasFixtureAudio.pause());
    await page.waitForFunction(() => canvasFixture.canvasState().paused);
    await page.evaluate(async () => { canvasFixtureState.lyricsExpanded = false; await canvasFixture.canvasTick(); });
    assert.equal(await page.evaluate(() => canvasFixture.canvasState().attached), false);
    await page.evaluate(async () => { canvasFixtureState.lyricsExpanded = true; await canvasFixtureAudio.play(); await canvasFixture.canvasTick(); });
    await page.waitForFunction(() => canvasFixture.canvasState().width > 0 && !canvasFixture.canvasState().paused);
    await page.evaluate(() => { canvasFixture.destroy(); canvasFixtureAudio.pause(); canvasFixtureAudio.remove(); });
    assert.equal(await page.locator("video.song-canvas").count(), 0);
    console.log("Native Canvas renderer: decode, play/pause, collapse/reopen and cleanup passed (local media fixture, not provider authorization).");
    await page.evaluate(async () => {
      const tracks = (await metro.localMusic()).tracks.filter(t => /^DJ /.test(t.title));
      const audio = new Audio(); audio.crossOrigin = "anonymous"; audio.volume = .01; document.body.append(audio); audio.src = tracks[0].streamUrl; await audio.play();
      const context = new AudioContext(), source = context.createMediaElementSource(audio), gain = context.createGain(), destination = context.createGain(), analyser = context.createAnalyser();
      source.connect(gain); gain.connect(destination); destination.connect(analyser); analyser.connect(context.destination); await context.resume();
      const s = { settings: { language: "en", automixMode: "dj", crossfadeSeconds: 6 }, currentTrack: tracks[0], playing: true };
      window.fallbackFixture = { audio, context, handoffs: 0, fetch: window.fetch };
      // Slow optional analysis must leave the already prepared crossfade usable.
      window.fetch = (url, options) => options?.signal ? new Promise((_, reject) => {
        const aborted = () => reject(options.signal.reason);
        options.signal.addEventListener("abort", aborted, { once: true });
        if (options.signal.aborted) aborted();
      }) : fallbackFixture.fetch(url, options);
      fallbackFixture.mix = AuralaneAutomix.init({ audio, state: s, save() {}, syncSettings() {}, setIconButton,
        blocked: () => false, next: () => s.currentTrack.id === tracks[0].id ? tracks[1] : null, graph: () => ({ context, gain, destination }),
        resolve: async track => ({ streamUrl: track.streamUrl }), play: async (track, options) => {
          fallbackFixture.handoffs++; s.currentTrack = track; audio.src = options.preparedPlayback.streamUrl; await audio.play(); return true;
        } });
      audio.currentTime = 10;
      fallbackFixture.timer = setInterval(() => {
        fallbackFixture.mix.tick();
        if (fallbackFixture.mix.getState().preparing && audio.currentTime > 20) audio.currentTime = 10;
        if (fallbackFixture.mix.isTransitioning()) {
          if(document.body.classList.contains("automix-blending")){
            const style=getComputedStyle(document.getElementById("seekBar"));fallbackFixture.mixAnimation=style.animationName;
            fallbackFixture.mixDepth=Math.max(fallbackFixture.mixDepth||0,parseFloat(style.getPropertyValue("--mix-depth"))||0);
          }
          const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data);
          fallbackFixture.rms = Math.max(fallbackFixture.rms || 0, Math.sqrt(data.reduce((a, v) => a + v * v, 0) / data.length));
        }
      }, 80);
    });
    await page.waitForFunction(() => fallbackFixture.mix.getState().prepared);
    await page.waitForFunction(() => fallbackFixture.mix.getState().fallbackReason === "analysis-timeout", null, { timeout: 40000, polling: 100 }).catch(async error => {
      console.log("Timeout diagnostics", await page.evaluate(() => ({ ...fallbackFixture.mix.getState(), time: fallbackFixture.audio.currentTime, paused: fallbackFixture.audio.paused, seeking: fallbackFixture.audio.seeking, error: fallbackFixture.audio.error?.code, handoffs: fallbackFixture.handoffs })));
      throw error;
    });
    console.log("Timeout fallback state", await page.evaluate(() => ({ ...fallbackFixture.mix.getState(), time: fallbackFixture.audio.currentTime, handoffs: fallbackFixture.handoffs })));
    assert.equal(await page.evaluate(() => fallbackFixture.mix.getState().kind), "standard");
    await page.evaluate(() => { fallbackFixture.audio.currentTime = fallbackFixture.mix.getState().start + .05; });
    await page.waitForFunction(() => fallbackFixture.handoffs === 1 && !fallbackFixture.mix.isTransitioning() && fallbackFixture.rms > 1e-7, null, { timeout: 15000, polling: 100 }).catch(async error => {
      console.log("Transition diagnostics", await page.evaluate(() => ({ ...fallbackFixture.mix.getState(), time: fallbackFixture.audio.currentTime, paused: fallbackFixture.audio.paused, seeking: fallbackFixture.audio.seeking, error: fallbackFixture.audio.error?.code, handoffs: fallbackFixture.handoffs, rms: fallbackFixture.rms, context: fallbackFixture.context.state })));
      throw error;
    });
    assert.equal(await page.evaluate(() => fallbackFixture.audio.playbackRate), 1);
    assert.equal(await page.evaluate(()=>fallbackFixture.mixAnimation),"mixBarBeat");
    assert.equal(await page.evaluate(()=>document.body.classList.contains("automix-blending")),false);
    assert.ok(await page.evaluate(()=>fallbackFixture.mixDepth>.9));
    await page.waitForFunction(()=>!document.body.classList.contains("automix-settling"));
    assert.equal(await page.evaluate(()=>getComputedStyle(document.getElementById("seekBar")).animationName),"none");
    console.log("Native Automix timeout: prepared fallback survives analysis deadline and seek; real crossfade output and single handoff passed.");
  } finally {
    await page?.evaluate(async () => {
      canvasFixture?.destroy(); canvasFixtureAudio?.pause();
      if (window.fallbackFixture) {
        clearInterval(fallbackFixture.timer); fallbackFixture.mix.destroy(); window.fetch = fallbackFixture.fetch;
        fallbackFixture.audio.pause(); fallbackFixture.audio.remove(); await fallbackFixture.context.close();
      }
    }).catch(() => {});
    await browser?.close();
    if (fixture) { fixture.child.kill(); await fixture.exited; }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
