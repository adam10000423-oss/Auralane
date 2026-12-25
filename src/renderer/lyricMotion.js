(function(root){
  "use strict";
  const running=new WeakMap();
  const words=new Set();
  const intros=new Set();
  const scrolls=new Map();
  function lineOffset(line){
    if(!line?._followAnimation)return 0;
    return parseFloat(root.getComputedStyle(line).translate.split(" ")[1])||0;
  }
  function cancelScroll(container,freeze=true){
    const session=scrolls.get(container);if(!session)return;
    const offset=freeze?lineOffset(session.anchor):0;
    for(const [line,animation] of session.animations){animation.cancel();if(line._followAnimation===animation)line._followAnimation=null;}
    scrolls.delete(container);
    if(offset)container.scrollTo({top:container.scrollTop-offset,behavior:"instant"});
  }
  function follow(container,target,anchor,{disabled=false,duration=660}={}){
    if(!container||!anchor)return;
    const next=Math.max(0,Math.min(target,container.scrollHeight-container.clientHeight));
    const distance=next-container.scrollTop;
    if(!disabled&&Math.abs(distance)<1)return;
    if(disabled||Math.abs(distance)>container.clientHeight*.9){
      cancelScroll(container,false);container.scrollTo({top:next,behavior:disabled?"instant":"smooth"});return;
    }
    const siblings=[...anchor.parentElement.children],center=siblings.indexOf(anchor);
    const lines=siblings.slice(Math.max(0,center-10),center+11).filter(line=>line.matches(".lyric-line:not(.background-vocal),.lyrics-intro"));
    const before=new Map(lines.map(line=>[line,line.getBoundingClientRect().top]));
    cancelScroll(container,false);container.scrollTo({top:next,behavior:"instant"});
    const bounds=container.getBoundingClientRect();
    const measured=lines.map(line=>({line,rect:line.getBoundingClientRect()})).filter(({line,rect})=>rect.height>0&&(rect.bottom>=bounds.top-80&&rect.top<=bounds.bottom+80||before.get(line)>=bounds.top-80&&before.get(line)<=bounds.bottom+80));
    if(distance<0)measured.reverse();
    const session={anchor,animations:new Map()};scrolls.set(container,session);
    measured.forEach(({line,rect},index)=>{
      const offset=before.get(line)-rect.top;
      const animation=line.animate([{translate:`0px ${offset}px`},{translate:"0px 0px"}],{
        duration,delay:Math.min(index*42,252),easing:"cubic-bezier(.2,.72,.18,1)",fill:"both"
      });
      animation.id="auralane-line-follow";line._followAnimation=animation;session.animations.set(line,animation);
      animation.finished.catch(()=>{}).finally(()=>{
        if(line._followAnimation===animation){line._followAnimation=null;animation.cancel();}
        session.animations.delete(line);if(!session.animations.size&&scrolls.get(container)===session)scrolls.delete(container);
      });
    });
    if(!measured.length)scrolls.delete(container);
  }
  function updateIntro(intro,now,audio,playing,{disabled=false}={}){
    const until=Number(intro.dataset.introUntil);
    if(disabled||!intro.isConnected||now>=until||until<=0){
      for(const animation of intro._introAnimations||[])animation.cancel();
      intro._introAnimations=null;intros.delete(intro);return;
    }
    if(!intro._introAnimations){
      intro._introAnimations=[...intro.children].map((dot,index)=>dot.animate([
        {opacity:.25,transform:"scale(.76)",offset:0},
        {opacity:.25,transform:"scale(.76)",offset:index/3},
        {opacity:1,transform:"scale(1)",offset:(index+1)/3},
        {opacity:1,transform:"scale(1)",offset:1}
      ],{duration:until*1000,fill:"both",easing:"linear"}));
      intros.add(intro);
    }
    for(const animation of intro._introAnimations){
      const time=Math.max(0,now*1000),rate=Number(audio?.playbackRate)||1;
      if(animation.playbackRate!==rate)animation.updatePlaybackRate(rate);
      if(Math.abs(Number(animation.currentTime)-time)>45)animation.currentTime=time;
      if(playing&&!audio?.paused&&!audio?.seeking&&(audio?.readyState??4)>=3){if(animation.playState!=="running")animation.play();}
      else{animation.pause();animation.currentTime=time;}
    }
  }
  function resetWord(word){
    word._motionAnimation?.cancel();word._motionAnimation=null;words.delete(word);
  }
  function updateWord(word,now,audio,playing,{disabled=false}={}){
    const start=Number(word.dataset.start),end=Number(word.dataset.end);
    if(disabled||!word.isConnected||!Number.isFinite(start)||!Number.isFinite(end)||end-start<.1||now<start||now>=end){
      if(word._motionAnimation)resetWord(word);
      return;
    }
    const duration=(end-start)*1000,time=(now-start)*1000;
    let animation=word._motionAnimation;
    if(!animation){
      animation=word.animate([
        {transform:"none",offset:0},
        {transform:"translateY(-.055em) scale(1.045)",offset:.32},
        {transform:"translateY(-.045em) scale(1.035)",offset:.66},
        {transform:"none",offset:1}
      ],{duration,easing:"cubic-bezier(.33,0,.2,1)",fill:"both"});
      animation.id="auralane-word-motion";
      word._motionAnimation=animation;words.add(word);animation.currentTime=time;
    }
    const rate=Number(audio?.playbackRate)||1;
    if(animation.playbackRate!==rate)animation.updatePlaybackRate(rate);
    if(Math.abs(Number(animation.currentTime)-time)>45)animation.currentTime=time;
    if(playing&&!audio?.paused&&!audio?.seeking&&(audio?.readyState??4)>=3){
      if(animation.playState!=="running")animation.play();
    }else if(animation.playState!=="paused"){animation.pause();animation.currentTime=time;}
  }
  function pause(){for(const word of words){if(!word.isConnected)resetWord(word);else word._motionAnimation?.pause();}for(const intro of intros)for(const animation of intro._introAnimations||[])animation.pause();}
  function clear(){for(const word of [...words])resetWord(word);for(const intro of [...intros])updateIntro(intro,Infinity,null,false);for(const container of [...scrolls.keys()])cancelScroll(container,false);}
  function enter(line,{disabled=false,reverse=false}={}){
    if(!line||!line.isConnected||disabled||line.classList.contains("background-vocal"))return;
    const children=[...line.children].filter(node=>node.matches(".lyric-original,.lyric-romanization,.lyric-translation"));
    const origin=root.getComputedStyle(line).textAlign==="right"?"right center":root.getComputedStyle(line).textAlign==="center"?"center center":"left center";
    children.forEach((node,index)=>{
      const previous=running.get(node);
      const interrupted=previous&&previous.playState!=="finished"&&previous.playState!=="idle";
      const from=interrupted?root.getComputedStyle(node).transform:null;
      previous?.cancel();
      if(typeof node.animate!=="function")return;
      const shift=(reverse?-1:1)*(index?6:10);
      const animation=node.animate([
        {transform:from||`translateY(${shift}px) scale(.985)`,transformOrigin:origin},
        {transform:`translateY(${reverse?1:-1}px) scale(1.006)`,offset:.72,transformOrigin:origin},
        {transform:"none",transformOrigin:origin}
      ],{duration:index?650:760,delay:index*35,easing:"cubic-bezier(.22,.72,.16,1)",fill:"backwards"});
      running.set(node,animation);
      animation.finished.catch(()=>{}).finally(()=>{if(running.get(node)===animation)running.delete(node);});
    });
  }
  document.addEventListener("visibilitychange",()=>{if(document.hidden)pause();});
  root.AuralaneLyricMotion={enter,updateWord,resetWord,updateIntro,follow,cancelScroll,lineOffset,pause,clear};
})(window);
