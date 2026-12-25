(() => {
  "use strict";
  if (window.top !== window || location.origin !== "https://music.youtube.com") return;
  let attempts = 0, accepted = false, pending = false;
  async function publish() {
    if (accepted || pending || ++attempts > 60) { if (accepted || attempts > 60) clearInterval(timer); return; }
    const get = key => window.ytcfg?.get?.(key) ?? window.yt?.config_?.[key];
    const context = get("INNERTUBE_CONTEXT");
    const visitorData = get("VISITOR_DATA") || context?.client?.visitorData || "";
    if (!visitorData) return;
    pending = true;
    try {
      await window.__TAURI__.core.invoke("youtube_capture", { payload: {
        visitorData, dataSyncId: String(get("DATASYNC_ID") || "").split("||")[0],
        webClientVersion: get("INNERTUBE_CLIENT_VERSION") || context?.client?.clientVersion || ""
      } });
      accepted = true;
    } catch { /* A later official navigation can finish sign-in. */ }
    finally { pending = false; }
  }
  const timer = setInterval(publish, 500);
  document.addEventListener("DOMContentLoaded", publish, { once: true });
})();
