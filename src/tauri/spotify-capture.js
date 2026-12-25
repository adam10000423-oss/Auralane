(() => {
  "use strict";
  if (window.top !== window || location.origin !== "https://open.spotify.com") return;
  let access = "", client = "", pending = false, published = "";
  const diagnostics = { sessionElement: false, sessionAccessToken: false, apiTokenStatus: null, accessTokenStatus: null };
  let profileName = "";
  function publishProfile(value) {
    const me = value?.data?.me;
    const profile = me?.profile?.data || me?.profile || me?.profileAttributes || me?.account;
    const name = value?.display_name || profile?.displayName || profile?.name;
    if (typeof name !== "string" || !name.trim() || name.length > 200) return;
    profileName = name.trim();
    void window.__TAURI__.core.invoke("spotify_session", { payload: { displayName: profileName, diagnostics } }).catch(() => {});
  }
  function adoptToken(value) {
    const token = value?.accessToken || value?.access_token;
    if (value?.isAnonymous === true || typeof token !== "string" || token.length < 20 || token.length > 8192) return;
    access = "Bearer " + token;
    void publish();
  }
  function readSession() {
    const node = document.getElementById("session");
    diagnostics.sessionElement = Boolean(node);
    if (!node || node.textContent.length > 512000) return;
    try { const value = JSON.parse(node.textContent); diagnostics.sessionAccessToken = Boolean(value.accessToken || value.access_token); adoptToken(value); } catch { /* Only the official JSON session envelope is supported. */ }
  }
  async function publish() {
    const fingerprint = access + "\n" + client;
    if (pending || published === fingerprint || !access) return;
    pending = true;
    try {
      await window.__TAURI__.core.invoke("spotify_capture", { payload: { authorization: access, clientToken: client } });
      published = fingerprint;
    } catch { /* Anonymous tokens are rejected; a later authenticated request can retry. */ }
    finally { pending = false; if (access + "\n" + client !== fingerprint) void publish(); }
  }
  function headers(url, value) {
    try {
      if (new URL(url, location.href).origin !== "https://api-partner.spotify.com") return;
      const data = new Headers(value);
      const authorization = data.get("authorization");
      if (authorization?.startsWith("Bearer ")) access = authorization;
      client = data.get("client-token") || client;
      void publish();
    } catch { /* Not a supported request. */ }
  }
  const original = window.fetch;
  window.fetch = async function (input, options) {
    const url = typeof input === "string" ? input : input?.url || String(input);
    headers(url, options?.headers || input?.headers);
    const response = await original.apply(this, arguments);
    try {
      const target = new URL(url, location.href);
      if (response.ok && (target.origin === "https://api-partner.spotify.com" || target.origin === "https://api.spotify.com" && target.pathname === "/v1/me")) {
        void response.clone().text().then(text => { if (text.length <= 512000) publishProfile(JSON.parse(text)); }).catch(() => {});
      }
      if (target.origin === "https://open.spotify.com" && target.pathname === "/api/token") diagnostics.apiTokenStatus = response.status;
      if (target.origin === "https://open.spotify.com" && target.pathname === "/get_access_token") diagnostics.accessTokenStatus = response.status;
      if (response.ok && target.origin === "https://open.spotify.com" && ["/api/token", "/get_access_token"].includes(target.pathname)) {
        void response.clone().text().then(text => {
          if (text.length > 512000) return;
          adoptToken(JSON.parse(text));
        }).catch(() => {});
      }
      if (response.ok && target.origin === "https://clienttoken.spotify.com" && target.pathname === "/v1/clienttoken") {
        void response.clone().text().then(text => {
          if (text.length > 512000) return;
          const token = JSON.parse(text)?.granted_token?.token;
          if (typeof token === "string" && token.length <= 8192) { client = token; void publish(); }
        }).catch(() => {});
      }
    } catch { /* No credentials are read from unrelated origins or page inputs. */ }
    return response;
  };
  const originalOpen = XMLHttpRequest.prototype.open, originalSet = XMLHttpRequest.prototype.setRequestHeader;
  const requests = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url) { requests.set(this, { url: String(url), headers: {} }); return originalOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const request = requests.get(this);
    if (request) { request.headers[name] = value; headers(request.url, request.headers); }
    return originalSet.apply(this, arguments);
  };
  let sessionAccepted = false, sessionPending = false, tries = 0;
  async function finishSession() {
    readSession();
    if (++tries > 60 || sessionAccepted) { clearInterval(sessionTimer); return; }
    if (sessionPending) return;
    const profile = document.querySelector('[data-testid="user-widget-link"], [data-testid="user-widget-name"], [data-testid="user-widget-button"]');
    if (!profile) return;
    sessionPending = true;
    try {
      const displayName = profileName || profile.getAttribute("title") || profile.getAttribute("aria-label") || profile.textContent || "";
      await window.__TAURI__.core.invoke("spotify_session", { payload: { displayName: displayName.slice(0, 200), diagnostics } });
      sessionAccepted = true;
    } catch { /* Native validation rejects missing user cookies. */ }
    finally { sessionPending = false; }
  }
  const sessionTimer = setInterval(finishSession, 500);
  function refreshToken() {
    for (const path of ["/api/token", "/get_access_token?reason=transport&productType=web_player"]) {
      void window.fetch(path, { credentials: "same-origin", signal: AbortSignal.timeout(10000) }).then(() => {
        void window.__TAURI__.core.invoke("spotify_session", { payload: { diagnostics } }).catch(() => {});
      }).catch(() => {});
    }
  }
  refreshToken();
  document.addEventListener("DOMContentLoaded", () => {
    readSession(); void finishSession();
    if (!access) refreshToken();
  }, { once: true });
})();
