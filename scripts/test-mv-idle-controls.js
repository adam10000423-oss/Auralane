"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{chromium}=require("playwright-core");
test("MV controls hide under a stationary pointer and resume hiding after interactions",{timeout:90000},async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    await page.setContent('<style>.hidden{display:none}</style><div id="rightPanel"></div><div id="lyricsFullscreenCoverArt"></div><button id="lyricsButton"></button><button id="queueButton"></button><button id="settingsSmartQueue"></button><div id="compactMorePanel" hidden>Menu</div><footer class="player"><div class="controls"><button id="playButton">Play</button><button id="shuffleButton"></button><button id="repeatButton"></button></div><div class="progress-row"><input id="seekBar" type="range"></div><button id="likeButton"></button><div class="audio-output-control"><span id="audioOutputLabel"></span></div></footer>');
    await page.addStyleTag({path:path.join(__dirname,"../src/renderer/expandedPlayer.css")});
    await page.addScriptTag({path:path.join(__dirname,"../src/renderer/expandedPlayer.js")});
    await page.evaluate(()=>{
      window.audio=Object.assign(new EventTarget(),{paused:false});
      window.player=AuralaneExpandedPlayer.init({audio,state:{settings:{language:"en"},currentTrack:{title:"Happy Now",artist:"Kygo"},musicVideo:{getState:()=>({visible:true}),active:()=>true,refresh(){}}},setIconButton(){}});player.enter();player.setTheater(true);
    });
    const hidden=()=>page.evaluate(()=>document.querySelector('#expandedPlayer').dataset.controlsHidden==='true');
    const move=()=>page.locator('#playButton').dispatchEvent('pointermove');
    await move();await page.waitForTimeout(3300);assert.equal(await hidden(),true,"Hover alone must not pin controls");
    await page.mouse.move(200,200);assert.equal(await hidden(),false);
    await page.evaluate(()=>player.setPanel('lyrics'));await page.waitForTimeout(3300);assert.equal(await hidden(),true,"Side lyrics remain open without pinning playback controls");
    assert.equal(await page.evaluate(()=>document.querySelector('#expandedPlayer').dataset.panel),'lyrics');
    await page.mouse.move(210,210);await page.evaluate(()=>document.querySelector('#compactMorePanel').hidden=false);
    await page.waitForTimeout(3300);assert.equal(await hidden(),false,"Open menus must remain usable");
    await page.evaluate(()=>document.querySelector('#compactMorePanel').hidden=true);await page.waitForTimeout(1200);assert.equal(await hidden(),true,"Closing a menu resumes the pending hide timer");
    await page.mouse.move(220,220);await page.keyboard.press('Tab');await page.evaluate(()=>document.querySelector('#playButton').focus());
    assert.equal(await page.locator('#playButton').evaluate(node=>node.matches(':focus-visible')),true);
    await page.waitForTimeout(3300);assert.equal(await hidden(),false,"Keyboard focus must remain visible");
    await page.locator('#playButton').evaluate(node=>node.blur());await page.waitForTimeout(1200);assert.equal(await hidden(),true);
    await page.mouse.move(230,230);await page.locator('#seekBar').dispatchEvent('pointerdown');await page.waitForTimeout(3300);assert.equal(await hidden(),false,"Dragging must not lose its controls");
    await page.locator('#seekBar').dispatchEvent('pointerup');await page.waitForTimeout(3300);assert.equal(await hidden(),true);
    await page.evaluate(()=>{audio.paused=true;audio.dispatchEvent(new Event('pause'));});await page.waitForTimeout(3300);assert.equal(await hidden(),false,"Pause keeps controls available");
    await page.evaluate(()=>{audio.paused=false;audio.dispatchEvent(new Event('play'));});await page.waitForTimeout(3300);assert.equal(await hidden(),true,"Resume re-arms idle hiding");
    await page.evaluate(()=>player.destroy());assert.equal(await page.locator('#expandedPlayer').count(),0);
  }finally{await browser.close();}
});
