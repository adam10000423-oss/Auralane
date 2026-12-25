(function (root) {
  "use strict";
  const live = new Set();
  function surface(word) {
    return word._fillSurface || (word._fillSurface = word.querySelector(".lyric-word-fill"));
  }
  function clip(word, progress) {
    const remaining = Math.max(0, Math.min(100, 100 - progress));
    return word.closest("[dir]")?.getAttribute("dir") === "rtl"
      ? `inset(0px 0px 0px ${remaining}%)`
      : `inset(0px ${remaining}% 0px 0px)`;
  }
  function reset(word, progress = "0%") {
    const overlay = surface(word);
    if (overlay) {
      overlay.style.clipPath = clip(word, parseFloat(progress) || 0);
      overlay.style.maskImage = "none";
      overlay.style.width = ""; overlay.style.left = ""; overlay.style.right = "";
      overlay.style.willChange = "";
      if (word._fillGlyph) word._fillGlyph.style.willChange = "";
    }
    word.classList.toggle("lyric-fill-complete", parseFloat(progress) >= 100);
    word.style.setProperty("--lyric-fill-progress", progress);
    word._fillAnimation?.cancel(); word._fillAnimation = null;
    word._fillCounterAnimation?.cancel(); word._fillCounterAnimation = null; live.delete(word);
  }
  function update(word, now, audio, playing) {
    for (const previous of live) if (!previous.isConnected) reset(previous);
    const start = Number(word.dataset.start), end = Number(word.dataset.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const duration = (end - start) * 1000;
    const time = Math.max(0, Math.min(duration, (now - start) * 1000));
    const overlay = surface(word);
    if (!overlay) return;
    const active = time > 0 && time < duration;
    if (active) word.classList.remove("lyric-fill-complete");
    if (!active) {
      const value = time >= duration ? "100%" : "0%";
      if (word._fillAnimation) { reset(word, value); return; }
      if (word.style.getPropertyValue("--lyric-fill-progress") !== value) reset(word, value);
      return;
    }
    let animation = word._fillAnimation;
    if (!animation) {
      word.style.setProperty("--lyric-fill-progress", `${time / duration * 100}%`);
      const rtl = word.closest("[dir]")?.getAttribute("dir") === "rtl";
      let glyph = word._fillGlyph || overlay.querySelector(".lyric-fill-glyph");
      if (!glyph) {
        glyph = word._fillGlyph = document.createElement("span");
        glyph.className = "lyric-fill-glyph";
        glyph.append(...overlay.childNodes); overlay.append(glyph);
      }
      word._fillGlyph = glyph; glyph.style.display = "block";
      // Rasterize the feather once. Opposite compositor transforms keep the glyph
      // stationary while its reveal window moves; mask-position never animates.
      const feather = "clamp(10px, .8em, 36px)";
      overlay.style.width = `calc(100% + ${feather})`;
      overlay.style.left = rtl ? "auto" : "0px"; overlay.style.right = rtl ? "0px" : "auto";
      overlay.style.maskImage = `linear-gradient(to ${rtl ? "left" : "right"}, #000 calc(100% - ${feather}), transparent 100%)`;
      overlay.style.maskSize = "100% 100%";
      overlay.style.maskRepeat = "no-repeat";
      overlay.style.maskPosition = "0px 0px";
      overlay.style.clipPath = "none";
      overlay.style.willChange = glyph.style.willChange = "transform";
      glyph.style.textAlign = rtl ? "right" : "left";
      const timing = { duration, easing: "linear", fill: "both" };
      animation = overlay.animate([{ transform: `translateX(${rtl ? "" : "-"}100%)` }, { transform: "translateX(0%)" }], timing);
      word._fillCounterAnimation = glyph.animate([{ transform: `translateX(${rtl ? "-" : ""}100%)` }, { transform: "translateX(0%)" }], timing);
      word._fillCounterAnimation.id = "auralane-word-counter";
      animation.id = "auralane-word-fill";
      word._fillAnimation = animation; live.add(word);
      animation.currentTime = word._fillCounterAnimation.currentTime = time;
      animation.onfinish = () => {
        if (word._fillAnimation === animation && Number(animation.currentTime)>=duration) {
          reset(word,"100%");
        }
      };
    }
    const rate = Number(audio?.playbackRate) || 1;
    for (const moving of [animation, word._fillCounterAnimation]) {
      if (moving.playbackRate !== rate) moving.updatePlaybackRate(rate);
      // Audio remains authoritative, including stalls, seeking and rate changes.
      if (Math.abs(Number(moving.currentTime) - time) > 45) moving.currentTime = time;
      if (playing && !audio?.paused && !audio?.seeking && (audio?.readyState ?? 4) >= 3) {
        if (moving.playState !== "running") moving.play();
      } else if (moving.playState !== "paused") { moving.pause(); moving.currentTime = time; }
    }
  }
  function pauseWord(word) { if (!word.isConnected) reset(word); else for(const animation of [word._fillAnimation, word._fillCounterAnimation])if(animation?.playState==="running")animation.pause(); }
  function pause() { for (const word of live) pauseWord(word); }
  function clear() { for (const word of [...live]) reset(word); }
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  root.AuralaneLyricFill = { update, reset, pauseWord, pause, clear };
})(globalThis);
