import { createElement, Play, Pause, SkipBack, SkipForward, Copy, MessageSquareQuote, List, Heart, Ellipsis, Shuffle, Repeat, Repeat1, Infinity, Airplay, Volume1, Volume2, Minimize, Minimize2, Maximize2, RefreshCw, Cast, Square, Check, ChevronDown, Headphones } from "lucide";
const icons = { play: Play, pause: Pause, previous: SkipBack, next: SkipForward, square: Square, restore: Copy, lyrics: MessageSquareQuote, queue: List, like: Heart, more: Ellipsis, shuffle: Shuffle, repeat: Repeat, "repeat-one": Repeat1, autoplay: Infinity, "audio-output": Airplay, "volume-low": Volume1, "volume-high": Volume2, collapse: Minimize, "video-collapse": Minimize2, expand: Maximize2, "player-close": Minimize, refresh:RefreshCw, cast:Cast, stop:Square, check:Check, "chevron-down":ChevronDown, headphones:Headphones };
const filled = new Set(["play", "pause"]), cache = new Map();
export function svg(name, className = "standard-icon") {
  if (!Object.hasOwn(icons, name)) return null;
  const key = `${name}|${className}`;
  if (!cache.has(key)) cache.set(key, createElement(icons[name], {
    class: `${className} player-icon`, "data-player-icon": name, "data-player-solid": String(filled.has(name)),
    "aria-hidden": "true", focusable: "false", "stroke-width": filled.has(name) ? 0 : 2.2,
    fill: filled.has(name) ? "currentColor" : "none"
  }).outerHTML);
  return cache.get(key);
}
