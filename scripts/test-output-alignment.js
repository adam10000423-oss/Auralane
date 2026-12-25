"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),os=require("node:os");
const {chromium}=require("playwright-core");
test("expanded output icon stays centered without the hidden label's grid column",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    await page.setContent('<body class="expanded-player-open"><section id="expandedPlayer" data-panel="none"><div class="expanded-panel-buttons"><div class="expanded-output"><div class="audio-output-control"><button id="audioOutputButton" class="audio-output-button"><span id="audioOutputLabel">System output</span></button></div></div></div></section></body>');
    for(const file of ["styles.css","playerIcons.css","expandedPlayer.css","lightTheme.css","glassTransparency.css"])await page.addStyleTag({path:path.join(__dirname,"../src/renderer",file)});
    await page.addScriptTag({path:path.join(__dirname,"../src/renderer/player-icons.generated.js")});
    await page.evaluate(()=>document.getElementById("audioOutputButton").insertAdjacentHTML("afterbegin",AuralanePlayerIcons.svg("audio-output")));
    for(const width of [430,1280])for(const material of ["standard","glass"])for(const scheme of ["light","dark"]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(({material,scheme})=>{document.body.dataset.material=material;document.documentElement.dataset.colorScheme=scheme;},{material,scheme});
      for(const hover of [false,true]){
        if(hover)await page.locator("#audioOutputButton").hover();else await page.mouse.move(width-1,899);
        const result=await page.locator("#audioOutputButton").evaluate(button=>{
          const b=button.getBoundingClientRect(),icon=button.querySelector("svg").getBoundingClientRect();
          return {x:Math.abs(icon.x+icon.width/2-b.x-b.width/2),y:Math.abs(icon.y+icon.height/2-b.y-b.height/2),width:b.width,height:b.height};
        });
        assert.ok(result.x<.5&&result.y<.5,JSON.stringify({width,material,scheme,hover,...result}));
        assert.equal(result.width,44);assert.equal(result.height,44);
      }
    }
    await page.screenshot({path:path.join(os.tmpdir(),"auralane-output-centered.png")});
  }finally{await browser.close();}
});
