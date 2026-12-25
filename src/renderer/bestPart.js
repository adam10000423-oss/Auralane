(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object") module.exports = api;
  if (root) root.AuralaneBestPart = api;
})(typeof window === "object" ? window : null, function () {
  "use strict";

  // Compare a short moving average to its local median, not the absolute
  // maximum (which tends to be the beginning of a track). Times here are seconds.
  function replayStart(curve, duration) {
    const {step, values} = curve || {};
    if (!Array.isArray(values) || values.length < 10 || values.length > 2048 ||
        !(step > 0) || !Number.isFinite(step) || values.some(v => !(v >= 0 && v <= 1))) return null;
    const length = duration || step * values.length;
    if (length < 60) return null;
    const first = Math.max(2, Math.ceil(5 / step));
    const last = Math.min(values.length - 1, Math.floor((length - 30) / step));
    if (last < first) return null;
    const short = Math.max(1, Math.round(4.5 / step)), wide = Math.max(3, Math.round(45 / step));
    const sum = [0];
    for (const v of values) sum.push(sum.at(-1) + v);
    const smooth = values.map((_, i) => {
      const a = Math.max(0, i - short), b = Math.min(values.length, i + short + 1);
      return (sum[b] - sum[a]) / (b - a);
    });
    const baseline = [], rise = [];
    let peak = first;
    for (let i = first; i <= last; i++) {
      const near = smooth.slice(Math.max(1, i-wide), i+wide+1).sort((a,b) => a-b);
      baseline[i] = near[near.length >> 1];
      rise[i] = smooth[i] / Math.max(.05, baseline[i]) - 1;
      if (rise[i] > rise[peak]) peak = i;
    }
    if (rise[peak] < .08 || smooth[peak] - baseline[peak] < .03) return null;
    const half = rise[peak] / 2;
    let edge = peak;
    while (edge > first && rise[edge-1] >= half) edge--;
    for (let i = edge; i <= peak; i++) {
      if (values[i] >= (1 + half) * Math.max(.05, baseline[i])) return i * step;
    }
    return edge * step;
  }

  function refrain(lines, duration) {
    if (lines.length < 4) return null;
    const counts = new Map();
    const keys = lines.map(line => line.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
    let most = 1;
    for (const key of keys) {
      if (key.length < 4) continue;
      const count = (counts.get(key) || 0) + 1;
      counts.set(key, count);
      most = Math.max(most, count);
    }
    if (most < 2) return null;
    const hook = lines.findIndex(({time},i) => counts.get(keys[i]) === most && time >= 5 &&
      (!duration || time <= duration - 30));
    if (hook < 0) return null;
    let start = hook;
    while (start > 0 && hook-start < 4 && lines[start-1].time >= 5 &&
           counts.get(keys[start-1]) >= Math.max(2,most-1)) start--;
    return lines[start].time;
  }

  function choose(peak, lyrics, duration) {
    if (duration > 0 && duration < 60) return null;
    const lines = (lyrics || []).filter(line => Number.isFinite(line.time) && line.time >= 0 &&
      !line.isGap && line.text?.trim()).sort((a,b) => a.time-b.time);
    const target = peak ?? refrain(lines,duration);
    if (!Number.isFinite(target) || target < 5 || (duration && target > duration-30)) return null;
    let start = target - 1, distance = Infinity;
    for (const {time} of lines) {
      const delta = time-target;
      if (delta < -4 || delta > 1.5) continue;
      const cost = Math.abs(delta) + (delta > 0 ? 1.5 : 0);
      if (cost < distance) { start = time - .25; distance = cost; }
    }
    return {seconds:Math.max(0,start), source:peak == null ? "lyrics" : "heatmap"};
  }

  function offered(entry, time, mixing) {
    if (!entry?.part || mixing || entry.heard) return false;
    const delta = time - entry.part.seconds;
    if (delta >= -.4 && delta <= 20) entry.heard = true;
    return delta < -.4;
  }

  return {replayStart, choose, offered};
});
