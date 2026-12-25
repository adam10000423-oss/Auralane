"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {chromium}=require("playwright-core");
const app=fs.readFileSync(path.join(__dirname,"../src/renderer/app.js"),"utf8");
function declaration(name){const start=app.indexOf(`function ${name}(`),tail=app.slice(start),end=tail.slice(1).search(/\n(?:async )?function /);return tail.slice(0,end+1);}
test("output menu has compact themed device rows and stateful casting tools",async()=>{
  const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    await page.setContent('<body><div id="settingsView"><div class="settings-grid"></div></div><button id="audioOutputButton"><span id="audioOutputLabel"></span></button><audio id="testAudio"></audio></body>');
    const html=fs.readFileSync(path.join(__dirname,"../src/renderer/index.html"),"utf8");
    await page.evaluate(html=>{const parsed=new DOMParser().parseFromString(html,"text/html");document.body.append(document.importNode(parsed.getElementById("audioOutputMenu"),true));document.getElementById("settingsView").hidden=true;},html);
    for(const file of ["styles.css","playerIcons.css","workspacePolish.css","lightTheme.css","glassTransparency.css","libraryExtensions.css"])await page.addStyleTag({path:path.join(__dirname,"../src/renderer",file)});
    for(const file of ["player-icons.generated.js","libraryExtensions.js"])await page.addScriptTag({path:path.join(__dirname,"../src/renderer",file)});
    await page.evaluate(code=>{
      window.state={settings:{language:"zh-TW"},currentTrack:{id:"aaaaaaaaaaa",title:"Example"},localPlaylists:[]};window.errors=[];window.calls=[];window.metro={onFeatureEvent:callback=>{window.featureEvent=callback;return()=>{};}};
      const devices=[{deviceId:"default",label:"系統輸出"},{deviceId:"headphones",label:"耳機 (AP3) (Bluetooth)"},{deviceId:"speaker",label:"Speakers (Realtek(R) Audio)"}];
      Object.assign(window,{els:Object.fromEntries(["audioOutputButton","audioOutputLabel","audioOutputList","audioOutputStatus"].map(id=>[id,document.getElementById(id)])),audioOutputSwitchSupported:()=>true,normalizedAudioOutputDevices:()=>devices,selectedAudioOutputId:()=>"default",effectivePlaybackOutputLabel:()=>"系統輸出",safeAudioContext:()=>null,audioOutputDeviceLabel:device=>device.label,audioOutputDeviceTypeLabel:device=>device.deviceId==="default"?"預設裝置":"音訊輸出",playerIconSvg:name=>AuralanePlayerIcons.svg(name),setPlayerIconButton:(button,icon,label)=>{button.innerHTML=AuralanePlayerIcons.svg(icon);button.title=label;button.setAttribute("aria-label",label);},escapeText:value=>{const span=document.createElement("span");span.textContent=value;return span.innerHTML;}});
      window.eval(code);renderAudioOutputControl();
      const receivers=[{id:"living-room",name:"客廳 Chromecast",protocol:"Chromecast"},{id:"bedroom",name:"Bedroom receiver with a very long display name",protocol:"FCast"}];let remote={active:false};
      window.extension=AuralaneLibraryExtensions.init({state,audio:document.getElementById("testAudio"),toast:message=>errors.push(message),request:async(type,payload)=>{
        calls.push({type,payload});
        if(type==="extensions.status")return {drive:{},backups:[],downloadPlaylists:[],intervalHours:24,downloadMiB:512,explicit:"all",clientId:""};
        if(type==="cast.discover"){if(window.holdDiscovery)await new Promise(resolve=>window.finishDiscovery=resolve);return window.emptyReceivers?[]:receivers;}
        if(type==="cast.start")return remote={active:true,playing:true,device:receivers.find(item=>item.id===payload.id)};
        if(type==="cast.command"){if(window.holdCommand)await new Promise(resolve=>window.finishCommand=resolve);return remote={...remote,active:payload.action!=="stop",playing:payload.action==="resume"};}
        throw new Error(type);
      }});
      const menu=document.getElementById("audioOutputMenu");menu.classList.remove("hidden");Object.assign(menu.style,{position:"fixed",top:"12px",left:"12px",bottom:"auto",right:"auto",width:"340px"});
    },["audioOutputStatusText","renderAudioOutputControl"].map(declaration).join("\n"));
    await page.evaluate(()=>extension.ready);
    assert.equal(await page.locator(".cast-session").isVisible(),false);
    await page.evaluate(()=>window.holdDiscovery=true);await page.locator("[data-cast-discover]").click();
    assert.equal(await page.locator("[data-cast-discover]").isDisabled(),true);assert.equal(await page.locator("[data-cast-discover]").getAttribute("aria-busy"),"true");
    await page.evaluate(()=>finishDiscovery());await page.waitForFunction(()=>!document.querySelector("[data-cast-discover]").disabled);
    assert.equal(await page.locator(".cast-device-row").count(),2);await page.locator(".cast-device-row").first().click();
    assert.equal(await page.locator(".cast-session").isVisible(),true);assert.equal(await page.locator("[data-cast-pause]").getAttribute("aria-label"),"暫停投放");
    await page.evaluate(()=>window.holdCommand=true);await page.locator("[data-cast-pause]").click();
    assert.equal(await page.locator("[data-cast-stop]").isDisabled(),true);
    await page.evaluate(()=>{window.holdCommand=false;finishCommand();});await page.waitForFunction(()=>!document.querySelector("[data-cast-pause]").disabled);
    assert.equal(await page.locator("[data-cast-pause]").getAttribute("aria-label"),"繼續投放");
    for(const width of [280,390,1280])for(const material of ["standard","glass"])for(const scheme of ["light","dark"]){
      await page.setViewportSize({width,height:900});await page.evaluate(({width,material,scheme})=>{document.getElementById("audioOutputMenu").style.width=Math.min(340,width-24)+"px";document.body.dataset.material=material;document.documentElement.dataset.colorScheme=scheme;},{width,material,scheme});
      const fits=await page.locator("#audioOutputMenu").evaluate(menu=>{const r=menu.getBoundingClientRect();return r.x>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&menu.scrollWidth<=menu.clientWidth;});assert.ok(fits,JSON.stringify({width,material,scheme}));
      if(width===390)await page.locator("#audioOutputMenu").screenshot({path:path.join(os.tmpdir(),`auralane-output-menu-${material}-${scheme}.png`)});
    }
    await page.locator("[data-cast-stop]").click();assert.equal(await page.locator(".cast-session").isVisible(),false);
    await page.evaluate(()=>{window.emptyReceivers=true;window.holdDiscovery=false;});await page.locator("[data-cast-discover]").click();
    assert.equal(await page.locator(".cast-empty").textContent(),"找不到投放裝置");assert.equal(await page.locator(".cast-session").isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>errors),[]);assert.deepEqual(await page.evaluate(()=>calls.filter(item=>item.type==="cast.command").map(item=>item.payload.action)),["pause","stop"]);
    await page.evaluate(()=>extension.destroy());
  }finally{await browser.close();}
});
