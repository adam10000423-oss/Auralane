"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const bar = document.querySelector(".native-titlebar");
  if (!bar) return;
  const command = channel => window.__TAURI__.core.invoke("dispatch", { channel, args: [] }).catch(console.error);
  bar.removeAttribute("aria-hidden");
  // Drag through the existing restricted dispatch bridge, not two IPC paths.
  bar.removeAttribute("data-tauri-drag-region");
  bar.addEventListener("pointerdown", event => {
    if (event.button === 0 && !event.target.closest("button")) command("window:drag");
  });
  bar.addEventListener("dblclick", event => {
    if (!event.target.closest("button")) toggleSize();
  });
  const controls = document.createElement("div");
  controls.className = "tauri-window-controls";
  for (const [name, channel, symbol] of [
    ["Minimize", "window:minimize", "\u2212"],
    ["Maximize", "window:toggle-maximize", ""],
    ["Close", "app:close-window", "\u00d7"]
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", name);
    button.title = name;
    button.textContent = symbol;
    button.addEventListener("click", channel === "window:toggle-maximize" ? toggleSize : () => command(channel));
    controls.append(button);
  }
  bar.append(controls);
  const size = controls.children[1];
  let revision = 0, timer;
  function draw(maximized) {
    const zh = document.documentElement.lang.startsWith("zh");
    const title = maximized ? (zh ? "還原" : "Restore") : (zh ? "最大化" : "Maximize");
    if (size.title === title && size.firstChild) return;
    size.title = title;
    size.setAttribute("aria-label", title);
    size.innerHTML = window.AuralanePlayerIcons.svg(maximized ? "restore" : "square");
  }
  function updateSize() {
    const id = ++revision;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const value = await command("window:is-maximized");
      if (id === revision && typeof value === "boolean") draw(value);
    }, 50);
  }
  function toggleSize() { command("window:toggle-maximize").then(updateSize); }
  draw(false);
  updateSize();
  window.addEventListener("resize", updateSize);
  window.addEventListener("focus", updateSize);
  new MutationObserver(updateSize).observe(document.documentElement, {attributes:true, attributeFilter:["lang"]});
});
