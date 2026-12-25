(function(root){
  "use strict";
  const doc=root.document,ns="http://www.w3.org/2000/svg";
  const selector=".topbar,footer.player,.sidebar,.queue-panel,.side-tabs,.settings-category-nav,.settings-card,.workspace-dialog,.online-room-dialog,.lyrics-card-dialog,.audio-output-menu,.more-menu,.language-picker-panel,.lyrics-expanded-controls";
  const records=new Map(),mapCache=new Map();let nextId=0,timer=0,mapBuilds=0;
  const svg=doc.createElementNS(ns,"svg");
  svg.setAttribute("aria-hidden","true");svg.setAttribute("width","0");svg.setAttribute("height","0");
  svg.style.cssText="position:fixed;pointer-events:none";
  const defs=doc.createElementNS(ns,"defs");svg.append(defs);doc.body.append(svg);
  function enabled(){return !doc.hidden&&doc.body.dataset.reduceTransparency!=="true"&&!doc.body.classList.contains("workspace-dragging")&&!doc.documentElement.matches(".apt-low-power,.apt-reduced-transparency")&&!root.matchMedia("(prefers-reduced-transparency: reduce)").matches;}
  function drop(element){
    const record=records.get(element);if(!record)return;
    record.filter.remove();element.classList.remove("liquid-lens");
    element.style.removeProperty("--liquid-refraction");records.delete(element);
  }
  function create(element,width,height,radius){
    const id=`auralane-lens-${++nextId}`,filter=doc.createElementNS(ns,"filter");
    for(const [key,value] of Object.entries({id,filterUnits:"userSpaceOnUse",primitiveUnits:"userSpaceOnUse",x:"0",y:"0",width:String(width),height:String(height),colorInterpolationFilters:"sRGB"}))filter.setAttribute(key==="colorInterpolationFilters"?"color-interpolation-filters":key,value);
    const cacheKey=`${width}|${height}|${radius}`;
    let mapUrl=mapCache.get(cacheKey);
    if(!mapUrl){
    const canvas=doc.createElement("canvas"),ratio=Math.min(1,320/Math.max(width,height));
    canvas.width=Math.max(8,Math.round(width*ratio));canvas.height=Math.max(8,Math.round(height*ratio));
    const context=canvas.getContext("2d"),pixels=context.createImageData(canvas.width,canvas.height);
    const rim=Math.min(24,Math.max(10,Math.min(width,height)*.18)),r=Math.min(radius,width/2,height/2);
    // Rounded-rectangle normals bend only the glass rim; the center stays optically clear.
    for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
      const px=(x+.5)/ratio,py=(y+.5)/ratio;
      const qx=Math.abs(px-width/2)-(width/2-r),qy=Math.abs(py-height/2)-(height/2-r);
      const ox=Math.max(qx,0),oy=Math.max(qy,0),length=Math.hypot(ox,oy);
      const distance=length+Math.min(Math.max(qx,qy),0)-r;
      let nx=length?ox/length:qx>qy?1:0,ny=length?oy/length:qy>=qx?1:0;
      nx*=Math.sign(px-width/2);ny*=Math.sign(py-height/2);
      const depth=Math.max(0,-distance),bend=distance<=0&&depth<rim?Math.sin(Math.PI*depth/rim)*.43:0,index=(y*canvas.width+x)*4;
      pixels.data[index]=Math.round(128+nx*bend*255);pixels.data[index+1]=Math.round(128+ny*bend*255);
      pixels.data[index+2]=128;pixels.data[index+3]=255;
    }
    context.putImageData(pixels,0,0);
    mapUrl=canvas.toDataURL();mapBuilds++;
    }
    // Reopening the same surface reuses its immutable optical map, not another PNG encode.
    mapCache.delete(cacheKey);mapCache.set(cacheKey,mapUrl);
    while(mapCache.size>24)mapCache.delete(mapCache.keys().next().value);
    const map=doc.createElementNS(ns,"feImage");
    map.setAttribute("href",mapUrl);map.setAttribute("x","0");map.setAttribute("y","0");map.setAttribute("width",String(width));map.setAttribute("height",String(height));map.setAttribute("preserveAspectRatio","none");map.setAttribute("result","lensMap");
    const warp=doc.createElementNS(ns,"feDisplacementMap");
    for(const [key,value] of Object.entries({in:"SourceGraphic",in2:"lensMap",scale:"20",xChannelSelector:"R",yChannelSelector:"G"}))warp.setAttribute(key,value);
    filter.append(map,warp);defs.append(filter);
    element.style.setProperty("--liquid-refraction",`url("#${id}")`);element.classList.add("liquid-lens");
    records.set(element,{filter,key:`${width}|${height}|${radius}`});
  }
  function refresh(){
    timer=0;
    const allowed=enabled(),visible=[];
    const targets=doc.body.dataset.material==="glass" ? selector : "body.expanded-player-open #expandedPlayer .lyrics-expanded-controls";
    if(allowed)for(const element of doc.querySelectorAll(targets)){
      if((element.closest("#expandedPlayer,.lyrics-maximized")&&!element.matches(".lyrics-expanded-controls"))||!element.checkVisibility())continue;
      const rect=element.getBoundingClientRect();
      if(rect.width<24||rect.height<24||rect.bottom<0||rect.top>innerHeight||rect.right<0||rect.left>innerWidth)continue;
      visible.push({element,width:Math.round(rect.width),height:Math.round(rect.height)});
    }
    // Bound compositor work. Repeated song rows never receive their own refraction filter.
    visible.sort((a,b)=>Number(a.element.matches(".settings-card"))-Number(b.element.matches(".settings-card")));
    const selected=visible.slice(0,10),keep=new Set(selected.map(item=>item.element));
    for(const element of records.keys())if(!keep.has(element))drop(element);
    for(const {element,width,height} of selected){
      const radius=parseFloat(root.getComputedStyle(element).borderTopLeftRadius)||0;
      if(records.get(element)?.key===`${width}|${height}|${radius}`)continue;
      drop(element);create(element,width,height,radius);
    }
  }
  function schedule(){if(!timer)timer=root.setTimeout(refresh,100);}
  const resize=new ResizeObserver(schedule),observed=new WeakSet();
  function discover(){for(const node of doc.querySelectorAll(selector))if(!observed.has(node)){observed.add(node);resize.observe(node);}schedule();}
  const tree=new MutationObserver(changes=>{
    if(changes.some(change=>change.type==="childList"&&[...change.addedNodes,...change.removedNodes].some(node=>node.nodeType===1&&!svg.contains(node)&&(node.matches(selector)||node.querySelector(selector)))))discover();
  });
  tree.observe(doc.body,{childList:true,subtree:true});
  const appearance=new MutationObserver(schedule);
  appearance.observe(doc.body,{attributes:true,attributeFilter:["data-material","data-reduce-transparency","class"]});
  appearance.observe(doc.documentElement,{attributes:true,attributeFilter:["class"]});
  doc.addEventListener("toggle",schedule,true);doc.addEventListener("click",schedule,true);
  doc.addEventListener("scroll",schedule,{capture:true,passive:true});
  root.addEventListener("resize",schedule,{passive:true});
  const visibility=()=>{if(doc.hidden){for(const element of [...records.keys()])drop(element);}else schedule();};
  doc.addEventListener("visibilitychange",visibility);
  root.AuralaneLiquidGlass={refresh,stats:()=>({surfaces:records.size,maps:defs.childElementCount,cachedMaps:mapCache.size,mapBuilds}),destroy(){tree.disconnect();appearance.disconnect();resize.disconnect();root.clearTimeout(timer);for(const element of [...records.keys()])drop(element);mapCache.clear();svg.remove();doc.removeEventListener("visibilitychange",visibility);doc.removeEventListener("click",schedule,true);doc.removeEventListener("scroll",schedule,true);doc.removeEventListener("toggle",schedule,true);root.removeEventListener("resize",schedule);}};
  discover();
})(globalThis);
