(function(root){
  "use strict";
  function releaseAt(item){const value=item?.releaseDate||item?.releaseDateTime;return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)?Date.parse(value):null;}
  function upcoming(item,now=Date.now()){const date=releaseAt(item);return Number.isFinite(date)?date>now:item?.isUpcoming===true;}
  function countdown(item,language="en",now=Date.now()){
    const date=releaseAt(item);if(!upcoming(item,now))return "";
    if(!Number.isFinite(date))return /^zh/.test(language)?"尚未發行":"Not released yet";
    const days=Math.max(0,Math.ceil((date-now)/86400000));return `${new Date(date).toLocaleDateString(language)} · ${/^zh/.test(language)?`還有 ${days} 天`:`in ${days} days`}`;
  }
  function badge(parent,item,language){if(!parent)return;let node=parent.querySelector(":scope > .release-countdown");const text=countdown(item,language);if(!text){node?.remove();return;}if(!node)node=parent.appendChild(document.createElement("div"));node.className="release-countdown";node.textContent=text;}
  function init(o){
    const doc=root.document,t=(zh,en)=>/^zh/.test(o.state.settings.language)?zh:en;
    function errorText(code){const messages={SERVICE_URL_INVALID:["請輸入完整的 http:// 或 https:// 網址。","Enter a complete http:// or https:// URL."],SERVER_HTTPS_REQUIRED:["請使用 HTTPS，或勾選允許 HTTP 後再試一次。","Use HTTPS, or allow HTTP and retry."],SERVER_AUTH_FAILED:["登入失敗，請檢查使用者名稱與密碼。","Sign-in failed. Check the username and password."],SERVER_HTTP_ERROR:["伺服器無法回應，請檢查網址與連線後重試。","Server unavailable. Check its URL and your connection, then retry."],SERVER_CREDENTIALS_REQUIRED:["請填寫使用者名稱與密碼。","Enter the username and password."],RADIO_HLS_PLAYLIST_UNSUPPORTED:["此播放清單是 HLS 格式，請改用電台的 MP3、AAC 或 Ogg 串流網址。","This is an HLS playlist. Use the station's MP3, AAC or Ogg stream URL."],SERVICE_ADDRESS_BLOCKED:["此電台網址不在允許的公開網路範圍，請檢查串流網址。","This station address is not on the public network. Check its stream URL."],SERVICE_CONNECTION_TIMEOUT:["連線逾時，請確認伺服器已啟動後重試。","Connection timed out. Check that the server is running and retry."],RADIO_IMPORT_INVALID:["找不到可用電台，請選擇有效的 M3U 或 PLS 檔案。","No stations found. Select a valid M3U or PLS file."]};const value=messages[code];return value?t(...value):t("無法完成操作，請檢查連線與輸入內容後重試。","Could not complete the operation. Check your connection and entries, then retry.");}
    const request=async(type,payload={})=>{const result=await root.metro.featureRequest({type,payload});if(!result.ok){const code=result.error?.code;throw new Error(code==="RADIO_HLS_URL_REQUIRED"?t("請使用 HLS 清單的完整網址新增電台，本機檔案沒有分段網址所需的來源位置。","Add the full HLS playlist URL as a station. A local manifest has no base URL for its segments."):errorText(code));}return result.value;};
    const make=(tag,parent,text,cls)=>{const node=doc.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;parent?.append(node);return node;};
    const button=(parent,label,action)=>{const node=make("button",parent,label,"secondary");node.type="button";node.onclick=async()=>{node.disabled=true;try{await action();}catch(error){o.toast(error.message,true);}finally{node.disabled=false;}};return node;};
    const field=(parent,label,type="text")=>{const row=make("label",parent,null,"extension-field");make("span",row,label);const input=make("input",row);input.type=type;return input;};
    let services={stations:[],servers:[]},selection="",feedMode=false,feedItems=[],nextArtist=null,revision=0,mediaOffset=null,mediaItems=[];
    const grid=doc.querySelector("#settingsView .settings-grid"),settings=make("section",grid,null,"settings-card music-services-settings");settings.dataset.workspaceCategory="sync";settings.dataset.i18nSkip="";
    make("h2",settings,t("私人音樂伺服器","Private music servers"));
    const saved=make("div",settings,null,"service-connections"),form=make("form",settings,null,"service-form");
    const name=field(form,t("名稱","Name")),url=field(form,t("伺服器網址","Server URL"),"url"),username=field(form,t("使用者名稱","Username")),password=field(form,t("密碼","Password"),"password"),insecure=field(form,t("允許 HTTP（密碼將經過未加密連線）","Allow HTTP (unencrypted connection)"),"checkbox");password.autocomplete="current-password";username.autocomplete="username";url.placeholder="https://music.example.com";url.required=username.required=password.required=true;
    const connectionStatus=make("p",settings,"","status");connectionStatus.setAttribute("role","status");
    const connect=make("button",form,t("測試並儲存連線","Test and save connection"),"secondary");connect.type="submit";
    form.onsubmit=async event=>{event.preventDefault();connect.disabled=true;connectionStatus.textContent=t("連線中…","Connecting…");try{services=await request("music.server.save",{server:{name:name.value,url:url.value,username:username.value,password:password.value,insecure:insecure.checked}});password.value="";connectionStatus.textContent=t("已連線","Connected");await refresh();}catch(error){connectionStatus.textContent=error.message;}finally{connect.disabled=false;}};
    const library=doc.getElementById("libraryView"),controls=library.querySelector(".collection-controls");
    const sourceLabel=make("label",controls,null,"service-source-filter");make("span",sourceLabel,t("音樂來源","Music source"));const source=make("select",sourceLabel);source.ariaLabel=t("音樂來源","Music source");
    const pane=make("section",library,null,"music-service-library");pane.hidden=true;
    const toolbar=make("div",pane,null,"service-toolbar"),heading=make("h2",toolbar),mode=make("select",toolbar);mode.ariaLabel=t("類型","Type");for(const [value,label]of [["songs",t("歌曲","Songs")],["albums",t("專輯","Albums")],["playlists",t("播放清單","Playlists")],["favorites",t("喜歡的音樂","Favorites")]]){const option=make("option",mode,label);option.value=value;}
    const search=make("input",toolbar);search.type="search";search.placeholder=t("搜尋音樂","Search music");search.ariaLabel=search.placeholder;
    const back=button(toolbar,t("返回","Back"),()=>loadLibrary());back.hidden=true;
    const status=make("p",pane,"","status"),results=make("div",pane,null,"service-results"),more=button(pane,t("載入更多","Load more"),()=>loadLibrary(true));more.hidden=true;
    const radioForm=make("form",pane,null,"service-radio-form");radioForm.hidden=true;const radioName=field(radioForm,t("電台名稱","Station name")),radioUrl=field(radioForm,t("直播串流網址","Live stream URL"),"url");radioUrl.placeholder="https://radio.example.com/live.mp3";
    const addRadio=make("button",radioForm,t("新增電台","Add station"),"secondary");addRadio.type="submit";
    const importFile=field(radioForm,t("匯入 M3U／PLS","Import M3U / PLS"),"file");importFile.accept=".m3u,.m3u8,.pls";
    importFile.onchange=async()=>{const file=importFile.files?.[0];if(!file)return;try{if(file.size>1024*1024)throw new Error("RADIO_IMPORT_TOO_LARGE");await request("music.radio.import",{text:await file.text(),name:file.name});await refresh();await loadLibrary();}catch(error){o.toast(error.message,true);}finally{importFile.value="";}};
    radioForm.onsubmit=async event=>{event.preventDefault();addRadio.disabled=true;try{await request("music.radio.save",{station:{name:radioName.value,url:radioUrl.value}});radioName.value="";radioUrl.value="";await refresh();await loadLibrary();}catch(error){o.toast(error.message,true);}finally{addRadio.disabled=false;}};
    const hidden=new Map();function setPane(active){pane.hidden=!active;for(const id of ["libraryRecent","librarySections","libraryResults"]){const node=doc.getElementById(id);if(!node)continue;if(active){if(!hidden.has(node))hidden.set(node,node.classList.contains("hidden"));node.classList.add("hidden");}else if(hidden.has(node)){node.classList.toggle("hidden",hidden.get(node));hidden.delete(node);}}}
    source.onchange=()=>{selection=source.value;setPane(Boolean(selection));if(selection)void loadLibrary().catch(error=>o.toast(error.message,true));else o.openYouTubeLibrary();};
    doc.getElementById("libraryFilters").addEventListener("click",()=>{if(selection){selection="";source.value="";setPane(false);}},true);
    search.onkeydown=event=>{if(event.key==="Enter")void loadLibrary();};mode.onchange=()=>void loadLibrary();
    function row(item){
      const node=make("div",results,null,"service-track row"),main=button(node,"",async()=>{
        if(item.type==="album"||item.type==="playlist"){await loadLibrary(false,{[item.type==="album"?"albumId":"playlistId"]:item.customSource.songId});return;}
        await o.setQueue(mediaItems.filter(track=>track.type==="track"));await o.playTrack(item);
      });main.className="service-track-main";main.innerHTML=o.icon("play");
      const image=make("span",main,null,"thumb");if(item.thumbnail)image.style.backgroundImage=`url("${item.thumbnail}")`;
      const copy=make("span",main,null,"service-track-copy");make("strong",copy,item.title);make("small",copy,item.artist);
      if(item.live)make("span",node,"LIVE","service-live");
      if(item.type==="track"){
        const star=button(node,"",async()=>{const next=!item.liked;await request("music.star",{source:item.customSource,liked:next});item.liked=next;star.setAttribute("aria-pressed",String(next));});star.className="service-star icon-button";star.title=t("收藏","Favorite");star.setAttribute("aria-label",star.title);star.setAttribute("aria-pressed",String(item.liked));star.innerHTML=o.icon("like");
      }
      if(item.live){const remove=button(node,"",async()=>{if(!root.confirm(t("移除此電台？","Remove this station?")))return;await request("music.remove",{kind:"stations",id:item.customSource.stationId});await refresh();await loadLibrary();});remove.title=t("移除電台","Remove station");remove.ariaLabel=remove.title;remove.classList.add("icon-button");remove.innerHTML=o.icon("close");}
    }
    async function loadLibrary(append=false,detail={}){
      back.hidden=!detail.albumId&&!detail.playlistId;
      if(!selection)return;const token=++revision;setPane(true);radioForm.hidden=selection!=="radio";mode.hidden=selection==="radio";search.hidden=selection==="radio";
      status.textContent=t("載入中…","Loading…");doc.getElementById("libraryStatus").textContent=selection==="radio"?t("網路電台","Internet radio"):services.servers.find(server=>server.id===selection)?.name||"Subsonic";more.disabled=true;
      try{
        let value;
        if(selection==="radio"){heading.textContent=t("網路電台","Internet radio");value={tracks:services.stations.map(station=>({id:`radio:${station.id}`,title:station.name,artist:new URL(station.url).hostname,type:"track",live:true,liked:station.favorite,customSource:{kind:"radio",stationId:station.id}}))};}
        else{heading.textContent=services.servers.find(server=>server.id===selection)?.name||"Subsonic";value=await request("music.server.browse",{id:selection,options:{mode:mode.value,query:search.value,offset:append?mediaOffset||0:0,...detail}});}
        if(token!==revision)return;mediaItems=append?[...mediaItems,...value.tracks]:value.tracks;mediaOffset=value.nextOffset;results.replaceChildren();mediaItems.forEach(row);more.hidden=mediaOffset==null;status.textContent=mediaItems.length?`${mediaItems.length} ${t("項","items")}`:t("沒有項目","No items");
      }catch(error){if(token===revision)status.textContent=error.message;}finally{more.disabled=false;}
    }
    const tabs=make("div",null,null,"chip-row release-tabs");doc.getElementById("newResults").before(tabs);
    function selectForYou(){feedMode=false;syncTabs();}
    const forYou=button(tabs,t("為你","For you"),()=>{selectForYou();o.loadNew();}),following=button(tabs,t("已關注","Following"),()=>{feedMode=true;syncTabs();return loadFeed();});
    function syncTabs(){forYou.classList.toggle("active",!feedMode);following.classList.toggle("active",feedMode);forYou.setAttribute("aria-pressed",String(!feedMode));following.setAttribute("aria-pressed",String(feedMode));}syncTabs();
    async function loadFeed(append=false){
      const container=doc.getElementById("newResults");if(!o.state.auth?.signedIn){container.textContent=t("登入後查看已關注藝人的新作品。","Sign in to see releases from followed artists.");return;}
      following.disabled=true;const loading=make("p",container,t("載入中…","Loading…"),"status");
      try{const account=o.account(),value=await request("music.feed",{account,offset:append?nextArtist||0:0,refresh:!append});
        if(!feedMode||account!==o.account())return;feedItems=append?[...feedItems,...value.items]:value.items;feedItems=[...new Map(feedItems.map(item=>[item.browseId||item.id,item])).values()];nextArtist=value.nextOffset;
        o.renderDiscovery(container,{items:feedItems,sections:[],tracks:[]});if(!feedItems.length)make("p",container,t("沒有可取得的新作品。","No releases available."),"status");if(nextArtist!=null)button(container,t("載入更多藝人","Load more artists"),()=>loadFeed(true));
      }catch(error){container.replaceChildren();make("p",container,error.message,"status");}finally{loading.remove();following.disabled=false;}
    }
    async function refresh(){services=await request("music.status");const current=selection;source.replaceChildren();for(const [id,label]of [["","YouTube Music"],["radio",t("網路電台","Internet radio")],...services.servers.map(server=>[server.id,server.name])]){const option=make("option",source,label);option.value=id;}source.value=current;saved.replaceChildren();for(const server of services.servers){const row=make("div",saved,null,"service-connection");make("strong",row,server.name);make("small",row,server.url);button(row,t("移除","Remove"),async()=>{if(!root.confirm(t("中斷此伺服器連線？","Disconnect this server?")))return;await request("music.remove",{kind:"servers",id:server.id});if(selection===server.id){selection="";source.value="";setPane(false);}await refresh();});}}
    const ready=refresh().catch(error=>{connectionStatus.textContent=error.message;});
    return {ready,loadFeed,selectForYou,following:()=>feedMode,librarySelected:()=>Boolean(selection),loadLibrary,refresh,media:source=>request("music.media",{source}),star:(source,liked)=>request("music.star",{source,liked})};
  }
  const api={init,releaseAt,upcoming,countdown,badge};if(typeof module==="object"&&module.exports)module.exports=api;else root.AuralaneMusicServices=api;
})(globalThis);
