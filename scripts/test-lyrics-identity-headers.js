"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),text=require("../src/renderer/lyricText");
test("title and artist list is removed without deleting a matching chorus lyric",()=>{
  const track={title:"All Falls Down",artist:"Alan Walker, Noah Cyrus, Digital Farm Animals"};
  const header="All Falls Down - Alan Walker/Noah Cyrus/Digital Farm Animals";
  assert.equal(text.isIdentityHeader(header,track),true);
  const result=text.lines([{text:header,time:0},{text:"All falls down",time:10},{text:"All Falls Down - I will be fine",time:20}],track);
  assert.equal(result.length,2);assert.equal(result[0].text,"All falls down");
  assert.equal(text.isIdentityHeader(header,{title:"Another song",artist:track.artist}),false);
  assert.equal(text.isIdentityHeader("Alan Walker/Noah Cyrus/Digital Farm Animals - All Falls Down",track),true);
  assert.equal(text.lines([{text:header}],track).length,1,"Never erase the only nonempty line");
});
