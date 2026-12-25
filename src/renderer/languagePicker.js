(function(root){
  "use strict";
  const pickers=new WeakMap();
  let closeActive=()=>{};
  const normalize=value=>String(value||"").normalize("NFKD").replace(/\p{M}/gu,"").replace(/臺/g,"台").toLowerCase().trim();
  const labels={
    en:["Search languages or countries","No languages found"],
    "zh-TW":["搜尋語言或國家","找不到語言"],
    "zh-CN":["搜索语言或国家","找不到语言"],
    ja:["言語または国を検索","言語が見つかりません"],
    ko:["언어 또는 국가 검색","언어를 찾을 수 없습니다"]
  };
  const aliases={
    "zh-TW":"臺灣 台灣 台湾 繁體 繁体 正體 中文 華語 台灣華語 traditional mandarin zh-hant",
    "zh-CN":"中国 中國 簡體 简体 中文 华语 simplified mandarin zh-hans",
    en:"英文 美語 英國 英国 英語 英文 美國 美国 UK USA Britain United Kingdom Australia Canada",
    ja:"日文 日語 日语 日本 にほんご",ko:"韓文 韓語 韩文 韩语 韩国 韓國 南韓 한국 대한민국",
    es:"西班牙文 西文 墨西哥 Mexico",de:"德文 德國 德国",fr:"法文 法國 法国",
    yue:"粵語 粤语 廣東話 广东话 香港 Hong Kong 廣東 Cantonese"
  };
  const names=new Map(),termsCache=new Map();
  function display(code,locale,type) {
    const key=locale+":"+type;
    if(!names.has(key))names.set(key,new Intl.DisplayNames([locale],{type}));
    return names.get(key).of(code);
  }
  function searchTerms(code,native,locale){
    const key=[locale,code,native].join(":");
    if(termsCache.has(key))return termsCache.get(key);
    const terms=[code,native,aliases[code]||""];
    for(const language of new Set(["en",locale,"zh-TW","zh-CN",code])){
      try{terms.push(display(code,language,"language"));}catch{}
      try{const region=new Intl.Locale(code).maximize().region;if(region)terms.push(region,display(region,language,"region"));}catch{}
    }
    const value=normalize(terms.join(" "));
    termsCache.set(key,value);
    return value;
  }
  function attach(select){
    if(pickers.has(select)){pickers.get(select).refresh();return;}
    const button=document.createElement("button");
    button.type="button";button.className="language-picker-trigger";button.dataset.i18nSkip="";
    button.setAttribute("aria-haspopup","dialog");button.setAttribute("aria-expanded","false");
    const label=select.closest("label")?.querySelector("strong")||select.closest("label")?.querySelector("span");
    select.hidden=true;select.after(button);
    const refresh=()=>{
      button.textContent=select.selectedOptions[0]?.textContent||select.value;
      button.title=button.textContent;
      button.setAttribute("aria-label",`${label?.textContent||"Language"}: ${button.textContent}`);
    };
    select.addEventListener("change",refresh);refresh();
    button.addEventListener("click",()=>{
      if(button.getAttribute("aria-expanded")==="true"){ closeActive();return; }
      closeActive();refresh();
      const tag=document.documentElement.lang||root.navigator.language||"en";
      const locale=({"zh-Hant":"zh-TW","zh-Hans":"zh-CN"})[tag]||tag;
      const strings=labels[locale]||labels[locale.split("-")[0]]||labels.en.map(key=>root.AURALANE_COMPONENT_I18N?.[locale]?.[key]||key);
      const panel=document.createElement("div");panel.className="language-picker-panel";panel.dataset.i18nSkip="";
      panel.setAttribute("role","dialog");panel.setAttribute("aria-label",button.getAttribute("aria-label"));
      const search=document.createElement("input");search.type="search";search.autocomplete="off";
      search.placeholder=strings[0];search.setAttribute("aria-label",search.placeholder);
      search.setAttribute("role","combobox");search.setAttribute("aria-expanded","true");search.setAttribute("aria-autocomplete","list");
      const list=document.createElement("div");list.className="language-picker-options";list.setAttribute("role","listbox");list.setAttribute("aria-label",label?.textContent||"Language");
      list.id="language-options-"+select.id;search.setAttribute("aria-controls",list.id);
      const entries=[...select.options].map(option=>({code:option.value,name:option.textContent,terms:searchTerms(option.value,option.textContent,locale)}));
      let active=select.selectedIndex;
      let highlighted;
      function render(){
        const query=normalize(search.value),words=query.split(/\s+/);
        const filtered=entries.filter(entry=>words.every(word=>entry.terms.includes(word)));
        if(query)filtered.sort((a,b)=>rank(b)-rank(a));
        function rank(entry) {
          if(entry.code.toLowerCase()===query || normalize(entry.name)===query)return 3;
          if(normalize(entry.name).startsWith(query))return 2;
          return entry.terms.split(" ").includes(query)?1:0;
        }
        list.replaceChildren(...filtered.map((entry,index)=>{
          const option=document.createElement("button");option.type="button";option.textContent=entry.name;option.dataset.code=entry.code;
          option.id=list.id+"-"+index;option.lang=entry.code;option.setAttribute("aria-label",entry.name);
          const code=document.createElement("small");code.textContent=entry.code;code.dir="ltr";option.append(code);
          option.setAttribute("role","option");option.setAttribute("aria-selected",String(entry.code===select.value));option.tabIndex=-1;
          option.addEventListener("click",()=>{select.value=entry.code;select.dispatchEvent(new Event("change",{bubbles:true}));close();button.focus();});
          option.addEventListener("pointermove",()=>{if(active!==index){active=index;highlight();}});return option;
        }));
        if(!filtered.length){const empty=document.createElement("p");empty.setAttribute("role","status");empty.textContent=strings[1];list.append(empty);}
        list.scrollTop=0;
        active=Math.max(0,Math.min(active,filtered.length-1));highlight();
      }
      function highlight(){
        highlighted?.classList.remove("keyboard-active");
        highlighted=list.children[active];
        if(!highlighted?.id){search.removeAttribute("aria-activedescendant");return;}
        highlighted.classList.add("keyboard-active");
        search.setAttribute("aria-activedescendant",highlighted.id);
      }
      function position(){
        const rect=button.getBoundingClientRect(),width=Math.min(Math.max(rect.width,330),innerWidth-24);
        const above=rect.top-18,below=innerHeight-rect.bottom-18,up=below<310&&above>below;
        const limit=Math.min(372,innerHeight-24,Math.max(160,up?above:below));
        panel.style.width=width+"px";panel.style.maxHeight=limit+"px";
        panel.style.flexDirection=up?"column-reverse":"column";
        const height=panel.offsetHeight;
        panel.style.left=Math.max(12,Math.min(rect.right-width,innerWidth-width-12))+"px";
        panel.style.top=Math.max(12,Math.min(up?rect.top-height-6:rect.bottom+6,innerHeight-height-12))+"px";
      }
      function outside(event){if(!panel.contains(event.target)&&!button.contains(event.target))close();}
      function close(){panel.remove();button.setAttribute("aria-expanded","false");document.removeEventListener("pointerdown",outside);root.removeEventListener("resize",position);document.removeEventListener("scroll",onScroll,true);closeActive=()=>{};}
      function onScroll(event){
        const target=event.target;
        if(panel.contains(target))return;
        if(target===document||target===document.scrollingElement||target instanceof Element&&target.contains(button))position();
      }
      search.addEventListener("input",()=>{active=0;render();position();});
      panel.addEventListener("keydown",event=>{
        event.stopPropagation();
        if(event.isComposing)return;
        if(event.key==="Escape"){event.preventDefault();event.stopPropagation();close();button.focus();}
        if(event.key==="ArrowDown"||event.key==="ArrowUp"){event.preventDefault();const options=[...list.querySelectorAll("button")];active=Math.max(0,Math.min(options.length-1,active+(event.key==="ArrowDown"?1:-1)));highlight();options[active]?.scrollIntoView({block:"nearest"});}
        if(event.key==="Enter"){event.preventDefault();list.querySelectorAll("button")[active]?.click();}
        if(event.key==="Tab"){close();button.focus({preventScroll:true});}
      });
      panel.append(search,list);document.body.append(panel);button.setAttribute("aria-expanded","true");closeActive=close;render();position();search.focus({preventScroll:true});
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest"});
      document.addEventListener("pointerdown",outside);root.addEventListener("resize",position);document.addEventListener("scroll",onScroll,true);
    });
    pickers.set(select,{refresh});
  }
  root.AuralaneLanguagePicker={attach,refresh:()=>document.querySelectorAll("select[hidden]").forEach(select=>pickers.get(select)?.refresh()),searchTerms,strings:labels.en};
})(window);
