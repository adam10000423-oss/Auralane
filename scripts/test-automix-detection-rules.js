"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),P=require("../src/renderer/automixPlanner"),D=require("../src/main/automixModelDsp");
test("vocal safety uses 0.25 activation, 3% occupancy, 200ms runs and 80% coverage",()=>{
  assert.equal(P.rules.vocalActive,.25);assert.equal(P.rules.sungShare,.03);assert.equal(P.rules.sungRun,.2);assert.equal(P.rules.maskCoverage,.8);
  const curve=new Float32Array(1000).fill(.25),w={startSec:0,fps:100,curve};assert.equal(P.maskStats([w],0,10).share,0);
  for(const start of [100,300,500])curve.fill(.5,start,start+10);const stats=P.maskStats([w],0,10);assert.ok(Math.abs(stats.share-.03)<1e-8&&stats.longestRunSec<.11);
  assert.equal(P.maskStats([{...w,curve:curve.slice(0,799)}],0,10),null);assert.ok(P.maskStats([{...w,curve:curve.slice(0,800)}],0,10));
});
test("transition confidence tiers, half-time, range boundaries and fallback match the numeric profile",()=>{
  const a={trusted:true,bpm:120,offset:0,confidence:.8,outroStart:180},b={trusted:true,bpm:125,offset:0,confidence:.8,introEnd:16};
  assert.equal(P.transition(a,b,200).bars,16);assert.equal(P.transition(a,{...b,confidence:.59},200).bars,8);assert.equal(P.transition(a,{...b,confidence:.44},200).bars,4);
  assert.equal(P.transition(a,{...b,confidence:.19},200).kind,"filter");assert.equal(P.transition({...a,confidence:.19},b,200).seconds,12);
  assert.equal(P.transition(a,{...b,bpm:240},200).rate,1);assert.equal(P.transition(a,{...b,bpm:120/.9},200).kind,"smart");assert.equal(P.transition(a,{...b,bpm:120/.899},200).kind,"filter");
  assert.equal(P.transition(a,{...b,bpm:96},200).kind,"smart");assert.equal(P.transition(a,{...b,bpm:95.9},200).kind,"filter");
});
test("model downbeats determine loop boundaries and measured loop tempo",()=>{
  const duration=180,region={duration,sampleRate:100,getChannelData:()=>new Float32Array(18000).fill(.2)},base={trusted:true,confidence:.9,bpm:120,offset:.1,duration,region,regionStart:0,sung:[[20,140]],downbeats:Array.from({length:90},(_,i)=>i*2+.04*(i%2))};
  const pick=P.pick(base,true);assert.ok(base.downbeats.includes(pick.start)&&base.downbeats.includes(pick.end));
  const plan=P.plan(base,base,duration);assert.ok(Math.abs(plan.outgoingBpm-pick.bars*240/(pick.end-pick.start))<1e-7);
  for(let i=0;i<plan.beats;i++)assert.ok(Math.abs(plan.clock[i+1]-plan.clock[i]-60/plan.tempi[i])<1e-8);
  assert.equal(P.gains(plan,plan.clock[plan.enterBeats]).incoming,.55);assert.ok(Math.abs(P.gains(plan,plan.clock[plan.enterBeats+plan.rampBeats]).outgoing-.6)<1e-9);
});
test("independent model front end preserves spectral scaling and yields expected peak timing",()=>{
  const pcm=Float32Array.from({length:22050},(_,i)=>.1*Math.sin(i*2*Math.PI*440/22050)),a=D.beatFeatures(pcm),b=D.beatFeatures(pcm.map(v=>v*2));
  assert.equal(a.frames,51);for(let i=128;i<256;i++)if(a.features[i]>.5)assert.ok(Math.abs(Math.expm1(b.features[i])/Math.expm1(a.features[i])-2)<1e-4);
  const beats=new Float32Array(3000).fill(-2),downs=beats.slice();for(let i=10;i<3000;i+=25){beats[i]=3;if((i-10)%100===0)downs[i]=3;}
  const grid=D.beatGrid(beats,downs,5);assert.equal(grid.bpm,120);assert.ok(grid.confidence>.9);assert.equal(grid.beats[0],5.2);assert.equal(grid.downbeats.length,30);
});
test("element servo uses a five-sample median, 6ms deadband and bounded quiet/audible nudges",()=>{
  const a={};assert.equal(P.servo(a,.005,1,1,0).rate,1);assert.equal(P.servo({},.1,1,1,0).rate,1.03);assert.equal(P.servo({},.1,1,.2,0).rate,1.1);
  const h={};assert.equal(P.servo(h,.3,1,1,2).seek,true);assert.deepEqual(P.servo(h,.1,1,1,2.1),{});assert.ok(P.servo(h,.1,1,1,2.4).rate>1);
  const stable={};for(const error of [.02,.02,.02,.02,-.2])P.servo(stable,error,1,1,0);assert.equal(stable.errors.length,5);assert.ok(P.servo(stable,.02,1,1,0).rate>1);
});
