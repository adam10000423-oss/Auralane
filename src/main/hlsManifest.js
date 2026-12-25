"use strict";
const HLS=require("hls-parser");
const fault=code=>Object.assign(new Error(code),{code});
const manifestType=type=>/^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl)|audio\/(?:mpegurl|x-mpegurl))(?:;|$)/i.test(type||"");
const manifestUrl=url=>/\.m3u8$/i.test(url.pathname);
async function readManifest(response,signal){
  const limit=1024*1024;
  if(Number(response.headers.get("content-length"))>limit){await response.body?.cancel();throw fault("HLS_MANIFEST_TOO_LARGE");}
  const chunks=[];let bytes=0;
  try{for await(const chunk of response.body||[]){signal?.throwIfAborted();bytes+=chunk.length;if(bytes>limit)throw fault("HLS_MANIFEST_TOO_LARGE");chunks.push(Buffer.from(chunk));}}
  catch(error){throw error;}
  return Buffer.concat(chunks).toString("utf8");
}
function rewriteManifest(text,base,register){
  if(Buffer.byteLength(text)>1024*1024||!/^\uFEFF?#EXTM3U(?:\r?\n|$)/.test(text))throw fault("HLS_MANIFEST_INVALID");
  const options=HLS.getOptions();HLS.setOptions({strictMode:true,silent:true});
  try{
    const playlist=HLS.parse(text),seen=new WeakSet();let count=0;
    const visit=node=>{
      if(!node||typeof node!=="object"||seen.has(node)||node instanceof Date||ArrayBuffer.isView(node)||node instanceof ArrayBuffer)return;
      seen.add(node);if(++count>15000)throw fault("HLS_MANIFEST_TOO_LARGE");
      if(node instanceof HLS.types.Key&&node.method!=="NONE"&&(node.method!=="AES-128"||node.format&&node.format!=="identity"))throw fault("HLS_ENCRYPTION_UNSUPPORTED");
      for(const [key,value]of Object.entries(node)){
        if(key==="source"||key==="hash"||key==="data")continue;
        if((key==="uri"||key==="serverUri")&&typeof value==="string"&&value){
          if(node===playlist)continue;
          let target;try{target=new URL(value,base);}catch{throw fault("SERVICE_URL_INVALID");}
          if(!["http:","https:"].includes(target.protocol)||target.username||target.password||target.hash||target.href.length>4096||value.includes("{$"))throw fault("SERVICE_URL_INVALID");
          const kind=node instanceof HLS.types.Key?"key":node instanceof HLS.types.Variant||node instanceof HLS.types.Rendition||node instanceof HLS.types.RenditionReport?"playlist":"segment";
          if(node instanceof HLS.types.Variant&&target.href===base.href)throw fault("HLS_MANIFEST_INVALID");
          node[key]=register(target,kind);
        }else if(typeof value==="object")visit(value);
      }
    };
    visit(playlist);
    const output=HLS.stringify(playlist);
    // Never let unknown network-bearing tags escape the capability proxy.
    for(const match of output.matchAll(/(?:URI|SERVER-URI)="([^"]+)"/g))if(!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/.test(match[1]))throw fault("HLS_MANIFEST_INVALID");
    return output;
  }catch(error){if(error.code)throw error;throw fault("HLS_MANIFEST_INVALID");}
  finally{HLS.setOptions(options);}
}
module.exports={manifestType,manifestUrl,readManifest,rewriteManifest};
