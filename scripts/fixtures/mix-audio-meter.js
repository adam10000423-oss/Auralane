"use strict";
class MixTestMeter extends AudioWorkletProcessor {
  constructor(){
    super();this.active=false;this.frames=0;this.silent=0;this.maxSilent=0;this.peak=0;this.last=0;
    this.port.onmessage=event=>{this.active=event.data.active;this.send();};
  }
  send(){this.port.postMessage({frames:this.frames,maxSilentSeconds:this.maxSilent/sampleRate,peak:this.peak});}
  process(inputs,outputs){
    const input=inputs[0]||[],output=outputs[0]||[];
    for(let channel=0;channel<output.length;channel++)if(input[channel])output[channel].set(input[channel]);
    if(this.active&&input[0])for(let index=0;index<input[0].length;index++){
      let peak=0;for(const channel of input)peak=Math.max(peak,Math.abs(channel[index]));
      this.peak=Math.max(this.peak,peak);this.silent=peak>1e-6?0:this.silent+1;this.maxSilent=Math.max(this.maxSilent,this.silent);this.frames++;
    }
    if(currentFrame-this.last>sampleRate/4){this.last=currentFrame;this.send();}
    return true;
  }
}
registerProcessor("mix-test-meter",MixTestMeter);
