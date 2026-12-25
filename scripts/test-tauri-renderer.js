"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { chromium } = require("playwright-core");

test("prepared renderer boots with Tauri preload (browser simulation, not native)", { timeout: 120000 }, async () => {
  const root = path.resolve(__dirname, "../.tauri-web");
  const server = http.createServer(async (request, response) => {
    const requested = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = path.resolve(root, "." + (requested === "/" ? "/index.html" : requested));
    if (!file.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
    try {
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
      response.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
      response.end(await fs.readFile(file));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: "msedge", headless: true, args:["--mute-audio"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [], messages = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => messages.push(message.text()));
    await page.addInitScript(() => {
      // Rust alone is simulated. The prepared preload and renderer run unchanged.
      const listeners = new Map();
      const store = { queue: [], preferences: null, session: null };
      window.__TAURI__ = {
        event: { listen: async (name, handler) => { listeners.set(name, handler); return () => listeners.delete(name); } },
        core: { invoke: async (_command, { channel, args }) => {
          const payload = args[0];
          if (window.testDestination && ["ytm:browse","ytm:artist","ytm:collection","ytm:podcast"].includes(channel)) {
            return window.testDestination(channel,payload);
          }
          switch (channel) {
            case "lyrics:search": return window.testSearch?.(payload) || {candidates:[]};
            case "lyrics:cache-get": return store[payload] || null;
            case "lyrics:cache-save": store[payload.trackId] = {result:payload.result}; return true;
            case "lyrics:cache-clear": delete store[payload]; return true;
            case "auth:status": return { signedIn: false, account: null, profiles: [] };
            case "auth:profiles": return [];
            case "preferences:get": return { workspaceAccount: "guest", workspace: store.preferences };
            case "preferences:set": store.preferences = payload.value; return { workspaceAccount: "guest", workspace: payload.value };
            case "queue:get": return store.queue;
            case "queue:set": store.queue = payload; return payload;
            case "session:get": return store.session;
            case "session:save": store.session = payload; return payload;
            case "shortcuts:get": return {};
            case "update:status": return { packaged: false, version: "1.1.0-tauri-preview", repository: "adam10000423-oss/Auralane", availableRelease: null };
            case "cache:list": return { tracks: [], totalBytes: 0, missingCount: 0 };
            case "local-music:list": return { tracks: [], folders: [] };
            case "mini:status": case "lyric:status": return { active: false };
            case "app:set-titlebar-theme": return null;
            case "features:request":
              if (payload?.type === "translation.status") return {ok:true,value:{supported:true,total:771 * 1024 ** 2}};
              if (payload?.type === "translation.download") return {ok:true,value:{supported:true,phase:"downloading",received:1,total:2}};
              if (payload?.type === "translation.cancel") return {ok:true,value:{supported:true,total:771 * 1024 ** 2}};
              if (payload?.type === "sources.versions") return {ok:true,value:[{title:"Example",artist:"Sample",durationSeconds:215}]};
              return { ok: false, error: { code: "TAURI_NOT_MIGRATED", message: "Not migrated" } };
            case "ytm:home": return window.testHome?.(payload) || { sections: [], chips: [] };
            case "ytm:history": return window.testHistory?.() || {sections:[]};
            case "ytm:playback": return window.testPlayback?.(payload) || {mode:"webview"};
            case "lyrics:translate": return window.testTranslation?.(payload) || {lines:[]};
            default: throw new Error("TAURI_NOT_MIGRATED: " + channel);
          }
        } }
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => window.metro && document.querySelector(".player"));
    const completed = await page.waitForFunction(() => document.querySelector("#updateStatus")?.textContent?.includes("tauri-preview"), { timeout: 15000 }).then(() => true).catch(() => false);
    assert.equal(completed, true, messages.join("\n"));
    await page.waitForFunction(() => document.querySelector("#homeStatus")?.textContent?.includes("UI initialization failed") || document.querySelector("#expandedPlayer"), null, { timeout: 15000 });
    assert.ok(messages.some(message => message.includes("init() completed successfully")), messages.join("\n"));
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => Object.isFrozen(window.metro)), true);
    assert.ok(await page.locator(".player").isVisible());
    const chips = await page.evaluate(() => {
      renderHome({sections:[],chips:[{title:"Focus",browseId:"FEmusic_home",params:"focus"}]});
      renderHome({sections:[],chips:[]});
      return els.homeChips._items.map(item => item.params);
    });
    assert.deepEqual(chips,[null,"focus"]);
    await require("./check-home-renderer")(page);
    await require("./check-home-destinations")(page);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(os.tmpdir(), "auralane-tauri-browser-contract.png"), fullPage: false });
    await page.evaluate(() => {
      state.settings.language = "zh-TW";
      state.settings.lyricsAutoTranslate = state.settings.lyricsAutoRomanize = false;
      state.currentTrack = { id: "ui-fixture", title: "Sample", artist: "Fixture", local: true };
      switchSidePanel("lyrics");
      setLyricsExpanded(true);
      state.expandedPlayer.setPanel("lyrics");
      renderLyrics({found:true, provider:"YouTube Music", title:"Sample", lines:Array.from({length:28}, (_, i) => ({ text: "Example " + i, time:null }))});
    });
    const toolbar = page.locator("#expandedPlayer .lyrics-expanded-controls");
    const translate = toolbar.locator("#lyricsQuickTranslateButton");
    await page.locator("#expandedPlayer #lyricsList .lyric-line").nth(1).hover({timeout:6000});
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#expandedPlayer .lyrics-expanded-controls")).opacity === "1");
    assert.equal(await toolbar.locator(".lyrics-quick-offset").isVisible(), false);
    assert.equal(await toolbar.locator("#lyricsVersionButton small").textContent(), "純文字 · 28 行");
    assert.equal(await toolbar.locator("#lyricsVersionButton svg").count(), 1);
    assert.equal(await translate.locator("svg").count(), 1);
    assert.equal(await translate.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => { state.lyricsTranslation = {lines:state.lyrics.lines.map(() => "Translation")}; });
    await translate.click({timeout:4000});
    assert.ok(await page.evaluate(() => state.lyricsTranslationVisible));
    assert.equal(await translate.getAttribute("aria-pressed"), "true");
    await translate.click({timeout:4000});
    assert.equal(await translate.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#lyricsTranslateButton").getAttribute("aria-pressed"), "false");
    await page.mouse.move(4,4);
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#expandedPlayer .lyrics-expanded-controls")).opacity === "0", null, {timeout:3000});
    await page.locator("#expandedPlayer #lyricsList .lyric-line").nth(1).hover({timeout:6000});
    await toolbar.screenshot({path:path.join(os.tmpdir(), "auralane-toolbar-plain.png")});
    await page.evaluate(() => renderLyrics({found:true,provider:"YouTube Music",title:"Sample",lines:[
      {text:"Example one",time:0},{text:"Example two",time:3}
    ]}));
    assert.equal(await toolbar.locator("#lyricsVersionButton small").textContent(), "逐行同步 · 2 行");
    await toolbar.locator("#lyricsOffsetPlus").click();
    assert.match(await toolbar.locator("#lyricsOffsetValue").textContent(), /500/);
    await toolbar.locator("#lyricsOffsetReset").click();
    assert.equal(await toolbar.locator("#lyricsOffsetValue").textContent(), "0ms");
    await toolbar.screenshot({path:path.join(os.tmpdir(), "auralane-toolbar-timed.png")});
    await toolbar.evaluate(el => { el.parentElement.style.width = "364px"; });
    assert.ok(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth));
    await toolbar.locator("#lyricsQuickSettings summary").click({timeout:5000});
    await page.mouse.move(4,4);
    assert.ok(await toolbar.locator("#lyricsQuickAlign").isVisible());
    assert.equal(await toolbar.evaluate(el => getComputedStyle(el).opacity),"1");
    await toolbar.locator("#lyricsQuickSettings summary").click({timeout:5000});
    await toolbar.evaluate(el => { el.parentElement.style.removeProperty("width"); });
    await page.evaluate(() => {
      state.expandedPlayer.setPanel("none");
      state.currentTrack.lengthSeconds = 180;
      state.playbackMode = "offline";
      state.settings.showBestPart = true;
      renderLyrics({found:true, title:"Sample", synced:true, provider:"Fixture",
        lines:["Opening","Test refrain","Middle","Test refrain"].map((text,i)=>({time:i*30,text}))});
    });
    if (process.env.AURALANE_TEST_AUDIO) {
      await page.evaluate(() => {
        const input = document.createElement("input");
        input.type="file"; input.hidden=true; input.id="testAudioFile";
        document.body.append(input);
      });
      await page.locator("#testAudioFile").setInputFiles(process.env.AURALANE_TEST_AUDIO);
      await page.evaluate(async () => {
        const file = document.getElementById("testAudioFile").files[0];
        els.audio.src=URL.createObjectURL(file);
        await els.audio.play();
      });
      await page.waitForFunction(() => els.audio.currentTime > .1);
    }
    const pill = page.locator("#expandedPlayer .expanded-best-part");
    await page.waitForFunction(() => getComputedStyle(state.bestPartButton).opacity === "1",null,{timeout:4000});
    assert.equal(await pill.textContent(),"精華片段");
    assert.equal(await page.locator("#bestPartButton").count(),0);
    assert.ok(await page.locator(".expanded-track-actions #likeButton").isVisible());
    await page.locator(".expanded-track-actions").screenshot({path:path.join(os.tmpdir(),"auralane-track-actions.png")});
    await page.locator(".expanded-artwork").screenshot({path:path.join(os.tmpdir(),"auralane-best-part-test.png")});
    await pill.click({timeout:3500});
    await page.waitForFunction(() => state.bestPart?.heard && state.bestPartButton.inert, null,{timeout:3500});
    if (process.env.AURALANE_TEST_AUDIO) {
      await page.waitForFunction(() => !els.audio.seeking && els.audio.currentTime>=29.7, null,{timeout:4000});
      const audio = await page.evaluate(() => {
        const report={position:els.audio.currentTime,duration:els.audio.duration,playing:!els.audio.paused};
        els.audio.pause();
        URL.revokeObjectURL(els.audio.src);
        els.audio.removeAttribute("src");els.audio.load();
        return report;
      });
      console.log("Local Best part jump",audio);
      assert.ok(audio.playing && audio.position < 31);
    }
    await page.evaluate(() => { state.expandedPlayer.setPanel("lyrics"); });
    const videoChecks = await page.evaluate(async () => {
      const media = {mode:"video",trackId:"ui-fixture",videoId:"bbbbbbbbbbb",duration:192};
      const calls = [];
      const previousPlayer = state.musicVideo;
      state.musicVideo = {...previousPlayer,getState:() => media, songTime:t => t-12, mediaTime:t => t+12};
      state.currentTrack.lengthSeconds = 180;
      state.settings.lyricsSearchProviders = Object.fromEntries(LYRICS_PROVIDER_DEFS.map(({key}) =>
        [key,["youtube-transcript","youtube-music"].includes(key)]));
      window.testSearch = async ({track,options}) => {
        const key = options.providers[0], timed = key === "youtube-transcript";
        calls.push([key,track.musicVideoId,track.musicVideoDuration,options.mvPhase]);
        if (timed) await new Promise(resolve => setTimeout(resolve,8));
        return {candidates:[{found:true, provider:timed ? "YouTube transcript" : "YouTube Music",
          providerKey:key, musicVideoId:track.musicVideoId, lyricsClock:"video", synced:timed,
          title:"Sample", artist:"Fixture", lines:[{time:timed ? 12 : null,text:"First example"},
            {time:timed ? 15 : null,text:"Second example"}]}]};
      };
      await loadLyricsForTrack(state.currentTrack);
      const first = [state.lyrics?.providerKey,state.lyrics?.lyricsClock,state.lyrics?.musicVideoId];
      await loadLyricsForTrack(state.currentTrack);
      const cachedCount = calls.length;
      const initial = calls.slice();
      media.duration = null;
      await loadLyricsForTrack(state.currentTrack,{forceReload:true});
      media.duration = 192;
      await loadLyricsForTrack(state.currentTrack,{forceReload:true});
      const directCalls = calls.length - cachedCount;
      const originalWrite=Storage.prototype.setItem;
      Storage.prototype.setItem = function(key,value) {
        if (/auralane:(localLyrics|lyricsSourceMemory)/.test(key)) throw new DOMException("Quota exceeded","QuotaExceededError");
        return originalWrite.call(this,key,value);
      };
      const timedFallback = {...state.lyrics,providerKey:"lrclib",provider:"LRCLIB",lyricsClock:"approximate",
        mvFallback:true, rawLyrics:"[00:12.00]Test sentence\n[00:15.00]Second sentence",
        lines:[{time:12,text:"Test sentence",words:[{text:"Test",start:12,end:13},{text:"sentence",start:13,end:14}]},
          {time:15,text:"Second sentence"}]};
      await applyLyricsVersionSelection(timedFallback,{notify:false});
      const manualAt = calls.length;
      await loadLyricsForTrack(state.currentTrack);
      const retained = state.lyrics.manualChoice && calls.length === manualAt &&
        state.lyrics.lyricsClock === "approximate" && state.lyrics.synced &&
        state.lyrics.lines[0].words?.[1]?.start === 13 && mainLyricIndexAt(15.5) === 1;
      Storage.prototype.setItem = originalWrite;
      await clearLyricsSelectionForTrack(lyricsContextTrack());
      const errors = [];
      for (const expanded of [true,false]) {
        setLyricsExpanded(expanded);
        for (let i=0;i<20;i++) {
          media.mode = "video";
          media.videoId = i % 2 ? "ccccccccccc" : "bbbbbbbbbbb";
          const work = loadLyricsForTrack(state.currentTrack,{forceReload:true});
          if (i%2 === 0) {
            await work;
            if (state.lyrics?.musicVideoId !== media.videoId || state.lyrics?.lyricsClock !== "video") errors.push("wrong cut");
          }
          media.mode = "song";
          await work;
          if (localLyricsKey() !== "ui-fixture" || state.lyrics?.musicVideoId === "ccccccccccc") errors.push("stale");
        }
      }
      media.mode = "video";
      media.mapped = true;
      state.lyrics = {lyricsClock:"mapped"};
      state.lyricsOffsetMs = 500;
      const clock = lyricsTimelineNow() - els.audio.currentTime;
      const seek=seekTimeForLyricLine(15);
      refreshBestPart();
      const hiddenForVideo=!bestPartAvailable(state.currentTrack);
      media.mode="song";
      refreshBestPart();
      state.musicVideo = previousPlayer;
      return {initial,first,cachedCount,directCalls,retained,hiddenForVideo,errors,clock,seek};
    });
    assert.deepEqual(videoChecks.initial,[["youtube-transcript","bbbbbbbbbbb",192,"cut"],["youtube-music","bbbbbbbbbbb",192,"cut"]]);
    assert.deepEqual(videoChecks.first,["youtube-transcript","video","bbbbbbbbbbb"]);
    assert.equal(videoChecks.cachedCount,2);
    assert.equal(videoChecks.directCalls,2);
    assert.equal(videoChecks.retained,true);
    assert.equal(videoChecks.hiddenForVideo,true);
    assert.deepEqual(videoChecks.errors,[]);
    assert.equal(videoChecks.clock,-11.5);
    assert.equal(videoChecks.seek,26.5);
    assert.equal(await page.locator("#bestPartButton").count(),0);
    assert.ok(await page.locator("footer.player #likeButton").isVisible());
    assert.equal(await page.locator('[data-more-action="best-part"]').count(),1);
    await page.evaluate(() => {
      state.activeView = "replay";
      document.getElementById("replayView").classList.remove("hidden");
      state.musicWorkspace.renderReplay();
      [...document.querySelectorAll("#replayView .workspace-replay-heading .chip")].at(-1)?.click();
      document.body.dataset.material = "glass";
    });
    const downloads = page.locator("#replayView .replay-export");
    await downloads.waitFor({timeout:5000});
    await downloads.locator("select").selectOption("csv");
    for (const scheme of ["dark","light"]) {
      await page.evaluate(theme => document.documentElement.dataset.colorScheme = theme, scheme);
      const sizes = await downloads.locator("select, button").evaluateAll(nodes => nodes.map(el => {
        const rect = el.getBoundingClientRect();
        return [rect.height,rect.top];
      }));
      assert.equal(sizes.length,2);
      assert.deepEqual(sizes[0],sizes[1]);
      assert.ok(sizes[0][0] >= 36);
      await page.screenshot({clip:await downloads.boundingBox(),path:path.join(os.tmpdir(), "auralane-replay-" + scheme + ".png")});
      await page.evaluate(() => state.featureTools.showVersions({id:"ui-fixture",title:"Example",artist:"Sample"}));
      const versions = page.locator("dialog[open] .feature-host-versions .source-tools");
      assert.equal(await versions.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
      const query = versions.locator(".st-query input");
      await query.focus();
      assert.ok(await query.evaluate(el => parseFloat(getComputedStyle(el).outlineWidth) >= 2));
      await query.fill("Example Sample 2");
      const clear = versions.locator(".st-query .input-clear");
      assert.ok(await clear.isVisible());
      assert.ok(await clear.evaluate(el => el.offsetHeight <= el.parentElement.offsetHeight));
      const metrics = await versions.locator(".st-query input, .st-query button[type=submit]").evaluateAll(nodes =>
        nodes.map(el => Math.round(el.getBoundingClientRect().bottom)));
      assert.equal(metrics.length, 2);
      assert.equal(metrics[0], metrics[1]);
      await versions.screenshot({path:path.join(os.tmpdir(), "auralane-versions-" + scheme + ".png")});
      await versions.evaluate(el => el.closest("dialog").close());
    }
    await page.evaluate(() => {
      document.getElementById("replayView").classList.add("hidden");
      document.getElementById("settingsView").classList.remove("hidden");
      state.activeView = "settings";
      showSettingsCategory("lyrics");
      state.translationPack.refresh();
    });
    const pack = page.locator(".offline-translation-setting");
    const packAction = pack.locator("button");
    await pack.waitFor({timeout:5000});
    assert.match(await pack.innerText(),/771 MB/);
    for (const scheme of ["dark","light"]) {
      for (const material of ["standard","glass"]) {
        await page.evaluate(({scheme,material}) => {
          document.documentElement.dataset.colorScheme = scheme;
          document.body.dataset.material = material;
        }, {scheme,material});
        const metrics = await packAction.evaluate(button => {
          const rect = button.getBoundingClientRect(), icon = button.querySelector("svg").getBoundingClientRect();
          const css = getComputedStyle(button);
          return [rect.width, rect.height, css.appearance, css.borderRadius,
            Math.round(icon.left + icon.width/2 - rect.left - rect.width/2),
            Math.round(icon.top + icon.height/2 - rect.top - rect.height/2)];
        });
        assert.deepEqual(metrics,[38,38,"none","10px",0,0]);
        await pack.screenshot({path:path.join(os.tmpdir(), "auralane-offline-" + scheme + "-" + material + ".png")});
      }
    }
    await packAction.click({timeout:4000});
    assert.ok(await pack.locator("progress").isVisible());
    assert.match(await pack.innerText(),/50%/);
    await packAction.click({timeout:4000});
    assert.ok(await pack.locator("progress").isHidden());
    await require("./check-video-favorites")(page);
    await require("./check-repeat-queue")(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
