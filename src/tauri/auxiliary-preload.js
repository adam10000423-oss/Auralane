"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const invoke = (channel, value) => ipcRenderer.invoke("aux:request", { channel, value });
const on = (channel, callback) => { const listener = (_event, value) => callback(value); ipcRenderer.on(channel, listener); return () => ipcRenderer.removeListener(channel, listener); };
contextBridge.exposeInMainWorld("metro", Object.freeze({
  miniPlayerReady: () => invoke("mini:ready"),
  miniPlayerStatus: () => invoke("mini:status"),
  closeMiniPlayer: () => invoke("mini:close"),
  sendMiniPlayerCommand: value => invoke("mini:command", value),
  setMiniAlwaysOnTop: value => invoke("mini:set-always-on-top", value),
  startMiniDrag: value => ipcRenderer.send("aux:drag", { phase: "start", value }),
  moveMiniDrag: value => ipcRenderer.send("aux:drag", { phase: "move", value }),
  endMiniDrag: () => ipcRenderer.send("aux:drag", { phase: "end" }),
  showMainWindow: () => invoke("mini:show-main"),
  onMiniPlayerState: callback => on("mini:state", callback),
  onMiniPlayerWindowState: callback => on("mini:window-state", callback),
  onLyricUpdate: callback => on("lyric:changed", callback),
  toggleLyricWindow: () => invoke("lyric:toggle"),
  moveLyricWindowTop: () => invoke("lyric:move-top")
}));
