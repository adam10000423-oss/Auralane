"use strict";
const http=require("node:http"),crypto=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises"),{Worker}=require("node:worker_threads");
const {ensureAssets,VERSION}=require("./automixModelAssets");
const LIMIT=64*1024*1024;
function validRecording(value){return value&&/^[A-Za-z0-9_-]{11}$/.test(value.id)&&Number.isFinite(value.duration)&&value.duration>0&&value.duration<=480;}
const recordingKey=id=>crypto.createHash('sha256').update('recording-v1:'+id).digest('hex');
function validatePacket(bytes){
  if(bytes.length<8||bytes.length>LIMIT||bytes.length%4)throw Error("Invalid model packet size");
  const length=bytes.readUInt32LE(0);if(length<2||length>8192||4+length>bytes.length)throw Error("Invalid model packet header");
  const header=JSON.parse(bytes.subarray(4,4+length).toString("utf8"));
  if(header.recording!==undefined&&!validRecording(header.recording))throw Error("Invalid model recording");
  if(header.version!==1||!Array.isArray(header.windows)||header.windows.length<1||header.windows.length>7)throw Error("Invalid model windows");
  let offset=0,beats=0,vocals=0;
  for(const w of header.windows){
    if(!w||!['beat','vocal'].includes(w.kind)||!Number.isFinite(w.startSec)||w.startSec<0||w.startSec>480||!Number.isInteger(w.samples)||w.samples<2050||w.samples>(w.kind==='beat'?59*22050:958*1024)||w.offset!==offset)throw Error("Invalid model window layout");
    offset+=w.samples*(w.kind==='beat'?1:2);if(w.kind==='beat')beats++;else vocals++;
  }
  if(beats<1||beats>2||vocals>5||Math.ceil((4+length)/4)*4+offset*4!==bytes.length)throw Error("Invalid model packet body");
  return header;
}
class AutomixModelHost{
  constructor({root,fetcher=fetch,assetDirectory,onProgress=()=>{}}){this.root=path.join(root,"automix-analysis",VERSION);this.fetcher=fetcher;this.assetDirectory=assetDirectory;this.onProgress=onProgress;this.download=new AbortController();this.chain=Promise.resolve();this.workers=new Set();this.disposed=false;this.activeRequests=0;}
  async endpoint(){
    if(this.disposed)throw Error("Automix model host is closed");
    this.assets=await ensureAssets({directory:this.assetDirectory,fetcher:this.fetcher,signal:AbortSignal.any([this.download.signal,AbortSignal.timeout(180000)]),onProgress:this.onProgress});
    if(this.server)return this.url;
    if(this.starting)return this.starting;
    this.starting=(async()=>{
      const token=crypto.randomBytes(32).toString("hex");
      this.server=http.createServer((request,response)=>this.handle(request,response,token).catch(()=>{if(!response.headersSent)response.writeHead(422);response.end();}));
      this.server.requestTimeout=30000;this.server.headersTimeout=10000;
      await new Promise((resolve,reject)=>{this.server.once("error",reject);this.server.listen(0,"127.0.0.1",resolve);});
      if(this.disposed){await this.dispose();throw Error("Automix model host is closed");}
      return this.url=`http://127.0.0.1:${this.server.address().port}/analysis/${token}`;
    })();return this.starting;
  }
  async cached(recording,structure){
    if(!validRecording(recording))throw Error('Invalid model recording');
    const file=path.join(this.root,recordingKey(recording.id)+'.json');let result;
    try{const text=await fs.readFile(file,'utf8');if(text.length<262144)result=JSON.parse(text);}catch{}
    if(result?.version!==VERSION||result.recordingId!==recording.id||!Number.isFinite(result.recordingDuration)||Math.abs(result.recordingDuration-recording.duration)>1)return null;
    if(structure){
      const {introEnd,outroStart}=structure;
      if(!Number.isFinite(introEnd)||introEnd<0||introEnd>recording.duration/3+.001||!Number.isFinite(outroStart)||outroStart<recording.duration/2-.001||outroStart>recording.duration+.001)throw Error('Invalid model structure');
      result={...result,introEnd,outroStart};const temporary=file+'.'+crypto.randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,JSON.stringify(result),{flag:'wx',mode:0o600});await fs.rename(temporary,file);}finally{await fs.rm(temporary,{force:true});}
    }else await fs.utimes(file,new Date(),new Date()).catch(()=>{});
    return result;
  }
  async handle(request,response,token){
    const origin=request.headers.origin;
    if(this.disposed||request.url!==`/analysis/${token}`||origin&&!['http://tauri.localhost','https://tauri.localhost','tauri://localhost','null'].includes(origin)){response.writeHead(403).end();return;}
    if(origin)response.setHeader('Access-Control-Allow-Origin',origin);response.setHeader('Vary','Origin');response.setHeader('Cache-Control','no-store');response.setHeader('Access-Control-Allow-Headers','Content-Type');response.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
    if(request.method==='OPTIONS'){response.writeHead(204).end();return;}
    if(request.method!=='POST'){response.writeHead(405).end();return;}
    if(Number(request.headers['content-length'])>LIMIT){response.writeHead(413).end();return;}
    if(this.activeRequests>=2){response.writeHead(429).end();request.resume();return;}
    this.activeRequests++;
    try{return await this.analyzeRequest(request,response);}finally{this.activeRequests--;}
  }
  async analyzeRequest(request,response){
    let size=0;const chunks=[];for await(const chunk of request){size+=chunk.length;if(size>LIMIT){response.writeHead(413).end();request.destroy();return;}chunks.push(chunk);}
    const bytes=Buffer.concat(chunks);chunks.length=0;const header=validatePacket(bytes);
    const hash=header.recording?recordingKey(header.recording.id):crypto.createHash('sha256').update(bytes).digest('hex'),file=path.join(this.root,hash+'.json');
    let cached;try{const text=await fs.readFile(file,'utf8');if(text.length<262144)cached=JSON.parse(text);}catch{}
    if(cached?.version===VERSION&&(!header.recording||Math.abs(cached.recordingDuration-header.recording.duration)<=1)){response.setHeader('Content-Type','application/json');response.end(JSON.stringify(cached));return;}
    const abort=new AbortController();response.once('close',()=>{if(!response.writableFinished)abort.abort();});
    const operation=this.chain.then(()=>this.run(bytes,abort.signal));this.chain=operation.catch(()=>{});
    let result=await operation;if(abort.signal.aborted)return;
    if(header.recording)result={...result,recordingId:header.recording.id,recordingDuration:header.recording.duration};
    await fs.mkdir(this.root,{recursive:true});const temporary=file+'.'+crypto.randomUUID()+'.tmp';
    try{await fs.writeFile(temporary,JSON.stringify(result),{flag:'wx',mode:0o600});await fs.rename(temporary,file);}finally{await fs.rm(temporary,{force:true});}
    const entries=await fs.readdir(this.root);if(entries.length>120){const old=await Promise.all(entries.filter(name=>/^[a-f0-9]{64}\.json$/.test(name)).map(async name=>({name,time:(await fs.stat(path.join(this.root,name))).mtimeMs})));old.sort((a,b)=>b.time-a.time);for(const item of old.slice(120))await fs.rm(path.join(this.root,item.name),{force:true});}
    response.setHeader('Content-Type','application/json');response.end(JSON.stringify(result));
  }
  run(bytes,signal){
    signal.throwIfAborted();if(this.disposed)throw Error('Automix model host is closed');
    const packet=bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?bytes.buffer:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    return new Promise((resolve,reject)=>{
      const bundled=path.join(__dirname,'automixModelWorker.cjs'),entry=require('node:fs').existsSync(bundled)?bundled:path.join(__dirname,'automixModelWorker.js');
      const worker=new Worker(entry,{workerData:{packet,directory:this.assets.directory,version:VERSION},transferList:[packet]});this.workers.add(worker);
      let settled=false;const finish=async(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);try{await worker.terminate();}finally{this.workers.delete(worker);}error?reject(error):resolve(result);};
      const cancel=()=>finish(Error('Automix inference canceled')),timer=setTimeout(()=>finish(Error('Automix inference timed out')),180000);signal.addEventListener('abort',cancel,{once:true});
      worker.once('error',error=>finish(error));worker.once('exit',()=>{if(!settled)finish(Error('Automix inference exited early'));});worker.once('message',message=>message.ok?finish(null,message.result):finish(Error(message.error||'Automix model failed')));
    });
  }
  async dispose(){
    this.disposed=true;this.download.abort();await Promise.all([...this.workers].map(worker=>worker.terminate()));this.workers.clear();
    if(this.server){this.server.closeAllConnections();await new Promise(resolve=>this.server.close(resolve));this.server=null;}
  }
}
module.exports={AutomixModelHost,validatePacket,LIMIT};
