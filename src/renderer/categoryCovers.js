(() => {
  // Rows in the 6 x 6 atlas. The last square is reserved for new categories.
  const categories = [
    ["ggMPOg1uX1JOQWZFeDByc2Jm","放鬆心情","Chill"],
    ["ggMPOg1uX2w1aW1CRDFTSUNo","派對","Party"],
    ["ggMPOg1uX1JCQnB2QXVYVEIz","浪漫愛情","Romance"],
    ["ggMPOg1uXzIxYkNac21YZ2Z0","健身","Workout"],
    ["ggMPOg1uX0NvNGNhWThMYWRh","專注","Focus"],
    ["ggMPOg1uX044Z2o5WERLckpU","通勤","Commute"],
    ["ggMPOg1uX3NISTh4UmtWcFgz","悲傷","Sad"],
    ["ggMPOg1uX2lRZUZiMnNrQnJW","提神醒腦","Energize"],
    ["ggMPOg1uX1MxaFQ3Z0JMZkN4","舒眠","Sleep"],
    ["ggMPOg1uX1ZCU2d4czhYZU8w","聖誕節","Christmas"],
    ["ggMPOg1uXzZQbDB5eThLRTQ3","輕鬆愉快","Feel good"],
    ["ggMPOg1uX3NmUVV4Vzl3WGQ0","Gaming","Gaming"],
    ["ggMPOg1uXzAwSjVITDBZckJR","日本流行音樂","J-Pop"],
    ["ggMPOg1uX1N4VmduTmdUR3dm","古典音樂","Classical"],
    ["ggMPOg1uX1RvbURaRXBUR3l1","台灣音樂","Taiwan music"],
    ["ggMPOg1uX2VTcWxZSUY2YU0y","印尼文","Indonesian"],
    ["ggMPOg1uX1o0Rzl1U0trTU9F","年代","Decades"],
    ["ggMPOg1uX0UzWGxlRE5jMDVk","非洲音樂","African"],
    ["ggMPOg1uX25UaDN1T1RkaXZx","香港音樂","Hong Kong music"],
    ["ggMPOg1uX1RXcFlyZEpRb1d3","鄉村與美式音樂","Country & Americana"],
    ["ggMPOg1uX2JxQ2hxc2J5UFhR","節奏藍調與靈魂樂","R&B & soul"],
    ["ggMPOg1uX1NPTld3SDN3WGs4","舞曲與電子音樂","Dance & electronic"],
    ["ggMPOg1uX2E4aVJuU05GOVQ0","嘻哈","Hip-hop"],
    ["ggMPOg1uX3lPcDFRaE9wM1BS","爵士樂","Jazz"],
    ["ggMPOg1uX0JrcUJGUHhxaTFV","寶萊塢與印度音樂","Bollywood & Indian"],
    ["ggMPOg1uX0JrbjBDOFFPSzJW","K-Pop","K-Pop"],
    ["ggMPOg1uX1BmNzc2V2p0YXJ5","Pop","Pop"],
    ["ggMPOg1uXzVxeTRCN0xndGpS","Thai","Thai"],
    ["","光明節","Hanukkah"],
    ["","搖滾","Rock"],
    ["","拉丁","Latin"],
    ["","金屬","Metal"],
    ["","民謠","Folk"],
    ["","雷鬼","Reggae"],
    ["","華語流行音樂","Mandopop"]
  ];
  const normalize = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[\s&-]/g, "");
  // Extra sleeves for Moods only. The second sheet has four rows of six.
  const world = [
    ["ggMPOg1uX3VOQWxsblVZTFNE","阿拉伯音樂","Arabic"],
    ["ggMPOg1uX1ZEZzBvYUp0TGNI","孟加拉語","Bengali"],
    ["ggMPOg1uX05iYWtoenBuUkZX","博傑普爾語","Bhojpuri"],
    ["ggMPOg1uX2tuQ3JyczRkeEJK","卡納提克古典音樂","Carnatic classical"],
    ["ggMPOg1uX3VtYUhGSmtKdlhr","南亞嘻哈","Desi hip-hop"],
    ["ggMPOg1uX3g1dEo4cmZVY1Jm","宗教音樂","Devotional"],
    ["ggMPOg1uXzMyY3J2SGM0bVh5","家庭","Family"],
    ["ggMPOg1uXzBTRFBmQ3N4b0R6","民謠與不插電","Folk & acoustic"],
    ["ggMPOg1uX1FyMnBXRmhFakpn","加扎勒與蘇菲音樂","Ghazal/sufi"],
    ["ggMPOg1uX0RXaUs0U3dTcWtD","古吉拉特語","Gujarati"],
    ["ggMPOg1uXzVTb3lITFZwQ2w1","哈里亞納語","Haryanvi"],
    ["ggMPOg1uX2ZvbzNJMzJwRkFT","印地語","Hindi"],
    ["ggMPOg1uX1FEVXVJSkdrdVgw","印度斯坦古典音樂","Hindustani classical"],
    ["ggMPOg1uX3FzMXBrNWlUMWNH","印度獨立音樂","Indian indie"],
    ["ggMPOg1uXzNleFNpSmk2TTcy","印度流行音樂","Indian pop"],
    ["ggMPOg1uX21NWWpBbU01SDgy","獨立與另類音樂","Indie & alternative"],
    ["ggMPOg1uX29zOEp0MzY3djA5","卡納達語","Kannada"],
    ["ggMPOg1uX050dDRiSWN3R1ZN","馬拉雅拉姆語","Malayalam"],
    ["ggMPOg1uX2Y4V2dyOWVRUHZm","馬拉地語","Marathi"],
    ["ggMPOg1uX2FGWmM5SHVqYlJX","季風","Monsoon"],
    ["ggMPOg1uX1ZKNkRodjF2YWxv","旁遮普語","Punjabi"],
    ["ggMPOg1uX1JUc2lFcDFuUUth","雷鬼與加勒比音樂","Reggae & caribbean"],
    ["ggMPOg1uX2p2emtjU3J3ZVFB","泰米爾語","Tamil"],
    ["ggMPOg1uX0syaEVmTXhSOVl6","泰盧固語","Telugu"]
  ];
  const worldPalette = [175,345,47,276,327,232,183,195,222,335,42,356,205,170,324,14,28,193,92,233,36,176,17,272];
  const regional = new Map();
  world.forEach(([key, zh, en], index) => {
    for (const id of [key,normalize(zh),normalize(en)]) regional.set(id,index+36);
  });
  for (const [key,tile] of [
    ["ggMPOg1uX0pmQ0s2V0JRclZs",1],
    ["ggMPOg1uX0FzQ2FhZWtUY211",2],
    ["ggMPOg1uX0JLQ0gySWZKZVY1",6],
    ["ggMPOg1uX09LWkhnTjRGRUJh",3],
    ["ggMPOg1uX253QXk4VXN5NGdj",16],
    ["ggMPOg1uX0M2dmRieXNxTW1s",22],
    ["ggMPOg1uX1lLQkxHbHhWQUUy",26],
    ["ggMPOg1uX29wWTRjMHV1dWN5",30], ["ggMPOg1uXzdlSXhKZ0hMV1Z4",31], ["ggMPOg1uXzJKTm5jUEZ5Uzlu",29]
  ]) regional.set(key,tile);
  const aliases = new Map();
  categories.forEach(([, zh, en], index) => {
    for (const label of [zh, en]) aliases.set(normalize(label), index);
  });
  const palette = [174,332,346,12,155,194,218,34,249,2,41,263,337,350,170,19,204,34,190,24,305,182,40,220,329,269,12,193,230,350,16,5,91,50,13,216];
  function cover(item, illustrated = true) {
    const id = item.params ? categories.findIndex(([key]) => key === item.params) : -1;
    const title = normalize(item.title);
    const extra = illustrated ? regional.get(item.params) ?? regional.get(title) : undefined;
    const tile = id >= 0 ? id : extra ?? aliases.get(title) ?? 35;
    const raw = Number(item.stripeColor);
    const rgb = [(raw >>> 16) & 255, (raw >>> 8) & 255, raw & 255];
    const spread = Math.max(...rgb) - Math.min(...rgb);
    const hue = spread < 34 ? palette[tile] ?? worldPalette[tile-36] : Math.round(Math.atan2(Math.sqrt(3) * (rgb[1] - rgb[2]),
      2 * rgb[0] - rgb[1] - rgb[2]) * 180 / Math.PI);
    return { tile, hue };
  }
  window.AuralaneCategoryCover = cover;
})();
