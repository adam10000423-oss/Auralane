"use strict";
const { chromium } = require("playwright-core"), { launchFixture } = require("./test-tauri-native"), assert = require("node:assert/strict"), path = require("node:path"), os = require("node:os");
async function main() {
  let fixture, browser, page;
  try {
    fixture = await launchFixture({ video: true, captureErrors: true });
    browser = await chromium.connectOverCDP("http://127.0.0.1:9423");
    for (let i = 0; i < 60; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith("http://tauri.localhost"));
      if (page) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(page);
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.waitForFunction(() => window.metro && state.libraryExtensions && state.musicWorkspace, null, { timeout: 45e3 });
    await page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "mini:show-main", args: [] }));
    await page.bringToFront();
    await page.waitForFunction(() => document.querySelector("#mediaBackground video")?.videoWidth > 0, null, { timeout: 3e4 });
    const result = await page.evaluate(async () => {
      await state.libraryExtensions.ready;
      const track = (await metro.localMusic()).tracks[0], clip = document.querySelector("#mediaBackground video").currentSrc;
      const audio = new Audio();
      audio.muted = true;
      document.body.append(audio);
      audio.src = track.streamUrl;
      await audio.play();
      audio.currentTime = 1;
      let expanded2 = false, attempt = 0, pictureFailures=1;
      window.mvForceError=false;
      const requests = [], messages = [];
      window.mvVisualNotifications=[];
      window.mvFixture = AuralaneMusicVideo.init({ audio, state: { settings: { language: "en" }, currentTrack: { id: "abcdefghijk", title: "Song", artist: "Artist" } }, isExpanded: () => expanded2, controls: document.createElement("div"), container: document.querySelector("#lyricsFullscreenCoverArt"), setIconButton, presentationChanged:value=>mvVisualNotifications.push(value), toast: (m) => messages.push(m), resolve: async (payload) => {
        requests.push({ includeVideo: payload.includeVideo, excludeClients: [...payload.excludeClients || []] });
        if(payload.includeVideo){await new Promise(resolve=>setTimeout(resolve,800));if(window.mvForceError||pictureFailures-->0)throw {code:"MV_HTTP_503",stage:"video",client:"picture-client"};}
        if (payload.mediaType === "video" && attempt++ === 0) throw JSON.stringify({ code: "MV_HTTP_403", stage: "audio", client: "failed-client" });
        return { streamUrl: track.streamUrl, videoStreamUrl: clip, videoHeight:720, musicVideoId: "abcdefghijk", client: "working-client" };
      } });
      await mvFixture.switchMode("video");
      const collapsed2 = mvFixture.getState();
      if (collapsed2.mode !== "video" || collapsed2.visible) throw new Error("Collapsed source switch opened video");
      if (requests.some((r) => r.includeVideo)) throw new Error("Collapsed switch requested video decoder");
      if (!requests[1].excludeClients.includes("failed-client")) throw new Error("Failed CDN client not excluded");
      expanded2 = true;
      document.body.classList.add("lyrics-maximized");
      mvFixture.refresh();
      window.mvFixtureAudio = audio;
      window.collapseFixture = () => {
        expanded2 = false;
        document.body.classList.remove("lyrics-maximized");
        mvFixture.refresh();
      };
      return { collapsed: collapsed2, requests, messages };
    });
    assert.equal(await page.evaluate(()=>mvFixture.getState().visible),true,"MV keeps its loading surface before the delayed response");
    await page.waitForFunction(() => mvFixture.getState().videoWidth > 0 && mvFixtureAudio.currentTime > 1.2, null, { timeout: 2e4 }).catch(async (error) => {
      console.log(await page.evaluate(() => ({ hidden: document.hidden, classes: document.body.className, state: mvFixture.getState(), diagnostics: mvFixture.getDiagnostics(), audio: { time: mvFixtureAudio.currentTime, error: mvFixtureAudio.error?.code, paused: mvFixtureAudio.paused }, videos: [...document.querySelectorAll(".music-video-panel video")].map((v) => ({ ready: v.readyState, error: v.error?.code, width: v.videoWidth })) })));
      throw error;
    });
    const expanded = await page.evaluate(() => mvFixture.getState());
    assert.equal(expanded.visible, true);
    await page.waitForFunction(()=>mvVisualNotifications.some(value=>value.visible&&value.ready));
    assert.equal(await page.evaluate(()=>mvVisualNotifications.filter(value=>!value.visible).length),0,"Retry must not flash the artwork");
    await page.evaluate(()=>{window.mvForceError=true;window.mvFixturePanel=document.querySelector(".music-video-panel video[src]").parentElement;const select=mvFixturePanel.querySelector("select");select.value="2160";select.dispatchEvent(new Event("change"));});
    await page.waitForFunction(()=>mvFixturePanel.querySelector(".music-video-retry")?.hidden===false);
    assert.equal(await page.evaluate(()=>mvFixture.getState().visible),true,"Failure stays in the MV surface with retry");
    await page.evaluate(()=>{window.mvForceError=false;mvFixturePanel.querySelector(".music-video-retry").click();});
    await page.waitForFunction(()=>mvFixture.getState().videoWidth>0&&mvFixturePanel.querySelector(".music-video-retry").hidden);
    await page.evaluate(()=>{window.detachedMovie=document.querySelector(".music-video-panel video[src]").parentElement;detachedMovie.remove();});
    await page.waitForFunction(()=>detachedMovie.isConnected&&detachedMovie.parentElement.id==="lyricsFullscreenCoverArt");
    await page.evaluate(() => {
      mvFixtureAudio.pause();
      mvFixtureAudio.currentTime = 2;
    });
    await page.waitForFunction(() => Math.abs(mvFixture.getState().position - 2) < 0.2);
    const collapsed = await page.evaluate(() => {
      collapseFixture();
      return { ...mvFixture.getState(), source: document.querySelector(".music-video-panel video")?.getAttribute("src") };
    });
    assert.equal(collapsed.visible, false);
    assert.equal(collapsed.source, null);
    await page.evaluate(() => {
      mvFixture.destroy();
      mvFixtureAudio.remove();
    });
    const recordings = [];
    for (const format of ["mp4", "webm"]) {
    const record = await page.evaluate(async format => {
      const track = (await metro.localMusic()).tracks[0];
      const video = await AuralaneLyricsCard.recordVideo({ layout: "quote", background: "#182328", color: "#ffffff", title: "Test", artist: "Auralane", lines: ["First line", "Second line"] }, [{ start: 0, end: 0.7 }, { start: 0.7, end: 1.4 }], track.streamUrl, new AbortController().signal, () => {}, format);
      const url = URL.createObjectURL(video), el = document.createElement("video");
      el.src = url;
      el.muted = true;
      document.body.append(el);
      await el.play();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Export decode timeout")), 5e3);
        el.onloadeddata = () => {
          clearTimeout(timer);
          resolve();
        };
        if (el.readyState >= 2) {
          clearTimeout(timer);
          resolve();
        }
      });
      const result2 = { bytes: video.size, type: video.type, width: el.videoWidth };
      el.pause();
      el.remove();
      URL.revokeObjectURL(url);
      return result2;
    }, format);
    assert.ok(record.width > 0 && record.bytes > 1e3);
    assert.ok(record.type.startsWith(`video/${format}`));
    recordings.push(record);
    console.log("Native lyric video encode/decode", record);
    }
    await page.evaluate(() => AuralaneLyricsCard.open({ language: "zh-TW", title: "Export fixture", artist: "Auralane", lines: ["First lyric line", "Second lyric line"] }));
    for (const width of [1280, 430]) {
      await page.setViewportSize({ width, height: 900 });
      const fits = await page.evaluate(() => {
        const dialog = document.querySelector(".lyrics-card-dialog"), bounds = dialog.getBoundingClientRect();
        const controls = [...dialog.querySelectorAll(".lyrics-card-footer > button, .lyrics-card-footer > select")].map(e => e.getBoundingClientRect());
        return dialog.scrollWidth <= dialog.clientWidth + 1 && controls.every(r => r.left >= bounds.left && r.right <= bounds.right)
          && controls.every((a, i) => controls.slice(i + 1).every(b => Math.min(a.right, b.right) <= Math.max(a.left, b.left) || Math.min(a.bottom, b.bottom) <= Math.max(a.top, b.top)));
      });
      assert.ok(fits, `Lyric export controls overlap at ${width}px`);
      await page.screenshot({ path: path.join(os.tmpdir(), `auralane-lyric-export-${width}.png`) });
    }
    await page.evaluate(() => document.querySelector(".lyrics-card-dialog").close());
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => {
      switchView("settings");
      document.querySelector("#mediaBackground").style.display = "none";
    });
    await page.locator("#settingsCategoryNav button").nth(4).click();
    const settingsSection=page.locator(".library-extension-settings").first();
    await settingsSection.locator('input[type="password"]').first().fill("isolated fixture password");
    await settingsSection.getByRole("button",{name:/^(儲存密碼|Save password)$/}).click();
    await settingsSection.getByRole("button",{name:/^(立即備份|Back up now)$/}).click();
    await page.waitForFunction(async()=>{const result=await metro.featureRequest({type:"extensions.status"});return result.ok&&!result.value.working&&result.value.backups.length===1;});
    const importSection=page.locator(".library-extension-settings").nth(1);
    const importPath=path.join(fixture.directory,"fixture.csv");
    await require("node:fs/promises").writeFile(importPath,"title,artist,videoId\nFixture,Auralane,abcdefghijk\n");
    await importSection.locator('input[type="file"]').setInputFiles(importPath);
    console.log("Import file selection",await importSection.locator('input[type="file"]').evaluate(input=>({files:[...input.files].map(file=>({name:file.name,size:file.size})),connected:input.isConnected})));
    await importSection.getByRole("button",{name:/^(比對並預覽|Match and preview)$/}).click();
    await page.waitForFunction(()=>!document.querySelectorAll('.library-extension-settings')[1]?.querySelector('button:last-child')?.disabled).catch(async error=>{console.log(await page.evaluate(async()=>({importStatus:document.querySelectorAll('.library-extension-settings')[1]?.textContent,toast:document.querySelector('#toast')?.textContent,status:await metro.featureRequest({type:'extensions.status'})})));throw error;});
    await importSection.getByRole("button",{name:/^(建立本機清單|Create local playlist)$/}).click();
    assert.equal(await page.evaluate(()=>state.localPlaylists.length),1);
    assert.equal(await page.evaluate(()=>state.queue.length),0);
    await page.locator(".library-extension-settings").first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(os.tmpdir(), "auralane-new-settings-native.png") });
    for (const material of ["standard", "glass"]) for (const colorScheme of ["light", "dark"]) {
      await page.evaluate(({material,colorScheme})=>{state.settings.material=material;document.body.dataset.material=material;state.settings.colorScheme=colorScheme;applyColorScheme();}, {material,colorScheme});
      await page.screenshot({path:path.join(os.tmpdir(),`auralane-extensions-${material}-${colorScheme}.png`)});
      const overflow=await page.locator('.library-extension-settings:not([hidden])').evaluateAll(items=>items.map(item=>item.scrollWidth>item.clientWidth+2));assert.ok(overflow.every(value=>!value));
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ nativeMV: true, collapsedAudioOnly: true, failedClientExcluded: true, expandedDecode: expanded.videoWidth, collapseReleasesVideo: true, lyricVideo: recordings, settingsMounted: true, headsetCommandsSent: false }));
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
  console.error(error);
  process.exitCode = 1;
});
