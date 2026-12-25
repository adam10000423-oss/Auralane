"use strict";
const crypto = require("node:crypto");
const http = require("node:http");
const { fault, MAX } = require("./libraryData");
async function bounded(response, limit = MAX) {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw fault("DRIVE_RESPONSE_TOO_LARGE");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > limit) throw fault("DRIVE_RESPONSE_TOO_LARGE");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
function createDrive({ vault, openExternal, fetcher = fetch, changed = () => {
} }) {
  let pending = null, lastError = "";
  const secrets = async () => JSON.parse(await vault.get() || "{}");
  const save = (value) => vault.set(null, JSON.stringify(value));
  async function token() {
    const data = await secrets();
    if (data.accessToken && data.expires > Date.now() + 3e4) return data.accessToken;
    if (!data.refreshToken || !data.clientId) throw fault("DRIVE_SIGN_IN_REQUIRED");
    const response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: data.clientId, ...data.clientSecret ? { client_secret: data.clientSecret } : {}, refresh_token: data.refreshToken, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(15e3)
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw fault("DRIVE_SIGN_IN_REQUIRED");
    }
    const result = JSON.parse((await bounded(response, 65536)).toString());
    await save({ ...data, accessToken: result.access_token, expires: Date.now() + (Number(result.expires_in) || 3600) * 1e3 });
    return result.access_token;
  }
  async function api(url, options = {}) {
    const response = await fetcher(url, { ...options, redirect: "error", headers: { ...options.headers, Authorization: "Bearer " + await token() }, signal: AbortSignal.timeout(3e4) });
    if (!response.ok) {
      await response.body?.cancel();
      throw fault(response.status === 429 ? "DRIVE_RATE_LIMITED" : response.status === 401 ? "DRIVE_SIGN_IN_REQUIRED" : "DRIVE_REQUEST_FAILED");
    }
    return response;
  }
  async function status() {
    const data = await secrets();
    return { connected: Boolean(data.refreshToken), authorizing: Boolean(pending), error: lastError };
  }
  function cancel() {
    if (pending) {
      clearTimeout(pending.timer);
      pending.server.closeAllConnections();
      pending.server.close();
      pending = null;
    }
  }
  async function begin(clientId, clientSecret = "") {
    if (!/^[A-Za-z0-9_-]{8,200}\.apps\.googleusercontent\.com$/.test(clientId || "") || typeof clientSecret !== "string" || clientSecret.length > 512) throw fault("DRIVE_CLIENT_ID_REQUIRED");
    cancel();
    lastError = "";
    const state = crypto.randomBytes(32).toString("base64url"), verifier = crypto.randomBytes(48).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const attempt = { timer: null, server: null };
    let redirect;
    const server = http.createServer((request, response) => {
      void (async () => {
        if (typeof request.url !== "string" || request.url.length > 4096) {
          response.writeHead(400).end("Invalid authorization callback");
          return;
        }
        const url2 = new URL(request.url, redirect);
        if (pending !== attempt || attempt.consumed || request.method !== "GET" || url2.pathname !== "/oauth/drive" || url2.searchParams.get("state") !== state) {
          response.writeHead(403).end("Invalid authorization callback");
          return;
        }
        if (!url2.searchParams.get("code")) {
          response.writeHead(400).end("Authorization cancelled");
          lastError = "DRIVE_AUTH_CANCELLED";
          cancel();
          changed();
          return;
        }
        attempt.consumed = true;
        response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }).end("Authorization received. Return to Auralane.");
        try {
          const result = await fetcher("https://oauth2.googleapis.com/token", {
            method: "POST",
            redirect: "error",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ client_id: clientId, ...clientSecret ? { client_secret: clientSecret } : {}, code: url2.searchParams.get("code"), code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect }),
            signal: AbortSignal.timeout(15e3)
          });
          if (!result.ok) {
            await result.body?.cancel();
            throw fault("DRIVE_AUTH_FAILED");
          }
          const data = JSON.parse((await bounded(result, 65536)).toString());
          if (pending !== attempt) return;
          const existing = await secrets();
          if (!data.refresh_token && !existing.refreshToken) throw fault("DRIVE_REFRESH_PERMISSION_REQUIRED");
          await save({ ...existing, clientId, clientSecret, accessToken: data.access_token, refreshToken: data.refresh_token || existing.refreshToken, expires: Date.now() + Number(data.expires_in || 3600) * 1e3 });
        } catch (error) {
          lastError = error.code || "DRIVE_AUTH_FAILED";
        } finally {
          if (pending === attempt) cancel();
          changed();
        }
      })().catch(() => {
        if (!response.headersSent) response.writeHead(500).end("Authorization failed");
      });
    });
    attempt.server = server;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    redirect = `http://127.0.0.1:${server.address().port}/oauth/drive`;
    attempt.timer = setTimeout(() => {
      if (pending === attempt) {
        lastError = "DRIVE_AUTH_TIMEOUT";
        cancel();
        changed();
      }
    }, 3e5);
    attempt.timer.unref?.();
    pending = attempt;
    const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", scope: "https://www.googleapis.com/auth/drive.appdata", state, code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent" });
    try {
      await openExternal(url);
    } catch {
      cancel();
      throw fault("DRIVE_BROWSER_UNAVAILABLE");
    }
    return { authorizing: true };
  }
  async function list() {
    const response = await api("https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({ spaces: "appDataFolder", q: "trashed = false and name contains 'auralane-'", fields: "files(id,name,modifiedTime,size)", pageSize: "100", orderBy: "modifiedTime desc" }));
    const result = JSON.parse((await bounded(response, 262144)).toString());
    return (result.files || []).filter((file) => /^[A-Za-z0-9_-]{1,200}$/.test(file.id || "") && /^auralane-[a-zA-Z0-9_-]+\.albk$/.test(file.name || ""));
  }
  async function upload(bytes, deviceId) {
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX || !/^[A-Za-z0-9_-]{1,80}$/.test(deviceId)) throw fault("INVALID_BACKUP");
    const name = `auralane-${deviceId}.albk`, existing = (await list()).find((file) => file.name === name), boundary = "auralane-" + crypto.randomBytes(16).toString("hex");
    const metadata = { name, ...!existing ? { parents: ["appDataFolder"] } : {} };
    const prefix = [`--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify(metadata), `--${boundary}`, "Content-Type: application/octet-stream", "", ""].join("\r\n");
    const body = Buffer.concat([Buffer.from(prefix), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const response = await api("https://www.googleapis.com/upload/drive/v3/files" + (existing ? "/" + existing.id : "") + "?uploadType=multipart", { method: existing ? "PATCH" : "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body });
    await response.body?.cancel();
    return { uploaded: true };
  }
  async function download(id) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id || "") || !(await list()).some((file) => file.id === id)) throw fault("DRIVE_FILE_NOT_FOUND");
    return bounded(await api(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`));
  }
  return { status, begin, list, upload, download, cancel, async disconnect() {
    cancel();
    const data = await secrets();
    delete data.accessToken;
    delete data.refreshToken;
    delete data.clientSecret;
    delete data.expires;
    await save(data);
    changed();
  } };
}
module.exports = { createDrive, bounded };
