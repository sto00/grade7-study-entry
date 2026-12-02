'use strict';
(() => {
  const base=new URL('./',document.currentScript.src).href;
  const local=()=>self.StudyLocal||new Promise((resolve,reject)=>{
    const tag=document.createElement('script');tag.src=new URL('offline-store.js',base);tag.onload=()=>resolve(self.StudyLocal);tag.onerror=reject;document.head.append(tag);
  });
  const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  const forget=async()=>{if(self.indexedDB)await (await local()).write([['active',undefined],['unlink-generation',crypto.randomUUID()]]);};
  async function resolveServer(){
      const [primary,standby]=await Promise.all(['primary','standby'].map(role=>StudyRoute.resolve(role).catch(()=>null)));
      const role=localStorage.getItem('grade7-last-server-role');
      const target=role==='standby'&&standby?.pending?standby:primary||standby;
      if(!target)throw Error('자료를 받을 맥 미니 또는 예비 서버에 연결할 수 없습니다.');
      return target;
  }
  async function verifyBookmark(token,target){
    const response=await fetch(target.origin+'/api/portable/session',{headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(response.status===401)return null;
    if(!response.ok)throw Error('저장한 책갈피의 계정을 확인하지 못했습니다.');
    const identity=await response.json();
    if(identity.signedIn!==true||typeof identity.userId!=='string'||!identity.userId)throw Error('계정 확인 응답이 올바르지 않습니다.');
    return identity.userId;
  }
  async function setup(token,previousToken,store,status,detail,generation){
    const registration=await navigator.serviceWorker.register(new URL('offline-worker.js',base),{scope:base,updateViaCache:'none'});
    await navigator.serviceWorker.ready;
    if(!registration.active)throw Error('Safari에서 이 페이지를 다시 열어 주세요.');
    let target=await resolveServer();
    const options={cache:'no-store',credentials:'omit',redirect:'error'};
    const readJson=async(url,headers={})=>{
      const r=await fetch(target.origin+url,{...options,headers,signal:AbortSignal.timeout(20000)});
      if(!r.ok)throw Error('자료 또는 계정을 확인할 수 없습니다 ('+r.status+').');
      return r.json();
    };
    const m=await readJson('/offline-package.json');
    if(m.schema!==1||!Array.isArray(m.files)||!m.files.length||!m.files.every(f=>typeof f.path==='string'&&/^\/(?!\/)/.test(f.path)&&!f.path.includes('..')&&new URL(f.path,target.origin).origin===target.origin&&/^[a-f0-9]{64}$/.test(f.sha256)&&Number.isSafeInteger(f.size)&&f.size>=0)||await hash(new TextEncoder().encode(JSON.stringify(m.files)))!==m.version)throw Error('오프라인 자료 목록의 무결성을 확인하지 못했습니다.');
    const active=await store.get('active'),name=store.prefix+m.version;
    const cache=await caches.open(name);
    const old=active&&active.cache!==name?await caches.open(active.cache):null;
    let index=0,count=0,loaded=0,failed=false;
    const total=m.files.reduce((sum,f)=>sum+f.size,0),mb=b=>Math.ceil(b/1048576);
    status.textContent='아이폰에 학습 자료를 저장하고 있습니다.';
    const fill=async()=>{
      while(index<m.files.length&&!failed){
        const f=m.files[index++],key=store.asset(f.path);
        const existing=await cache.match(key);
        if(existing?.headers.get('X-Study-Digest')!==f.sha256){
          const previous=await old?.match(key);
          if(previous?.headers.get('X-Study-Digest')===f.sha256)await cache.put(key,previous);
          else{
            const r=await fetch(target.origin+f.path,{...options,signal:AbortSignal.timeout(90000)});
            if(!r.ok)throw Error('파일을 받지 못했습니다.');
            const bytes=await r.arrayBuffer();
            if(bytes.byteLength!==f.size||await hash(bytes)!==f.sha256)throw Error('내려받은 파일이 변경되었습니다. 다시 시도해 주세요.');
            await cache.put(key,new Response(bytes,{headers:{'Content-Type':r.headers.get('Content-Type')||'application/octet-stream','X-Study-Digest':f.sha256}}));
          }
        }
        count++;loaded+=f.size;detail.textContent=count+' / '+m.files.length+'개 파일 · '+mb(loaded)+' / '+mb(total)+'MB. 저장이 끝날 때까지 이 화면을 열어 두세요.';
      }
    };
    try{await Promise.all(Array.from({length:4},()=>fill()));}catch(e){failed=true;throw e;}
    status.textContent='내 학습 기록을 저장하고 있습니다.';
    target=await resolveServer();
    const headers={Authorization:'Bearer '+token};
    const identity=await readJson('/api/portable/session',headers);
    if(identity.signedIn!==true||typeof identity.userId!=='string'||!identity.userId)throw Error('기존 학습 기록을 확인할 수 없습니다.');
    headers['X-Study-User-ID']=encodeURIComponent(identity.userId);
    const events=[];let cursor=0,cursorStamp;
    for(;;){
      const proof=cursorStamp?'&stamp='+cursorStamp:'';
      const page=await readJson('/api/portable/sync?after='+cursor+proof,headers);
      if(page.userId!==identity.userId||!Array.isArray(page.events)||!Number.isSafeInteger(page.cursor)||page.cursor<cursor||page.hasMore&&page.cursor===cursor)throw Error('기존 기록 다운로드를 끝내지 못했습니다.');
      if(page.cursorStamp && !/^[a-f0-9]{64}$/.test(page.cursorStamp))throw Error('기존 기록의 위치를 확인하지 못했습니다.');
      events.push(...page.events);cursor=page.cursor;cursorStamp=page.cursorStamp;if(!page.hasMore)break;
    }
    const aliases=new Set(active?.owner===identity.userId?active.aliases||[]:[]);
    if(active?.owner===identity.userId)aliases.add(await store.tokenFingerprint(active.token));
    if(previousToken&&previousToken!==token&&/^[A-Za-z0-9_-]{43}$/.test(previousToken)){
      const linked=await verifyBookmark(previousToken,target);
      if(linked===identity.userId)aliases.add(await store.tokenFingerprint(previousToken));
    }
    const current=localStorage.getItem('grade7-device-connection');
    if(current&&current!==previousToken&&current!==token)throw Error('저장 중에 연결 기기가 바뀌었습니다. 고정 주소에서 현재 계정을 확인해 주세요.');
    const previous=active?.cache!==name?active?.cache:active?.previous;
    await store.write([['active',{cache:name,previous,fileCount:m.files.length,owner:identity.userId,token,aliases:[...aliases],role:target.role}],['role:'+identity.userId,target.role],['snapshot:'+identity.userId,{events,cursor,cursorStamp,replica:target.origin}]],{key:'unlink-generation',value:generation});
    localStorage.setItem('grade7-device-connection',token);
    // Only an installed, fully verified bundle becomes active. Keep the last
    // version so an older open quiz can still finish fetching its hashed parts.
    for(const c of await caches.keys())if(c.startsWith(store.prefix)&&c!==name&&c!==previous)await caches.delete(c);
    try{await navigator.storage?.persist?.();}catch{}
  }
  async function start({token,previousToken,personal=false,setup:requested}){
    if(!requested&&!token)return false;
    const status=document.getElementById('status'),detail=document.getElementById('detail'),button=document.getElementById('retry');
    try{
      if(!('serviceWorker' in navigator)||!window.caches||!window.indexedDB)throw Error('이 브라우저에서 오프라인 저장소를 열 수 없습니다.');
      const store=await local();
      if(!requested){
        const record=await store.get('active');
        if(!record||!await caches.has(record.cache))return false;
        if(!await store.matches(record,token)){
          // A first-seen personal bookmark is never identified by its shape.
          // Only a live, trusted server may attest that it belongs to this owner.
          if(!personal||!navigator.onLine||!/^[A-Za-z0-9_-]{43}$/.test(token||''))return false;
          if(await verifyBookmark(token,await resolveServer())!==record.owner)return false;
          const fingerprint=await store.tokenFingerprint(token);
          await store.update('active',saved=>saved?.owner===record.owner?{...saved,aliases:[...new Set([...(saved.aliases||[]),fingerprint])]}:saved);
        }
        const cache=await caches.open(record.cache);
        if(!await cache.match(store.asset('index.html'))||record.fileCount&&(await cache.keys()).length!==record.fileCount)return false;
      }else{
        if(!/^[A-Za-z0-9_-]{43}$/.test(token||''))throw Error('기존 학습 기록을 여는 기기의 설정에서 오프라인 서재를 준비해 주세요.');
        button.hidden=true;status.textContent='이 기기의 학습서재를 준비하고 있습니다.';
        const generation=await store.get('unlink-generation');
        const prepare=()=>setup(token,previousToken,store,status,detail,generation);
        if(navigator.locks)await navigator.locks.request('grade7-prepare-private-library',prepare);
        else await prepare();
      }
      location.replace(new URL('offline/#study',base));return true;
    }catch(e){
      if(!requested)return false;
      if(e?.name==='StudySetupCancelled'){
        status.textContent='자동 연결을 해제하여 오프라인 서재 저장을 중단했습니다.';
        detail.textContent='다시 저장하려면 연결하려는 기기의 학습서재 설정을 열어 주세요.';
        button.hidden=true;return true;
      }
      button.hidden=false;status.textContent='이 기기에 자료를 모두 저장하지 못했습니다.';
      detail.textContent=(e?.message||'저장 공간과 인터넷 연결을 확인해 주세요.')+' 받은 파일은 다음 시도에서 이어서 사용합니다.';
      button.textContent='다시 저장';button.onclick=()=>void start({token,previousToken,setup:true});
      const back=document.createElement('a');back.href=base;back.textContent='온라인 서재 열기';detail.append(' ',back);
      return true;
    }
  }
  self.StudyOffline={start,forget};
})();
