"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),{chromium}=require("playwright-core");
const app=fs.readFileSync(path.join(__dirname,"../src/renderer/app.js"),"utf8");
function declaration(name){const start=app.indexOf(`function ${name}(`);assert.ok(start>=0);return app.slice(start,app.indexOf('\n}',start)+2);}
test("queue follow settles on the current row through rerenders, hidden panels and reorders; drag X stays fixed",{timeout:30000},async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1000,height:700}});
    await page.setContent('<style>body{margin:0}#rightPanel{position:absolute;top:30px;left:600px;width:350px;height:500px;overflow:auto}#queueList{display:grid;gap:6px;overflow-anchor:none}.queue-row{height:76px}.queue-row.tall{height:110px}.queue-row.active{height:94px}body.resized .queue-row{height:90px}</style><aside id="rightPanel"><header style="height:110px">Queue</header><div id="queueList"></div></aside><div id="queueStatus"></div>');
    await page.addStyleTag({path:path.join(__dirname,'../src/renderer/renderPerformance.css')});
    await page.addScriptTag({path:path.join(__dirname,'../src/renderer/queueRenderer.js')});
    await page.evaluate(()=>{
      window.state={queue:Array.from({length:90},(_,i)=>({id:'track-'+i,title:'Song '+i})),currentTrack:{id:'track-40'},activeSidePanel:'queue',settings:{queueFollowPlaying:true},queueFollowedTrackId:'',queueFollowedIndex:-1,queueFollowFrame:0,queueDragFrom:null};
      window.els={rightPanel:document.querySelector('#rightPanel'),queueList:document.querySelector('#queueList'),queueStatus:document.querySelector('#queueStatus')};
      window.scheduleSmartQueue=window.renderQueueExtras=()=>{};window.interfaceText=s=>s;window.queueSource=()=>({});
      window.queueRowsHtml=(items,start=0)=>items.map((item,i)=>`<div class="queue-row ${state.currentTrack?.id===item.id?'active':''} ${(start+i)%3===0?'tall':''}" data-index="${start+i}" data-track-id="${item.id}"><div class="queue-main">${item.title}</div><div class="queue-row-actions"></div></div>`).join('');
      window.queueRowVersion=(item,index)=>item.id+'|'+index+'|'+state.currentTrack?.id;
    });
    await page.addScriptTag({content:['queueKey','queueEntryIndex','currentQueueIndex','cancelQueueFollow','followCurrentQueueTrack','renderQueue','updateQueuePointerDrag'].map(declaration).join('\n')});
    const settle=()=>page.waitForFunction(()=>!state.queueFollowFrame&&state.queueFollowedTrackId===state.currentTrack.id&&state.queueFollowedIndex===state.queue.findIndex(t=>t.id===state.currentTrack.id),null,{timeout:5000}).catch(async error=>{console.log(await page.evaluate(()=>({frame:state.queueFollowFrame,key:state.queueFollowTargetKey,id:state.queueFollowedTrackId,index:state.queueFollowedIndex,scroll:els.rightPanel.scrollTop,row:els.queueList.querySelector(`[data-track-id="${state.currentTrack.id}"]`).getBoundingClientRect().toJSON()})));throw error;});
    const centered=()=>page.evaluate(()=>{const row=els.queueList.querySelector(`[data-track-id="${state.currentTrack.id}"]`).getBoundingClientRect(),host=els.rightPanel.getBoundingClientRect();return Math.abs(row.top+row.height/2-host.top-els.rightPanel.clientHeight/2);});
    await page.evaluate(()=>{renderQueue();state.currentTrack={id:'track-52'};renderQueue();window.refresh=setInterval(renderQueue,32);setTimeout(()=>document.body.classList.add('resized'),150);});
    await settle();assert.ok(await centered()<3,'Current row must center after virtual row heights change');
    await page.waitForTimeout(500);assert.ok(await centered()<3,'Delayed renders must not reset the follow position');
    await page.evaluate(()=>{clearInterval(refresh);els.rightPanel.style.display='none';state.currentTrack={id:'track-20'};renderQueue();});
    assert.notEqual(await page.evaluate(()=>state.queueFollowedTrackId),'track-20','Hidden queue cannot count as successfully followed');
    await page.evaluate(()=>{els.rightPanel.style.display='';followCurrentQueueTrack();});await settle();assert.ok(await centered()<3);
    await page.evaluate(()=>{state.queue.reverse();renderQueue();});await settle();assert.ok(await centered()<3,'Same song must be relocated after reorder');
    await page.evaluate(()=>{state.currentTrack={id:'track-75'};renderQueue();state.queueDragFrom=4;followCurrentQueueTrack();});assert.equal(await page.evaluate(()=>state.queueFollowFrame),0);
    await page.evaluate(()=>{state.queueDragGhost=document.createElement('div');document.body.append(state.queueDragGhost);state.queueDragOriginRect={top:100,left:600};state.queueDragOffsetY=20;state.queueDragDeltaX=200;state.queueDragOutside=true;updateQueuePointerDrag(300);});
    assert.deepEqual(await page.evaluate(()=>{const matrix=new DOMMatrix(state.queueDragGhost.style.transform);return [matrix.m41,matrix.m42];}),[0,180]);
  }finally{await browser.close();}
});
