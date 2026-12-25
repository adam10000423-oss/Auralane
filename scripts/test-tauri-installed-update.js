"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright-core");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = path.resolve(__dirname, "..");
const artifacts = path.join(root, "dist-tauri", "update-test");
async function waitFor(check, message, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { const result = await check(); if (result) return result; } catch {} await sleep(500); }
  throw new Error(message);
}
function run(exe, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, windowsHide: true, stdio: "ignore" });
    child.on("error", reject); child.on("exit", code => code === 0 ? resolve() : reject(new Error(`Test installer exited ${code}`)));
  });
}
async function attach() {
  await waitFor(async () => (await fetch("http://127.0.0.1:9423/json/list", { signal: AbortSignal.timeout(1000) })).ok, "Installed app debugger did not start");
  const browser = await chromium.connectOverCDP("http://127.0.0.1:9423");
  const page = await waitFor(() => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("http://tauri.localhost") && !/\/(mini|lyrics)\.html/.test(p.url())), "Installed main window missing");
  await page.waitForFunction(() => window.metro, { timeout: 45000 });
  return { browser, page };
}
async function main() {
  try { await fetch("http://127.0.0.1:9423/json/list", { signal: AbortSignal.timeout(1000) }); throw new Error("Debug port already in use"); }
  catch (error) { if (error.message === "Debug port already in use") throw error; }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "auralane-installed-update-"));
  const profile = path.join(directory, "profile"), install = path.join(directory, "app");
  await fs.mkdir(profile);
  const bytes = await fs.readFile(path.join(artifacts, "1.1.1.exe"));
  const signature = (await fs.readFile(path.join(artifacts, "1.1.1.exe.sig"), "utf8")).trim();
  const pubkey = (await fs.readFile(path.join(root, "src-tauri", "updater.pub"), "utf8")).trim();
  let mode = "valid", base, connection;
  const server = http.createServer((request, response) => {
    if (request.url === "/latest.json") {
      const platform = { signature, url: base + "/installer.exe" };
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ version: mode === "old" ? "1.0.0" : mode === "version-mismatch" ? "9.9.9" : "1.1.1", notes: "Isolated installation test", pub_date: new Date().toISOString(), platforms: { "windows-x86_64": platform, "windows-x86_64-nsis": platform } }));
    } else {
      const data = Buffer.from(bytes); if (mode === "tampered") data[500] ^= 1;
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.length }); response.end(data);
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await fs.writeFile(path.join(profile, "test-updater.json"), JSON.stringify({ pubkey, endpoint: base + "/latest.json" }));
  await fs.writeFile(path.join(profile, "preview-state.json"), JSON.stringify({ queue: [], preferences: { workspaceProfiles: { guest: { volume: .37, colorScheme: "dark", material: "glass" } } }, session: null, lyrics: {} }));
  await fs.writeFile(path.join(profile, "update-canary.txt"), "Keep my settings across the update");
  const env = { ...process.env, AURALANE_TAURI_TEST_DATA: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9423 --remote-debugging-address=127.0.0.1" };
  try {
    await run(path.join(artifacts, "1.1.0.exe"), ["/S", "/D=" + install], env);
    const executable = path.join(install, "auralane-tauri-preview.exe");
    await fs.access(executable);
    spawn(executable, [], { env, cwd: install, windowsHide: false, stdio: "ignore" }).unref();
    connection = await attach();
    let { page } = connection;
    const status = () => page.evaluate(() => window.metro.updateStatus());
    assert.match((await status()).version, /^1\.1\.0/);
    await page.waitForFunction(() => Math.abs(document.querySelector("#audio")?.volume - .37) < .001, undefined, { timeout: 45000 });
    const check = () => page.evaluate(() => window.metro.checkForUpdates("adam10000423-oss/Auralane"));
    const download = () => page.evaluate(() => window.metro.downloadUpdate(false));
    const rejected = async operation => {
      let message; try { await operation(); } catch (error) { message = String(error); }
      assert.match(message || "", /signature|verif|version/i);
    };
    await waitFor(async () => (await status()).availableRelease?.version === "1.1.1", "Startup update check did not find 1.1.1");
    mode = "tampered"; await rejected(download);
    mode = "version-mismatch"; await check(); await rejected(download);
    mode = "old"; assert.equal((await check()).availableRelease, null);
    mode = "valid"; await check(); assert.equal((await download()).downloaded, true);
    const cached = path.join(profile, "verified-update.bin");
    const corrupted = await fs.readFile(cached); corrupted[500] ^= 1; await fs.writeFile(cached, corrupted);
    await rejected(() => page.evaluate(() => window.metro.installUpdate()));
    assert.equal((await download()).downloaded, true);
    console.log("Installed 1.1.0: startup check, tampered download/cache rejection, signed-version and downgrade checks passed.");
    await page.evaluate(() => window.metro.installUpdate()).catch(error => { if (!/closed|destroyed|disconnected|Target/i.test(String(error))) throw error; });
    await connection.browser.close().catch(() => {}); connection = null;
    await sleep(5000);
    await waitFor(async () => {
      connection = await attach(); page = connection.page;
      const version = (await status()).version;
      if (/^1\.1\.1/.test(version)) return true;
      await connection.browser.close(); connection = null; return false;
    }, "Updated application did not restart as 1.1.1", 120000);
    assert.equal(await fs.readFile(path.join(profile, "update-canary.txt"), "utf8"), "Keep my settings across the update");
    await page.waitForFunction(() => Math.abs(document.querySelector("#audio")?.volume - .37) < .001, undefined, { timeout: 45000 });
    await page.waitForFunction(() => document.body.dataset.material === "glass", undefined, { timeout: 45000 });
    assert.equal((await check()).availableRelease, null);
    console.log("PASS: genuine signed NSIS 1.1.0 -> 1.1.1 installation, automatic restart, saved volume/theme and profile canary preservation. No headset commands were sent.");
    await page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "app:close-window", args: [] })).catch(() => {});
    await connection.browser.close().catch(() => {}); connection = null;
    await sleep(2000);
    await run(path.join(install, "uninstall.exe"), ["/S"], env);
    await fs.writeFile(path.join(artifacts, "test-result.json"), JSON.stringify({ passed: true, from: "1.1.0", to: "1.1.1", signedWithProductionIdentity: true, installed: true, restarted: true, settingsPreserved: true, tamperRejected: true, headsetTested: false }, null, 2));
  } finally {
    if (connection) await connection.page.evaluate(() => window.__TAURI__.core.invoke("dispatch", { channel: "app:close-window", args: [] })).catch(() => {});
    await connection?.browser.close().catch(() => {});
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    // Leave failed fixtures for inspection; never recursively remove an installation that may still be running.
    console.log("Isolated update fixture:", directory);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
