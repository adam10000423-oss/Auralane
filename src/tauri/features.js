"use strict";
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { registerFeatures } = require("../main/featureHost");

function secretStorage(key) {
  const available = Buffer.isBuffer(key) && key.length === 32;
  function requireKey() { if (!available) throw new Error("SECURE_STORAGE_UNAVAILABLE"); }
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => available ? "windows_dpapi_wrapped_aes_gcm" : "unavailable",
    encryptString(text) {
      requireKey();
      const nonce = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
      const body = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
      return Buffer.concat([Buffer.from("AT01"), nonce, cipher.getAuthTag(), body]);
    },
    decryptString(data) {
      requireKey();
      if (!Buffer.isBuffer(data) || data.length < 32 || data.subarray(0, 4).toString() !== "AT01") throw new Error("Invalid secret envelope");
      const cipher = crypto.createDecipheriv("aes-256-gcm", key, data.subarray(4, 16));
      cipher.setAuthTag(data.subarray(16, 32));
      return Buffer.concat([cipher.update(data.subarray(32)), cipher.final()]).toString("utf8");
    }
  };
}

async function createFeatures({ root, youtube, emit = () => {}, key, spotifyFactory, spotifyCanvas, openExternal, localTranslation }) {
  if (!path.isAbsolute(root || "")) throw new Error("An absolute private data directory is required");
  const handlers = new Map();
  const contents = new EventEmitter();
  contents.mainFrame = {};
  contents.isDestroyed = () => false;
  contents.send = emit;
  const app = new EventEmitter();
  app.getPath = name => { if (name !== "userData") throw new Error("Unsupported application directory"); return root; };
  let state = { preferences: {} };
  const unavailableSpotify = () => {
    const fail = () => { throw Object.assign(new Error("Spotify native login is not migrated yet"), { code: "TAURI_NOT_MIGRATED" }); };
    return { status: async () => ({ connected: false, displayName: "" }), signIn: fail, disconnect: async () => ({ connected: false }), page: fail, resolve: fail, match: fail, cancel() {}, dispose() {} };
  };
  const host = await registerFeatures({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    mainWindow: () => ({ webContents: contents, isDestroyed: () => false }),
    youtube: () => youtube, app, safeStorage: secretStorage(key), localTranslation,
    getState: () => state,
    setState: next => { state = typeof next === "function" ? next(state) : next; },
    dependencies: {
      createSpotifyLibrary: spotifyFactory || unavailableSpotify,
      spotifyCanvas,
      shell: { openExternal: openExternal || (async () => { throw new Error("Native browser opener unavailable"); }) }
    }
  });
  return {
    request: request => handlers.get("features:request")({ sender: contents, senderFrame: contents.mainFrame }, request),
    dispose: () => host.dispose()
  };
}

module.exports = { createFeatures, secretStorage };
