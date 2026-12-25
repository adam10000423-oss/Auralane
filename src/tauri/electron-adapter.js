"use strict";

// Reuse the existing preload contract without exposing Node or Electron to WebView2.
const listeners = new Map();
const pendingListeners = new Map();
const tauri = window.__TAURI__;
if (!tauri?.core?.invoke || !tauri?.event?.listen) throw new Error("Tauri bridge unavailable.");

function report(error) {
  console.error("[tauri-bridge]", error);
}

const ipcRenderer = {
  async invoke(channel, ...args) {
    await Promise.all([...pendingListeners.values()]);
    if (channel === "app:extract-artwork-color") return require("./artwork-color").extractArtworkColor(args[0], tauri.core.invoke);
    if (channel === "music:recognize") {
      const payload = args[0] || {};
      const bytes = new Uint8Array(payload.samples);
      if (!bytes.length || bytes.length > 192000 * 15 * 4) throw new Error("Invalid recorded audio size");
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      args = [{ ...payload, samples: undefined, samplesBase64: btoa(binary) }];
    }
    const value = await tauri.core.invoke("dispatch", { channel, args });
    if (channel === "session:save") localStorage.removeItem("auralane:tauri:session-fallback");
    if (channel === "session:get" && value == null) {
      try { return JSON.parse(localStorage.getItem("auralane:tauri:session-fallback") || "null"); }
      catch { return value; }
    }
    return value;
  },
  on(channel, callback) {
    let group = listeners.get(channel);
    if (!group) {
      group = new Set();
      listeners.set(channel, group);
      const subscription = tauri.event.listen(channel.replaceAll(":", "-"), event => {
        for (const handler of [...(listeners.get(channel) || [])]) {
          try { handler({}, event.payload); } catch (error) { report(error); }
        }
      });
      pendingListeners.set(channel, subscription);
      subscription.catch(report);
      if (channel === "lyric:changed") subscription.then(() => ipcRenderer.invoke("lyric:ready")).catch(report);
    }
    group.add(callback);
    return ipcRenderer;
  },
  removeListener(channel, callback) {
    const group = listeners.get(channel);
    group?.delete(callback);
    if (group?.size === 0) {
      const subscription = pendingListeners.get(channel);
      listeners.delete(channel);
      pendingListeners.delete(channel);
      subscription?.then(unlisten => unlisten()).catch(report);
    }
    return ipcRenderer;
  },
  send(channel, ...args) { void ipcRenderer.invoke(channel, ...args).catch(report); },
  sendSync(channel, ...args) {
    // WebView IPC cannot block synchronously. Persist a reload fallback first.
    if (channel !== "session:save-sync") throw new Error(`Unsupported synchronous IPC: ${channel}`);
    localStorage.setItem("auralane:tauri:session-fallback", JSON.stringify(args[0] || {}));
    void ipcRenderer.invoke("session:save", ...args).catch(report);
    return true;
  }
};

module.exports = {
  ipcRenderer,
  contextBridge: {
    exposeInMainWorld(name, api) {
      Object.defineProperty(window, name, { value: Object.freeze(api), configurable: false });
    }
  }
};
