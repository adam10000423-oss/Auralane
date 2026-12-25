"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {unusable,choose,candidates}=require("../src/renderer/playerArtwork");

function pixels(value) {
  const data=new Uint8ClampedArray(64*64*4);
  for(let i=0;i<data.length;i+=4) {
    const gray=value(i/4%64,Math.floor(i/256));
    data.set([gray,gray,gray,255],i);
  }
  return data;
}

test("rejects blank and unavailable covers but retains dark and monochrome art",()=>{
  assert.equal(unusable(pixels(()=>0)),true);
  assert.equal(unusable(new Uint8ClampedArray(64*64*4)),true);
  assert.equal(unusable(pixels((x,y)=>x+y===62?110:3)),false);
  assert.equal(unusable(pixels((x,y)=>x*2+y)),false);
  const missing=pixels((x,y)=>{
    if (y<18||y>46||x<12||x>52) return 210;
    return Math.abs(y-32)<3 && [24,32,40].some(dot=>Math.abs(x-dot)<3) ? 246 : 132;
  });
  assert.equal(unusable(missing),true);
});

test("tries the supplied thumbnail after a missing high-resolution image and cancels stale searches",async()=>{
  const url="https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg";
  const urls=candidates({id:"abcdefghijk",thumbnail:url},u=>u?.replace("hqdefault","maxresdefault"));
  assert.equal(await choose(urls,()=>true,async u=>u===url),url);
  let current=true,calls=0;
  assert.equal(await choose(urls,()=>current,async()=>{calls++;current=false;return false;}),"");
  assert.equal(calls,1);
});
