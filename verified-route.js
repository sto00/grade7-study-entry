'use strict';
(() => {
const pointers=new Map();
const tunnelOrigin=/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
async function endpoint(branch,forceFresh){
 const prior=pointers.get(branch);
 if(!forceFresh&&prior?.info.url===''&&Date.now()<prior.apiAfter)return prior.info;
 const paths=[];
 if(forceFresh||!prior||Date.now()>=prior.apiAfter){
  paths.push(['https://api.github.com/repos/sto00/grade7-study-entry/contents/endpoint.json?ref='+branch+'&time='+Date.now(),{Accept:'application/vnd.github.raw+json'}]);
 }
 paths.push(['https://raw.githubusercontent.com/sto00/grade7-study-entry/'+branch+'/endpoint.json?time='+Date.now(),{}]);
 for(const [url,headers] of paths){
  if(globalThis.navigator?.onLine===false)throw Error('연결 대기');
  try{
   const response=await fetch(url,{headers,credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(4500)});
   if(!response.ok)continue;
   const info=await response.json();
   if(typeof info.url!=='string'||!Number.isFinite(Date.parse(info.updatedAt)))continue;
   if(prior && Date.parse(prior.info.updatedAt)>Date.parse(info.updatedAt))return prior.info;
   pointers.set(branch,{info,apiAfter:paths.length===2?Date.now()+90000:prior.apiAfter});
   return info;
  }catch{}
 }
 if(prior)return prior.info;
 throw Error('주소 확인 실패');
}
function decode(encoded){
 const binary=atob(encoded.replace(/-/g,'+').replace(/_/g,'/'));
 return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function trustedServer(branch,role,forceFresh){
 const info=await endpoint(branch,forceFresh);
 if(!tunnelOrigin.test(info.url)||!/^[A-Za-z0-9_-]{122}$/.test(info.publicKey||''))throw Error('사용 가능한 주소 없음');
 const challenge=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
 const health=await fetch(info.url+'/api/health?challenge='+challenge,{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)});
 if(!health.ok)throw Error('응답 없음');
 const result=await health.json();
 if(result.ready!==true||result.role!==role||typeof result.pending!=='boolean'||!/^[A-Za-z0-9_-]{86}$/.test(result.proof||''))throw Error('서버 확인 실패');
 const key=await crypto.subtle.importKey('spki',decode(info.publicKey),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const message=new TextEncoder().encode(['study-entry-v1',role,info.url,challenge,result.pending?'pending':'synced'].join('\n'));
 if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,decode(result.proof),message))throw Error('서버 확인 실패');
 return {origin:info.url,role,pending:result.pending};
}
globalThis.StudyRoute=Object.freeze({
  resolve(role,{forceFresh=false}={}) {
    if(role!=='primary' && role!=='standby')throw Error('알 수 없는 서버입니다.');
    return trustedServer(role==='primary'?'main':'standby',role,forceFresh);
  }
});
})();
