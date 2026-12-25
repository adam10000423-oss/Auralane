"use strict";

// The main element, MV sound and both Automix decks share the DSP destination.
// Serialize writes: setSinkId cannot be cancelled and can settle out of order.
function createOutputRoute(target) {
  let tail = Promise.resolve(), revision = 0;
  const read = (node = target()) => typeof node?.sinkId === "string" ? node.sinkId || "default" : null;
  const supported = () => typeof target()?.setSinkId === "function";
  function select(id, confirmed = read()) {
    const ticket = ++revision;
    const run = async () => {
      if (ticket !== revision) return { stale: true };
      const node = target(), before = confirmed;
      const stale = () => ticket !== revision || target() !== node;
      try {
        if (!node || typeof node.setSinkId !== "function") throw new DOMException("Unsupported", "NotSupportedError");
        // Chromium represents the default route by the empty string.
        if (read(node) !== id) await node.setSinkId(id === "default" ? "" : id);
        if (read(node) !== id) throw new DOMException("Unconfirmed sink", "InvalidStateError");
        if (!stale()) return { id };
      } catch (error) {
        if (before && read(node) !== before) {
          try { await node.setSinkId(before === "default" ? "" : before); } catch { /* read back below */ }
        }
        if (!stale()) return { error: error.name, id: read(node) === before ? before : null };
      }
      return { stale: true };
    };
    tail = tail.then(run, run);
    return tail;
  }
  return { select, read, supported };
}
if (typeof module !== "undefined") module.exports = { createOutputRoute };
