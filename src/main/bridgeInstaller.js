"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream, createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { migrate } = require("./bridgeMigration");

// Pin the exact published artifact in the bridge, not a checksum fetched alongside it.
const name = "Auralane-Tauri-1.2.0-x64-setup.exe";
const url = "https://github.com/adam10000423-oss/Auralane/releases/download/tauri-v1.2.0/" + name;
const hash = "f58fe8967df57643892f854117faed7971f04ca9a469dd27a327b081d1b9c529";
const size = 112292178;
const targetId = "com.auralane.tauri.preview";

async function verify(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size !== size) throw new Error("Invalid installer size");
  const sha = createHash("sha256");
  for await (const buf of createReadStream(file)) sha.update(buf);
  if (sha.digest("hex") !== hash) throw new Error("Installer integrity check failed");
}

async function download(dir, fetcher, progress) {
  const file = path.join(dir, name);
  try { await verify(file); return file; } catch (e) { if (e.code !== "ENOENT") await fs.unlink(file); }
  const part = path.join(dir, randomUUID()+".part");
  try {
    const res = await fetcher(url, { credentials:"omit", cache:"no-store", signal:AbortSignal.timeout(15 * 60 * 1000) });
    if (res.status !== 200 || !res.body) throw new Error("Download unavailable");
    let bytes = 0, last = -1;
    await pipeline(res.body, new Transform({ transform(chunk,encoding,cb) {
      bytes += chunk.length;
      if (bytes > size) return cb(new Error("Oversized download"));
      const percent = Math.floor(85 * bytes / size);
      if (percent !== last) progress(last = percent);
      cb(null,chunk);
    }}),createWriteStream(part,{flags:"wx"}));
    await verify(part);
    await fs.rename(part,file);
    return file;
  } finally { await fs.unlink(part).catch(()=>{}); }
}

async function checkClosed() {
  const tasklist = path.join(process.env.SystemRoot,"System32","tasklist.exe");
  const { stdout } = await promisify(execFile)(tasklist, ["/FI","IMAGENAME eq auralane-tauri-preview.exe","/FO","CSV","/NH"],{ windowsHide:true, timeout:12000 });
  if (/auralane-tauri-preview\.exe/i.test(stdout)) throw new Error("TAURI_RUNNING");
}

async function runInstaller(file) {
  await verify(file);
  return new Promise((resolve,reject) => {
    const child = spawn(file,[],{cwd:path.dirname(file),stdio:"ignore",shell:false});
    child.once("error",reject);
    child.once("exit",code => code === 0 ? resolve() : reject(new Error("Setup cancelled or failed")));
  });
}

function createBridge({ app, dialog, shell, getWindow, getState, notify }) {
  const source = app.getPath("userData");
  const target = path.join(app.getPath("appData"),targetId);
  const zh = app.getLocale().toLowerCase().startsWith("zh");
  const text = (a,b) => zh ? a : b;
  const title = "Auralane 1.2.0";
  const marker = path.join(source,"tauri-120-installed.json");
  const notes = text(
    "Windows 版改用 Tauri。按下載更新後，會先驗證安裝檔，再複製設定、背景、下載歌曲及歌詞快取。請先關閉新版並預留足夠空間。舊版不會移除。新版需重新登入，歌詞微調與本機紀錄可從本機備份還原。",
    "Upgrade to Tauri for Windows. Close the Tauri player first. Setup verifies the installer and copies settings, background, downloads and cached lyrics. Keep enough free space for a second copy. Electron stays installed. Sign in again and restore the local backup for lyric offsets and history."
  );
  let pending;
  function offer() {
    notify("available",{ version:"1.2.0",releaseName:title,releaseNotes:notes });
    return { packaged:true,version:app.getVersion(),available:true,latest:"1.2.0" };
  }
  function progress(percent) {
    getWindow()?.setProgressBar(percent/100);
    notify("progress",{percent});
  }
  async function upgrade(win) {
    const answer = await dialog.showMessageBox(win,{type:"question",title,message:text("升級並複製本機資料？","Upgrade and copy local data?"),
      detail:notes,buttons:[text("升級","Upgrade"),text("稍後","Later")],cancelId:1,defaultId:0});
    if (answer.response !== 0) { offer(); return { canceled:true }; }
    await checkClosed();
    const dir = path.join(source,"upgrade-1.2.0");
    await fs.mkdir(dir,{recursive:true});
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error("Invalid upgrade directory");
    progress(0);
    const file = await download(dir,fetch,progress);
    progress(86);
    const { readBrowserRecords } = require("./bridgeRecords");
    const live = await win.webContents.executeJavaScript("backupStorageSnapshot()");
    const snapshot = await readBrowserRecords(source, live);
    const result = await migrate({source,target,state:getState(),snapshot,checkClosed,progress:f=>progress(86+Math.floor(f*13))});
    progress(100);
    const summary = text(
      "已複製 "+result.songs+" 首下載、"+result.lyrics+" 筆歌詞快取。舊資料仍保留。未匯入的快取或檔案："+(result.extraLyrics+result.skipped)+"。",
      "Copied "+result.songs+" downloads and "+result.lyrics+" cached lyrics. Originals retained. Files or cache entries skipped: "+(result.extraLyrics+result.skipped)+"."
    );
    const detail = result.backup ? text(
      "安裝後請開啟 Auralane Tauri Preview，登入原帳號。在設定的「還原備份」選取下方檔案，以帶入自訂歌詞、逐首微調、歌單及紀錄。同名資料會被取代，請勿公開備份。",
      "After setup, open Auralane Tauri Preview and sign in. In Settings, restore this private backup to import custom lyrics, offsets, playlists and history. This replaces matching entries."
    )+"\n\n"+result.backup : text("請在新版重新登入。","Sign in again in the new app.");
    await checkClosed();
    await runInstaller(file);
    const installed = path.join(process.env.LOCALAPPDATA,"Auralane Tauri Preview","auralane-tauri-preview.exe");
    const confirmed = await fs.stat(installed).then(s=>s.isFile(),()=>false);
    if (confirmed) {
      await fs.writeFile(marker, JSON.stringify({version:"1.2.0",backup:result.backup}));
      await fs.unlink(file).catch(()=>{});
    }
    notify("current",{version:app.getVersion()});
    const done = await dialog.showMessageBox(win,{title,type:"info",message:summary,detail,
      buttons: result.backup ? [text("顯示備份檔","Show backup"),text("關閉","Close")] : ["OK"],cancelId:result.backup?1:0});
    if (result.backup && done.response === 0) shell.showItemInFolder(result.backup);
    return { ok:true };
  }
  return {
    offer,
    async startup() {
      if (!await fs.stat(marker).catch(()=>false)) offer();
    },
    start(event) {
      const win = getWindow();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error("Invalid updater window");
      if (!pending) pending = upgrade(win).catch(error=>{
        const message = error.message === "TAURI_RUNNING" ? text("請先關閉 Auralane Tauri Preview，再重試。","Close Auralane Tauri Preview and retry.")
          : /space|ENOSPC/i.test(error.message) ? text("磁碟空間不足。請清出空間後重試。","Free up disk space and retry.")
          : text("升級未完成，舊版資料仍保留。請確認網路及檔案權限後重試。","Upgrade incomplete. Your original files are safe. Check network and file permissions, then retry.");
        notify("error",{message});
        return {ok:false};
      }).finally(()=>{ getWindow()?.setProgressBar(-1); pending = null; });
      return pending;
    }
  };
}
module.exports = { createBridge, verify, download, checkClosed, runInstaller };
