"use strict";

async function fetchPlayerArtwork(value, fetchImpl = fetch) {
  const url = new URL(value);
  const hosts = ["ytimg.com", "googleusercontent.com", "ggpht.com", "scdn.co"];
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.some(host => url.hostname === host || url.hostname.endsWith("." + host))) throw new Error("Unsupported artwork origin");
  const response = await fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(6000) });
  const mime = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !["image/jpeg", "image/png", "image/webp", "image/avif"].includes(mime)) throw new Error("Artwork is unavailable");
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error("Artwork exceeds 4 MB");
    chunks.push(Buffer.from(chunk));
  }
  return `data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`;
}

module.exports = { fetchPlayerArtwork };
