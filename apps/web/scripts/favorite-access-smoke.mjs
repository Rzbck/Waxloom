/** Disposable Chromium test, all requests intercepted with synthetic data. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
const dist=path.resolve(process.argv[2]??"dist"), origin="http://127.0.0.1:18193";
const chrome=process.env.CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(x=>fs.existsSync(x));
assert.ok(chrome);
const profile=fs.mkdtempSync(path.join(os.tmpdir(),"waxloom-favorite-qa-"));
const proc=spawn(chrome,["--headless=new","--remote-debugging-port=0","--user-data-dir="+profile,"--no-first-run","--disable-sync","--mute-audio","about:blank"],{stdio:"ignore"});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let ws;
try {
 let port;for(let i=0;i<80;i++){try{port=Number(fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8").split(/\r?\n/)[0]);if(port)break}catch{}await sleep(100)}
 assert.ok(port,"CDP");
 const tabs=await(await fetch("http://127.0.0.1:"+port+"/json/list")).json();
 ws=new WebSocket(tabs.find(t=>t.type==="page").webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 let seq=0;const jobs=new Map(),errors=[],writes=[],votes=[],imports=[];
 const local={id:"qa-local",title:"QA Local",artist:"QA Artist A",album:"QA Album",duration:120};
 const other={id:"qa-import",title:"QA External",artist:"QA Artist B",album:"QA Album",duration:120};
 const library=[local], stars=new Set();
 const candidates=[{recording_mbid:"qa-library",title:local.title,artist:local.artist},{recording_mbid:"yt:QAFAVOR0001",title:other.title,artist:other.artist}].map((x,i)=>({...x,source:"youtube_dig",rank:1-i*.1,similarity:.9,underground:.8,tags:["synthetic"],musicbrainz_url:"",feedback:0}));
 const feed={status:"ready",generated_at:"2026-11-29T00:00:00Z",profile:{library_tracks:1,library_albums:1,favorites:0,representative_seeds:1},external:{items:candidates,count:2,pool_count:2}};
 const rpc=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;jobs.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{if(jobs.delete(id))reject(Error(method+" timeout"))},10000).unref()});
 const fulfill=(requestId,body,type="application/json")=>rpc("Fetch.fulfillRequest",{requestId,responseCode:200,responseHeaders:[{name:"Content-Type",value:type},{name:"Cache-Control",value:"no-store"}],body:Buffer.isBuffer(body)?body.toString("base64"):Buffer.from(JSON.stringify(body)).toString("base64")});
 ws.onmessage=async ({data})=>{
   const m=JSON.parse(data);
   if(m.id){const j=jobs.get(m.id);if(j){jobs.delete(m.id);m.error?j.reject(Error(m.error.message)):j.resolve(m.result)}return}
   if(m.method==="Runtime.exceptionThrown"){errors.push(m.params.exceptionDetails.text);return}
   if(m.method!=="Fetch.requestPaused")return;
   const {requestId,request}=m.params,u=new URL(request.url),method=request.method;
   try{
     if(u.origin!==origin){await rpc("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});return}
     if(!u.pathname.startsWith("/api/")){
       const file=path.resolve(dist,u.pathname==="/"?"index.html":u.pathname.slice(1));
       if(file.startsWith(dist+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()){
         const type={".html":"text/html",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png"}[path.extname(file)]||"application/octet-stream";
         await fulfill(requestId,fs.readFileSync(file),type);return
       }
       await rpc("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});return
     }
     let body={items:[],count:0,songs:[],artists:[],albums:[]};
     const payload=()=>JSON.parse(request.postData||"{}");
     if(u.pathname==="/api/discovery/feed") body=feed;
     else if(u.pathname==="/api/starred"&&method==="PUT"){const x=payload();writes.push(x);if(x.starred)stars.add(x.id);else stars.delete(x.id);body={ok:true}}
     else if(u.pathname==="/api/starred"){body={songs:library.filter(x=>stars.has(x.id)).map(x=>({...x,starred:"2026-11-29"})),artists:[],albums:[]}}
     else if(u.pathname==="/api/search"){const q=(u.searchParams.get("q")??"").toLowerCase();body={songs:library.filter(x=>q.includes(x.title.toLowerCase())||x.title.toLowerCase().includes(q)),artists:[],albums:[]}}
     else if(u.pathname==="/api/imports/youtube"&&method==="POST"){const x=payload();imports.push(x);library.push(other);body={status:"imported",song:other}}
     else if(u.pathname==="/api/discovery/feedback"){votes.push(payload());body={ok:true,likes:1,dislikes:0,total:1}}
     else if(u.pathname==="/api/imports/youtube/runtime")body={status:{yt_dlp:true,ffmpeg:true,node:true},library_configured:true};
     else if(u.pathname==="/api/imports/youtube/browse")body={items:[{kind:"track",id:"QAFAVOR0001",title:other.title,suggested_title:other.title,suggested_artist:other.artist,url:"https://www.youtube.com/watch?v=QAFAVOR0001",duration:120}],collections:[],count:1};
     else if(u.pathname==="/api/player/queue")body={entry:[]};
     else if(u.pathname==="/api/health")body={status:"ok",version:"qa",integrations:{navidrome:true}};
     else if(u.pathname.includes("/health"))body={status:"ok",configured:true};
     else if(u.pathname==="/api/library/recent-tracks")body={items:library,count:library.length};
     await fulfill(requestId,body);
   }catch(e){errors.push(String(e))}
 };
 await rpc("Page.enable");await rpc("Runtime.enable");await rpc("Fetch.enable",{patterns:[{urlPattern:"*"}]});
 await rpc("Page.addScriptToEvaluateOnNewDocument",{source:"window.confirm=()=>true;try{localStorage.setItem('waxloom.authorizedMediaImports','true')}catch{}"});
 const ev=async expression=>{const x=await rpc("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.text);return x.result.value};
 const until=async (expr,label)=>{for(let i=0;i<100;i++){if(await ev(expr))return;await sleep(100)}throw Error("Timeout "+label)};
 const size=async(width,height,mobile)=>{await rpc("Emulation.setTouchEmulationEnabled",{enabled:mobile,maxTouchPoints:mobile?5:1});await rpc("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile,screenOrientation:{type:"portraitPrimary",angle:0}})};
 await size(390,844,true);
 await rpc("Page.navigate",{url:origin+"/#/discovery"});
 await until("document.querySelectorAll('.console-discovery-row .waxloom-explicit-favorite').length>=2","mobile discovery favorites");
 const localButton=".console-discovery-row .waxloom-explicit-favorite[aria-label*='QA Local']";
 const externalButton=".console-discovery-row .waxloom-explicit-favorite[aria-label*='QA External']";
 const click=sel=>ev("document.querySelector("+JSON.stringify(sel)+").click()");
 await click(localButton);
 await until("document.querySelector("+JSON.stringify(localButton)+")?.getAttribute('aria-pressed')==='true'","favorite local");
 assert.deepEqual(writes,[{id:"qa-local",starred:true}]);
 assert.equal(votes.length,0);assert.equal(imports.length,0);
 await click(localButton);
 await until("document.querySelector("+JSON.stringify(localButton)+")?.getAttribute('aria-pressed')==='false'","unfavorite");
 assert.deepEqual(writes[1],{id:"qa-local",starred:false});
 await click(externalButton);
 await until("document.querySelector("+JSON.stringify(externalButton)+")?.getAttribute('aria-pressed')==='true'","external explicit import and favorite");
 assert.equal(imports.length,1);assert.ok(JSON.stringify(imports[0]).includes("QAFAVOR0001"));assert.deepEqual(writes[2],{id:"qa-import",starred:true});
 assert.equal(votes.length,0);
 await ev("document.querySelector('.console-discovery-row button[aria-expanded]').click()");
 await ev("[...document.querySelectorAll('.console-discovery-options button')].find(b=>b.textContent==='More like this').click()");
 for(let i=0;i<30&&!votes.length;i++)await sleep(100);
 assert.equal(votes.length,1);assert.equal(writes.length,3);
 await click(".console-discovery-row .console-discovery-play[aria-label='Play QA Local']");
 await until("!!document.querySelector('.waxloom-mobile-mini .waxloom-explicit-favorite')","compact player favorite");
 assert.ok(await ev("document.querySelector('.waxloom-mobile-mini .waxloom-explicit-favorite').getBoundingClientRect().width>0"));
 await click(".waxloom-mobile-mini .waxloom-explicit-favorite");
 await until("document.querySelector('.waxloom-mobile-mini .waxloom-explicit-favorite')?.getAttribute('aria-pressed')==='true'","compact player favorite persisted");
 assert.deepEqual(writes[3],{id:"qa-local",starred:true});
 await click(".waxloom-mobile-mini-info");
 await until("!!document.querySelector('.waxloom-mobile-player-actions .waxloom-explicit-favorite')","expanded player favorite");
 assert.ok(await ev("document.querySelector('.waxloom-mobile-player-actions .waxloom-explicit-favorite').getAttribute('aria-pressed')==='true'"));
 assert.ok(await ev("document.querySelector('.waxloom-mobile-player-actions').textContent.includes('More like this')"));
 await click(".waxloom-action-queue");
 await until("!!document.querySelector('.queue-items .waxloom-queue-favorite-row .waxloom-explicit-favorite')","queue favorites");
 await click(".queue-drawer button[aria-label='Close queue']");
 await click(".waxloom-mobile-player-close");
 await ev("location.hash='#/favorites'");
 await until("document.querySelector('.waxloom-favorites-grid')?.textContent.includes('QA External')","Favorites view contains imported song");
 await size(1440,900,false);
 await ev("location.hash='#/discovery'");
 await until("!!document.querySelector('.waxloom-discovery-vinyl .waxloom-vinyl-context .waxloom-explicit-favorite')","desktop vinyl favorite");
 await ev("location.hash='#/imports'");
 await until("!!document.querySelector('.waxloom-import-search input')","Imports search");
 await ev("(()=>{const el=document.querySelector('.waxloom-import-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'QA Artist B');el.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.waxloom-import-search button').click()})()");
 await until("!!document.querySelector('.waxloom-import-track-tools .waxloom-explicit-favorite')","Imports row favorite");
 await until("document.querySelector('.waxloom-import-track-tools .waxloom-explicit-favorite')?.getAttribute('aria-pressed')==='true'","Imports reflects existing favorite");
 assert.deepEqual(errors,[]);
 console.log("PASS: mobile Discovery add/remove, exact-source import and favorite, independent taste vote, compact and expanded player, queue, Favorites view, desktop vinyl and Imports. All API requests synthetic.");
}finally{ws?.close();proc.kill();await sleep(400);try{fs.rmSync(profile,{recursive:true,force:true})}catch{}}
