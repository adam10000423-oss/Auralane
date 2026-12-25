"use strict";
const crypto=require("node:crypto"),http=require("node:http"),https=require("node:https"),dns=require("node:dns"),net=require("node:net");
const {Readable,Transform}=require("node:stream"),{pipeline}=require("node:stream/promises");
const HLS=require("./hlsManifest");
const fault=code=>Object.assign(new Error(code),{code});
function addressIsPublic(address){
  if(net.isIP(address)===4){const [a,b,c]=address.split(".").map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&[0,168].includes(b)||a===100&&b>=64&&b<=127||a===198&&[18,19,51].includes(b)||a===203&&b===0&&c===113);}
  return net.isIP(address)===6&&/^[23]/i.test(address)&&!/^2001:(db8|0:|10:|20:)/i.test(address);
}
function cleanUrl(value){
  let url;try{url=new URL(value);}catch{throw fault("SERVICE_URL_INVALID");}
  if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.hash||String(value).length>4096)throw fault("SERVICE_URL_INVALID");
  return url;
}
function request(url,{privateHost=false,headers={},signal}={}){
  return new Promise((resolve,reject)=>{
    const lookup=(host,options,callback)=>dns.lookup(host,{all:true},(error,items)=>{
      if(error)return callback(error);
      if(!items.length||!privateHost&&items.some(item=>!addressIsPublic(item.address)))return callback(fault("SERVICE_ADDRESS_BLOCKED"));
      options?.all?callback(null,items):callback(null,items[0].address,items[0].family);
    });
    const host=url.hostname.replace(/^\[|\]$/g,"");
    if(!privateHost&&net.isIP(host)&&!addressIsPublic(host))return reject(fault("SERVICE_ADDRESS_BLOCKED"));
    const req=(url.protocol==="https:"?https:http).get(url,{headers,signal,lookup,agent:false},response=>{req.setTimeout(0);resolve({status:response.statusCode,headers:new Headers(Object.entries(response.headers).filter(([,value])=>value!=null).map(([key,value])=>[key,Array.isArray(value)?value.join(","):String(value)])),body:Readable.toWeb(response)});});
    req.setTimeout(10000,()=>req.destroy(fault("SERVICE_CONNECTION_TIMEOUT")));
    req.on("error",reject);
  });
}
function parseStations(text,name=""){
  if(typeof text!=="string"||Buffer.byteLength(text)>1024*1024)throw fault("RADIO_IMPORT_TOO_LARGE");
  if(/^#EXT-X-/m.test(text))throw fault("RADIO_HLS_URL_REQUIRED");
  const rows=[];
  if(/^\s*\[playlist\]/im.test(text)||/\.pls$/i.test(name)){
    const entries=new Map();for(const line of text.split(/\r?\n/)){const match=line.match(/^\s*(File|Title)(\d+)\s*=\s*(.+)$/i);if(!match)continue;const item=entries.get(match[2])||{};item[match[1].toLowerCase()]=match[3].trim();entries.set(match[2],item);}for(const item of entries.values())if(item.file)rows.push({name:item.title||new URL(item.file).hostname,url:item.file});
  }else{let title="";for(const line of text.split(/\r?\n/).map(line=>line.trim())){if(line.startsWith("#EXTINF:"))title=line.slice(line.indexOf(",")+1).trim();else if(line&&!line.startsWith("#")){const url=cleanUrl(line);rows.push({name:title||url.hostname,url:url.href});title="";}}}
  if(!rows.length||rows.length>500)throw fault("RADIO_IMPORT_INVALID");
  const unique=new Map();for(const item of rows){const url=cleanUrl(item.url);if(!unique.has(url.href))unique.set(url.href,{name:String(item.name).slice(0,120),url:url.href});}return [...unique.values()];
}
function createMusicServices({root,vault,youtube,fetcher=request}){
  let config,loading,chain=Promise.resolve(),server,origin,starting,closed=false;
  const streams=new Map(),resourceTokens=new Map(),controllers=new Set(),feeds=new Map();
  async function load(){if(config)return config;if(!loading)loading=(async()=>{const raw=await vault.get();const value=raw?JSON.parse(raw):{};config={stations:Array.isArray(value.stations)?value.stations:[],servers:Array.isArray(value.servers)?value.servers:[]};return config;})();return loading;}
  async function mutate(fn){const job=chain.then(async()=>{await load();const next=structuredClone(config),result=await fn(next);await vault.set(null,JSON.stringify(next));config=next;return result;});chain=job.catch(()=>{});return job;}
  async function status(){const c=await load();return {stations:c.stations.map(({id,name,url,favorite})=>({id,name,url,favorite})),servers:c.servers.map(({id,name,url,username,insecure})=>({id,name,url,username,insecure}))};}
  async function saveStation(value){if(!value||typeof value!=="object"||Array.isArray(value))throw fault("INVALID_REQUEST");const url=cleanUrl(value.url).href,name=String(value.name||"").trim().slice(0,120);if(!name)throw fault("RADIO_NAME_REQUIRED");return mutate(c=>{const existing=c.stations.find(item=>item.id===value.id||item.url===url);if(!existing&&c.stations.length>=500)throw fault("RADIO_LIMIT");const station={id:existing?.id||crypto.randomUUID(),name,url,favorite:value.favorite!==false};if(existing)Object.assign(existing,station);else c.stations.push(station);return station;});}
  function discard(key){const item=streams.get(key);if(item)resourceTokens.delete(item.lookupKey);streams.delete(key);}
  async function remove(kind,id){await mutate(c=>{if(!["stations","servers"].includes(kind))throw fault("INVALID_REQUEST");c[kind]=c[kind].filter(item=>item.id!==id);});for(const [key,item] of streams)if(item.owner===id)discard(key);return status();}
  async function authUrl(connection,method,params={}){
    const salt=crypto.randomBytes(12).toString("hex"),url=new URL(`rest/${method}.view`,connection.url.replace(/\/?$/,"/"));
    const values={u:connection.username,t:crypto.createHash("md5").update(connection.password+salt).digest("hex"),s:salt,v:"1.16.1",c:"Auralane",f:"json",...params};for(const [key,value]of Object.entries(values))url.searchParams.set(key,String(value));return url;
  }
  async function boundedJson(url){
    const response=await fetcher(url,{privateHost:true,signal:AbortSignal.timeout(10000)});
    if(response.status!==200){await response.body?.cancel().catch(()=>{});throw fault("SERVER_HTTP_ERROR");}
    const reader=response.body.getReader(),chunks=[];let size=0;try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024)throw fault("SERVER_RESPONSE_TOO_LARGE");chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    let data;try{data=JSON.parse(Buffer.concat(chunks).toString())["subsonic-response"];}catch{throw fault("SERVER_RESPONSE_INVALID");}
    if(data?.status!=="ok")throw fault(data?.error?.code===40?"SERVER_AUTH_FAILED":"SERVER_API_FAILED");return data;
  }
  async function serverFor(id){const item=(await load()).servers.find(item=>item.id===id);if(!item)throw fault("SERVER_NOT_FOUND");return item;}
  async function api(connection,method,params){return boundedJson(await authUrl(connection,method,params));}
  async function saveServer(value){
    if(!value||typeof value!=="object"||Array.isArray(value))throw fault("INVALID_REQUEST");
    const url=cleanUrl(value.url);if(url.search)throw fault("SERVICE_URL_INVALID");if(url.protocol==="http:"&&value.insecure!==true)throw fault("SERVER_HTTPS_REQUIRED");
    const existing=(await load()).servers.find(item=>item.id===value.id),connection={id:existing?.id||crypto.randomUUID(),name:String(value.name||"Navidrome / Subsonic").slice(0,100),url:url.href,username:String(value.username||"").slice(0,200),password:String(value.password||existing?.password||""),insecure:value.insecure===true};
    if(!connection.username||!connection.password||connection.password.length>4096)throw fault("SERVER_CREDENTIALS_REQUIRED");await api(connection,"ping");
    await mutate(c=>{const index=c.servers.findIndex(item=>item.id===connection.id);if(index<0){if(c.servers.length>=10)throw fault("SERVER_LIMIT");c.servers.push(connection);}else c.servers[index]=connection;});return status();
  }
  async function openResource(url,options){
    let target=url;
    for(let count=0;count<4;count++){
      const response=await fetcher(target,options);
      if(![301,302,303,307,308].includes(response.status))return {response,target};
      let next;try{next=cleanUrl(new URL(response.headers.get("location"),target).href);}finally{await response.body?.cancel().catch(()=>{});}
      if(options.privateHost&&next.origin!==url.origin)throw fault("SERVER_REDIRECT_BLOCKED");target=next;
    }
    throw fault("SERVICE_REDIRECT_LIMIT");
  }
  function registerResource(url,owner,privateHost,kind="media",depth=0){
    if(depth>6)throw fault("HLS_MANIFEST_INVALID");
    const lookupKey=JSON.stringify([owner,privateHost,kind,depth,url.href]),existing=resourceTokens.get(lookupKey);
    if(existing&&streams.has(existing))return `${origin}/${existing}`;
    for(const [key,value]of streams)if(value.expires<Date.now())discard(key);
    while(streams.size>=4096)discard(streams.keys().next().value);
    const token=crypto.randomBytes(24).toString("hex");streams.set(token,{url,owner,privateHost,kind,depth,lookupKey,expires:Date.now()+12*3600000});resourceTokens.set(lookupKey,token);return `${origin}/${token}`;
  }
  async function proxy(url,owner,privateHost=false,kind="media"){
    if(closed)throw fault("SERVICE_CLOSED");
    if(!origin){if(!starting)starting=new Promise((resolve,reject)=>{server=http.createServer(async(req,res)=>{
      let requestUrl;try{requestUrl=new URL(req.url||"/","http://127.0.0.1");}catch{res.writeHead(400).end();return;}
      const token=requestUrl.pathname.match(/^\/([a-f0-9]{48})$/)?.[1],entry=streams.get(token),host=`127.0.0.1:${server.address().port}`;
      if(!["GET","HEAD"].includes(req.method)||req.headers.host!==host||!entry||entry.expires<Date.now()){res.writeHead(404).end();return;}
      const controller=new AbortController();controllers.add(controller);res.on("close",()=>controller.abort());
      try{
        streams.delete(token);streams.set(token,entry);entry.expires=Date.now()+12*3600000;
        const url=new URL(entry.url);
        for(const [key,value]of requestUrl.searchParams){
          if(!["radio","playlist"].includes(entry.kind)||!((key==="_HLS_msn"||key==="_HLS_part")&&/^\d{1,16}$/.test(value)||key==="_HLS_skip"&&["YES","v2"].includes(value)))throw fault("INVALID_REQUEST");
          url.searchParams.set(key,value);
        }
        const {response,target}=await openResource(url,{privateHost:entry.privateHost,signal:controller.signal,headers:req.headers.range&&/^bytes=\d{1,16}-\d{0,16}$/.test(req.headers.range)?{Range:req.headers.range}:{}});
        if(![200,206].includes(response.status))throw fault("SERVICE_STREAM_FAILED");
        const type=response.headers.get("content-type")||"application/octet-stream";
        if(entry.kind==="playlist"||entry.kind==="radio"&&(HLS.manifestType(type)||HLS.manifestUrl(target))){
          const deadline=setTimeout(()=>controller.abort(),15000);
          try{
            const text=await HLS.readManifest(response,controller.signal),rewritten=HLS.rewriteManifest(text,target,(uri,kind)=>registerResource(uri,entry.owner,entry.privateHost,kind,entry.depth+1));
            res.writeHead(200,{"Content-Type":"application/vnd.apple.mpegurl","Access-Control-Allow-Origin":"*","Cache-Control":"no-store","Content-Length":Buffer.byteLength(rewritten),"X-Content-Type-Options":"nosniff"});res.end(req.method==="HEAD"?undefined:rewritten);return;
          }finally{clearTimeout(deadline);}
        }
        if(entry.kind==="key"){
          const bytes=[];let size=0;const deadline=setTimeout(()=>controller.abort(),10000);
          try{for await(const chunk of response.body||[]){size+=chunk.length;if(size>16)throw fault("HLS_KEY_INVALID");bytes.push(Buffer.from(chunk));}if(size!==16)throw fault("HLS_KEY_INVALID");res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":16,"Access-Control-Allow-Origin":"*","Cache-Control":"no-store"});res.end(req.method==="HEAD"?undefined:Buffer.concat(bytes));return;}finally{clearTimeout(deadline);}
        }
        if(!/^(?:audio\/|video\/|image\/(?:png|jpeg|webp|avif)(?:;|$)|application\/(?:octet-stream|ogg|mp4)(?:;|$))/i.test(type))throw fault("SERVICE_MEDIA_TYPE_INVALID");
        if(entry.kind==="segment"&&Number(response.headers.get("content-length"))>32*1024*1024)throw fault("HLS_SEGMENT_TOO_LARGE");
        const headers={"Content-Type":type,"Access-Control-Allow-Origin":"*","Access-Control-Expose-Headers":"Content-Range, Accept-Ranges, X-Auralane-Error","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};for(const key of ["content-length","content-range","accept-ranges"])if(response.headers.has(key))headers[key]=response.headers.get(key);
        res.writeHead(response.status,headers);if(req.method==="HEAD"){await response.body.cancel();res.end();}else if(entry.kind==="segment"){
          let bytes=0;const limiter=new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;callback(bytes>32*1024*1024?fault("HLS_SEGMENT_TOO_LARGE"):null,chunk);}});await pipeline(Readable.fromWeb(response.body),limiter,res);
        }else await pipeline(Readable.fromWeb(response.body),res);
      }catch(error){if(!res.headersSent)res.writeHead(502,{"Access-Control-Allow-Origin":"*","X-Auralane-Error":/^[A-Z_]+$/.test(error.code||"")?error.code:"SERVICE_STREAM_FAILED"}).end();else res.destroy();}finally{controller.abort();controllers.delete(controller);}
    });server.once("error",reject);server.listen(0,"127.0.0.1",()=>{origin=`http://127.0.0.1:${server.address().port}`;resolve();});});await starting;}
    return registerResource(url,owner,privateHost,kind);
  }
  async function browse(id,{query="",offset=0,albumId,playlistId,mode="songs"}={}){
    const connection=await serverFor(id),start=Math.max(0,Math.min(100000,Number(offset)||0));let data,items=[],type="track";
    if(albumId){data=await api(connection,"getAlbum",{id:String(albumId).slice(0,256)});items=data.album?.song||[];}
    else if(playlistId){data=await api(connection,"getPlaylist",{id:String(playlistId).slice(0,256)});items=data.playlist?.entry||[];}
    else if(mode==="albums"&&!query){data=await api(connection,"getAlbumList2",{type:"newest",size:50,offset:start});items=data.albumList2?.album||[];type="album";}
    else if(mode==="playlists"){data=await api(connection,"getPlaylists");items=data.playlists?.playlist||[];type="playlist";}
    else if(mode==="favorites"){data=await api(connection,"getStarred2");items=data.starred2?.song||[];}
    else{data=await api(connection,"search3",{query:String(query).slice(0,200),songCount:50,songOffset:start,albumCount:0,artistCount:0});items=data.searchResult3?.song||[];}
    const tracks=await Promise.all(items.slice(0,500).map(async item=>({id:`subsonic:${id}:${encodeURIComponent(item.id)}`,title:String(item.title||item.name||"Untitled"),artist:String(item.artist||connection.name),type,kind:type,lengthSeconds:Number(item.duration)||0,thumbnail:item.coverArt?await proxy(await authUrl(connection,"getCoverArt",{id:item.coverArt,size:300}),id,true):"",liked:Boolean(item.starred),customSource:{kind:"subsonic",serverId:id,songId:String(item.id),itemType:type,coverArt:String(item.coverArt||"")}})));
    return {tracks,nextOffset:!albumId&&!playlistId&&["songs","albums"].includes(mode)&&items.length===50?start+50:null};
  }
  async function media(source){
    if(source?.kind==="radio"){
      const station=(await load()).stations.find(item=>item.id===source.stationId);if(!station)throw fault("RADIO_NOT_FOUND");const url=cleanUrl(station.url);
      const {response,target}=await openResource(url,{privateHost:false,signal:AbortSignal.timeout(10000)});await response.body?.cancel().catch(()=>{});if(response.status!==200)throw fault("SERVICE_STREAM_FAILED");
      return {streamUrl:await proxy(url,station.id,false,"radio"),live:true,hls:HLS.manifestType(response.headers.get("content-type"))||HLS.manifestUrl(target)};
    }
    if(source?.kind!=="subsonic"||typeof source.songId!=="string"||source.songId.length>256)throw fault("INVALID_SERVICE_TRACK");
    const connection=await serverFor(source.serverId);return {streamUrl:await proxy(await authUrl(connection,"stream",{id:source.songId}),connection.id,true),live:false,thumbnail:source.coverArt?await proxy(await authUrl(connection,"getCoverArt",{id:String(source.coverArt).slice(0,256),size:544}),connection.id,true):""};
  }
  async function star(source,liked){if(source?.kind==="radio"){await mutate(c=>{const item=c.stations.find(item=>item.id===source.stationId);if(!item)throw fault("RADIO_NOT_FOUND");item.favorite=Boolean(liked);});}else{if(source?.kind!=="subsonic"||typeof source.songId!=="string"||source.songId.length>256)throw fault("INVALID_SERVICE_TRACK");await api(await serverFor(source.serverId),liked?"star":"unstar",{id:source.songId});}return {liked:Boolean(liked)};}
  async function importStations(text,name){const parsed=parseStations(text,name);return mutate(c=>{for(const item of parsed)if(!c.stations.some(station=>station.url===item.url)&&c.stations.length<500)c.stations.push({...item,id:crypto.randomUUID(),favorite:true});return {added:parsed.length};});}
  async function feed({account="guest",offset=0,refresh=false}={}){
    const key=String(account).slice(0,256);let cached=feeds.get(key);
    const bounded=async task=>{let timer;try{return await Promise.race([task(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(fault("FEED_TIMEOUT")),6000);})]);}finally{clearTimeout(timer);}};
    const artistsFrom=result=>flatten(result).filter(item=>item.type==="artist"||item.kind==="artist"||String(item.browseId||"").startsWith("UC"));
    if(!cached||refresh||Date.now()-cached.time>3600000){const result=await bounded(()=>youtube.library("FEmusic_library_corpus_artists"));const artists=artistsFrom(result);cached={artists:[...new Map(artists.map(item=>[item.browseId||item.id,item])).values()],continuations:result.continuations||[],seen:new Set(),time:Date.now()};feeds.set(key,cached);while(feeds.size>5)feeds.delete(feeds.keys().next().value);}
    if(Number(offset)>=cached.artists.length&&cached.continuations.length&&youtube.continuation){const next=cached.continuations.shift();if(!cached.seen.has(next.token)){cached.seen.add(next.token);const page=await bounded(()=>youtube.continuation(next.token,next.endpoint));cached.artists=[...new Map([...cached.artists,...artistsFrom(page)].map(item=>[item.browseId||item.id,item])).values()];cached.continuations.push(...(page.continuations||[]).filter(item=>!cached.seen.has(item.token)));}}
    const start=Math.max(0,Number(offset)||0),batch=cached.artists.slice(start,start+12),items=[],errors=[];
    for(let i=0;i<batch.length;i+=3)await Promise.all(batch.slice(i,i+3).map(async artist=>{try{const page=await bounded(()=>youtube.artist(artist.browseId||artist.id));const albums=flatten(page).filter(item=>item.type==="album"||item.kind==="album"||String(item.browseId||"").startsWith("MPRE"));let undated=0;for(const item of albums){const year=Number(item.year),date=Date.parse(item.releaseDate||"");if(Number.isFinite(date)&&date<Date.now()-366*86400000||year>0&&year<new Date().getFullYear()-1)continue;if(!year&&!Number.isFinite(date)&&undated++>=3)continue;items.push({...item,subtitle:[item.subtitle,artist.title].filter(Boolean).join(" · "),followedArtist:artist.title});}}catch{errors.push(artist.title);}}));
    const unique=[...new Map(items.map(item=>[item.browseId||item.id,item])).values()];
    unique.sort((a,b)=>String(b.releaseDate||b.year||"").localeCompare(String(a.releaseDate||a.year||"")));
    return {items:unique,checked:batch.length,totalArtists:cached.artists.length,nextOffset:start+12<cached.artists.length?start+12:cached.continuations.length?cached.artists.length:null,errors};
  }
  return {status,saveStation,saveServer,remove,browse,media,star,importStations,feed,async dispose(){closed=true;for(const controller of controllers)controller.abort();await chain;streams.clear();resourceTokens.clear();feeds.clear();if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}};
}
function flatten(value){const out=[];function visit(node){if(!node||typeof node!=="object")return;if(Array.isArray(node)){node.forEach(visit);return;}if(node.id||node.browseId)out.push(node);for(const key of ["items","albums","artists","sections"])visit(node[key]);}visit(value);return out;}
module.exports={createMusicServices,parseStations,cleanUrl,addressIsPublic};
