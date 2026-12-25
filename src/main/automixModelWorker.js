"use strict";
const {parentPort,workerData}=require("node:worker_threads"),{pathToFileURL}=require("node:url"),path=require("node:path"),fs=require("node:fs/promises");
const dsp=require("./automixModelDsp");
async function main(){
  const ort=await import(pathToFileURL(path.join(workerData.directory,"ort.wasm.min.mjs")).href);
  ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;ort.env.wasm.wasmPaths=pathToFileURL(workerData.directory+path.sep).href;
  const bytes=new Uint8Array(workerData.packet),headerLength=new DataView(bytes.buffer).getUint32(0,true),header=JSON.parse(Buffer.from(bytes.subarray(4,4+headerLength)).toString("utf8"));
  const aligned=Math.ceil((headerLength+4)/4)*4,data=new Float32Array(bytes.buffer,aligned),windows=header.windows;
  const beatSession=await ort.InferenceSession.create(await fs.readFile(path.join(workerData.directory,"beat_this_final0_q8.onnx")),{executionProviders:["wasm"],graphOptimizationLevel:"all"});
  const result={beats:[],vocals:[],version:workerData.version};
  try{for(const w of windows.filter(w=>w.kind==="beat")){
    const {features,frames}=dsp.beatFeatures(data.subarray(w.offset,w.offset+w.samples)),beats=new Float32Array(frames),downs=new Float32Array(frames);
    for(let start=0;start<frames;start+=1488){const length=Math.min(1500,frames-start);if(start&&length<=12)break;
      const output=await beatSession.run({[beatSession.inputNames[0]]:new ort.Tensor("float32",features.slice(start*128,(start+length)*128),[1,length,128])});
      const a=output[beatSession.outputNames[0]].data,b=output[beatSession.outputNames[1]].data;
      const first=start?6:0,last=start+length<frames?length-6:length;for(let i=first;i<last;i++){beats[start+i]=a[i];downs[start+i]=b[i];}
      for(const tensor of Object.values(output))tensor.dispose?.();if(start+length>=frames)break;
    }
    result.beats.push({startSec:w.startSec,...dsp.beatGrid(beats,downs,w.startSec)});
  }}finally{await beatSession.release();}
  const vocalSession=await ort.InferenceSession.create(await fs.readFile(path.join(workerData.directory,"vocals_umxhq_int8.onnx")),{executionProviders:["wasm"],graphOptimizationLevel:"all"});
  try{for(const w of windows.filter(w=>w.kind==="vocal")){
    const {features,frames}=dsp.vocalFeatures(data.subarray(w.offset,w.offset+w.samples),data.subarray(w.offset+w.samples,w.offset+2*w.samples));
    const input=new ort.Tensor("float32",features,[1,2,2049,960]),output=await vocalSession.run({[vocalSession.inputNames[0]]:input});
    const curve=dsp.vocalMask(features,output[vocalSession.outputNames[0]].data,frames);result.vocals.push({startSec:w.startSec,fps:44100/1024,curve:Array.from(curve)});
    input.dispose?.();for(const tensor of Object.values(output))tensor.dispose?.();
  }}finally{await vocalSession.release();}
  parentPort.postMessage({ok:true,result});
}
main().catch(error=>parentPort.postMessage({ok:false,error:String(error.message).replace(/https?:\/\/\S+/g,"[redacted]").slice(0,300)}));
