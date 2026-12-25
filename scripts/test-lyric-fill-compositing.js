"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),{chromium}=require("playwright-core");
test("feathered word fill avoids per-frame mask repaint",{timeout:60000},async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true}),results={};
  try{
    for(const mode of ["mask-position","transform"]){
      const page=await browser.newPage({viewport:{width:1200,height:800}}),cdp=await page.context().newCDPSession(page);
      await page.setContent('<style>body{background:#151515;color:#777;font:36px Arial;margin:20px}.lyric-fluid-word{display:inline-block;position:relative;margin:8px}.lyric-word-fill{position:absolute;inset:0;display:block;white-space:pre;color:white;clip-path:inset(0 100% 0 0)}</style><div id="words"></div>');
      await page.addScriptTag({path:path.join(__dirname,'../src/renderer/lyricFill.js')});
      await page.evaluate(mode=>{
        for(let i=0;i<32;i++){const word=document.createElement('span');word.className='lyric-fluid-word';word.dataset.start=0;word.dataset.end=30;word.innerHTML='Tomorrow<span class="lyric-word-fill">Tomorrow</span>';document.querySelector('#words').append(word);
          if(mode==='transform')AuralaneLyricFill.update(word,1,{paused:false,readyState:4,playbackRate:1},true);
          else{const overlay=word.lastElementChild;Object.assign(overlay.style,{clipPath:'none',maskImage:'linear-gradient(to right,#000 calc(50% - .18em),transparent calc(50% + .18em))',maskSize:'calc(200% + .72em) 100%',maskRepeat:'no-repeat'});const animation=overlay.animate([{maskPosition:'100% 0px'},{maskPosition:'0% 0px'}],{duration:30000,fill:'both'});animation.currentTime=1000;}
        }
      },mode);
      await page.waitForTimeout(300);
      await cdp.send('Tracing.start',{categories:'devtools.timeline',transferMode:'ReturnAsStream'});
      await page.waitForTimeout(3000);
      const complete=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');const {stream}=await complete;
      let trace='';for(;;){const data=await cdp.send('IO.read',{handle:stream});trace+=data.data;if(data.eof)break;}await cdp.send('IO.close',{handle:stream});
      const events=JSON.parse(trace).traceEvents,paints=events.filter(e=>e.name==='Paint'&&e.ph==='X');
      results[mode]={paints:paints.length,paintMs:paints.reduce((sum,e)=>sum+(e.dur||0),0)/1000};
      await page.close();
    }
    console.log(JSON.stringify(results));
    assert.ok(results['mask-position'].paints>30,'Baseline must actually animate and paint');
    assert.ok(results.transform.paints<results['mask-position'].paints*.25,'Transform fill must eliminate most continuous text paints');
    await fs.writeFile(path.join(os.tmpdir(),'auralane-lyric-fill-compositing-20261208.json'),JSON.stringify(results,null,2));
  }finally{await browser.close();}
});
