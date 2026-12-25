(function(root) {
  "use strict";

  const size = 64;
  function unusable(data) {
    let peak = 0, neutral = 0, solid = 0;
    for (let i=0; i<data.length; i+=4) {
      if (data[i+3]<32) continue;
      solid++;
      const high = Math.max(data[i],data[i+1],data[i+2]);
      if (high - Math.min(data[i],data[i+1],data[i+2]) < 12) neutral++;
      peak = Math.max(peak,high);
    }
    if (!solid || peak < 16) return true;
    if (neutral < size * size * .96) return false;

    // Sample the three pale dots, the darker plate and its light surround.
    // Test both square thumbnails and the letterboxed 16:9 variant.
    const gray = (x,y) => data[(y*size+x)*4];
    for (const spacing of [5,6,7,8,9,10]) {
      for (let y=29;y<=35;y++) {
        const plate = [gray(32,y-5),gray(32,y+5),gray(32-Math.round(spacing/2),y),gray(32+Math.round(spacing/2),y)];
        const dark = Math.max(...plate);
        if (dark < 60 || dark > 195 || dark-Math.min(...plate)>32) continue;
        if (Math.min(gray(32-spacing,y),gray(32,y),gray(32+spacing,y)) < dark+42) continue;
        if (Math.min(gray(5,y),gray(58,y),gray(32,14),gray(32,49)) > dark+25) return true;
      }
    }
    return false;
  }

  function candidates(track, normalize, size = 1080) {
    const urls = new Set(), id = track?.videoId || track?.id;
    const add = url => { if (url) urls.add(url); };
    const original = track?.thumbnail || track?.thumbnailUrl || track?.thumbnails || track?.image;
    add(normalize(original,size));
    // Keep the URL as supplied too: not every video has a maxres variant.
    if (typeof original === "string" && /^https:\/\//i.test(original)) add(original);
    add(normalize(track?.album?.thumbnail || track?.album?.thumbnails,size));
    add(normalize(track?.thumbnails,Math.min(size,480)));
    if (/^[\w-]{11}$/.test(id || "") && !track?.local && !track?.customSource && !track?.spotifySource) {
      for (const file of ["hqdefault","mqdefault"]) add("https://i.ytimg.com/vi/"+id+"/"+file+".jpg");
    }
    return [...urls];
  }

  async function inspect(url, img = new Image()) {
    img.referrerPolicy = "no-referrer";
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    let timer;
    const ready = new Promise((resolve,reject) => {
      img.onload = resolve;
      img.onerror = reject;
      timer = setTimeout(()=>{img.removeAttribute("src");reject(new Error("Artwork timed out"));},4000);
    });
    try {
      img.src = url;
      await ready;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(img,0,0,size,size);
      return !unusable(ctx.getImageData(0,0,size,size).data);
    } finally {
      clearTimeout(timer);
    }
  }

  async function choose(urls, current, load = inspect, native = root.metro?.fetchPlayerArtwork) {
    for (const url of urls) {
      if (!current()) return "";
      try {
        if (await load(url)) return url;
      } catch {
        // The existing Tauri artwork proxy only accepts known image hosts.
        if (!current() || !native || !/^https:\/\//.test(url)) continue;
        try {
          const data = await native(url);
          if (data && current() && await load(data)) return data;
        } catch { /* Try a different thumbnail. */ }
      }
    }
    return "";
  }

  function googleArt(url) {
    return /^https:\/\/[^/]+\.(googleusercontent|ggpht)\.com\//i.test(url);
  }

  // Do not start an image/proxy request per song when a large queue is mounted.
  function listCovers(cssUrl) {
    const cache = new Map(), pending = new Map(), visible = new Set();
    let active = 0;
    function cached(key) {
      const entry = cache.get(key);
      if (!entry) return;
      if (entry.expires > Date.now()) return entry.url;
      cache.delete(key);
    }
    function paint(node,key,url,image) {
      if (node.dataset.listArt !== key) return;
      observer.unobserve(node);
      delete node.dataset.listArt;
      if (!url) {
        node.style.backgroundImage = "var(--missing-player-cover)";
      } else if (googleArt(url)) {
        // Reuse the decoded artwork. A CSS background would issue a second
        // request with different CORS and referrer settings.
        const img = image && !image.parentNode ? image : new Image();
        img.alt = "";
        img.className = "list-cover-image";
        img.draggable = false;
        if (!img.src) {
          img.referrerPolicy = "no-referrer";
          img.crossOrigin = "anonymous";
          img.onerror = () => {
            img.remove();
            cache.delete(key);
            if (!node.isConnected) return;
            node.dataset.listArt = key;
            observer.observe(node);
          };
          img.src = url;
        }
        node.prepend(img);
      } else node.style.backgroundImage = cssUrl(url);
    }
    function drain() {
      while (visible.size && active < 5) {
        const node = visible.values().next().value;
        visible.delete(node);
        const key = node.dataset.listArt;
        if (!node.isConnected || !key) continue;
        const resolved = cached(key);
        if (resolved !== undefined) {
          paint(node,key,resolved);
          continue;
        }
        if (!pending.has(key)) {
          active++;
          let image;
          const task = choose(JSON.parse(key),()=>true,url=>{
            image = new Image();
            return inspect(url,image);
          }).then(url => {
            if (url.length < 64000 && key.length < 4096) {
              // Retry transient failures without hammering the CDN on queue refreshes.
              cache.set(key,{url,expires:url ? Infinity : Date.now()+30000});
              if (cache.size > 300) cache.delete(cache.keys().next().value);
            }
            return {url,image};
          }).finally(() => {
            pending.delete(key);
            active--;
            drain();
          });
          pending.set(key,task);
        }
        pending.get(key).then(({url,image}) => paint(node,key,url,image));
      }
    }
    const observer = new IntersectionObserver(entries => {
      for (const {target,isIntersecting} of entries) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
      }
      drain();
    },{rootMargin:"120px"});
    function update(node,added) {
      if (node.nodeType !== 1 || node.namespaceURI === "http://www.w3.org/2000/svg") return;
      const targets = node.hasAttribute("data-list-art") ? [node] : node.querySelectorAll("[data-list-art]");
      for (const target of targets) {
        if (added) observer.observe(target);
        else {
          observer.unobserve(target);
          visible.delete(target);
        }
      }
    }
    return {update,cached};
  }

  const api = {unusable,candidates,choose,listCovers,googleArt};
  if (typeof module === "object") module.exports = api;
  else root.AuralanePlayerArtwork = api;
})(typeof window === "object" ? window : globalThis);
