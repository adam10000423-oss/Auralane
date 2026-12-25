"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),os=require("node:os");
const {chromium}=require("playwright-core");
test("MV control group sits near the bottom and never overlaps corner tools",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:"reduce"});
    await page.setContent('<body class="expanded-player-open"><section id="expandedPlayer" data-theater="true" data-panel="none"><div class="expanded-main"><div class="expanded-track"><div class="expanded-names"><h2 class="expanded-title">Don\'t Let Me Down</h2><div class="expanded-artist">The Chainsmokers</div></div><div class="expanded-track-actions"><button id="likeButton"></button><button class="expanded-more"></button></div></div><div class="expanded-progress"><div class="progress-row"><span id="currentTime">3:05</span><input id="seekBar" type="range"><span id="durationTime">3:37</span></div></div><div class="expanded-transport"><div class="controls"><button id="shuffleButton"></button><button id="prevButton"></button><button id="playButton"></button><button id="nextButton"></button><button id="repeatButton"></button></div></div></div><div class="expanded-panel-buttons"><button id="lyricsButton"></button><div class="expanded-output"><button class="audio-output-button"></button></div><button id="queueButton"></button></div><div class="expanded-details"></div></section></body>');
    for(const file of ["styles.css","playerIcons.css","expandedPlayer.css"])await page.addStyleTag({path:path.join(__dirname,"../src/renderer",file)});
    await page.addScriptTag({path:path.join(__dirname,"../src/renderer/player-icons.generated.js")});
    await page.evaluate(()=>{for(const [id,icon] of Object.entries({shuffleButton:"shuffle",prevButton:"previous",playButton:"pause",nextButton:"next",repeatButton:"repeat",lyricsButton:"lyrics",queueButton:"queue",likeButton:"like"}))document.getElementById(id).innerHTML=AuralanePlayerIcons.svg(icon);});
    const output=page.locator(".expanded-output .audio-output-button");
    await output.evaluate(el=>el.innerHTML=AuralanePlayerIcons.svg("audio-output"));
    for(const width of [1920,1280,1001,900,601,430])for(const panel of ["none","lyrics","queue"]){
      await page.setViewportSize({width,height:900});await page.evaluate(panel=>document.getElementById("expandedPlayer").dataset.panel=panel,panel);
      assert.ok(await output.isVisible(),`Missing output button: ${width}px, ${panel}`);
      await output.click({trial:true, timeout:2500});
      const layout=await page.evaluate(()=>{
        const play=document.getElementById("playButton").getBoundingClientRect();
        const buttons=[...document.querySelectorAll(".controls button,.expanded-panel-buttons button")].filter(el=>el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0);
        const rects=buttons.map(el=>({id:el.id||"output",rect:el.getBoundingClientRect()}));
        const overlaps=rects.flatMap(({id,rect:a},i)=>rects.slice(i+1).filter(({rect:b})=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1).map(other=>[id,other.id]));
        return {bottom:innerHeight-play.bottom,fits:rects.every(({rect:r})=>r.left>=0&&r.right<=innerWidth&&r.top>=34&&r.bottom<=innerHeight),overlap:overlaps.length>0,overlaps,rects:overlaps.length?rects.map(({id,rect:r})=>({id,x:r.x,y:r.y,width:r.width,height:r.height})):[]};
      });
      assert.ok(layout.fits&&!layout.overlap,JSON.stringify({width,panel,...layout}));
      if(width>1000||width>600&&panel==="none")assert.ok(layout.bottom>=20&&layout.bottom<=30,JSON.stringify({width,panel,...layout}));
    }
    await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>document.getElementById("expandedPlayer").dataset.panel="none");
    await page.screenshot({path:path.join(os.tmpdir(),"auralane-mv-controls-bottom.png")});
  }finally{await browser.close();}
});
