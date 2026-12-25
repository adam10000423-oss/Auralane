"use strict";
// Independent preprocessing from the public Beat This! / open-unmix model interfaces.
const FFT=require("fft.js");
const median=values=>values.length?[...values].sort((a,b)=>a-b)[values.length>>1]:0;
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
function reflected(samples,index){const last=samples.length-1;while(index<0||index>last)index=index<0?-index:2*last-index;return samples[index];}
function spectrumReader(size){
  const fft=new FFT(size),input=new Float64Array(size),output=fft.createComplexArray(),window=Float64Array.from({length:size},(_,i)=>(1-Math.cos(2*Math.PI*i/size))/2);
  return(samples,center,consume)=>{for(let i=0;i<size;i++)input[i]=reflected(samples,center+i-size/2)*window[i];fft.realTransform(output,input);consume(output);};
}
function slaney(hz){return hz<1000?hz*.015:15+Math.log(hz/1000)/(Math.log(6.4)/27);}
function hertz(mel){return mel<15?mel/.015:1000*Math.exp((mel-15)*Math.log(6.4)/27);}
let melBank;
function beatFeatures(samples){
  if(samples.length<=513)throw Error("Beat window is too short");
  const size=1024,hop=441,rate=22050,bands=128,frames=1+Math.floor(samples.length/hop),features=new Float32Array(frames*bands);
  if(!melBank){
    const low=slaney(30),high=slaney(11000),edges=Array.from({length:bands+2},(_,i)=>hertz(low+(high-low)*i/(bands+1)));
    melBank=Array.from({length:bands},(_,m)=>{
      const weights=[];for(let bin=0;bin<=size/2;bin++){const hz=bin*rate/size,value=Math.max(0,Math.min((hz-edges[m])/(edges[m+1]-edges[m]),(edges[m+2]-hz)/(edges[m+2]-edges[m+1])));if(value>0)weights.push([bin,value]);}return weights;
    });
  }
  const read=spectrumReader(size),magnitude=new Float64Array(size/2+1);
  for(let frame=0;frame<frames;frame++)read(samples,frame*hop,complex=>{
    for(let bin=0;bin<magnitude.length;bin++)magnitude[bin]=Math.hypot(complex[2*bin],complex[2*bin+1])/Math.sqrt(size);
    for(let band=0;band<bands;band++){let energy=0;for(const [bin,weight]of melBank[band])energy+=magnitude[bin]*weight;features[frame*bands+band]=Math.log1p(1000*Math.max(1e-10,energy));}
  });
  return{frames,features};
}
function peaks(logits){
  const maxima=[];
  for(let i=0;i<logits.length;i++){
    if(!(logits[i]>0))continue;
    let keep=true;for(let j=Math.max(0,i-3);j<=Math.min(logits.length-1,i+3);j++)if(logits[j]>logits[i]){keep=false;break;}
    if(keep)maxima.push(i);
  }
  const centers=[];
  for(let i=0;i<maxima.length;){let sum=maxima[i],count=1,mean=sum;i++;while(i<maxima.length&&maxima[i]-mean<=1){sum+=maxima[i++];mean=sum/++count;}centers.push(Math.round(mean));}
  return centers.map(i=>{if(!i||i===logits.length-1)return i;const d=logits[i-1]-2*logits[i]+logits[i+1];return i+(Math.abs(d)>1e-9?clamp((logits[i-1]-logits[i+1])/(2*d),-.5,.5):0);});
}
function beatGrid(beatLogits,downbeatLogits,offset=0){
  const indices=peaks(beatLogits),beats=indices.map(i=>offset+i/50);if(beats.length<8)return null;
  const gaps=beats.slice(1).map((t,i)=>t-beats[i]),rough=median(gaps),close=gaps.filter(g=>Math.abs(g-rough)<=rough*.2),period=median(close.length>=4?close:gaps),bpm=60/period;
  if(!Number.isFinite(bpm)||bpm<40||bpm>220)return null;
  const regular=gaps.filter(g=>Math.abs(g-period)<=period*.1).length/gaps.length;
  const strength=1/(1+Math.exp(.5-median(indices.map(i=>beatLogits[Math.round(i)]||0))));
  const downbeats=[...new Set(peaks(downbeatLogits).map(i=>offset+i/50).map(time=>beats.reduce((best,t)=>Math.abs(t-time)<Math.abs(best-time)?t:best,beats[0])))].sort((a,b)=>a-b);
  return{bpm,beats,downbeats,confidence:clamp(.35+.4*regular+.25*strength,0,.95)};
}
function vocalFeatures(left,right){
  if(left.length!==right.length||left.length<=2049)throw Error("Invalid vocal window");
  const size=4096,hop=1024,bins=2049,width=960,frames=1+Math.floor(left.length/hop);
  if(frames>width)throw Error("Vocal window is too long");
  const features=new Float32Array(2*bins*width),read=spectrumReader(size);
  for(let channel=0;channel<2;channel++){const samples=channel?right:left;for(let frame=0;frame<frames;frame++)read(samples,frame*hop,complex=>{for(let bin=0;bin<bins;bin++)features[(channel*bins+bin)*width+frame]=Math.hypot(complex[2*bin],complex[2*bin+1]);});}
  return{features,frames};
}
function vocalMask(input,prediction,frames){
  const bins=2049,width=960,first=Math.floor(200*4096/44100),last=Math.ceil(4000*4096/44100),curve=new Float32Array(frames);
  if(prediction.length!==input.length)throw Error("Unexpected vocal model output");
  for(let t=0;t<frames;t++){let total=0,count=0;for(let channel=0;channel<2;channel++)for(let bin=first;bin<=last;bin++){const i=(channel*bins+bin)*width+t;if(input[i]>1e-6){total+=clamp(prediction[i]/input[i],0,1);count++;}}curve[t]=count?total/count:0;}
  return curve;
}
module.exports={beatFeatures,beatGrid,peaks,vocalFeatures,vocalMask};
