(function(root) {
  "use strict";
  function allows(track, settings = {}) {
    if (settings.hideAI && (track?.isAI === true || track?.aiGenerated === true)) return false;
    if (settings.explicit === "clean" && track?.explicit === true) return false;
    if (settings.explicit === "explicit" && track?.explicit === false) return false;
    return true;
  }
  function annual(records, year) {
    const songs = /* @__PURE__ */ new Map(), artists = /* @__PURE__ */ new Map();
    let seconds = 0, plays = 0;
    for (const record of records || []) {
      if (!String(record.day).startsWith(`${year}-`)) continue;
      seconds += record.seconds || 0;
      plays += record.plays || 0;
      const id = record.track?.id || record.track?.title;
      const song = songs.get(id) || { track: record.track, seconds: 0 };
      song.seconds += record.seconds || 0;
      songs.set(id, song);
      const artist = record.track?.artist || "Unknown";
      artists.set(artist, (artists.get(artist) || 0) + (record.seconds || 0));
    }
    return { year, seconds, plays, songs: [...songs.values()].sort((a, b) => b.seconds - a.seconds), artists: [...artists].sort((a, b) => b[1] - a[1]) };
  }
  function init(o) {
    const doc = root.document, zh = /^zh/.test(o.state.settings.language);
    const t = (a, b) => zh ? a : b;
    let settings = {}, disposed = false, canvasTrack = "", canvasRevision = 0, canvasPending = false, canvasRetryAt = 0, stageBusy = false, rulesBusy = false;
    const request = o.request || (async (type, payload = {}) => {
      const result = await root.metro.featureRequest({ type, payload });
      if (!result.ok) throw new Error(result.error?.code || "DATA_JOB_FAILED");
      return result.value;
    });
    const grid = doc.querySelector("#settingsView .settings-grid");
    function node(tag, parent, text, cls) {
      const item = doc.createElement(tag);
      if (text) item.textContent = text;
      if (cls) item.className = cls;
      parent?.append(item);
      return item;
    }
    function section(title, category) {
      const item = node("section", grid, "", "settings-card library-extension-settings");
      item.dataset.workspaceCategory = category;
      item.dataset.i18nSkip = "";
      node("h2", item, title);
      return item;
    }
    function command(parent, label, action) {
      const button = node("button", parent, label, "secondary");
      button.type = "button";
      button.onclick = async () => {
        button.disabled = true;
        try {
          await action();
        } catch (error) {
          o.toast(error.message, true);
        } finally {
          button.disabled = false;
        }
      };
      return button;
    }
    async function configure(value) {
      settings = await request("extensions.configure", { settings: value });
      o.state.libraryExtensionSettings = settings;
      void canvasTick();
      return settings;
    }
    function field(parent, label, type = "text") {
      const wrap = node("label", parent, "", "extension-field");
      node("span", wrap, label);
      const input = node("input", wrap);
      input.type = type;
      return input;
    }
    function checkbox(parent, label, key) {
      const input = field(parent, label, "checkbox");
      input.onchange = () => configure({ [key]: input.checked }).catch((error) => {
        input.checked = !input.checked;
        o.toast(error.message, true);
      });
      return input;
    }
    const data = section(t("加密備份與跨裝置同步", "Encrypted backups and device sync"), "sync");
    const row = node("div", data, "", "extension-actions");
    const pass = field(data, t("備份密碼（至少 12 個字元）", "Backup password (12+ characters)"), "password");
    pass.autocomplete = "new-password";
    command(data, t("儲存密碼", "Save password"), async () => {
      await configure({ backupPassword: pass.value });
      pass.value = "";
      o.toast(t("密碼已儲存", "Password saved"));
    });
    const scheduleLabel = node("label", data, "", "extension-field");
    node("span", scheduleLabel, t("自動備份", "Scheduled backups"));
    const schedule = node("select", scheduleLabel);
    for (const [value, label] of [[0, t("關閉", "Off")], [6, t("每 6 小時", "Every 6 hours")], [24, t("每天", "Daily")], [168, t("每週", "Weekly")]]) {
      const option = node("option", schedule, label);
      option.value = value;
    }
    schedule.onchange = () => configure({ intervalHours: Number(schedule.value) }).catch((error) => o.toast(error.message, true));
    const backupList = node("select", data);
    backupList.ariaLabel = t("備份版本", "Backup version");
    command(row, t("立即備份", "Back up now"), async () => {
      await stage();
      await request("extensions.backup");
      await refresh();
    });
    command(row, t("還原選取版本", "Restore selected backup"), async () => {
      if (!backupList.value) return;
      const result = await request("extensions.restore", { id: backupList.value });
      await restore(result);
    });
    command(row, t("匯出備份檔", "Export backup file"), async () => {
      await stage();
      const result = await request("extensions.exportBackup");
      await root.metro.saveTextFile({ title: t("匯出加密備份", "Export encrypted backup"), defaultPath: "Auralane-backup.json", content: JSON.stringify({ format: "auralane-encrypted-backup", version: 1, base64: result.base64 }) });
    });
    const backupFile = field(data, t("匯入備份檔", "Import backup file"), "file");
    backupFile.accept = ".json,.albk";
    command(data, t("預覽並還原備份檔", "Preview and restore backup file"), async () => {
      const selected = backupFile.files?.[0];
      if (!selected) return;
      if (selected.size > 12 * 1024 * 1024) throw new Error("BACKUP_TOO_LARGE");
      let base64;
      if (/\.json$/i.test(selected.name)) {
        const wrapper = JSON.parse(await selected.text());
        if (wrapper.format !== "auralane-encrypted-backup" || wrapper.version !== 1) throw new Error("INVALID_BACKUP");
        base64 = wrapper.base64;
      } else {
        const bytes = new Uint8Array(await selected.arrayBuffer());
        let text = "";
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        base64 = btoa(text);
      }
      const password = pass.value;
      await restore(await request("extensions.importBackup", { base64, password }));
      pass.value = "";
    });
    const client = field(data, "Google Desktop OAuth Client ID");
    client.autocomplete = "off";
    const clientSecret = field(data, "Google OAuth Client Secret", "password");
    clientSecret.autocomplete = "off";
    const cloudRow = node("div", data, "", "extension-actions");
    command(cloudRow, t("連接 Google Drive", "Connect Google Drive"), async () => {
      await configure({ clientId: client.value.trim() });
      await request("extensions.connect", { secret: clientSecret.value });
      clientSecret.value = "";
      await refresh();
    });
    command(cloudRow, t("立即同步", "Sync now"), async () => {
      await stage();
      await request("extensions.sync");
      await refresh();
    });
    command(cloudRow, t("中斷連接", "Disconnect"), async () => {
      await request("extensions.disconnect");
      await refresh();
    });
    const cloudFiles = node("select", data);
    cloudFiles.ariaLabel = t("雲端備份版本", "Cloud backup version");
    command(cloudRow, t("讀取雲端備份", "List cloud backups"), async () => {
      const files = await request("extensions.cloudList");
      cloudFiles.replaceChildren();
      for (const file2 of files) {
        const option = node("option", cloudFiles, new Date(file2.modifiedTime).toLocaleString() + " · " + file2.name.slice(0, 20));
        option.value = file2.id;
      }
    });
    command(cloudRow, t("還原雲端備份", "Restore cloud backup"), async () => {
      if (cloudFiles.value) await restore(await request("extensions.cloudRestore", { id: cloudFiles.value }));
    });
    const autoSync = checkbox(data, t("自動同步聆聽紀錄", "Automatically sync listening history"), "autoSync");
    const cloudStatus = node("p", data, "", "status");
    cloudStatus.setAttribute("role", "status");
    const imports = section(t("匯入播放清單", "Import playlists"), "sync");
    const file = field(imports, "CSV / JSON / M3U", "file");
    file.accept = ".csv,.json,.m3u,.m3u8";
    const importStatus = node("p", imports, "", "status"), preview = node("div", imports, "", "extension-import-preview");
    let imported = null;
    command(imports, t("比對並預覽", "Match and preview"), async () => {
      const selected = file.files?.[0];
      if (!selected) return;
      if (selected.size > 8 * 1024 * 1024) throw new Error("IMPORT_TOO_LARGE");
      imported = await request("extensions.matchImport", { text: await selected.text(), name: selected.name });
      preview.replaceChildren();
      importStatus.textContent = `${imported.matched.length} / ${imported.total} · ${t("未比對", "Unmatched")}: ${imported.unmatched.length}`;
      for (const track of imported.matched.slice(0, 100)) node("p", preview, `${track.title} — ${track.artist || ""}`);
      confirmImport.disabled = !imported.matched.length;
    });
    command(imports, t("取消比對", "Cancel matching"), () => request("extensions.cancelImport"));
    const confirmImport = command(imports, t("建立本機清單", "Create local playlist"), async () => {
      if (!imported?.matched.length) return;
      await o.importPlaylist(imported.name, imported.matched);
      imported = null;
      preview.replaceChildren();
      confirmImport.disabled = true;
    });
    confirmImport.disabled = true;
    const downloads = section(t("自動下載規則", "Automatic download rules"), "sync");
    const autoDownload = checkbox(downloads, t("啟用自動下載", "Enable automatic downloads"), "autoDownload"), liked = checkbox(downloads, t("喜歡的歌曲", "Liked songs"), "downloadLiked");
    const quota = field(downloads, t("容量上限（MiB）", "Storage limit (MiB)"), "number");
    quota.min = 128;
    quota.max = 4096;
    quota.step = 128;
    quota.onchange = () => configure({ downloadMiB: Number(quota.value) }).catch((error) => o.toast(error.message, true));
    const playlistChoices = node("div", downloads, "", "extension-playlists");
    const playback = section(t("歌曲內容與動態封面", "Song content and animated artwork"), "playback");
    const canvasEnabled = checkbox(playback, t("放大時顯示歌曲動態封面", "Animated song artwork in expanded player"), "canvas");
    const canvasStatus = node("output", playback, "", "muted");
    canvasStatus.setAttribute("aria-live", "polite");
    const hideAI = checkbox(playback, t("隱藏標示為 AI 生成的歌曲", "Hide songs labeled AI-generated"), "hideAI");
    const explicitLabel = node("label", playback, "", "extension-field");
    node("span", explicitLabel, t("內容版本", "Content version"));
    const explicit = node("select", explicitLabel);
    for (const [value, label] of [["all", t("全部", "All")], ["clean", t("排除露骨內容", "Exclude explicit")], ["explicit", t("排除已標示的乾淨版", "Exclude labeled clean versions")]]) {
      const option = node("option", explicit, label);
      option.value = value;
    }
    explicit.onchange = () => configure({ explicit: explicit.value }).catch((error) => o.toast(error.message, true));
    const artwork = doc.createElement("video");
    artwork.className = "song-canvas";
    artwork.muted = true;
    artwork.loop = true;
    artwork.playsInline = true;
    artwork.preload = "none";
    artwork.addEventListener("error", () => {
      releaseCanvas(); canvasRetryAt = Date.now() + 60000;
      canvasStatus.textContent = t("動態封面暫時無法播放", "Animated artwork temporarily unavailable");
    });
    function releaseCanvas() {
      artwork.pause();
      artwork.removeAttribute("src");
      artwork.load();
      artwork.remove();
    }
    async function canvasTick() {
      const track = o.state.currentTrack, expanded = o.state.lyricsExpanded && !doc.hidden;
      if (disposed) return;
      const eligible = settings.canvas && expanded && !o.state.musicVideo?.active();
      const key = eligible && track?.id ? `${track.id}|${track.spotifyOrigin || ""}` : "";
      if (key === canvasTrack) {
        if (!key || canvasPending) return;
        if (artwork.getAttribute("src")) {
          if (!artwork.isConnected) doc.querySelector("#lyricsFullscreenCoverArt")?.append(artwork);
          if (o.audio.paused) artwork.pause();
          else if (artwork.paused) void artwork.play().catch(() => {
          });
          return;
        }
        if (Date.now() < canvasRetryAt) return;
      }
      canvasTrack = key;
      const token = ++canvasRevision;
      releaseCanvas();
      if (!key) { canvasPending = false; canvasStatus.textContent = ""; return; }
      canvasPending = true;
      canvasStatus.textContent = t("載入動態封面…", "Loading animated artwork…");
      try {
        const found = await request("media.canvas", { track: { id: track.id, title: track.title, artist: track.artist || "", spotifyOrigin: track.spotifyOrigin, lengthSeconds: track.lengthSeconds || track.durationSeconds } });
        if (token !== canvasRevision) return;
        canvasRetryAt = Date.now() + 300000;
        if (!found?.url) { canvasStatus.textContent = t("這首歌曲沒有可用的動態封面", "No animated artwork for this recording"); return; }
        const cover = doc.querySelector("#lyricsFullscreenCoverArt");
        if (!cover) return;
        artwork.src = found.url;
        cover.append(artwork);
        if (!o.audio.paused) await artwork.play();
        canvasStatus.textContent = t("動態封面已載入", "Animated artwork loaded");
      } catch (error) {
        if (token === canvasRevision) {
          releaseCanvas(); canvasRetryAt = Date.now() + 30000;
          canvasStatus.textContent = /SPOTIFY_SIGN_IN_REQUIRED|SPOTIFY_LOGIN_TIMEOUT/.test(error.message)
            ? t("請先連接 Spotify 以載入動態封面", "Connect Spotify to load animated artwork")
            : t("動態封面暫時無法取得", "Animated artwork temporarily unavailable");
        }
      } finally {
        if (token === canvasRevision) canvasPending = false;
      }
    }
    const updateCanvas = () => { void canvasTick(); };
    o.audio.addEventListener("play", updateCanvas);
    o.audio.addEventListener("pause", updateCanvas);
    doc.addEventListener("visibilitychange", updateCanvas);
    async function stage() {
      if (stageBusy || !o.state.musicWorkspace) return;
      stageBusy = true;
      try {
        await request("extensions.snapshot", { snapshot: await o.snapshot() });
      } finally {
        stageBusy = false;
      }
    }
    async function restore(result) {
      if (!root.confirm(t("還原備份會取代目前的本機佇列與清單，確定繼續？", "Replace the current local queue and playlists with this backup?"))) return;
      await o.restore(result.snapshot);
      await refresh();
    }
    async function applyRules() {
      if (rulesBusy || !settings.autoDownload || !root.navigator.onLine) return;
      rulesBusy = true;
      try {
        const sources = [...settings.downloadLiked ? o.likedTracks() : [], ...o.state.localPlaylists.filter((p) => settings.downloadPlaylists?.includes(p.id)).flatMap((p) => p.tracks || [])];
        await o.autoDownload(sources.filter((track) => allows(track, settings)), settings.downloadMiB);
      } finally {
        rulesBusy = false;
      }
    }
    async function refresh() {
      if (disposed) return;
      settings = await request("extensions.status");
      o.state.libraryExtensionSettings = settings;
      for (const [input, key] of [[autoSync, "autoSync"], [autoDownload, "autoDownload"], [liked, "downloadLiked"], [canvasEnabled, "canvas"], [hideAI, "hideAI"]]) input.checked = Boolean(settings[key]);
      schedule.value = String(settings.intervalHours);
      quota.value = settings.downloadMiB;
      explicit.value = settings.explicit;
      if (doc.activeElement !== client) client.value = settings.clientId;
      backupList.replaceChildren();
      for (const value of settings.backups) {
        const option = node("option", backupList, new Date(value.created).toLocaleString());
        option.value = value.id;
      }
      cloudStatus.textContent = settings.error || settings.drive.error || (settings.drive.authorizing ? t("等待授權…", "Waiting for authorization…") : settings.drive.connected ? t("Google Drive 已連接", "Google Drive connected") : t("Google Drive 未連接", "Google Drive disconnected"));
      playlistChoices.replaceChildren();
      for (const playlist of o.state.localPlaylists) {
        const input = field(playlistChoices, playlist.name, "checkbox");
        input.checked = settings.downloadPlaylists.includes(playlist.id);
        input.onchange = () => {
          const ids = new Set(settings.downloadPlaylists);
          input.checked ? ids.add(playlist.id) : ids.delete(playlist.id);
          void configure({ downloadPlaylists: [...ids] }).catch((error) => o.toast(error.message, true));
        };
      }
    }
    const off = root.metro.onFeatureEvent?.((event) => {
      if (event.type === "extensions.listening") void o.mergeListening(event.payload).catch((error) => o.toast(error.message, true));
      if (event.type === "cast.state") {
        castState = event.payload;
        o.castChanged?.(castState);
        renderCastState();
      }
      if (event.type === "extensions.import") importStatus.textContent = `${event.payload.done}/${event.payload.total}`;
      if (event.type === "extensions.state") void refresh().catch(error => o.toast(error.message, true));
    });
    const output = doc.querySelector("#audioOutputMenu"), castSection = node("section", output, "", "extension-cast");
    castSection.dataset.i18nSkip="";
    const castHead=node("div",castSection,"","cast-head");node("strong",castHead,t("投放","Casting"));
    const castList=node("div",castSection,"","cast-device-list"),castControls=node("div",castSection,"","cast-session");
    let castState = { active: false }, castDevice = null, discovering=false,castPending=false;
    const castStatus = node("div", castControls, "", "cast-status");castStatus.setAttribute("aria-live","polite");
    const castActions=node("div",castControls,"","cast-session-actions");
    const castIcon=(name)=>root.AuralanePlayerIcons?.svg(name)||"";
    function styleCastButton(button,icon,label,iconOnly=false){
      button.classList.add(iconOnly?"cast-icon-button":"cast-scan-button");button.replaceChildren();
      button.insertAdjacentHTML("afterbegin",castIcon(icon));
      if(!iconOnly)node("span",button,label);
      button.title=label;button.setAttribute("aria-label",label);
    }
    function renderCastState(){
      castControls.hidden=!castState.active;
      castStatus.replaceChildren();
      if(castState.active){node("strong",castStatus,castState.device?.name||castDevice?.name||t("投放裝置","Casting device"));node("small",castStatus,castState.playing?t("播放中","Playing"):t("已暫停","Paused"));}
      if(pauseCast){styleCastButton(pauseCast,castState.playing?"pause":"play",castState.playing?t("暫停投放","Pause casting"):t("繼續投放","Resume casting"),true);pauseCast.disabled=!castState.active||castPending;}
      if(stopCast)stopCast.disabled=!castState.active||castPending;
      for(const row of castList.querySelectorAll("[data-cast-device]")){const active=castState.active&&row.dataset.castDevice===(castState.device?.id||castDevice?.id);row.classList.toggle("active",active);row.setAttribute("aria-pressed",String(active));row.disabled=castPending;}
    }
    let pauseCast,stopCast;
    async function castCommand(action, value) {
      if(castPending)return castState;
      castPending=true;renderCastState();
      try{castState=await request("cast.command",{action,...value===void 0?{}:{value}});return castState;}
      finally{castPending=false;renderCastState();}
    }
    const scanCast=command(castHead,t("搜尋裝置","Find devices"),async()=>{
      if(discovering)return;
      discovering=true;scanCast.setAttribute("aria-busy","true");scanCast.classList.add("is-searching");styleCastButton(scanCast,"refresh",t("搜尋中","Searching"));
      try{
        const devices=await request("cast.discover");castList.replaceChildren();
        if(!devices.length)node("p",castList,t("找不到投放裝置","No casting devices found"),"cast-empty");
        for(const device of devices){
          const row=command(castList,device.name,async()=>{
            if(castPending)return;
            if(o.state.onlineTogether?.isActive())throw new Error("CAST_ROOM_NOT_SUPPORTED");
            if(!o.state.currentTrack)throw new Error("CAST_TRACK_REQUIRED");
            castPending=true;renderCastState();
            try{castState=await request("cast.start",{id:device.id,track:o.state.currentTrack,position:o.audio.currentTime||0});castDevice=device;o.audio.pause();}
            finally{castPending=false;renderCastState();}
          });
          row.className="cast-device-row";row.dataset.castDevice=device.id;row.replaceChildren();row.insertAdjacentHTML("afterbegin",castIcon("cast"));
          const names=node("span",row);node("strong",names,device.name);node("small",names,device.protocol);row.title=device.name;
        }
        renderCastState();
      }finally{discovering=false;scanCast.removeAttribute("aria-busy");scanCast.classList.remove("is-searching");styleCastButton(scanCast,"cast",t("搜尋裝置","Find devices"));}
    });
    scanCast.dataset.castDiscover="";styleCastButton(scanCast,"cast",t("搜尋裝置","Find devices"));
    pauseCast=command(castActions,t("暫停投放","Pause casting"),()=>castCommand(castState.playing?"pause":"resume"));pauseCast.dataset.castPause="";
    stopCast=command(castActions, t("停止投放", "Stop casting"), async () => {
      await castCommand("stop");
      castDevice = null;
    });
    stopCast.dataset.castStop="";styleCastButton(stopCast,"stop",t("停止投放","Stop casting"),true);renderCastState();
    const timer = setInterval(() => {
      void canvasTick();
    }, 750), snapshotTimer = setInterval(() => {
      void stage().then(applyRules).catch(() => {
      });
    }, 6e4);
    const ready = refresh().then(stage);
    ready.catch((error) => o.toast(error.message, true));
    function showAnnual(year = (/* @__PURE__ */ new Date()).getFullYear()) {
      const result = annual(o.state.musicWorkspace?.getData()?.records, year), dialog = node("dialog", doc.body, "", "annual-dialog");
      const toolbar = node("header", dialog, "", "extension-actions"), yearInput = node("input", toolbar);
      yearInput.type = "number";
      yearInput.min = 2e3;
      yearInput.max = (/* @__PURE__ */ new Date()).getFullYear();
      yearInput.value = year;
      yearInput.ariaLabel = t("年份", "Year");
      command(toolbar, t("檢視", "View"), () => {
        const value = Number(yearInput.value);
        if (!Number.isInteger(value) || value < 2e3 || value > (/* @__PURE__ */ new Date()).getFullYear()) return;
        dialog.close();
        showAnnual(value);
      });
      const close = command(toolbar, t("關閉", "Close"), () => dialog.close());
      o.setIconButton(close, "close", t("關閉", "Close"));
      const pages = [`${year} · Auralane`, `${Math.round(result.seconds / 60)} ${t("分鐘", "minutes")} · ${result.plays} ${t("次播放", "plays")}`, result.songs[0]?.track?.title || t("沒有聆聽紀錄", "No listening history"), result.artists[0]?.[0] || "—"];
      let index = 0;
      const canvas = node("canvas", dialog);
      canvas.width = 720;
      canvas.height = 900;
      function draw() {
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#121719";
        ctx.fillRect(0, 0, 720, 900);
        ctx.fillStyle = "#79dfbb";
        ctx.font = "600 30px Segoe UI";
        ctx.fillText("Auralane Replay", 54, 84);
        ctx.fillStyle = "#ffffff";
        ctx.font = "600 44px Segoe UI";
        const lines = root.AuralaneLyricsCard.wrap(ctx, pages[index], 612);
        lines.forEach((line, i) => ctx.fillText(line, 54, 280 + i * 64));
        ctx.font = "22px Segoe UI";
        ctx.fillStyle = "#aab4b8";
        ctx.fillText(`${index + 1}/${pages.length}`, 54, 840);
      }
      const actions = node("footer", dialog, "", "extension-actions");
      const prev = command(actions, t("上一頁", "Previous"), () => {
        index = Math.max(0, index - 1);
        draw();
      }), next = command(actions, t("下一頁", "Next"), () => {
        index = Math.min(pages.length - 1, index + 1);
        draw();
      });
      o.setIconButton(prev, "previous", "Previous");
      o.setIconButton(next, "next", "Next");
      command(actions, t("下載卡片", "Download card"), () => new Promise((resolve) => canvas.toBlob((blob) => {
        if (blob) {
          const url = URL.createObjectURL(blob), a = node("a");
          a.href = url;
          a.download = `Auralane-Replay-${year}-${index + 1}.png`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1e3);
        }
        resolve();
      }, "image/png")));
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      draw();
      dialog.showModal();
    }
    return {
      ready,
      refresh,
      canvasTick,
      canvasState: () => ({ pending: canvasPending, attached: artwork.isConnected, width: artwork.videoWidth, paused: artwork.paused, status: canvasStatus.textContent }),
      showAnnual,
      allows: (track) => allows(track, settings),
      stage,
      casting: () => castState.active,
      toggleCast: () => castCommand(castState.playing ? "pause" : "resume"),
      async castTrack(track) {
        if (!castState.active || !castDevice) return false;
        castState = await request("cast.start", { id: castDevice.id, track, position: 0 });
        renderCastState();
        return true;
      },
      destroy() {
        disposed = true;
        canvasRevision++;
        clearInterval(timer);
        clearInterval(snapshotTimer);
        off?.();
        releaseCanvas();
        o.audio.removeEventListener("play", updateCanvas);
        o.audio.removeEventListener("pause", updateCanvas);
        doc.removeEventListener("visibilitychange", updateCanvas);
        for (const item of [data, imports, downloads, playback, castSection]) item.remove();
      }
    };
  }
  const api = { init, allows, annual };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AuralaneLibraryExtensions = api;
})(typeof window === "object" ? window : globalThis);
