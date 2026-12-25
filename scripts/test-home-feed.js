"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {InnerTubeClient} = require("../src/main/innertube.legacy");

const videoId = "samplevideo";
const song = {musicTwoRowItemRenderer:{title:{runs:[{text:"Demo"}]},navigationEndpoint:{watchEndpoint:{videoId}}}};
const album = {musicTwoRowItemRenderer:{title:{runs:[{text:"Album"}]},navigationEndpoint:{browseEndpoint:{browseId:"MPREdemo"}}}};
const next = token => ({continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token}}}});
const shelf = {musicCarouselShelfRenderer:{
  header:{musicCarouselShelfBasicHeaderRenderer:{title:{runs:[{text:"Mix"}]}}},
  contents:[album,song,song,next("nested")],continuations:[{nextContinuationData:{continuation:"inner"}}]
}};
const video = {gridShelfViewModel:{header:{shelfHeaderViewModel:{title:{content:"New videos"}}},items:[
  {lockupViewModel:{contentId:"exampleclip",contentType:"LOCKUP_CONTENT_TYPE_VIDEO",metadata:{lockupMetadataViewModel:{title:{content:"Video"}}}}}
]}};

test("Home preserves mixed items and isolates the feed cursor from playlist pagination",async()=>{
  const client = new InnerTubeClient({locale:{gl:"TW",hl:"zh-TW"}});
  client.request = async (endpoint,payload)=>{
    assert.equal(endpoint,"browse");
    assert.deepEqual(payload,{browseId:"FEmusic_home",params:"focus"});
    return {contents:{singleColumnBrowseResultsRenderer:{tabs:[{tabRenderer:{content:{
      sectionListRenderer:{contents:[shelf,shelf,video,next("outer")]}
    }}}]}}};
  };
  const page = await client.home("focus");
  assert.deepEqual(page.continuations.map(c=>c.token),["outer"]);
  assert.deepEqual(page.sections.map(s=>s.title),["Mix","New videos"]);
  assert.deepEqual(page.sections[0].order,[-1,0]);
  assert.equal(page.sections[0].tracks[0].id,videoId);
  assert.equal(page.sections[0].items[0].browseId,"MPREdemo");
  assert.equal(page.sections[1].layout,"video");
});

test("Home headers preserve destination types and parameters independently of the cards",async()=>{
  const client = new InnerTubeClient({locale:{gl:"TW",hl:"zh-TW"}});
  const targets = [["VLmix","playlist"],["MPREdemo","album"],["UCartist","artist"],
    ["FEmusic_new_releases_albums","browse"],["FEmusic_moods_and_genres","browse"]];
  client.request = async()=>({sectionListRenderer:{contents:targets.map(([browseId],index)=>({
    musicCarouselShelfRenderer:{
      header:{musicCarouselShelfBasicHeaderRenderer:{
        title:{runs:[{text:"Title "+index}]},
        moreContentButton:{buttonRenderer:{navigationEndpoint:{browseEndpoint:{browseId,params:"dest"+index}}}}
      }},
      contents:[album]
    }
  }))}});
  const result = await client.home();
  assert.deepEqual(result.sections.map(s=>[s.browseId,s.type,s.params]),targets.map(([id,type],i)=>[id,type,"dest"+i]));
});

test("Home handles both continuation response formats",async()=>{
  const client = new InnerTubeClient({locale:{gl:"TW",hl:"zh-TW"}});
  for (const response of [
    {continuationContents:{sectionListContinuation:{contents:[shelf],continuations:[{nextContinuationData:{continuation:"again"}}]}}},
    {onResponseReceivedActions:[{appendContinuationItemsAction:{continuationItems:[shelf,next("again")]}}]}
  ]) {
    client.request = async (_,payload)=>{
      assert.deepEqual(payload,{continuation:"outer"});
      return response;
    };
    const page = await client.home("focus","FEmusic_home","outer");
    assert.equal(page.sections[0].tracks.length,1);
    assert.deepEqual(page.continuations.map(c=>c.token),["again"]);
  }
});

test("Anonymous Home keeps visitor and language scoped to its cursor, never across accounts",async()=>{
  const client = new InnerTubeClient({locale:{gl:"TW",hl:"zh-TW"}});
  const received = [];
  client.request = async (_,payload,options)=>{
    received.push([options.visitor,options.language]);
    if (payload.continuation) return {};
    return {responseContext:{visitorData:"test-visitor"},sectionListRenderer:{contents:[shelf,next("cursor")]}};
  };
  await client.home(null,"FEmusic_home",null,"ja");
  await client.home(null,"FEmusic_home","cursor","ja");
  client.setAuth({});
  await client.home(null,"FEmusic_home","cursor","zh-TW");
  assert.deepEqual(received,[[undefined,"ja"],["test-visitor","ja"],[undefined,"zh-TW"]]);
  assert.equal(client.locale.hl,"zh-TW");
  assert.equal(client.visitorData,"");
});
