"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright-core");
const renderer = path.resolve(__dirname, "../src/renderer");

// Check the painted WebKit slider, not just animationName on the transparent input.
async function scan(page, bar, time) {
  await bar.evaluate((element, t) => {
    const sweep = element.getAnimations().find(a => a.animationName === "mixBarBeat");
    sweep.pause();
    sweep.currentTime = t;
  }, time);
  const png = await bar.screenshot();
  return page.evaluate(async encoded => {
    const image = new Image();
    image.src = "data:image/png;base64," + encoded;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, Math.floor(image.height / 2), image.width, 1).data;
    let painted = 0, peak = 0, x = -1;
    for (let i = 0; i < image.width; i++) {
      if (pixels[i * 4 + 2] > 150) painted++;
      if (pixels[i * 4] > peak) { peak = pixels[i * 4]; x = i; }
    }
    return { coverage: painted / image.width, peak, position: x / image.width };
  }, png.toString("base64"));
}

test("Automix keeps a moving, visible seek track in compact and expanded players", async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const code = await fs.readFile(path.join(renderer,"automix.js"), "utf8");
    const mix = code.slice(code.indexOf("let mixExitTimer"), code.indexOf("async function analyze("));
    for (const expanded of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 900, height: 400 } });
      await page.setContent(`<body class="compact-player ${expanded ? "lyrics-maximized expanded-player-open" : ""}">
        <div ${expanded ? 'id="expandedPlayer"' : 'class="player"'}><div class="progress-row">
          <input id="seekBar" type="range" max="1000" value="940" style="--seek-position:94%">
        </div></div></body>`);
      for (const sheet of ["styles.css","compactPlayer.css","expandedPlayer.css","musicVideo.css"]) {
        await page.addStyleTag({ path: path.join(renderer, sheet) });
      }
      await page.addStyleTag({content:`
        body { background:#111; }
        body #seekBar { position:fixed; z-index:10; top:22px; left:90px; width:600px !important; --accent:#2876ef; }
      `});
      await page.addScriptTag({content:"const o = {state:{settings:{language:'zh-TW'}},graph:()=>null};" + mix});
      const bar = page.locator("#seekBar");
      await page.evaluate(() => mixProgress(true,120,0));
      await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector("#seekBar")).getPropertyValue("--mix-depth")) > .999);
      assert.equal(await bar.getAttribute("aria-description"),"混音中");
      const first = await scan(page,bar,250);
      await bar.evaluate(el => { el.style.setProperty("--seek-position","6%"); el.value="60"; });
      const second = await scan(page,bar,750);
      for (const frame of [first,second]) {
        assert.ok(frame.coverage>.96 && frame.peak>155, JSON.stringify({expanded,frame}));
      }
      assert.ok(second.position-first.position>.55,JSON.stringify({first,second}));
      await page.evaluate(() => mixProgress(false));
      await page.waitForFunction(() => !document.body.classList.contains("automix-settling"));
      assert.equal(await bar.getAttribute("aria-description"),null);
      assert.equal(await bar.inputValue(),"60");
      await page.emulateMedia({reducedMotion:"reduce"});
      await page.evaluate(() => mixProgress(true));
      assert.equal(await bar.evaluate(el=>getComputedStyle(el).animationName),"none");
      await page.close();
    }
  } finally { await browser.close(); }
});
