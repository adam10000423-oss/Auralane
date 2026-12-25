"use strict";
const assert = require("node:assert/strict");

module.exports = async function checkDestinations(page) {
  await page.evaluate(async () => {
    const art = URL.createObjectURL(await (await fetch("/auralane-icon.png")).blob());
    const item = (title,browseId,type) => ({id:browseId,browseId,type,title,params:"p-"+title,thumbnail:art});
    const playlists = [item("First","VLfirst","playlist"),item("Second","VLsecond","playlist")];
    const other = [item("Album","MPREtest","album"),item("Artist","UCdemo","artist"),item("Podcast","MPStest","podcast")];
    const video = {id:"fakevideoid",title:"Video sample",isVideo:true,artist:"Test",thumbnail:art};
    window.testHome = () => ({sections:[
      {title:"Featured",browseId:"FEmusic_moods_and_genres",params:"shelf",items:playlists},
      {title:"Latest",browseId:"FEmusic_new_releases_albums",params:"albums",items:other},
      {title:"Slow",browseId:"FEslow",params:"slow",tracks:[video]},
      {title:"Popular",browseId:"FEmusic_charts",params:"chart",items:playlists},
      {title:"Mixes",browseId:"FEmusic_mixes",params:"mix",items:playlists},
    ]});
    window.calls = [];
    window.testDestination = (channel,payload) => {
      const {browseId,params} = typeof payload === "string" ? {browseId:payload} : payload;
      calls.push([channel,browseId,params]);
      const result = {header:{browseId,title:browseId},tracks:[],episodes:[],items:[],sections:[]};
      if (browseId === "FEslow") return new Promise(resolve => { window.unblockHome=()=>resolve({...result,items:other}); });
      if (browseId === "FEmusic_mixes") return {...result,items:playlists.map((card,i)=>({
        ...card,thumbnail:"",subtitle:i ? "A much longer artist description with additional names" : "Demo"
      }))};
      if (channel === "ytm:browse") result.items = playlists;
      return result;
    };
    await loadHome(null,"FEmusic_home",true);
  });
  const back = () => page.locator('.nav[data-view="home"]').click();
  const heading = title => page.locator("#homeShelves h2 button").filter({hasText:title}).click();
  const view = name => page.waitForFunction(name=>state.activeView===name,name,{timeout:4500});
  const call = async (channel,browseId,params) => {
    await page.waitForFunction(id=>calls.at(-1)?.[1]===id,browseId,{timeout:4500});
    assert.deepEqual(await page.evaluate(()=>calls.at(-1)),["ytm:"+channel,browseId,params]);
  };
  await heading("Slow");
  await view("browse");
  await call("browse","FEslow","slow");
  await back();
  await page.locator("#homeCustomize").click();
  await page.locator(".home-grip").first().press("ArrowDown");
  await page.locator("[data-home-save]").click();
  await heading("Featured");
  await view("browse");
  await page.evaluate(()=>unblockHome());
  const titles = page.locator("#browseResults .card .title");
  assert.deepEqual(await titles.allTextContents(),["First","Second"]);
  assert.equal(await page.evaluate(()=>calls.length),1);
  await titles.last().click();
  await view("collection");
  await call("collection","VLsecond","p-Second");
  await back();
  await heading("Mixes");
  await call("browse","FEmusic_mixes","mix");
  const thumbs=await page.locator("#browseResults .card .thumb").evaluateAll(nodes=>nodes.map(node=>({
    top:Math.round(node.getBoundingClientRect().top),fromHome:node.style.backgroundImage.includes("blob:")
  })));
  assert.equal(thumbs.length,2);
  assert.equal(thumbs[0].top,thumbs[1].top);
  assert.ok(thumbs.every(t=>t.fromHome));
  for (const [label,where,channel,id,params] of [
    ["First","collection","collection","VLfirst","p-First"],
    ["Album","collection","collection","MPREtest","p-Album"],
    ["Artist","artist","artist","UCdemo","p-Artist"],
    ["Podcast","podcast","podcast","MPStest",undefined]
  ]) {
    await back();
    const shelf = page.getByRole("group",{name:label==="First" ? "Featured" : "Latest",exact:true});
    await shelf.locator(".home-open").filter({hasText:label}).click();
    await view(where);
    await call(channel,id,params);
  }
  for (const [label,where,id,params] of [
    ["Latest","new","FEmusic_new_releases_albums","albums"],
    ["Popular","charts","FEmusic_charts","chart"]
  ]) {
    await back();
    await heading(label);
    await view(where);
    await call("browse",id,params);
  }
  await back();
  await page.locator("#homeCustomize").click();
  await page.locator("[data-home-reset]").click();
  await page.locator("[data-home-save]").click();
  await page.evaluate(()=>{
    delete window.testHome;
    delete window.testDestination;
    delete window.calls;
    delete window.unblockHome;
  });

  // One bad primary and one valid alternate shared by the visible list and queue.
  const covers = await page.evaluate(async()=>{
    const canvas = document.createElement("canvas");
    canvas.width=canvas.height=64;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#ccc";
    ctx.fillRect(0,0,64,64);
    ctx.fillStyle="#888";
    ctx.fillRect(12,18,40,28);
    ctx.fillStyle="#fff";
    for (const x of [24,32,40]) ctx.fillRect(x-2,30,4,4);
    const dots=canvas.toDataURL();
    ctx.fillStyle="#000";
    ctx.fillRect(0,0,64,64);
    const black=canvas.toDataURL();
    ctx.fillStyle="#2494ae";
    ctx.fillRect(0,0,64,64);
    return {dots,black,album:canvas.toDataURL()};
  });
  const requests = [];
  const url = "https://i.ytimg.com/vi/fixture-art/";
  await page.route(url+"**",route=>{
    const key = route.request().url().split("/").pop();
    requests.push(key);
    return route.fulfill({contentType:"image/png",headers:{"access-control-allow-origin":"*"},
      body:Buffer.from(covers[key].split(",")[1],"base64")});
  });
  await page.evaluate(url=>{
    const items = ["dots","black"].map(name=>({id:name,title:name,type:"track",thumbnail:url+name,
      album:name==="dots"?{thumbnail:url+"album"}:null}));
    switchView("liked");
    els.likedResults.innerHTML=likedRowsHtml(items);
    switchSidePanel("queue");
    state.queue=items;
    renderQueue();
  },url);
  await page.waitForFunction(()=>["#likedResults","#queueList"].every(selector=>{
    const thumbs = document.querySelectorAll(selector+" .mini");
    return thumbs.length===2 && thumbs[0].style.backgroundImage.includes("/album") &&
      !thumbs[1].hasAttribute("data-list-art") && thumbs[1].style.backgroundImage.includes("--missing-player-cover");
  }),null,{timeout:6500});
  // CSS may request the approved image again. Rejected sources must never
  // be painted or checked twice for the same visible list/queue pair.
  assert.deepEqual(requests.filter(key=>key!=="album").sort(),["black","dots"]);
  assert.ok(requests.includes("album"));
  await page.unroute(url+"**");
  await page.evaluate(()=>{
    state.queue=[];
    renderQueue();
    homeFeed.reset();
    switchView("home");
    renderHome({sections:[],chips:[]});
  });
};
