"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
test("downloaded interface languages preserve placeholders, coalesce requests and retain fallback for invalid translations",async()=>{
  const source=fs.readFileSync(require.resolve("../src/renderer/languageCatalog"),"utf8"),store=new Map(),calls=[];
  const root={navigator:{languages:["fr-FR"]},metro:{translateLyrics:async(lines,options)=>{calls.push(options);return {lines:lines.map(line=>({text:line.text.includes("{count}")?"Invalid placeholder":`FR ${line.text}`}))};}}};
  const scope={window:root,Intl,localStorage:{getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value)}};vm.runInNewContext(source,scope);
  const core={en:{settings:"Settings",count:"{count} songs"}},component={en:{"Search songs":"Search songs"}},api=root.AuralaneLanguages;
  await Promise.all([api.ensure("fr",core,component,()=>{}),api.ensure("fr",core,component,()=>{})]);assert.equal(calls.length,1);assert.equal(core.fr.settings,"FR Settings");assert.equal(core.fr.count,undefined);assert.equal(component.fr["Search songs"],"FR Search songs");
  calls.length=0;root.metro.translateLyrics=async()=>{throw Error("Offline");};await api.ensure("fr",core,component,()=>{});assert.equal(core.fr.settings,"FR Settings");assert.equal(core.en.count,"{count} songs");
  for(const code of api.codes)assert.ok(api.nativeName(code));
});
test("built-in component dictionaries have nonempty strings and preserve named substitution tokens",()=>{
  const scope={window:{}};vm.runInNewContext(fs.readFileSync(require.resolve("../src/renderer/i18n.generated"),"utf8"),scope);
  const dictionaries=scope.window.AURALANE_COMPONENT_I18N;
  for(const language of ["en","zh-TW","zh-CN","ja","ko"]){assert.ok(dictionaries[language]);for(const [source,value]of Object.entries(dictionaries[language])){assert.equal(typeof value,"string");assert.ok(value.trim(),`${language}: ${source}`);for(const token of source.match(/\{[A-Za-z][\w]*\}/g)||[])assert.ok(value.includes(token),`${language}: missing ${token} in ${source}`);}}
});
