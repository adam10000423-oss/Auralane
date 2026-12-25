"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),http=require("node:http"),crypto=require("node:crypto"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {AutomixModelHost,validatePacket,LIMIT}=require("../src/main/automixModelHost"),{VERSION,verify}=require("../src/main/automixModelAssets"),{pack}=require("../src/renderer/automixModels");
test("model packet accepts bounded PCM only; downloaded assets require exact size and hash",()=>{
  const bytes=Buffer.from(pack([{kind:"beat",startSec:0,channels:[new Float32Array(8192)]}]));assert.equal(validatePacket(bytes).windows.length,1);
  const bad=Buffer.from(bytes);bad.writeUInt32LE(9000,0);assert.throws(()=>validatePacket(bad));assert.throws(()=>validatePacket(Buffer.alloc(LIMIT+4)));
  assert.throws(()=>validatePacket(Buffer.from(pack([{kind:"other",startSec:0,channels:[new Float32Array(8192)]}]))));
  const data=Buffer.from("test"),asset={size:4,sha256:crypto.createHash("sha256").update(data).digest("base64")};assert.equal(verify(asset,data),true);assert.equal(verify(asset,Buffer.from("evil")),false);assert.equal(verify(asset,data.subarray(0,3)),false);
});
test("private model gateway rejects origins/tokens/malformed bodies, caches analysis and closes",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"auralane-model-gateway-test-")),host=new AutomixModelHost({root}),token="test-only-private-token";let runs=0;
  host.run=async()=>{runs++;return{version:VERSION,beats:[],vocals:[]};};
  host.server=http.createServer((req,res)=>host.handle(req,res,token).catch(()=>res.writeHead(422).end()));await new Promise(resolve=>host.server.listen(0,"127.0.0.1",resolve));
  const origin=`http://127.0.0.1:${host.server.address().port}`,url=origin+"/analysis/"+token,body=pack([{kind:"beat",startSec:0,channels:[new Float32Array(8192)]}]);
  try{
    assert.equal((await fetch(url,{method:"POST",headers:{Origin:"https://evil.invalid"},body})).status,403);
    assert.equal((await fetch(origin+"/analysis/wrong",{method:"POST",body})).status,403);
    assert.equal((await fetch(url)).status,405);assert.equal((await fetch(url,{method:"POST",body:new Uint8Array(8)})).status,422);
    host.activeRequests=2;assert.equal((await fetch(url,{method:'POST',body})).status,429);host.activeRequests=0;
    for(let i=0;i<2;i++){const response=await fetch(url,{method:"POST",headers:{Origin:"http://tauri.localhost","Content-Type":"application/octet-stream"},body});assert.equal(response.status,200);assert.equal(response.headers.get("Access-Control-Allow-Origin"),"http://tauri.localhost");assert.equal((await response.json()).version,VERSION);}
    assert.equal(runs,1);assert.equal(host.workers.size,0);
    const recording={id:'abcdefghijk',duration:180},named=pack([{kind:'beat',startSec:0,channels:[new Float32Array(8192)]}],recording);
    assert.equal((await fetch(url,{method:'POST',body:named})).status,200);assert.equal(runs,2);
    assert.ok(await host.cached(recording));assert.equal(await host.cached({...recording,duration:190}),null);
    const remembered=await host.cached(recording,{introEnd:10,outroStart:160});assert.equal(remembered.introEnd,10);assert.equal((await host.cached(recording)).outroStart,160);
    await assert.rejects(host.cached(recording,{introEnd:100,outroStart:160}));
  }finally{await host.dispose();}
  assert.equal(host.server,null);
});
test('renderer reuses recording/version cache before decoding or uploading PCM',async()=>{
  const vm=require('node:vm'),source=await fs.readFile(require.resolve('../src/renderer/automixModels'),'utf8'),calls=[];
  const grid=bpm=>({bpm,confidence:.9,beats:Array.from({length:12},(_,i)=>i*.5),downbeats:[0,2,4]});
  const scope={metro:{featureRequest:async request=>{calls.push(request.type);return{ok:true,value:{version:VERSION,beats:[grid(120),grid(122)],vocals:[],introEnd:0,outroStart:180}};}},OfflineAudioContext:class{constructor(){throw Error('Cached models must not decode again');}}};vm.createContext(scope);vm.runInContext(source,scope);
  const signal=new AbortController().signal,recording={id:'abcdefghijk',duration:180,variant:'251'};
  assert.equal((await scope.AuralaneAutomixModels.analyze({duration:180},false,signal,recording,{})).grid.bpm,120);
  assert.equal((await scope.AuralaneAutomixModels.analyze({duration:180},true,signal,recording,{})).grid.bpm,122);assert.deepEqual(calls,['automix.cache']);
});
