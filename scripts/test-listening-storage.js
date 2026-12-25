"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright-core");

test("full localStorage: migrate v1, retain progress and snapshots across reloads and account changes", async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" }));
    await page.goto("https://listening.test/");
    const key = "auralane:listening-tools:v1:alpha";
    const start = async () => {
      await page.addScriptTag({ path: path.resolve(__dirname, "../src/renderer/listeningTools.js") });
      await page.evaluate(async () => {
        window.owner = "alpha";
        window.errors = [];
        window.audio = Object.assign(new EventTarget(), { currentTime: 0, playbackRate: 1, volume: 1, paused: true, dataset: {} });
        let ms = 0;
        const state = { currentTrack: { id: "fixture" }, queue: [{ id: "fixture" }] };
        const now = new Date(2026, 9, 23, 12).getTime();
        window.tools = AuralaneListeningTools.create({ state, els: { audio }, getAccountId: () => owner,
          autoTick: false, now: () => now + ms, monotonicNow: () => ms, onError: e => errors.push(e.message) });
        window.advance = seconds => {
          if (audio.paused) { audio.paused = false; audio.dispatchEvent(new Event("playing")); }
          ms += seconds * 1000; audio.currentTime += seconds; tools.tick();
        };
        await tools.ready;
      });
    };
    const full = await page.evaluate(key => {
      localStorage.setItem(key, JSON.stringify({ version: 1, days: [{ date: "2026-10-23", seconds: 12 }],
        snapshots: [{ id: "keep", name: "Manual", tracks: [{ id: "original" }] }] }));
      localStorage.setItem("auralane:appearance:alpha", "keep");
      let padding = "";
      for (let n = 1024 * 1024; n; n = Math.floor(n / 2)) {
        for (let attempts = 0; attempts < 16; attempts++) {
          const next = padding + "x".repeat(n);
          try { localStorage.setItem("padding", next); padding = next; }
          catch (error) { if (error.name !== "QuotaExceededError") throw error; break; }
        }
      }
      try { localStorage.setItem(key, localStorage.getItem(key) + " "); }
      catch (error) { return error.name; }
    }, key);
    assert.equal(full, "QuotaExceededError");
    await start();
    assert.deepEqual(await page.evaluate(async key => {
      const writes = [];
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) { writes.push(this.name); return original.apply(this, args); };
      advance(6);
      const ok = await tools.flush();
      IDBObjectStore.prototype.put = original;
      return [ok, writes, tools.summary().seconds, tools.listSnapshots()[0].id, localStorage.getItem(key),
        localStorage.getItem("auralane:appearance:alpha"), errors];
    }, key), [true, ["days"], 18, "keep", null, "keep", []]);
    const saved = await page.evaluate(async () => {
      await Promise.all(Array.from({length: 7}, (_, i) => tools.saveSnapshot("Auto: " + i, { automatic: true })));
      const before = tools.listSnapshots().map(s => s.name);
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () { this.transaction.abort(); };
      let failed = false;
      try { await tools.saveSnapshot("Auto: failed", { automatic: true }); } catch { failed = true; }
      IDBObjectStore.prototype.put = original;
      const after = tools.listSnapshots().map(s => s.name);
      advance(2);
      window.owner = "beta"; await tools.refreshAccount();
      const other = tools.summary().seconds;
      await tools.saveSnapshot("Beta");
      const result = await tools.exportStorage();
      await tools.destroy();
      return { before, after, failed, other, result, errors };
    });
    assert.deepEqual(saved.before, ["Auto: 6","Auto: 5","Auto: 4","Auto: 3","Auto: 2","Manual"]);
    assert.deepEqual(saved.after, saved.before);
    assert.equal(saved.failed, true);
    assert.equal(saved.other, 0);
    assert.deepEqual(saved.errors, []);
    assert.equal(JSON.parse(saved.result[key]).days[0].seconds, 20);
    assert.equal(Object.keys(saved.result).length, 2);
    await page.reload();
    await start();
    assert.deepEqual(await page.evaluate(async saved => {
      const before = tools.listSnapshots().map(s => s.name);
      await tools.deleteSnapshot("keep");
      await tools.undoDelete();
      await tools.saveSnapshot("New");
      const rest = await tools.importStorage([...Object.entries(saved), ["other", "ok"]]);
      const after = tools.listSnapshots().map(s => s.name);
      const seconds = tools.summary().seconds;
      window.owner = "beta"; await tools.refreshAccount();
      const beta = tools.listSnapshots().map(s => s.name);
      await tools.destroy();
      return [before, after, seconds, rest, beta, errors];
    }, saved.result), [saved.before, saved.before, 20, [["other","ok"]], ["Beta"], []]);

    // Interrupt an upgrade after opening the transaction. No partial data may replace v1.
    await page.evaluate(() => {
      localStorage.removeItem("padding");
      localStorage.setItem("auralane:listening-tools:v1:gamma", JSON.stringify({
        version:1, snapshots:[], days:[{date:"2026-10-23",seconds:27}]
      }));
    });
    await start();
    assert.deepEqual(await page.evaluate(async () => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "snapshots") this.transaction.abort();
        else return original.apply(this,args);
      };
      window.owner = "gamma";
      await tools.refreshAccount();
      IDBObjectStore.prototype.put = original;
      const preserved = localStorage.getItem("auralane:listening-tools:v1:gamma");
      window.owner = "beta"; await tools.refreshAccount();
      window.owner = "gamma"; await tools.refreshAccount();
      const seconds = tools.summary().seconds;
      await tools.destroy();
      return [JSON.parse(preserved).days[0].seconds, seconds, errors.length];
    }), [27,27,1]);
  } finally { await browser.close(); }
});
