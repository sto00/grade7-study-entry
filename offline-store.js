// Device-local browser storage. This database is never served as a web resource.
(() => {
  const prefix='study-private-offline-v1-';
  const base=new URL('./',self.registration?.scope||document.currentScript.src);
  const open=new Promise((resolve,reject)=>{
    const req=indexedDB.open('grade7-portable-library-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('data');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
  async function get(key){
    const db=await open;
    return new Promise((resolve,reject)=>{
      const req=db.transaction('data').objectStore('data').get(key);
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  }
  async function write(pairs,guard){
    const db=await open;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('data','readwrite'),store=tx.objectStore('data');
      let changed=false;
      const apply=()=>{for(const [key,value] of pairs)if(value===undefined)store.delete(key);else store.put(value,key);};
      if(guard){
        const current=store.get(guard.key);
        current.onsuccess=()=>{if(current.result!==guard.value){changed=true;tx.abort();}else apply();};
      }else apply();
      tx.oncomplete=()=>resolve();
      tx.onabort=tx.onerror=()=>reject(changed?Object.assign(Error('저장 중 자동 연결이 해제되었습니다.'),{name:'StudySetupCancelled'}):tx.error||Error('아이폰 저장 공간을 확인해 주세요.'));
    });
  }
  async function update(key,merge){
    const db=await open;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('data','readwrite'),store=tx.objectStore('data'),read=store.get(key);
      read.onsuccess=()=>{try{store.put(merge(read.result),key);}catch(error){tx.abort();reject(error);}};
      tx.oncomplete=()=>resolve();
      tx.onabort=tx.onerror=()=>reject(tx.error||Error('기록을 저장하지 못했습니다.'));
    });
  }
  async function tokenFingerprint(token){
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('study-offline-bookmark-v1:'+token));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  }
  async function matches(config,token){
    if(!config||typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return false;
    return config.token===token||!!config.aliases?.includes(await tokenFingerprint(token));
  }
  self.StudyLocal={get,write,update,tokenFingerprint,matches,prefix,base:base.href,asset:path=>new URL('offline/'+path.replace(/^\/+/,''),base).href};
})();
