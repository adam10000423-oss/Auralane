"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const VERSION="beat-this-final0-umxhq-ort130-v1",commit="06b658585891248bb7dafa117000b22540a96673";
const modelBase=`https://raw.githubusercontent.com/kushagrasinghx/BitChord/${commit}/web/app/public/models/`;
const runtimeBase="https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/";
const ASSETS=Object.freeze([
  {name:"beat_this_final0_q8.onnx",url:modelBase+"beat_this_final0_q8.onnx",size:23138816,sha256:"eAH5wa39X/GT837OyjMgvx/aHd7iv33jQc6kwl/9Cs0="},
  {name:"vocals_umxhq_int8.onnx",url:modelBase+"vocals_umxhq_int8.onnx",size:9054206,sha256:"or6Ye1Wim8FJ06aumbCBddgfhe4pKo6iH5bDpHO8lMs="},
  {name:"ort.wasm.min.mjs",url:runtimeBase+"ort.wasm.min.mjs",size:50126,sha256:"IZ5qH8ipk4Jo0Y78o8kdMQvS9KWbvRN0TfWyt/xs7js="},
  {name:"ort-wasm-simd-threaded.mjs",url:runtimeBase+"ort-wasm-simd-threaded.mjs",size:24381,sha256:"4T9/lPxRtMpysS+use6V9Kzm37yJObxxiqvcCifEKZs="},
  {name:"ort-wasm-simd-threaded.wasm",url:runtimeBase+"ort-wasm-simd-threaded.wasm",size:14239897,sha256:"M5jBDQfSKb2Rs2RUjhMODlGo5XBLiMfAg+u+t4hC3uI="}
]);
function cacheRoot(){return path.join(process.platform==="win32"?process.env.LOCALAPPDATA||path.join(os.homedir(),"AppData","Local"):process.env.XDG_CACHE_HOME||path.join(os.homedir(),".cache"),"Auralane","automix-models",VERSION);}
function verify(asset,bytes){
  if(bytes.length!==asset.size)return false;
  if(asset.sha256)return crypto.createHash("sha256").update(bytes).digest("base64")===asset.sha256;
  return crypto.createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")===asset.git;
}
const pending=new Map();
async function ensureAssets({directory=cacheRoot(),fetcher=fetch,signal,onProgress=()=>{}}={}){
  if(pending.has(directory))return pending.get(directory);
  const task=(async()=>{
    await fs.mkdir(directory,{recursive:true});let completed=0;const total=ASSETS.reduce((sum,a)=>sum+a.size,0);
    for(const asset of ASSETS){
      signal?.throwIfAborted();const file=path.join(directory,asset.name);
      let existing;try{existing=await fs.readFile(file);}catch(error){if(error.code!=="ENOENT")throw error;}
      if(existing&&verify(asset,existing)){completed+=asset.size;onProgress({completed,total});continue;}
      const response=await fetcher(asset.url,{redirect:"error",signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(180000)])});
      if(!response.ok||!response.body)throw Error("Automix model download failed");
      const chunks=[];let size=0;
      for await(const chunk of response.body){size+=chunk.length;if(size>asset.size){await response.body.cancel().catch(()=>{});throw Error("Automix asset size mismatch");}chunks.push(chunk);onProgress({completed:completed+size,total});}
      const bytes=Buffer.concat(chunks);if(!verify(asset,bytes))throw Error("Automix asset integrity check failed");
      const temporary=file+"."+crypto.randomUUID()+".tmp";
      try{await fs.writeFile(temporary,bytes,{flag:"wx",mode:0o600});await fs.rename(temporary,file);}finally{await fs.rm(temporary,{force:true});}
      completed+=size;
    }
    await fs.copyFile(path.join(__dirname,"automix-models.NOTICE.txt"),path.join(directory,"NOTICE.txt"));
    return {directory,version:VERSION,totalBytes:total};
  })();pending.set(directory,task);
  try{return await task;}finally{pending.delete(directory);}
}
module.exports={VERSION,ASSETS,cacheRoot,verify,ensureAssets};
