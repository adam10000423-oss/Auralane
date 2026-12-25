(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AuralaneMVTimeline = api;
})(typeof window === "object" ? window : globalThis, function() {
  "use strict";
  const validated = /* @__PURE__ */ new WeakMap();
  function normalize(value) {
    if (!Array.isArray(value) || !value.length || value.length > 256) return null;
    if (validated.has(value)) return validated.get(value);
    const result = [];
    for (const part of value) {
      const { sourceStart, targetStart, duration } = part || {};
      if (![sourceStart, targetStart, duration].every(Number.isFinite) || sourceStart < 0 || targetStart < 0 || duration <= 0 || Math.max(sourceStart + duration, targetStart + duration) > 86400) return null;
      result.push({ sourceStart, targetStart, duration });
    }
    result.sort((a, b) => a.sourceStart - b.sourceStart);
    for (let i = 1; i < result.length; i++) if (result[i].sourceStart < result[i - 1].sourceStart + result[i - 1].duration || result[i].targetStart < result[i - 1].targetStart + result[i - 1].duration) return null;
    for (const part of result) Object.freeze(part);
    Object.freeze(result);
    validated.set(value, result);
    validated.set(result, result);
    return result;
  }
  function fromRaw(value, forward = true) {
    if (!Array.isArray(value) || value.length > 256) return null;
    for (const part of value) if (!part || ![part.primaryVideoStartTimeMilliseconds, part.counterpartVideoStartTimeMilliseconds, part.durationMilliseconds].every((item) => item !== null && item !== "" && (typeof item === "number" || typeof item === "string" && /^\d+$/.test(item)) && Number.isSafeInteger(Number(item)))) return null;
    return normalize(value.map((part) => ({
      sourceStart: Number(forward ? part.primaryVideoStartTimeMilliseconds : part.counterpartVideoStartTimeMilliseconds) / 1e3,
      targetStart: Number(forward ? part.counterpartVideoStartTimeMilliseconds : part.primaryVideoStartTimeMilliseconds) / 1e3,
      duration: Number(part.durationMilliseconds) / 1e3
    })));
  }
  function position(time, value, reverse = false) {
    const seconds = Math.max(0, Number(time) || 0), map = normalize(value);
    if (!map) return seconds;
    for (const part of map) {
      const start = reverse ? part.targetStart : part.sourceStart, target = reverse ? part.sourceStart : part.targetStart;
      if (seconds < start) return target;
      if (seconds < start + part.duration) return target + seconds - start;
    }
    const last = map[map.length - 1];
    return (reverse ? last.sourceStart : last.targetStart) + last.duration;
  }
  return { normalize, fromRaw, position };
});
