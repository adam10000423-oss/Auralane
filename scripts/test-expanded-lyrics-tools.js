"use strict";
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{chromium}=require('playwright-core');
const renderer=path.resolve(__dirname,'../src/renderer');
test('expanded lyric tools reveal on hover/focus, retain open menus and include timing controls',async()=>{
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  try{
    const html=await fs.readFile(path.join(renderer,'index.html'),'utf8'),pane=html.slice(html.indexOf('<div id="lyricsPane"'),html.indexOf('<div id="lyricsFullscreenCoverArt"'));
    for(const scheme of ['dark','light'])for(const material of ['standard','glass']){
      const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:scheme});
      await page.setContent(`<html data-color-scheme="${scheme}"><body class="lyrics-maximized expanded-player-open" data-material="${material}"><div id="expandedPlayer" data-panel="lyrics"><div class="expanded-details" style="width:min(480px,100%);height:100%;margin-left:auto"><div id="rightPanel">${pane}</div></div></div></body></html>`);
      for(const file of ['styles.css','lightTheme.css','liquidGlass.css','expandedPlayer.css'])await page.addStyleTag({path:path.join(renderer,file)});
      await page.evaluate(scheme=>{if(scheme==='light')for(const [key,value]of Object.entries({'--bg':'#f8f9fc','--surface':'#fff','--surface-2':'#f2f4f8'}))document.body.style.setProperty(key,value);document.querySelector('#lyricsPane').classList.remove('hidden');for(const button of document.querySelectorAll('.lyrics-expanded-controls button'))button.disabled=false;document.querySelector('#lyricsVersionButton span').textContent='Unison';document.querySelector('#lyricsVersionButton small').textContent='word synced · multi-singer · 100% word lines · title match · 41 lines';},scheme);
      await page.addScriptTag({path:path.join(renderer,'liquidGlass.js')});
      const tools=page.locator('.lyrics-expanded-controls'),meta=page.locator('.lyrics-meta');
      const offset=tools.locator('.lyrics-quick-offset');
      assert.equal(await offset.isVisible(),false);
      await page.locator('.expanded-details').evaluate(el=>el.style.width='min(560px,100%)');
      const plainHeight=(await tools.boundingBox()).height;
      await offset.evaluate(el=>el.removeAttribute('data-untimed'));
      assert.ok(Math.abs((await tools.boundingBox()).height-plainHeight)<0.01);
      assert.ok(plainHeight<=60);
      await page.mouse.move(8,700);await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'0');
      await meta.hover();await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'1');
      for(const id of ['lyricsOffsetMinus','lyricsOffsetPlus','lyricsOffsetReset','lyricsOffsetValue'])assert.ok(await page.locator('#'+id).isVisible());
      const geometry=await tools.evaluate(n=>{const box=n.getBoundingClientRect();return[...n.querySelectorAll('button,summary,#lyricsOffsetValue')].filter(e=>e.checkVisibility()).every(e=>{const r=e.getBoundingClientRect();return r.left>=box.left&&r.right<=box.right+.5&&r.top>=box.top&&r.bottom<=box.bottom+.5;});});assert.equal(geometry,true);
      await page.evaluate(()=>AuralaneLiquidGlass.refresh());
      assert.match(await tools.evaluate(n=>getComputedStyle(n).backdropFilter),/url\(/);
      assert.equal(await page.locator('#expandedPlayer .liquid-lens').count(),1);
      await page.screenshot({path:path.join(os.tmpdir(),`auralane-lyrics-tools-${material}-${scheme}.png`)});
      await page.locator('#lyricsVersionButton').evaluate(n=>n.setAttribute('aria-expanded','true'));await page.mouse.move(8,700);await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'1');
      await page.locator('#lyricsVersionButton').evaluate(n=>n.setAttribute('aria-expanded','false'));await page.locator('#lyricsQuickSettings').evaluate(n=>n.open=true);await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'1');
      await page.locator('#lyricsQuickSettings').evaluate(n=>n.open=false);await page.locator('#lyricsOffsetMinus').focus();await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'1');
      await page.locator('#lyricsOffsetMinus').evaluate(n=>n.blur());await page.waitForTimeout(200);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'0');
      await page.setViewportSize({width:360,height:740});await meta.hover();await page.waitForTimeout(250);assert.equal(await tools.evaluate(n=>getComputedStyle(n).opacity),'1');assert.ok(await tools.evaluate(n=>n.getBoundingClientRect().right<=innerWidth));
      assert.ok((await tools.boundingBox()).height>plainHeight);
      await page.locator('#lyricsOffsetValue').evaluate(el=>el.textContent='-60000ms');
      assert.equal(await page.locator('#lyricsOffsetValue').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      assert.ok((await offset.boundingBox()).width>=(await tools.boundingBox()).width-20);
      for(const id of ['lyricsOffsetMinus','lyricsOffsetPlus','lyricsOffsetReset','lyricsQuickSettings'])assert.ok(await page.locator('#'+id).evaluate(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&getComputedStyle(n).visibility!=='hidden';}),id+' must fit the narrow toolbar');
      await page.screenshot({path:path.join(os.tmpdir(),`auralane-lyrics-tools-narrow-${material}-${scheme}.png`)});
      await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await tools.evaluate(n=>getComputedStyle(n).transitionDuration),'0s');
      await page.evaluate(()=>{document.body.dataset.reduceTransparency='true';AuralaneLiquidGlass.refresh();});assert.equal(await tools.evaluate(n=>getComputedStyle(n).backdropFilter),'none');
      await page.close();
    }
    const touch=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await touch.setContent('<body class="expanded-player-open"><div id="expandedPlayer"><div class="lyrics-meta"><div class="lyrics-expanded-controls"><button>Source</button></div></div></div></body>');await touch.addStyleTag({path:path.join(renderer,'expandedPlayer.css')});
    assert.equal(await touch.locator('.lyrics-expanded-controls').evaluate(n=>getComputedStyle(n).opacity),'1');await touch.close();
  }finally{await browser.close();}
});
