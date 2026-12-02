'use strict';
importScripts('./offline-store.js','./verified-route.js');
const {base,asset,get}=StudyLocal;
const root=new URL(base),offline=new URL('offline/',base).pathname;
const shell='study-public-offline-shell-v1';
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const cache=await caches.open(shell);
  await Promise.all(['','offline-launch.js','verified-route.js','offline-store.js'].map(async p=>{
    const url=new URL(p,base).href,r=await fetch(url,{cache:'reload',credentials:'omit'});
    if(!r.ok)throw Error('접속 화면을 준비하지 못했습니다.');
    await cache.put(url,r);
  }));
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
const json=(code,data)=>new Response(JSON.stringify(data),{status:code,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
// Older saved bundles request /api/session without an owner header. Bind that
// request to the document's navigation, even across service worker restarts.
const tabOwners='offline-document-owners';
async function rememberDocument(clientId,owner){
  if(!clientId)return;
  const live=new Set((await self.clients.matchAll({type:'window',includeUncontrolled:true})).map(c=>c.id));
  const now=Date.now();
  await StudyLocal.update(tabOwners,previous=>{
    const kept=Object.fromEntries(Object.entries(previous||{}).filter(([id,v])=>live.has(id)||v.opened>now-300000));
    kept[clientId]={owner,opened:now};return kept;
  });
}
async function remote(config,req,url,clientId){
  const expected=req.headers.get('X-Study-User-ID');
  if(expected!==null && expected!==encodeURIComponent(config.owner))return json(409,{error:'현재 학습 기록의 소유자를 확인해 주세요.'});
  if(url.pathname==='/api/session'){
    if(expected===null && (await get(tabOwners))?.[clientId]?.owner!==config.owner)return json(409,{error:'사용하던 책갈피를 다시 열어 학습 계정을 확인해 주세요.'});
    return json(200,{signedIn:true,userId:config.owner,authMode:'device',syncAvailable:true});
  }
  if(url.pathname!=='/api/sync'||!['GET','POST'].includes(req.method))return json(503,{error:'기기에 저장한 서재에서는 학습 기록만 동기화할 수 있습니다.'});
  if(expected===null)return json(409,{error:'현재 학습 기록의 소유자를 확인해 주세요.'});
  if(!self.navigator.onLine)return json(503,{error:'이 기기에 저장했습니다.'});
  try{
    const resolve=role=>StudyRoute.resolve(role).catch(()=>null);
    let target;
    if(config.role==='standby'){
      const [primary,standby]=await Promise.all([resolve('primary'),resolve('standby')]);
      target=standby?.pending?standby:primary||standby;
    }else target=await resolve('primary')||await resolve('standby');
    if(!target)return json(503,{error:'이 기기에 저장했습니다.'});
    if(config.role!==target.role)await StudyLocal.write([['role:'+config.owner,target.role]]);
    const headers={Authorization:'Bearer '+config.token,'X-Study-User-ID':encodeURIComponent(config.owner)};
    const options={method:req.method,headers,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)};
    if(req.method==='POST'){headers['Content-Type']='application/json';options.body=await req.text();}
    const res=await fetch(target.origin+'/api/portable/sync'+url.search,options),data=await res.json();
    if(!res.ok)return json(res.status,{error:data.error||'동기화에 연결하지 못했습니다.'});
    if(data.userId!==config.owner)return json(409,{error:'서버의 학습 기록이 다른 계정입니다.'});
    return json(200,{...data,replica:target.origin});
  }catch{return json(503,{error:'이 기기에 저장했습니다.'});}
}
async function serve(e){
  const req=e.request,url=new URL(req.url);
  if(url.pathname===root.pathname||['offline-store.js','verified-route.js','offline-launch.js'].some(name=>url.href===new URL(name,base).href)){
    if(req.mode==='navigate'||url.pathname!==root.pathname){
      const relative=url.pathname===root.pathname?'':url.pathname.slice(root.pathname.length);
      const cache=await caches.open(shell),key=new URL(relative,base).href;
      if(self.navigator.onLine){
        try{
          const live=await fetch(key,{cache:'no-cache',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(2500)});
          if(live.ok){await cache.put(key,live.clone());return live;}
        }catch{}
      }
      const saved=await cache.match(key);
      if(saved)return saved;
    }
    return fetch(req);
  }
  const config=await get('active');
  if(!config)return req.mode==='navigate'?Response.redirect(base,302):json(503,{error:'이 기기의 서재를 먼저 준비해 주세요.'});
  if(url.pathname.startsWith('/api/')){
    const role=await get('role:'+config.owner);
    return remote({...config,role:role||config.role},req,url,e.clientId);
  }
  let path=url.pathname.startsWith(offline)?url.pathname.slice(offline.length):url.pathname.slice(1);
  if(!path)path='index.html';
  const key=asset(path);
  let response=await (await caches.open(config.cache)).match(key);
  if(!response&&config.previous)response=await (await caches.open(config.previous)).match(key);
  if(!response)return new Response('이 파일이 기기에 없습니다. 학습서재 설정에서 자료를 다시 받아 주세요.',{status:404,headers:{'Content-Type':'text/plain;charset=utf-8'}});
  if(path.endsWith('.html')){
    if(path==='index.html'&&req.mode==='navigate')await rememberDocument(e.resultingClientId,config.owner);
    let html=await response.text();
    html=html.replace(/\b(src|href)="\/(?!\/)/gi,(_,attr)=>attr+'="'+offline);
    if(path==='index.html')html=html.replace('<head>','<head><script src="'+new URL('offline-store.js',base).pathname+'"></script>');
    const headers={'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-cache'};
    if(path!=='index.html')headers['Content-Security-Policy']="sandbox; default-src 'none'; style-src 'unsafe-inline' 'self'; img-src 'self' data:; font-src 'self'";
    return new Response(html,{headers});
  }
  const range=req.headers.get('Range');
  if(range&&/\.pdf$/i.test(path)){
    const bytes=await response.arrayBuffer(),m=/^bytes=(\d*)-(\d*)$/.exec(range);
    const start=m&&m[1]?Number(m[1]):m?Math.max(0,bytes.byteLength-Number(m[2])):-1;
    const end=m&&m[1]&&m[2]?Math.min(Number(m[2]),bytes.byteLength-1):bytes.byteLength-1;
    if(start<0||start> end)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.byteLength}});
    return new Response(bytes.slice(start,end+1),{status:206,headers:{'Content-Type':'application/pdf','Accept-Ranges':'bytes','Content-Range':'bytes '+start+'-'+end+'/'+bytes.byteLength,'Content-Length':String(end-start+1)}});
  }
  return response;
}
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(url.origin===root.origin)e.respondWith(serve(e));
});
