"use strict";

function dominantColor(pixels) {
  const bins = Array.from({ length: 18 }, () => ({ score: 0, rgb: [0, 0, 0], weight: 0 }));
  const neutral = { score: 0, rgb: [0, 0, 0], weight: 0 };
  for (let i = 0; i < pixels.length; i += 4) {
    const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]], alpha = pixels[i + 3] / 255;
    const luma = (rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114) / 255;
    if (alpha < .5 || luma < .06 || luma > .95) continue;
    const [r, g, b] = rgb.map(value => value / 255), max = Math.max(r, g, b), min = Math.min(r, g, b);
    const delta = max - min, lightness = (max + min) / 2;
    const saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
    const angle = !delta ? 0 : max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    const hue = (angle * 60 + 360) % 360;
    const midtone = 1 - Math.min(1, Math.abs(lightness - .52) / .52);
    const weight = alpha * (.3 + saturation ** 1.45 * 2.7) * (.65 + midtone * .7);
    const bucket = saturation >= .13 ? bins[Math.floor(hue / 20)] : neutral;
    bucket.score += weight; bucket.weight += weight;
    rgb.forEach((value, channel) => { bucket.rgb[channel] += value * weight; });
  }
  let winner = -1, score = 0;
  bins.forEach((bin, i) => {
    const combined = bin.score + (bins[(i + 17) % 18].score + bins[(i + 1) % 18].score) * .38;
    if (combined > score) { score = combined; winner = i; }
  });
  const chosen = winner >= 0 && score > neutral.score * .08 ? [bins[(winner + 17) % 18], bins[winner], bins[(winner + 1) % 18]] : [neutral];
  const rgb = [0, 0, 0]; let weight = 0;
  chosen.forEach((bin, i) => {
    const influence = chosen.length === 3 && i === 1 ? 1 : .38;
    weight += bin.weight * influence;
    rgb.forEach((_, channel) => { rgb[channel] += bin.rgb[channel] * influence; });
  });
  return weight ? rgb.map(value => Math.round(value / weight)) : null;
}

const cache = new Map();
async function extractArtworkColor(urls, invoke) {
  if (!Array.isArray(urls)) return null;
  for (const url of urls.slice(0, 8)) {
    if (cache.has(url)) return cache.get(url);
    try {
      const data = await invoke("dispatch", { channel: "artwork:fetch-image", args: [url] });
      const [header, encoded] = data.split(",");
      const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: header.slice(5, -7) }), { resizeWidth: 40, resizeHeight: 40 });
      const canvas = new OffscreenCanvas(40, 40), context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0); bitmap.close();
      const color = dominantColor(context.getImageData(0, 0, 40, 40).data);
      if (color) { cache.set(url, color); if (cache.size > 128) cache.delete(cache.keys().next().value); return color; }
    } catch { /* Another thumbnail may be available. */ }
  }
  return null;
}
module.exports = { dominantColor, extractArtworkColor };
