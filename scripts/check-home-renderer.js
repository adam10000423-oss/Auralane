"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");

module.exports = async function checkHome(page) {
  const capture = name => page.screenshot({path:path.join(os.tmpdir(),"auralane-home-"+name+".png")});
  const rails = page.locator(".home-rail");
  const titles = () => page.locator(".home-band h2").allTextContents();
  page.setDefaultTimeout(6500);
  await page.evaluate(async()=>{
    window.originalHomeTest = {auth:state.auth,language:state.settings.language,target:state.settings.lyricsTranslateTarget,
      material:document.body.dataset.material,history:state.queueHistory};
    document.body.dataset.material = "glass";
    applyInterfaceLanguage("zh-TW",false);
    const art = URL.createObjectURL(await (await fetch("/auralane-icon.png")).blob());
    const make = (i,type="track") => ({id:type+i,type,artist:"Studio "+i,title:"Sample "+(i+1),
      thumbnail:art,...(type==="track"?{}:{browseId:"browse"+i})});
    const songs = Array.from({length:24},(_,i)=>make(i));
    const group = (title,type)=>({title,items:songs.slice(0,10).map((_,i)=>make(i,type))});
    const page = {
      chips:["Focus","Relax","Work","Gym","Party","Sleep","Chill","Podcast","Travel","Morning"].map(title=>({title,params:title,browseId:"FEmusic_home"})),
      sections:[group("New albums","album"),{title:"Quick picks",layout:"tracks",tracks:songs},
        group("Artists","artist"),{title:"Music videos",layout:"video",tracks:songs},group("Mixes","playlist")],
      continuations:[{token:"second"}]
    };
    window.feedRequests=[];
    window.testHome = async payload=>{
      window.feedRequests.push(payload);
      if(payload.params)return {sections:[group(payload.params,"album")]};
      if(!payload.continuation)return page;
      if(window.feedRequests.filter(p=>p.continuation).length===1)throw new Error("test disconnect");
      return {sections:[page.sections[0],group("Last page","playlist")],continuations:[{token:"second"}]};
    };
    window.testHistory = ()=>({sections:[{tracks:[songs[0],...songs]}]});
    state.auth={signedIn:true,account:{name:"Demo",id:"test"},profiles:[]};
    state.queueHistory=[make(35)];
    await loadHome(null,"FEmusic_home",true);
  });
  await page.waitForFunction(()=>document.querySelectorAll("[data-home-history]").length===1);
  assert.ok(await page.locator(".home-art").first().evaluate(el=>getComputedStyle(el).backgroundImage.includes("blob:")));
  await capture("desktop");
  assert.equal(await rails.first().locator(".home-item").count(),20);
  assert.equal(await rails.first().evaluate(el=>getComputedStyle(el).gridTemplateRows.split(" ").length),4);
  assert.deepEqual(await titles(),["最近播放","New albums","Quick picks","Artists","Music videos","Mixes"]);
  await page.locator(".home-strip").first().hover();
  await page.locator(".home-step[data-step='1']").first().click();
  await page.waitForFunction(()=>document.querySelector(".home-rail").scrollLeft>100);
  await page.evaluate(()=>{document.querySelector(".main").scrollTop=100000;});
  await page.locator("#homeNext button").click();
  await page.waitForFunction(()=>document.querySelector("#homeNext").hidden);
  assert.equal((await titles()).length,7);
  assert.equal((await titles()).at(-1),"Last page");
  const before = await page.evaluate(()=>document.querySelector(".main").scrollTop);
  assert.ok(before>100);
  await page.evaluate(async()=>{switchView("settings");await loadHome();});
  const after = await page.evaluate(()=>[document.querySelector(".main").scrollTop,document.querySelector(".home-rail").scrollLeft,feedRequests.length]);
  assert.ok(Math.abs(before-after[0])<3,JSON.stringify([before,after]));
  assert.ok(after[1]>80);
  assert.equal(after[2],3);
  await page.locator("#homeCustomize").click();
  await capture("customize");
  const options = page.locator("#homeLayoutDialog .home-option");
  const grips = options.locator(".home-grip");
  assert.equal(await grips.count(),7);
  const dragHome = async (source,target,afterMove) => {
    const a = await source.boundingBox(), b = await target.boundingBox();
    await page.mouse.move(a.x+a.width/2,a.y+a.height/2);
    await page.mouse.down();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:8});
    if (afterMove) await afterMove();
    await page.mouse.up();
  };
  await dragHome(grips.nth(1),grips.first(),()=>capture("dragging"));
  assert.equal(await options.first().textContent(),"New albums");
  await dragHome(options.first().locator("label"),grips.nth(2));
  assert.equal(await options.nth(2).textContent(),"New albums");
  assert.equal(await options.nth(2).locator("input").isChecked(),true);
  await grips.nth(2).press("Home");
  assert.equal(await options.first().textContent(),"New albums");
  await dragHome(grips.first(),grips.nth(2),()=>page.keyboard.press("Escape"));
  assert.equal(await options.first().textContent(),"New albums");
  await page.locator(".home-option input").nth(2).uncheck();
  await page.locator("[data-home-save]").click();
  assert.deepEqual((await titles()).slice(0,3),["New albums","最近播放","Artists"]);
  await page.locator("#homeChips .chip").nth(1).click();
  await page.waitForFunction(()=>document.querySelector(".home-band h2")?.textContent==="Focus");
  assert.equal(await rails.count(),1);
  await page.locator("#homeChips .chip").first().click();
  assert.deepEqual((await titles()).slice(0,3),["New albums","最近播放","Artists"]);
  await page.locator("#homeCustomize").click();
  assert.equal(await options.first().textContent(),"New albums");
  assert.equal(await options.nth(2).locator("input").isChecked(),false);
  const body = page.locator("#homeLayoutDialog .workspace-dialog-body");
  await body.evaluate(el=>el.style.maxHeight="180px");
  await dragHome(grips.first(),page.locator("[data-home-save]"),async()=>{
    await page.waitForFunction(()=>{const el=document.querySelector("#homeLayoutDialog .workspace-dialog-body");
      return el.scrollTop+el.clientHeight>=el.scrollHeight-1;});
  });
  assert.equal(await options.last().textContent(),"New albums");
  await page.locator("[data-home-close]").click();
  await body.evaluate(el=>el.style.removeProperty("max-height"));
  await page.locator("#homeCustomize").click();
  assert.equal(await options.first().textContent(),"New albums");
  await page.locator("[data-home-reset]").click();
  await page.locator("[data-home-save]").click();
  assert.equal((await titles())[0],"最近播放");
  await page.setViewportSize({width:1120,height:780});
  await page.evaluate(()=>document.body.classList.add("has-media-background"));
  await capture("narrow");
  const widths=await page.locator("#homeView").evaluate(el=>[el.scrollWidth,el.clientWidth]);
  assert.ok(widths[0]<=widths[1]+1,JSON.stringify(widths));
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(()=>{
    document.body.classList.remove("has-media-background");
    switchView("settings");
    showSettingsCategory("general");
  });
  const input = page.locator(".language-picker-panel input");
  await page.locator("#settingsLanguage + .language-picker-trigger").click();
  assert.equal(await input.getAttribute("placeholder"),"搜尋語言或國家");
  await page.locator("#lyricsList").dispatchEvent("scroll");
  await input.fill("Japan");
  assert.ok(await page.locator(".language-picker-panel").evaluate(el=>el.offsetHeight<200));
  await capture("language");
  await input.press("Enter");
  assert.equal(await page.evaluate(()=>state.settings.language),"ja");
  await page.evaluate(()=>{
    showSettingsCategory("lyrics");
    state.currentTrack={id:"test-language",title:"Example",local:true};
    state.settings.lyricsTranslateTarget="ko";
    syncSettingsControls();
    renderLyrics({found:true,provider:"Sample",lines:[{text:"Sample line",time:0}]});
    window.testTranslation=({options})=>options.targetLanguage==="ko"
      ? new Promise(resolve=>{window.finishPrevious=resolve;})
      : {lines:[{text:options.targetLanguage}]};
    window.oldJob=ensureLyricsTranslation();
  });
  await page.waitForFunction(()=>window.finishPrevious!==undefined);
  await page.locator("#settingsLyricsTranslateTarget + .language-picker-trigger").click();
  assert.equal(await input.getAttribute("placeholder"),"言語または国を検索");
  await input.fill("台灣");
  await page.locator('[role="option"][data-code="zh-TW"]').click();
  await page.waitForFunction(()=>state.lyricsTranslation?.lines[0]?.text==="zh-TW");
  assert.equal(await page.evaluate(async()=>{
    finishPrevious({lines:[{text:"ko"}]});
    await oldJob;
    const saved=cachedTranslationForLyrics();
    state.currentTrack=null;
    state.lyricsTranslation=null;
    state.lyricsTranslationVisible=false;
    delete window.testTranslation;
    return saved.lines[0].text;
  }),"zh-TW");
  assert.deepEqual(await page.evaluate(()=>[state.settings.language,state.settings.lyricsTranslateTarget]),["ja","zh-TW"]);
  await page.evaluate(async()=>{
    state.auth=originalHomeTest.auth;
    await loadHome();
  });
  assert.equal((await titles())[0],"最近再生した曲");
  assert.equal(await page.evaluate(()=>feedRequests.at(-1).language),"ja");
  assert.equal(await rails.first().locator(".home-item").count(),1);
  assert.equal(await page.locator("#homeChips .chip").first().textContent(),"すべて");
  await page.evaluate(()=>{
    state.queueHistory=originalHomeTest.history;
    state.settings.lyricsTranslateTarget=originalHomeTest.target;
    applyInterfaceLanguage(originalHomeTest.language,false);
    document.body.dataset.material=originalHomeTest.material;
    homeFeed.reset();
    delete window.testHome;
    delete window.testHistory;
    renderHome({sections:[],chips:[]});
  });
  page.setDefaultTimeout(30000);
};
