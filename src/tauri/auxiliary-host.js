"use strict";
const { app, BrowserWindow, ipcMain, screen, session, Menu } = require("electron");
const path = require("node:path");
const readline = require("node:readline");
const net = require("node:net");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");
const root = process.env.AURALANE_TAURI_DATA_DIRECTORY;
if (!root || !path.isAbsolute(root)) throw new Error("Private auxiliary data directory required");
fs.mkdirSync(path.join(root, "electron-auxiliary"), { recursive: true });
app.setPath("userData", path.join(root, "electron-auxiliary"));
app.setName("Auralane Auxiliary");
if (process.env.AURALANE_TAURI_TEST_DATA === root && process.env.AURALANE_AUX_TEST_PORT === "9424") {
  app.commandLine.appendSwitch("remote-debugging-port", "9424");
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
const windows = new Map(), states = new Map();
let pinned = true, closing = false, drag = null;
let transport, idleExit;
const write = value => transport.write(JSON.stringify(value) + "\n");
const emit = value => write({ event: "native:auxiliary", payload: value });
const status = label => ({ active: windows.has(label), ...(label === "mini" ? { alwaysOnTop: pinned } : {}) });
function guard(event) {
  const entry = [...windows].find(([, window]) => window.webContents === event.sender);
  if (!entry || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pathToFileURL(path.join(__dirname, "auxiliary", entry[0] === "mini" ? "mini.html" : "lyrics.html")).href) throw new Error("Forbidden auxiliary frame");
  return entry[0];
}
function send(label, value = states.get(label)) { const window = windows.get(label); if (window && value) window.webContents.send(label === "mini" ? "mini:state" : "lyric:changed", value); }
function open(config) {
  const { label } = config;
  if (!["mini", "lyrics"].includes(label)) throw new Error("Unknown auxiliary window");
  clearTimeout(idleExit);
  states.set(label, config.state || {});
  if (windows.has(label)) { const existing = windows.get(label); existing.show(); existing.focus(); send(label); return status(label); }
  const mini = label === "mini", saved = config.bounds || {};
  if (mini) pinned = config.pinned !== false;
  const number = (key, fallback, min, max) => Number.isFinite(saved[key]) ? Math.max(min, Math.min(max, saved[key])) : fallback;
  const width = number("width", mini ? 380 : 620, mini ? 320 : 360, mini ? 480 : 4096);
  const height = number("height", mini ? 154 : 72, mini ? 140 : 56, mini ? 166 : 2160);
  let position = {};
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const work = screen.getDisplayMatching({ x: Math.round(saved.x), y: Math.round(saved.y), width, height }).workArea;
    position = { x: Math.round(Math.max(work.x, Math.min(work.x + work.width - width, saved.x))), y: Math.round(Math.max(work.y, Math.min(work.y + work.height - height, saved.y))) };
  }
  const window = new BrowserWindow({ ...position, width, height, minWidth: mini ? 320 : 360, minHeight: mini ? 140 : 56,
    ...(mini ? { maxWidth: 480, maxHeight: 166 } : {}), title: mini ? "Auralane Mini Player" : "Auralane Lyrics",
    icon: path.join(__dirname, "auralane-icon.ico"), frame: false, transparent: true, backgroundColor: "#00000000", resizable: true, thickFrame: true,
    maximizable: false, fullscreenable: false, alwaysOnTop: !mini || pinned, skipTaskbar: !mini, show: false,
    webPreferences: { preload: path.join(__dirname, "auxiliary-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: mini } });
  windows.set(label, window);
  window.setMenu(null);
  if (mini) window.webContents.on("context-menu", () => {
    Menu.buildFromTemplate([
      { label: "Song audio", click: () => emit({ type: "command", value: { command: "source-song" } }) },
      { label: "Video", click: () => emit({ type: "command", value: { command: "source-mv" } }) }
    ]).popup({ window });
  });
  if (mini) window.setAlwaysOnTop(pinned, "floating");
  const url = pathToFileURL(path.join(__dirname, "auxiliary", mini ? "mini.html" : "lyrics.html")).href;
  window.webContents.on("will-navigate", (event, target) => { if (target !== url) event.preventDefault(); });
  window.webContents.on("will-attach-webview", event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  const save = () => emit({ type: "bounds", label, value: window.getBounds() });
  window.on("move", save); window.on("resize", save);
  window.on("closed", () => { windows.delete(label); if (mini) drag = null; if (!closing) emit({ type: "closed", label }); });
  window.once("ready-to-show", () => { window.show(); send(label); });
  window.webContents.on("did-finish-load", () => send(label));
  window.webContents.on("before-input-event", (event, input) => {
    if (!input.control && !input.meta) return;
    if (input.key.toLowerCase() === "w") { event.preventDefault(); window.close(); }
    if (input.key.toLowerCase() === "r") { event.preventDefault(); window.reload(); }
  });
  void window.loadURL(url);
  return status(label);
}
ipcMain.handle("aux:request", (event, request) => {
  const label = guard(event), { channel, value } = request || {}, window = windows.get(label);
  if (label === "mini") {
    if (channel === "mini:ready") { send(label); return status(label); }
    if (channel === "mini:status") return status(label);
    if (channel === "mini:close") { window.close(); return status(label); }
    if (channel === "mini:set-always-on-top" && typeof value === "boolean") {
      pinned = value; window.setAlwaysOnTop(pinned, "floating"); emit({ type: "pin", value: pinned });
      window.webContents.send("mini:window-state", { alwaysOnTop: pinned }); return status(label);
    }
    if (channel === "mini:show-main") { emit({ type: "command", value: { command: "restore-main" } }); return null; }
    if (channel === "mini:command") {
      const allowed = ["restore-main", "play-toggle", "next", "previous", "seek", "volume", "like"];
      if (!value || !allowed.includes(value.command) || JSON.stringify(value).length > 2048) throw new Error("Invalid playback command");
      emit({ type: "command", value }); return null;
    }
  } else {
    if (channel === "lyric:toggle") { window.close(); return status(label); }
    if (channel === "lyric:move-top") {
      const bounds = window.getBounds(), work = screen.getDisplayMatching(bounds).workArea;
      window.setPosition(Math.round(work.x + (work.width - bounds.width) / 2), work.y + 12); return { moved: true };
    }
  }
  throw new Error("Auxiliary operation not allowed");
});
ipcMain.on("aux:drag", (event, request) => {
  if (guard(event) !== "mini") return;
  const window = windows.get("mini"), { phase, value } = request || {};
  if (phase === "end") { drag = null; window.setResizable(true); return; }
  if (!Number.isFinite(value?.screenX) || !Number.isFinite(value?.screenY)) return;
  if (phase === "start") { drag = { x: value.screenX, y: value.screenY, bounds: window.getBounds() }; window.setResizable(false); }
  if (phase === "move" && drag) window.setBounds({ ...drag.bounds, x: Math.round(drag.bounds.x + value.screenX - drag.x), y: Math.round(drag.bounds.y + value.screenY - drag.y) });
});
app.on("window-all-closed", () => {
  // A quick reopen should reuse this process, not race a second profile owner.
  clearTimeout(idleExit);
  idleExit = setTimeout(() => {
    if (windows.size) return;
    closing = true;
    session.defaultSession.flushStorageData();
    app.exit(0);
  }, 3000);
});
async function main() {
  await app.whenReady();
  const port = Number(process.env.AURALANE_AUX_PORT), token = process.env.AURALANE_AUX_TOKEN;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(token || "")) throw new Error("Authenticated parent connection required");
  delete process.env.AURALANE_AUX_PORT; delete process.env.AURALANE_AUX_TOKEN;
  transport = net.createConnection({ host: "127.0.0.1", port });
  transport.on("error", () => { closing = true; app.quit(); });
  await new Promise((resolve, reject) => { transport.once("connect", resolve); transport.once("error", reject); });
  write({ token });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => callback({ responseHeaders: { ...details.responseHeaders,
    "Content-Security-Policy": ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http://127.0.0.1:* data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'"] } }));
  const input = readline.createInterface({ input: transport, crlfDelay: Infinity });
  input.on("line", line => { void (async () => {
    let request;
    try {
      if (line.length > 32 * 1024 * 1024) throw new Error("Auxiliary message too large");
      request = JSON.parse(line);
      if (!Number.isSafeInteger(request.id) || !Array.isArray(request.args)) throw new Error("Invalid auxiliary message");
      const value = request.args[0]; let result;
      if (request.channel === "open") result = open(value);
      else if (request.channel === "state" && ["mini", "lyrics"].includes(value?.label)) {
        const previous = states.get(value.label);
        if (value.state?.clockOnly && value.state.trackId === previous?.trackId) states.set(value.label, { ...previous, ...value.state, clockOnly: false });
        else if (!value.state?.clockOnly) states.set(value.label, value.state);
        send(value.label, value.state); result = status(value.label);
      }
      else if (request.channel === "close" && ["mini", "lyrics"].includes(value?.label)) { windows.get(value.label)?.close(); result = status(value.label); }
      else if (request.channel === "ignore-mouse") { windows.get("lyrics")?.setIgnoreMouseEvents(value === true, { forward: true }); result = null; }
      else throw new Error("Unsupported host operation");
      write({ id: request.id, value: result ?? null });
    } catch (error) { write({ id: request?.id, error: error.message }); }
  })(); });
  input.once("close", () => { closing = true; session.defaultSession.flushStorageData(); transport.destroy(); app.exit(0); });
}
main().catch(error => { console.error("Auxiliary host startup failed:", error.message); app.exit(1); });
