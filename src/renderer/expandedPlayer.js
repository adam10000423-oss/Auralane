(function(root) {
  "use strict";
  root.AuralaneExpandedPlayer = { init(o) {
    const doc = root.document, stage = doc.createElement("section");
    const t=source=>root.AURALANE_COMPONENT_I18N?.[o.state.settings.language]?.[source]||source;
    stage.id = "expandedPlayer"; stage.hidden = true; stage.dataset.panel = "none";
    stage.dataset.i18nSkip = ""; stage.setAttribute("aria-label", "Now playing");
    const make = (tag, cls, parent) => { const node = doc.createElement(tag); node.className = cls; parent.append(node); return node; };
    const layout = make("div", "expanded-layout", stage);
    const summary = make("div", "expanded-summary", layout), artwork = make("div", "expanded-artwork", summary);
    const tabs = make("div", "expanded-panel-buttons", summary);
    const modes = make("div", "expanded-modes", tabs), output = make("div", "expanded-output", tabs);
    const outputCaption = make("div", "expanded-output-caption", summary);
    const content = make("div", "expanded-content", layout), main = make("div", "expanded-main", content);
    const caption = make("div", "expanded-origin", main);
    const meta = make("div", "expanded-track", main), names = make("div", "expanded-names", meta);
    const title = make("h2", "expanded-title", names), artist = make("div", "expanded-artist", names);
    const titleText = make("span", "expanded-marquee-text", title), artistText = make("span", "expanded-marquee-text", artist);
    const actions = make("div", "expanded-track-actions", meta);
    const more = make("button", "expanded-more", actions); more.type = "button";
    const preview = make("button", "expanded-lyric-preview", main); preview.type = "button";
    const progress = make("div", "expanded-progress", main), transport = make("div", "expanded-transport", main);
    const details = make("div", "expanded-details", content);
    summary.insertBefore(main, tabs);
    const coverPlay = make("button", "expanded-cover-play", artwork); coverPlay.type = "button";
    const highlight = make("button", "expanded-best-part", artwork);
    highlight.type = "button";
    highlight.hidden = true;
    highlight.onclick = () => o.jumpToPart?.();
    const autoplay = make("button", "expanded-autoplay", modes); autoplay.type = "button";
    more.onclick = event => {event.stopPropagation();o.more?.(more);};
    coverPlay.onclick = () => doc.getElementById("playButton")?.click();
    preview.onclick = () => doc.getElementById("lyricsButton")?.click();
    autoplay.onclick = () => { doc.getElementById("settingsSmartQueue")?.click(); refresh(); };
    doc.body.append(stage);
    let moved = [], active = false, theater = false, controlsTimer = null, scrubbing = false;
    let previewLine = null, previewText = "", previewSourceWords = null, previewWords = [];
    function stopPreviewFill() { for (const word of previewWords) root.AuralaneLyricFill?.reset(word); }
    const seek = doc.getElementById("seekBar");
    const cover = doc.getElementById("lyricsFullscreenCoverArt"), coverAriaHidden = cover?.getAttribute("aria-hidden");
    function enter() {
      if (active) return;
      o.state.compactPlayer?.close();
      active = true; stage.hidden = false; stage.dataset.panel = "none";
      cover?.removeAttribute("aria-hidden");
      const placements = [
        ["#rightPanel", details], ["#lyricsFullscreenCoverArt", artwork], ["footer.player .controls", transport],
        ["footer.player .progress-row", progress], ["#likeButton", actions], ["#lyricsButton", tabs], ["#queueButton", tabs],
        [".audio-output-control", output], ["#shuffleButton", modes], ["#repeatButton", modes]
      ];
      moved = placements.map(([selector, parent]) => {
        const element = doc.querySelector(selector); if (!element) return null;
        const anchor = doc.createComment("expanded-player-return"); element.before(anchor); parent.append(element);
        return { element, anchor };
      }).filter(Boolean);
      artwork.prepend(doc.getElementById("lyricsFullscreenCoverArt"));
      actions.append(more); tabs.prepend(doc.getElementById("lyricsButton")); tabs.append(doc.getElementById("queueButton"));
      modes.prepend(doc.getElementById("shuffleButton"), doc.getElementById("repeatButton"));
      doc.body.classList.add("expanded-player-open");
      refresh();
    }
    function exit() {
      if (!active) return;
      o.state.compactPlayer?.close();
      setTheater(false); scrubbing = false; delete stage.dataset.scrubbing;
      for (const { element, anchor } of [...moved].reverse()) { anchor.after(element); anchor.remove(); }
      moved = []; active = false; stage.hidden = true; stage.dataset.panel = "none";
      stopPreviewFill();
      if (coverAriaHidden !== null && coverAriaHidden !== undefined) cover?.setAttribute("aria-hidden", coverAriaHidden);
      doc.body.classList.remove("expanded-player-open");
      delete doc.body.dataset.expandedPanel;
      o.state.compactPlayer?.refresh(); o.state.compactPlayer?.fit?.();
      o.state.musicVideo?.refresh();
    }
    function setPanel(panel) {
      if (!active) return;
      stage.dataset.panel = stage.dataset.panel === panel ? "none" : panel;
      doc.body.dataset.expandedPanel = stage.dataset.panel;
      for (const id of ["lyrics", "queue"]) {
        const button = doc.getElementById(id + "Button"), selected = stage.dataset.panel === id;
        button?.classList.toggle("active", selected); button?.setAttribute("aria-pressed", String(selected));
      }
      if (stage.dataset.panel === "lyrics") o.lyricsShown?.();
      preview.setAttribute("aria-expanded", String(stage.dataset.panel === "lyrics"));
      updateLyric();
      if (theater) showControls();
    }
    function refresh() {
      if (!active) return;
      if (theater && !o.state.musicVideo?.active()) setTheater(false);
      const current = o.state.currentTrack, media = o.state.musicVideo?.getState();
      const track = current && media?.trackId === current.id && media.songTrack || current;
      const nextTitle = track?.title || "Auralane", nextArtist = track?.artist || track?.artists?.map(a => a.name || a.title).filter(Boolean).join(", ") || "";
      const namesChanged=titleText.textContent!==nextTitle||artistText.textContent!==nextArtist;
      if (titleText.textContent !== nextTitle) titleText.textContent = nextTitle;
      if (artistText.textContent !== nextArtist) artistText.textContent = nextArtist;
      title.title = title.textContent; artist.title = artist.textContent;
      if(namesChanged)scheduleNameMeasure();
      caption.textContent = o.state.queueSource?.title || t("Now playing");
      stage.setAttribute("aria-label",t("Now playing"));
      outputCaption.textContent = doc.getElementById("audioOutputLabel")?.textContent || "";
      o.setIconButton(more, "more", t("More song actions"));
      more.setAttribute("aria-haspopup","menu");
      o.setIconButton(coverPlay, o.audio.paused ? "play" : "pause", t(o.audio.paused?"Play":"Pause"));
      o.refreshPart?.(highlight);
      o.setIconButton(autoplay, "autoplay", t("Autoplay recommendations"));
      autoplay.setAttribute("aria-pressed", String(o.state.settings.smartQueue !== false));
      updateLyric();
      if (!doc.body.dataset.expandedPanel) doc.body.dataset.expandedPanel = "none";
      for (const id of ["lyrics", "queue"]) {
        const button = doc.getElementById(id + "Button"), selected = stage.dataset.panel === id;
        button?.setAttribute("aria-pressed", String(selected)); button?.classList.toggle("active", selected);
      }
    }
    function updateLyric() {
      if (!active) return;
      const hidden = stage.dataset.panel === "lyrics";
      if(preview.inert!==hidden)preview.inert=hidden;
      if(preview.getAttribute("aria-hidden")!==String(hidden))preview.setAttribute("aria-hidden",String(hidden));
      if(hidden||doc.hidden||theater){
        for(const word of previewWords)root.AuralaneLyricFill?.pauseWord(word);
        return;
      }
      const snapshot = o.lyricSnapshot?.(), line = snapshot?.line;
      const text = line?.text || o.currentLyric?.() || "…";
      const timed = Boolean(root.AuralaneLyricFill && o.renderLyric && line?.words?.some(word => word.start != null && word.end != null && Number.isFinite(Number(word.start)) && Number(word.end) > Number(word.start)));
      if (line !== previewLine || text !== previewText || line?.words !== previewSourceWords) {
        stopPreviewFill();
        previewLine = line; previewText = text; previewSourceWords = line?.words;
        preview.setAttribute("dir", /[\u0590-\u08ff]/.test(text) ? "rtl" : "ltr");
        preview.setAttribute("aria-label", text);
        if (timed) preview.innerHTML = o.renderLyric(line);
        else preview.textContent = text;
        previewWords = [...preview.querySelectorAll(".lyric-fluid-word")];
      }
      if (Number.isFinite(snapshot?.now)) {
        for (const word of previewWords) root.AuralaneLyricFill.update(word, snapshot.now, o.audio, Boolean(snapshot.playing));
      }
      preview.title = t("Lyrics");
    }
    let nameMeasureFrame=0;
    function scheduleNameMeasure(){if(!nameMeasureFrame)nameMeasureFrame=requestAnimationFrame(()=>{nameMeasureFrame=0;measureNames();});}
    function measureNames() {
      if (!active) return;
      const measured=[[title,titleText],[artist,artistText]].map(([host,text])=>({host,distance:Math.max(0,text.scrollWidth-host.clientWidth)}));
      for (const {host,distance} of measured) {
        host.classList.toggle("is-overflowing", distance > 2);
        host.style.setProperty("--marquee-offset", `${-distance}px`);
        host.style.setProperty("--marquee-duration", `${Math.max(9, distance / 28 + 5)}s`);
      }
    }
    function showControls() {
      if (!theater) return;
      clearTimeout(controlsTimer);
      if (stage.dataset.controlsHidden !== "false") stage.dataset.controlsHidden = "false";
      if (doc.body.classList.contains("mv-controls-hidden")) doc.body.classList.remove("mv-controls-hidden");
      if (o.audio.paused) return;
      controlsTimer = setTimeout(function hideWhenIdle() {
        const focused = doc.activeElement;
        if (!theater || o.audio.paused) return;
        const menu = doc.querySelector('#moreMenu:not(.hidden),#compactMorePanel:not([hidden]),#qualityMenu:not(.hidden),#sleepMenu:not(.hidden),#audioOutputMenu:not(.hidden),dialog[open]');
        const nativePicker = root.CSS?.supports("selector(select:open)") && stage.querySelector("select:open");
        if (scrubbing || menu || nativePicker || focused?.matches(":focus-visible") && stage.contains(focused)) {
          // Resume hiding after a menu closes or keyboard focus leaves, without requiring mouse movement.
          controlsTimer = setTimeout(hideWhenIdle, 1000);
          return;
        }
        stage.dataset.controlsHidden = "true"; doc.body.classList.add("mv-controls-hidden");
      }, 3000);
    }
    function setTheater(value, options = {}) {
      const next = Boolean(value && active && o.state.musicVideo?.getState().visible);
      if (next === theater) return;
      theater = next; stage.dataset.theater = String(theater);
      doc.body.classList.toggle("expanded-video-theater", theater);
      if(options.manageFullscreen!==false)Promise.resolve(o.fullscreen?.(theater)).catch(()=>{});
      const controls=doc.querySelector("#expandedPlayer .controls");
      if(theater && controls){controls.prepend(doc.getElementById("shuffleButton"));controls.append(doc.getElementById("repeatButton"));}
      else modes.prepend(doc.getElementById("shuffleButton"),doc.getElementById("repeatButton"));
      clearTimeout(controlsTimer);
      if (theater) { stage.dataset.panel = "none"; doc.body.dataset.expandedPanel = "none"; showControls(); }
      else { delete stage.dataset.controlsHidden; doc.body.classList.remove("mv-controls-hidden"); }
      o.state.musicVideo?.refresh(); refresh();
    }
    const pointerMove = () => {
      if (!theater) return;
      showControls();
    };
    const keyDown = event => {
      if (!theater) return;
      if(doc.querySelector("#moreMenu:not(.hidden),dialog[open]"))return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); setTheater(false); }
      else showControls();
    };
    const seekStart = () => { if (active) { scrubbing = true; stage.dataset.scrubbing = "true"; showControls(); } };
    const seekEnd = () => { if (scrubbing) { scrubbing = false; delete stage.dataset.scrubbing; showControls(); } };
    const stageClick = event => { if (theater && event.target.tagName === "VIDEO") { doc.getElementById("playButton")?.click(); showControls(); } };
    doc.addEventListener("pointermove", pointerMove, { passive: true });
    doc.addEventListener("keydown", keyDown, true);
    doc.addEventListener("pointerup", seekEnd); doc.addEventListener("pointercancel", seekEnd);
    seek?.addEventListener("pointerdown", seekStart); seek?.addEventListener("lostpointercapture", seekEnd);
    stage.addEventListener("click", stageClick); stage.addEventListener("focusin", showControls);
    const nameObserver = new ResizeObserver(scheduleNameMeasure); nameObserver.observe(names);
    const audioChanged = () => { if (active) { refresh(); if (theater) showControls(); } };
    const lyricEvents = ["timeupdate", "seeked", "seeking", "ratechange", "waiting", "stalled", "playing", "emptied"];
    o.audio.addEventListener("play", audioChanged); o.audio.addEventListener("pause", audioChanged);
    for (const event of lyricEvents) o.audio.addEventListener(event, updateLyric);
    doc.addEventListener("visibilitychange", updateLyric);
    const outputObserver = new MutationObserver(() => { if (active) outputCaption.textContent = doc.getElementById("audioOutputLabel")?.textContent || ""; });
    const outputLabel = doc.getElementById("audioOutputLabel"); if (outputLabel) outputObserver.observe(outputLabel, { childList: true, characterData: true, subtree: true });
    return { enter, exit, setPanel, refresh, updateLyric, setTheater, isTheater: () => theater, destroy() {
      exit(); clearTimeout(controlsTimer);cancelAnimationFrame(nameMeasureFrame);nameMeasureFrame=0; nameObserver.disconnect(); outputObserver.disconnect();
      doc.removeEventListener("pointermove", pointerMove); doc.removeEventListener("keydown", keyDown, true);
      doc.removeEventListener("pointerup", seekEnd); doc.removeEventListener("pointercancel", seekEnd);
      seek?.removeEventListener("pointerdown", seekStart); seek?.removeEventListener("lostpointercapture", seekEnd);
      stage.removeEventListener("click", stageClick); stage.removeEventListener("focusin", showControls);
      o.audio.removeEventListener("play", audioChanged); o.audio.removeEventListener("pause", audioChanged);
      for (const event of lyricEvents) o.audio.removeEventListener(event, updateLyric);
      doc.removeEventListener("visibilitychange", updateLyric); stage.remove();
    } };
  } };
})(window);
