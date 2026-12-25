(function (root) {
  "use strict";
  const keys = ["active", "passed", "upcoming", "translation"];
  const defaults = Object.freeze({ active: "#ffffff", passed: "#ffffff", upcoming: "#808080", translation: "#dddddd" });
  function normalize(value) {
    const colors = {};
    for (const key of keys) if (/^#[\da-f]{6}$/i.test(value?.[key])) colors[key] = value[key];
    return { enabled: value?.enabled === true, ...colors };
  }
  function apply(value, element = document.documentElement) {
    const colors = normalize(value);
    element.dataset.lyricColors = colors.enabled ? "custom" : "auto";
    for (const key of keys) {
      if (colors[key] || colors.enabled) element.style.setProperty(`--lyric-custom-${key}`, colors[key] || defaults[key]);
      else element.style.removeProperty(`--lyric-custom-${key}`);
    }
  }
  const labels = {
    en: ["Lyric colors", "Custom colors", "Singing", "Sung", "Not yet sung", "Translation", "Restore defaults"],
    "zh-TW": ["歌詞顏色", "自訂顏色", "正在唱", "已唱完", "尚未唱", "翻譯", "恢復預設"],
    "zh-CN": ["歌词颜色", "自定义颜色", "正在唱", "已唱完", "尚未唱", "翻译", "恢复默认"],
    ja: ["歌詞の色", "カスタムカラー", "歌唱中", "歌唱済み", "未歌唱", "翻訳", "初期設定に戻す"],
    ko: ["가사 색상", "사용자 지정 색상", "노래 중", "노래 완료", "아직 부르지 않음", "번역", "기본값 복원"]
  };
  function init(o, grid) {
    const card = document.createElement("section"); card.className = "settings-card lyric-color-settings";
    card.dataset.workspaceCategory = "lyrics"; card.dataset.i18nSkip = "";
    const heading = document.createElement("h2"); card.append(heading);
    const toggle = document.createElement("input"); toggle.type = "checkbox"; toggle.id = "settingsLyricColors";
    const toggleLabel = document.createElement("label"); toggleLabel.className = "lyric-color-toggle";
    const toggleText = document.createElement("span"); toggleLabel.append(toggle, toggleText); card.append(toggleLabel);
    const fields = keys.map((key, index) => {
      const label = document.createElement("label"); label.className = "lyric-color-field";
      const text = document.createElement("span"), input = document.createElement("input");
      input.type = "color"; input.id = `settingsLyricColor-${key}`;
      label.append(text, input); card.append(label);
      input.addEventListener("input", () => {
        o.state.settings.lyricColors = { ...normalize(o.state.settings.lyricColors), [key]: input.value };
        apply(o.state.settings.lyricColors); checkContrast(); o.colorsChanged?.();
      });
      input.addEventListener("change", () => o.save());
      return { key, index, text, input };
    });
    const warning = card.appendChild(document.createElement("p"));
    warning.className = "status";
    warning.setAttribute("role","status");
    const probe = document.createElement("canvas").getContext("2d");
    function luminance(color) {
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      const [r,g,b] = Array.from(probe.getImageData(0,0,1,1).data, channel => {
        const value = channel / 255;
        return value <= .04045 ? value / 12.92 : ((value+.055)/1.055) ** 2.4;
      });
      return .2126*r + .7152*g + .0722*b;
    }
    function checkContrast() {
      if (!toggle.checked || !probe) { warning.hidden = true; return; }
      const surface = getComputedStyle(card).getPropertyValue("--surface").trim();
      const bg = luminance(surface);
      const faint = fields.filter(({input}) => {
        const fg = luminance(input.value);
        return (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05) < 4.5;
      });
      warning.hidden = !faint.length;
      const hint = {"zh-TW":"與主題底色對比偏低","zh-CN":"与主题底色对比偏低",ja:"テーマ背景とのコントラストが低い色",ko:"테마 배경과 대비가 낮은 색상"};
      warning.textContent = faint.length ? (hint[o.state.settings.language] || "Low contrast against the theme background") +
        ": " + faint.map(({text})=>text.textContent).join(", ") : "";
    }
    const reset = document.createElement("button"); reset.type = "button"; reset.className = "secondary"; card.append(reset);
    function refresh() {
      const names = labels[o.state.settings.language] || labels.en;
      heading.textContent = names[0]; toggleText.textContent = names[1]; reset.textContent = names[6];
      const colors = normalize(o.state.settings.lyricColors); toggle.checked = colors.enabled;
      for (const { key, index, text, input } of fields) {
        text.textContent = names[index + 2]; input.setAttribute("aria-label", names[index + 2]);
        input.value = colors[key] || defaults[key]; input.disabled = !colors.enabled;
      }
      apply(colors);
      checkContrast();
    }
    toggle.addEventListener("change", () => {
      const colors = normalize(o.state.settings.lyricColors);
      for (const { key, input } of fields) colors[key] = input.value;
      o.state.settings.lyricColors = { ...colors, enabled: toggle.checked }; refresh(); o.save(); o.colorsChanged?.();
    });
    reset.addEventListener("click", () => { o.state.settings.lyricColors = { enabled: false }; refresh(); o.save(); o.colorsChanged?.(); });
    grid.append(card); refresh(); return { refresh };
  }
  const api = { normalize, apply, init, defaults };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AuralaneLyricColors = api;
})(typeof globalThis === "object" ? globalThis : this);
