"use strict";
globalThis.AuralaneNativeMedia = Object.freeze({
  isLocal: value => /^http:\/\/127\.0\.0\.1:\d{1,5}\/audio\/[a-f0-9]{64}$/.test(String(value || ""))
});
