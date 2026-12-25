(function (root) {
  "use strict";
  const Parser = typeof module === "object" && module.exports
    ? require("@xmldom/xmldom").DOMParser : root.DOMParser;
  const parser = new Parser({ onError: () => {} });
  function decode(value) {
    const text = String(value ?? "");
    if (!/&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]+);/.test(text)) return text;
    // Escape literal markup before parsing entities; the result is always text.
    const escaped = text.replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/&#(x[\da-f]+|\d+);/gi, (entity, code) => {
        const point = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? entity : "&#65533;";
      });
    try { return parser.parseFromString(`<span>${escaped}</span>`, "text/html").documentElement.textContent; }
    catch { return text; }
  }
  function isCredit(value) {
    const text=decode(value).normalize("NFKC").trim().replace(/^[\[(]([\s\S]*)[\])]$/, "$1").trim();
    if(!text)return false;
    return /^(?:ar|ti|al|by|offset|re|ve|length)\s*:[\s\S]+$/i.test(text)||
      /^(?:(?:lyrics?|music|written|composed|arranged|produced|performed|mixed|mastered|vocals?|sung|synced|synchroni[sz]ed)\s+by)\b\s*:?[\s\S]+$/i.test(text)||
      /^(?:artist|singer|composer|producer|lyricist|writer(?:\(s\))?|lyrics?|arranger|vocal(?:ist)?|mixing|mastering|copyright)\s*:[\s\S]+$/i.test(text)||
      /^(?:作[詞词曲]|[詞词]曲|[編编]曲|[製制]作人?|[監监]製|[監监]制|混音|[錄录]音|演唱|原唱|歌手|歌唱|歌|[發发]行|出品|작사|작곡|편곡|프로듀서|가수|노래)\s*:[\s\S]+$/u.test(text);
  }
  function isIdentityHeader(value, track = {}) {
    const key = value => decode(value).normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const titles = [track.originalTitle, track.title].filter(Boolean).map(key);
    const artists = [track.artist, track.originalArtist, ...(track.artists || []).map(artist=>artist.title||artist.name)].filter(Boolean)
      .flatMap(value=>String(value).split(/\s*[/,;&]\s*|\s+(?:and|feat\.?|ft\.?)\s+/i)).map(key).filter(Boolean);
    const text=decode(value).normalize("NFKC");
    const parts=text.split(/\s+[-–—]\s+/u);
    if(parts.length!==2)return false;
    const artistPart=titles.includes(key(parts[0]))?parts[1]:titles.includes(key(parts[1]))?parts[0]:null;
    if(!artistPart)return false;
    const names=artistPart.split(/\s*[/,;&]\s*|\s+(?:and|feat\.?|ft\.?)\s+/i).map(key).filter(Boolean);
    return names.length>0 && artists.length>0 && names.every(name=>artists.includes(name));
  }
  function lines(values, track = {}) {
    const decoded=values.map(line => ({ ...line, text: decode(line.text),
      ...(Array.isArray(line.words) ? { words: line.words.map(word => ({ ...word, text: decode(word.text) })) } : {}) })).filter(line=>!isCredit(line.text));
    const first=decoded.findIndex(line=>line.text.trim());
    return decoded.filter((line,index)=>!(index===first&&decoded.slice(index+1).some(next=>next.text.trim())&&isIdentityHeader(line.text,track)));
  }
  const api = { decode, lines, isCredit, isIdentityHeader };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AuralaneLyricText = api;
})(typeof globalThis === "object" ? globalThis : this);
