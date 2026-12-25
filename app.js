
/* ============ 家人帳號入口（Supabase Authentication） ============ */
const FAMILY_SESSION_KEY = 'kyoto_auth_session_v2';
const FAMILY_TRUSTED_DEVICE_KEY = 'kyoto_trusted_device_v1';
let familyAuthSession = null;
function readAuthSession(){
  try{const v=JSON.parse(localStorage.getItem(FAMILY_SESSION_KEY)||'null');if(v)return v;}catch(e){}
  try{return JSON.parse(sessionStorage.getItem(FAMILY_SESSION_KEY)||'null');}catch(e){return null;}
}
/* 登入資料寫不進 localStorage（空間滿）時，改放 sessionStorage 與 IndexedDB，照樣登入 */
function clearSessionFallback(){try{sessionStorage.removeItem(FAMILY_SESSION_KEY);}catch(e){}return TripStore.del(FAMILY_SESSION_KEY).catch(()=>{});}
function storeSession(json){
  try{
    try{localStorage.setItem(FAMILY_SESSION_KEY,json);}
    catch(e){localStorage.removeItem(FAMILY_SESSION_KEY);localStorage.setItem(FAMILY_SESSION_KEY,json);}
    localStorage.setItem(FAMILY_TRUSTED_DEVICE_KEY,'1');clearSessionFallback();
  }catch(e){
    try{localStorage.removeItem(FAMILY_SESSION_KEY);}catch(_){}
    try{sessionStorage.setItem(FAMILY_SESSION_KEY,json);}catch(_){}
    TripStore.set(FAMILY_SESSION_KEY,json).catch(()=>{});
    storageFull();
  }
}
function saveAuthSession(session){
  familyAuthSession=session?{access_token:session.access_token,refresh_token:session.refresh_token,expires_at:session.expires_at||Math.floor(Date.now()/1000)+(session.expires_in||3600),email:session.user?.email||session.email||''}:null;
  if(familyAuthSession)storeSession(JSON.stringify(familyAuthSession));
  else{localStorage.removeItem(FAMILY_SESSION_KEY);clearSessionFallback();}
}
function accessToken(){return familyAuthSession?.access_token||'';}
/* Supabase 的 refresh token 只能用一次。上傳照片時常常會同時觸發好幾個
   請求（上傳本身＋背景同步／輪詢），如果 token 快過期，每個請求都會各自
   想換新 token，其中只有第一個換得到，其餘會收到「Invalid Refresh Token:
   Already Used」。這裡讓所有同時發生的請求共用同一次換新，並在真的撞到
   「已被用掉」時，先看看是不是別的請求已經換好了，是的話就直接沿用，
   避免把這個技術性錯誤原封不動地丟給使用者看。 */
let _refreshInFlight=null;
function sessionFresh(sess){return !!sess && Number(sess.expires_at||0)*1000>Date.now()+60000;}
async function refreshAuthSession(){
  /* 先看本機硬碟（localStorage）有沒有更新版本：同一台裝置可能同時開著好幾個分頁／
     背景還留著舊分頁的程式在跑，其中一個換到新 token 後會寫進 localStorage，
     其他分頁若只看自己記憶體裡的舊物件就會白白再換一次，撞上 Supabase「refresh token
     只能用一次」的限制。所以每次要換之前，先信任 localStorage 目前寫的內容。 */
  const onDisk=readAuthSession();
  if(sessionFresh(onDisk)){familyAuthSession=onDisk;return familyAuthSession;}
  if(!familyAuthSession?.refresh_token||!navigator.onLine)return familyAuthSession;
  if(_refreshInFlight)return _refreshInFlight;
  const rt=familyAuthSession.refresh_token;
  _refreshInFlight=(async()=>{
    try{
      const r=await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,{method:'POST',headers:{apikey:SUPABASE_ANON_KEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:rt})});
      const data=await r.json().catch(()=>({}));
      if(!r.ok){
        const msg=data.error_description||data.msg||(r.status===402?'HTTP 402':data.message)||'';
        if(/already used|invalid refresh token/i.test(msg)){
          /* 「已經用掉了」通常代表別的分頁／背景任務剛好搶先換過。
             重新讀一次 localStorage（而不只是記憶體裡可能過期的物件），
             有換到新的就直接沿用，避免把這個技術性錯誤丟給使用者看。 */
          const latest=readAuthSession();
          if(sessionFresh(latest)&&latest.refresh_token!==rt){familyAuthSession=latest;return familyAuthSession;}
          saveAuthSession(null);
          throw new Error('登入已過期，請重新整理頁面再登入一次。');
        }
        throw new Error(msg||'登入已過期');
      }
      saveAuthSession(data);
      return familyAuthSession;
    }finally{ _refreshInFlight=null; }
  })();
  return _refreshInFlight;
}
async function ensureAuthToken(retry){
  const onDisk=readAuthSession();
  if(sessionFresh(onDisk))familyAuthSession=onDisk;
  else if(!familyAuthSession) familyAuthSession=onDisk;
  if(sessionFresh(familyAuthSession))return familyAuthSession.access_token;
  try{
    await refreshAuthSession();
    if(sessionFresh(familyAuthSession))return familyAuthSession.access_token;
    throw new Error('登入已過期，請重新整理頁面再登入一次。');
  }catch(err){
    /* 最後一次機會：稍等一下，可能是另一個分頁的換新請求正在路上，等它寫進 localStorage 再看一次。
       真的還是沒有才把錯誤丟出去。 */
    if(!retry){
      await new Promise(res=>setTimeout(res,900));
      const again=readAuthSession();
      if(sessionFresh(again)){familyAuthSession=again;return again.access_token;}
      return ensureAuthToken(true);
    }
    throw err;
  }
}
function unlockFamilySite({offline=false}={}){
  document.body.classList.remove('family-locked');
  const gate=document.getElementById('familyGate');
  if(gate){ gate.hidden=true; gate.setAttribute('aria-hidden','true'); }
  if(!offline) startFamilyCloud();
}
/* 只看模式（登入過期／暫不同步）時的頂端提示 */
function showReloginBanner(){
  if(document.getElementById('reloginBanner'))return;
  const el=document.createElement('div');el.id='reloginBanner';el.className='relogin-banner';
  el.innerHTML='<span>需要重新登入，才能和家人同步。<br>行程都還在，可以照常看；這段時間的修改會先存在這支手機。</span><button type="button">重新登入</button>';
  el.querySelector('button').onclick=()=>{const g=document.getElementById('familyGate');if(g){g.hidden=false;g.setAttribute('aria-hidden','false');}const ob=document.getElementById('offlineGateButton');if(ob){ob.hidden=false;ob.textContent='先不要，繼續看行程';ob.onclick=()=>{g.hidden=true;g.setAttribute('aria-hidden','true');};}setTimeout(()=>document.getElementById('familyGateEmail')?.focus(),80);};
  document.querySelector('.app')?.prepend(el);
}
function hideReloginBanner(){document.getElementById('reloginBanner')?.remove();}
async function submitFamilyGate(){
  const email=document.getElementById('familyGateEmail');
  const input=document.getElementById('familyGateInput');
  const err=document.getElementById('familyGateError');
  const btn=document.getElementById('familyGateButton');
  if(!input||!btn) return;
  btn.disabled=true;
  if(err) err.textContent='';
  try{
    if(!navigator.onLine)throw new Error('目前離線；若這台裝置曾登入，可使用下方離線查看。');
    const r=await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`,{method:'POST',headers:{apikey:SUPABASE_ANON_KEY,'Content-Type':'application/json'},body:JSON.stringify({email:(email?.value||'').trim(),password:input.value})});
    const data=await r.json().catch(()=>({}));if(r.status===402||overQuota(data.message))throw new Error('Supabase 的免費額度用完了，雲端暫停中，不是密碼錯。額度會在下一個計費週期恢復。');if(!r.ok)throw new Error(data.error_description||data.msg||'Email 或密碼不正確');
    saveAuthSession(data);hideReloginBanner();unlockFamilySite();input.value='';
  }catch(e){ if(err) err.textContent=String(e.message||e); input.select(); }
  finally{ btn.disabled=false; }
}
async function initAuthGate(){
  familyAuthSession=readAuthSession();
  let keptInDb=false;
  if(!familyAuthSession){try{familyAuthSession=JSON.parse(await TripStore.get(FAMILY_SESSION_KEY)||'null');keptInDb=!!familyAuthSession;if(keptInDb)storeSession(JSON.stringify(familyAuthSession));}catch(e){}}
  const input=document.getElementById('familyGateInput');
  const btn=document.getElementById('familyGateButton');
  const offlineBtn=document.getElementById('offlineGateButton');
  const trusted=keptInDb||localStorage.getItem(FAMILY_TRUSTED_DEVICE_KEY)==='1';
  /* v81：這支手機只要登入過，就一律提供「先看行程」，不會因為登入過期或網路怪怪的就整個打不開 */
  if(offlineBtn){offlineBtn.hidden=!trusted;offlineBtn.onclick=()=>{unlockFamilySite({offline:true});if(navigator.onLine)showReloginBanner();};}
  if(btn) btn.addEventListener('click',submitFamilyGate);
  if(input) input.addEventListener('keydown',e=>{ if(e.key==='Enter') submitFamilyGate(); });
  if(familyAuthSession){
    try{if(navigator.onLine)await ensureAuthToken();unlockFamilySite({offline:!navigator.onLine});return;}
    catch(e){
      /* 只是網路不通（例如連上 Wi-Fi 但沒網路）時，不能把登入清掉，否則離線就進不去 */
      const msg=String(e&&e.message||e);
      const netFail=e instanceof TypeError||/Failed to fetch|NetworkError|Load failed|network|timeout|Abort/i.test(msg)||overQuota(msg);
      if(netFail&&trusted){unlockFamilySite({offline:true});return;}
      saveAuthSession(null);
      /* 登入過期：行程資料都還在這支手機上，先讓人照常看行程，頂端提示「重新登入」即可同步 */
      if(trusted){unlockFamilySite({offline:true});showReloginBanner();return;}
    }
  }
  setTimeout(()=>document.getElementById('familyGateEmail')?.focus(),80);
}
document.addEventListener('DOMContentLoaded',initAuthGate);
/* 清除 v40 曾放在標頭中央的提示列；即使舊 HTML 被瀏覽器短暫還原也不會再顯示。 */
function removeLegacyHeaderStatus(){
  document.querySelectorAll('.header-action-row,#offlineReadyStatus,#todayModeButton').forEach(el=>el.remove());
}
removeLegacyHeaderStatus();
document.addEventListener('DOMContentLoaded',removeLegacyHeaderStatus);

/* 環線交通改為日期索引＋單張展開，避免手機一次捲過所有詳細內容。 */
function compactRouteTransportCards(){
  const grid=document.querySelector('.transport-grid'),nav=document.getElementById('transportQuickNav');
  if(!grid||!nav||grid.dataset.compacted)return;grid.dataset.compacted='1';
  const cards=[...grid.querySelectorAll('.transport-card')];
  cards.forEach((card,i)=>{
    const day=card.querySelector('.transport-day')?.textContent.trim()||`D${i+1}`;
    const body=card.querySelector(':scope > div:last-child');
    const title=body?.querySelector('h4')?.textContent.trim()||'交通提醒';
    const detail=document.createElement('details');detail.className='transport-card transport-card-compact';detail.id=`route-transport-${i}`;
    const summary=document.createElement('summary');summary.innerHTML=`<span class="transport-day">${escHtml(day)}</span><span class="transport-compact-title"><strong>${escHtml(title)}</strong><small>點擊查看提醒與官方連結</small></span><em>＋</em>`;
    const content=document.createElement('div');content.className='transport-card-body';while(body?.firstChild)content.appendChild(body.firstChild);
    detail.append(summary,content);card.replaceWith(detail);
    const chip=document.createElement('button');chip.type='button';chip.textContent=day;chip.onclick=()=>openRouteTransportCard(i);nav.appendChild(chip);
  });
}
function openRouteTransportCard(i){
  const target=document.getElementById(`route-transport-${i}`);if(!target)return;
  const sec=target.closest('details.transport-section');if(sec)sec.open=true;
  target.open=true;target.scrollIntoView({behavior:'smooth',block:'center'});
}
document.addEventListener('DOMContentLoaded',initTransportCards);

/* ============ 桌機編輯／手機旅行雙模式 ============ */
const UI_MODE_KEY='kyoto_ui_mode_v1';
const PREVIEW_WIDTH_KEY='kyoto_preview_width_v1';
function defaultUiMode(){return window.innerWidth>=1050?'edit':'travel';}
function setUiMode(mode,{persist=true}={}){
  const next=mode==='edit'?'edit':'travel';
  document.body.classList.toggle('mode-edit',next==='edit');
  document.body.classList.toggle('mode-travel',next==='travel');
  document.querySelectorAll('[data-ui-mode]').forEach(btn=>btn.classList.toggle('active',btn.dataset.uiMode===next));
  if(persist)try{localStorage.setItem(UI_MODE_KEY,next);}catch(e){}
  if(typeof syncHeaderControls==='function')syncHeaderControls();
}
function setPreviewWidth(width,{persist=true}={}){
  const next=Number(width)===390?390:430;
  document.documentElement.style.setProperty('--phone-preview-width',next+'px');
  document.querySelectorAll('[data-preview-width]').forEach(btn=>btn.classList.toggle('active',Number(btn.dataset.previewWidth)===next));
  if(persist)try{localStorage.setItem(PREVIEW_WIDTH_KEY,String(next));}catch(e){}
}
const savedUiMode=localStorage.getItem(UI_MODE_KEY);
setUiMode(savedUiMode||defaultUiMode(),{persist:false});
setPreviewWidth(localStorage.getItem(PREVIEW_WIDTH_KEY)||430,{persist:false});
document.addEventListener('DOMContentLoaded',()=>{
  setUiMode(localStorage.getItem(UI_MODE_KEY)||defaultUiMode(),{persist:false});
  setPreviewWidth(localStorage.getItem(PREVIEW_WIDTH_KEY)||430,{persist:false});
});


/* ============ 家人共用同步（Supabase REST） ============
   不依賴外部 Supabase SDK 或 Realtime WebSocket，避免 CDN／WebSocket
   在手機、公司或醫院網路被攔截。畫面開著時每 20 秒檢查一次家人更新。 */
const SUPABASE_URL = "https://xkahhddatpoxuembeiwl.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhrYWhoZGRhdHBveHVlbWJlaXdsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ0NDExNDksImV4cCI6MjEwMDAxNzE0OX0.Jdpxpz7rgyK_OikYkRrVQComDWZiaI4fgf5ZV_SdaII";

const SYNC_META_KEY = 'kyoto_sync_meta_v3';
const SYNC_KEYS = ['kyoto_notes','kyoto_info_overrides','kyoto_field_overrides','kyoto_photos','kyoto_covers','kyoto_custom_spots','kyoto_order','kyoto_block_order','kyoto_route_maps','kyoto_transport_extras','kyoto_foliage_maps','kyoto_pack','kyoto_shop','kyoto_rules','kyoto_docs','kyoto_hidden_fixed_spots','kyoto_transport_cards','kyoto_eatshop','kyoto_photo_pos','kyoto_marks','kyoto_livelinks','kyoto_mama','kyoto_surprises','kyoto_tips_seen','kyoto_eat_area','kyoto_eat_plan','kyoto_detail_covers','kyoto_hidden_orig','kyoto_transport_custom','kyoto_eat_area_custom','kyoto_sub_spots','kyoto_place_pos','kyoto_spot_day','kyoto_eat_area_order','kyoto_todos','kyoto_timeline','kyoto_reviews'];
const MEDIA_SYNC_KEYS = new Set(['kyoto_photos','kyoto_covers','kyoto_route_maps','kyoto_transport_extras','kyoto_foliage_maps']);
const STRUCTURED_LIST_KEYS = new Set(['kyoto_shop','kyoto_rules','kyoto_todos','kyoto_docs','kyoto_transport_cards','kyoto_eatshop','kyoto_livelinks','kyoto_surprises']);
const cloudSync = {enabled:false, starting:false, applyingRemote:false, pending:{}, timer:null, pollTimer:null, lastError:null, ready:false};
const MEDIA_BUCKET = 'trip-media';

function makeMediaPath(folder, ext='jpg'){
  const id = (crypto.randomUUID ? crypto.randomUUID() : Date.now()+'-'+Math.random().toString(36).slice(2));
  return `${folder}/${new Date().toISOString().slice(0,10)}/${id}.${ext}`;
}
function publicMediaUrl(path){
  return `${SUPABASE_URL}/storage/v1/object/public/${MEDIA_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
function storageHeaders(contentType){
  return {'apikey':SUPABASE_ANON_KEY,'Authorization':'Bearer '+accessToken(),'Content-Type':contentType,'x-upsert':'false'};
}
async function compressImageToBlob(file){
  if(!file.type.startsWith('image/')) return file;
  const dataUrl = await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});
  const img = await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=reject;i.src=dataUrl;});
  const MAX_DIM=1800; let w=img.naturalWidth,h=img.naturalHeight;
  if(w>MAX_DIM||h>MAX_DIM){if(w>h){h=Math.round(h*MAX_DIM/w);w=MAX_DIM;}else{w=Math.round(w*MAX_DIM/h);h=MAX_DIM;}}
  const canvas=document.createElement('canvas'); canvas.width=w; canvas.height=h; canvas.getContext('2d').drawImage(img,0,0,w,h);
  return await new Promise(resolve=>canvas.toBlob(b=>resolve(b||file),'image/jpeg',0.84));
}
async function uploadMediaBlob(blob, folder='uploads'){
  if(!navigator.onLine) throw new Error('目前離線，照片會在恢復網路後才能上傳');
  await ensureAuthToken();
  const ext=blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':'jpg';
  const path=makeMediaPath(folder,ext);
  const r=await fetch(`${SUPABASE_URL}/storage/v1/object/${MEDIA_BUCKET}/${path}`,{method:'POST',headers:storageHeaders(blob.type||'application/octet-stream'),body:blob});
  const text=await r.text();
  if(!r.ok){
    if(/Bucket not found|not found/i.test(text)) throw new Error('Supabase Storage 尚未設定，請執行 SUPABASE_SETUP.sql');
    if(/row-level security|permission denied|Unauthorized/i.test(text)) throw new Error('Supabase Storage 上傳權限尚未設定');
    throw new Error(text||`圖片上傳失敗 HTTP ${r.status}`);
  }
  return publicMediaUrl(path);
}
async function uploadMediaFile(file, folder){ return uploadMediaBlob(await compressImageToBlob(file),folder); }
async function uploadLegacyDataUrl(dataUrl, folder){ const blob=await (await fetch(dataUrl)).blob(); return uploadMediaBlob(blob,folder); }
function isLegacyDataUrl(v){ return typeof v==='string' && /^data:image\//i.test(v); }

/* 將任何深度的舊 Base64 圖片遞迴搬到 Storage。
   這同時處理景點照片、封面、路線圖、購物、規範及憑證。 */
async function migrateMediaTree(value, folder='legacy', progress=null){
  if(isLegacyDataUrl(value)){
    if(progress) progress.total++;
    const url=await uploadLegacyDataUrl(value,folder);
    if(progress){ progress.done++; updateMigrationStatus(progress); }
    return url;
  }
  if(Array.isArray(value)){
    const out=[];
    for(let i=0;i<value.length;i++) out.push(await migrateMediaTree(value[i],`${folder}/${i}`,progress));
    return out;
  }
  if(value && typeof value==='object'){
    const out={};
    for(const [k,v] of Object.entries(value)){
      const safe=String(k).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,80)||'item';
      out[k]=await migrateMediaTree(v,`${folder}/${safe}`,progress);
    }
    return out;
  }
  return value;
}
function updateMigrationStatus(progress){
  const el=document.getElementById('cloudSyncStatus');
  if(!el)return;
  el.style.display='inline-flex';
  el.classList.add('sync-saving');
  el.textContent=`☁️ 正在搬移舊圖片 ${progress.done}/${progress.total}`;
}
function replaceLocalJson(key,value){
  const json=JSON.stringify(value);
  try{
    localStorage.removeItem(key);
    localStorage.setItem(key,json);
    return true;
  }catch(e){
    /* 本機快取滿不應阻止雲端共用；資料仍保留在記憶體與 Supabase。 */
    console.warn('本機快取空間不足，略過快取：',key,e);
    try{ localStorage.removeItem(key); }catch(_e){}
    storageFull();
    return false;
  }
}

function syncHeaders(extra={}){ return {'apikey':SUPABASE_ANON_KEY,'Authorization':'Bearer '+accessToken(),'Content-Type':'application/json',...extra}; }
function getSyncMeta(){ try{return JSON.parse(localStorage.getItem(SYNC_META_KEY))||{};}catch(e){return {};} }
function setSyncMeta(key,timestamp){const m=getSyncMeta();m[key]=timestamp||new Date().toISOString();try{localStorage.setItem(SYNC_META_KEY,JSON.stringify(m));}catch(e){}}
function localValueForKey(key){const raw=localStorage.getItem(key);if(raw==null)return null;try{return JSON.parse(raw);}catch(e){return null;}}
function isBlankSyncValue(v){if(v==null||v==='')return true;if(Array.isArray(v))return v.length===0;if(typeof v==='object')return Object.keys(v).length===0;return false;}
function mergePreservingLocal(local,remote){
  if(isBlankSyncValue(local)) return remote;
  if(isBlankSyncValue(remote)) return local;
  if(Array.isArray(local)&&Array.isArray(remote)){
    const out=[];[...local,...remote].forEach(v=>{const sig=typeof v==='string'?v:JSON.stringify(v);if(!out.some(x=>(typeof x==='string'?x:JSON.stringify(x))===sig))out.push(v);});return out;
  }
  if(typeof local==='object'&&typeof remote==='object'){
    const out={...remote};Object.keys(local).forEach(k=>{out[k]=k in remote?mergePreservingLocal(local[k],remote[k]):local[k];});return out;
  }
  return local;
}

/* ===== 三方合併（v47）=====
   v46 的「聯集合併」會讓刪除被還原：刪掉的項目、清空的欄位，會被雲端舊資料補回來。
   改成三方合併：記住「上次同步完成時的內容（base）」，再比較 本機／雲端 各自相對 base 改了什麼——
   只有一邊改就採用那一邊（包含刪除）；兩邊改不同項目就都保留；同一項目兩邊都改則以本機為準。 */
const SYNC_BASE_KEY='kyoto_sync_base_v1';
function getSyncBase(){try{return JSON.parse(localStorage.getItem(SYNC_BASE_KEY))||{};}catch(e){return {};}}
function setSyncBase(key,value){
  const b=getSyncBase();b[key]=value;
  try{localStorage.setItem(SYNC_BASE_KEY,JSON.stringify(b));}
  catch(e){delete b[key];try{localStorage.setItem(SYNC_BASE_KEY,JSON.stringify(b));}catch(_e){}}
}
function sameJSON(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function elemKey(e){return (e&&typeof e==='object'&&!Array.isArray(e)&&e.id!=null)?'id:'+e.id:'j:'+JSON.stringify(e);}
function threeWayMerge(base,local,remote){
  if(sameJSON(local,remote))return local;
  if(sameJSON(local,base))return remote;
  if(sameJSON(remote,base))return local;
  const isObj=v=>v&&typeof v==='object'&&!Array.isArray(v);
  if(Array.isArray(local)&&Array.isArray(remote)){
    const mapOf=arr=>{const m=new Map();(arr||[]).forEach(e=>m.set(elemKey(e),e));return m;};
    const bm=mapOf(Array.isArray(base)?base:[]),lm=mapOf(local),rm=mapOf(remote);
    const out=[],seen=new Set();
    const consider=k=>{
      if(seen.has(k))return;seen.add(k);
      const inB=bm.has(k),inL=lm.has(k),inR=rm.has(k);
      if(inL&&inR)out.push(threeWayMerge(bm.get(k),lm.get(k),rm.get(k)));
      else if(inL){if(!inB||!sameJSON(bm.get(k),lm.get(k)))out.push(lm.get(k));}
      else if(inR){if(!inB||!sameJSON(bm.get(k),rm.get(k)))out.push(rm.get(k));}
    };
    local.forEach(e=>consider(elemKey(e)));remote.forEach(e=>consider(elemKey(e)));
    return out;
  }
  if(isObj(local)&&isObj(remote)){
    const b=isObj(base)?base:{},out={};
    new Set([...Object.keys(local),...Object.keys(remote)]).forEach(k=>{
      const inL=k in local,inR=k in remote,inB=k in b;
      if(inL&&inR)out[k]=threeWayMerge(b[k],local[k],remote[k]);
      else if(inL){if(!inB||!sameJSON(b[k],local[k]))out[k]=local[k];}
      else if(inR){if(!inB||!sameJSON(b[k],remote[k]))out[k]=remote[k];}
    });
    return out;
  }
  return local;
}
function mergeForSync(key,local,remote){
  const base=getSyncBase()[key];
  const merged=(base===undefined)?mergePreservingLocal(local,remote):threeWayMerge(base,local,remote);
  return normalizeSyncValue(key,merged);
}

function stableItemId(prefix, parts){
  const text=parts.map(v=>String(v??'').trim().toLowerCase()).join('|');
  let h=2166136261;
  for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}
  return `${prefix}-${(h>>>0).toString(36)}`;
}
function mergeUniqueUrls(a,b){
  return [...new Set([...(Array.isArray(a)?a:[]),...(Array.isArray(b)?b:[])].filter(Boolean))];
}
function normalizeStructuredList(key,value){
  if(!Array.isArray(value)) return value;
  const map=new Map();
  value.forEach((raw,index)=>{
    if(!raw||typeof raw!=='object') return;
    const item={...raw};
    if(key==='kyoto_shop'){
      item.cat=item.cat||'supermarket';
      item.imgs=mergeUniqueUrls(item.imgs,item.img?[item.img]:[]);
      item.img=null;
      item.id=item.id||stableItemId('shop',[item.cat,item.name,item.location]);
    }else if(key==='kyoto_rules'){
      item.id=item.id||stableItemId('rule',[item.title,item.text]);
      item.imgs=mergeUniqueUrls(item.imgs,item.img?[item.img]:[]);
      item.img=null;
    }else if(key==='kyoto_docs'){
      item.id=item.id||stableItemId('doc',[item.ic,item.t,item.s]);
    }
    const fallback=`${key}-${index}`;
    const id=item.id||fallback;
    if(!map.has(id)){ map.set(id,item); return; }
    const prev=map.get(id);
    if(key==='kyoto_rules'){
      map.set(id,{...prev,...item,imgs:mergeUniqueUrls(prev.imgs,item.imgs),img:null});
    }else if(key==='kyoto_shop'){
      map.set(id,{...prev,...item,imgs:mergeUniqueUrls(prev.imgs,item.imgs),qty:Math.max(Number(prev.qty)||1,Number(item.qty)||1),checked:Boolean(prev.checked||item.checked)});
    }else{
      map.set(id,{...prev,...item,img:item.img||prev.img||null});
    }
  });
  return [...map.values()];
}
function normalizeSyncValue(key,value){
  return STRUCTURED_LIST_KEYS.has(key)?normalizeStructuredList(key,value):value;
}
function reportUploadError(err){
  const msg=friendlySyncError(err);
  if(/登入已過期/.test(msg)){
    if(confirm('⚠️ '+msg+'\n\n這台裝置上的資料都已經存好，不會遺失；重新整理後，請再重新做一次剛剛的操作。要現在重新整理嗎？'))location.reload();
    return;
  }
  alert('⚠️ '+msg+'\n'+String((err&&err.message)||err||''));
}
function overQuota(m){return /exceed_\w*quota|service for this project is restricted|HTTP 402/i.test(String(m&&m.message||m||''));}
function friendlySyncError(e){
  const msg=String(e&&e.message||e||'未知錯誤');
  if(overQuota(msg))return '雲端免費額度用完，暫停中';
  if(/Failed to fetch|NetworkError/i.test(msg)) return '無法連上雲端資料庫';
  if(/relation.*kyoto_sync.*does not exist|PGRST205/i.test(msg)) return '尚未建立 kyoto_sync 資料表';
  if(/row-level security|permission denied|42501/i.test(msg)) return 'Supabase 權限尚未設定';
  if(/Storage 尚未設定|Bucket not found/i.test(msg)) return '圖片雲端空間尚未設定';
  if(/Storage 上傳權限/i.test(msg)) return '圖片雲端上傳權限尚未設定';
  if(/quota|exceed/i.test(msg)) return '本機快取空間不足，但雲端同步仍會繼續';
  if(/already used|invalid refresh token/i.test(msg)) return '登入資訊過期，請重新整理頁面；剛剛的內容請重新操作一次。';
  if(/JWT|apikey|401|403/i.test(msg)) return 'Supabase 金鑰或權限錯誤';
  return msg.slice(0,80);
}
async function restGetRows(){
  await ensureAuthToken();
  const r=await fetch(`${SUPABASE_URL}/rest/v1/kyoto_sync?select=key,value,updated_at`,{headers:syncHeaders(),cache:'no-store'});
  const text=await r.text(); if(!r.ok) throw new Error(text||`HTTP ${r.status}`); return text?JSON.parse(text):[];
}
/* 省流量：平常只問「哪幾類有更新」，有變動的才下載內容 */
async function restGetChanged(){
  await ensureAuthToken();
  const get=async q=>{const r=await fetch(`${SUPABASE_URL}/rest/v1/kyoto_sync?${q}`,{headers:syncHeaders(),cache:'no-store'});const t=await r.text();if(!r.ok)throw new Error(t||`HTTP ${r.status}`);return t?JSON.parse(t):[];};
  const meta=getSyncMeta(),newer=(at,than)=>!than||Date.parse(at)>Date.parse(than);
  const keys=(await get('select=key,updated_at')).filter(r=>newer(r.updated_at,meta[r.key])&&newer(r.updated_at,deferredRemoteRows.get(r.key)?.updated_at)&&!Object.prototype.hasOwnProperty.call(cloudSync.pending,r.key)).map(r=>r.key);
  return keys.length?get(`select=key,value,updated_at&key=in.(${keys.map(k=>encodeURIComponent(`"${k}"`)).join(',')})`):[];
}
async function restGetRow(key){
  await ensureAuthToken();
  const r=await fetch(`${SUPABASE_URL}/rest/v1/kyoto_sync?key=eq.${encodeURIComponent(key)}&select=key,value,updated_at`,{headers:syncHeaders(),cache:'no-store'});
  const text=await r.text(); if(!r.ok) throw new Error(text||`HTTP ${r.status}`);
  const rows=text?JSON.parse(text):[]; return rows[0]||null;
}
/* 改為讓資料庫（而非各裝置的時鐘）決定 updated_at：
   1) 這裡不再送出用戶端時間，改由資料庫觸發器 kyoto_sync_touch_updated_at 蓋掉；
   2) 用 return=representation 讀回資料庫真正寫入的 updated_at，回傳給呼叫端記錄，
   避免手機時鐘不準（快、慢或時區設定錯誤）造成「明明比較新卻被判定成舊資料而被覆蓋／消失」。
   舊的 updatedAt 參數仍接受，但只作為找不到觸發器時的備援，不影響有安裝 SUPABASE_SETUP.sql 的家人。 */
async function restUpsert(key,valueObj,updatedAt){
  await ensureAuthToken();
  const r=await fetch(`${SUPABASE_URL}/rest/v1/kyoto_sync?on_conflict=key&select=key,updated_at`,{method:'POST',headers:syncHeaders({'Prefer':'resolution=merge-duplicates,return=representation'}),body:JSON.stringify({key,value:JSON.stringify(valueObj),updated_at:updatedAt||new Date().toISOString()})});
  const text=await r.text(); if(!r.ok) throw new Error(text||`HTTP ${r.status}`);
  const rows=text?JSON.parse(text):[];
  return rows[0]?.updated_at || updatedAt || new Date().toISOString();
}
async function initCloudSync(){
  updateSyncStatus(null,'connecting');
  try{
    cloudSync.enabled=true;
    await reconcileInitialCloudData();
    cloudSync.ready=true; cloudSync.lastError=null; updateSyncStatus();
    clearInterval(cloudSync.pollTimer); cloudSync.pollTimer=setInterval(pollCloudChanges,20000);
  }catch(e){cloudSync.enabled=false;cloudSync.lastError=e;console.error('家人同步初始化失敗：',e);updateSyncStatus(e);throw e;}
}
/* 開啟網站時的第一次對帳。
   舊版邏輯是「時間比較新的整包蓋掉舊的」，只要某台裝置離線編輯過、或系統時間不準，
   就可能讓一整個分類（例如所有筆記、所有自訂景點）被另一台裝置的舊資料整包蓋掉，
   使用者會覺得「資料同步後消失了」。
   新版一律採用「合併」而非「整包覆蓋」：物件／陣列類的資料會把本機與雲端內容聯集起來，
   再把合併結果同時寫回本機與雲端，兩邊就會收斂成同一份、且不會平白遺失任一邊獨有的內容。
   時間戳也一律以資料庫寫回的時間為準，不再用各裝置自己的時鐘互相比較。 */
async function reconcileInitialCloudData(){
  const rows=await restGetRows();
  const remoteMap=new Map(rows.map(r=>[r.key,r]));
  for(const key of SYNC_KEYS){
    const remote=remoteMap.get(key);
    const localRaw=localStorage.getItem(key);
    let localValue=null, remoteValue=null;
    try{ if(localRaw!=null) localValue=JSON.parse(localRaw); }catch(e){}
    try{ if(remote) remoteValue=JSON.parse(remote.value); }catch(e){}

    if(MEDIA_SYNC_KEYS.has(key)){
      const progress={done:0,total:0};
      if(localValue!=null) localValue=await migrateMediaTree(localValue,`legacy/local/${key}`,progress);
      if(remoteValue!=null) remoteValue=await migrateMediaTree(remoteValue,`legacy/cloud/${key}`,progress);
    }

    let merged;
    if(localValue!=null && remoteValue!=null) merged=mergeForSync(key,localValue,remoteValue);
    else if(localValue!=null) merged=normalizeSyncValue(key,localValue);
    else if(remoteValue!=null) merged=normalizeSyncValue(key,remoteValue);
    else continue;

    cloudSync.applyingRemote=true;
    try{ replaceLocalJson(key,merged); applyStoreUpdate(key,JSON.stringify(merged)); }
    finally{ cloudSync.applyingRemote=false; }
    try{
      /* 和雲端一樣就不用再寫一次，否則每次開網站都會害家人的手機全部重新下載 */
      if(remote&&remoteValue!=null&&stableStr(merged)===stableStr(JSON.parse(remote.value))){setSyncMeta(key,remote.updated_at);setSyncBase(key,merged);continue;}
      const serverTime=await restUpsert(key,merged);
      setSyncMeta(key,serverTime);setSyncBase(key,merged);
    }catch(e){console.warn("初次同步寫入失敗",key,e);throw e;}
  }
}

document.addEventListener('visibilitychange',()=>{if(!document.hidden&&cloudSync.ready)pollCloudChanges();});
async function pollCloudChanges(){
  if(!navigator.onLine||cloudSync.applyingRemote||document.hidden)return; /* 畫面沒開著就不查 */
  try{const rows=await restGetChanged();rows.forEach(r=>applyRemoteRow(r));cloudSync.lastError=null;cloudSync.lastOk=Date.now();updateSyncStatus();}
  catch(e){cloudSync.lastError=e;updateSyncStatus(e);}
}

/* 背景同步不得打斷任何正在輸入的表單。
   遠端資料會先排隊，等輸入框失焦後再一次套用。 */
const deferredRemoteRows = new Map();
let deferredRemoteTimer = null;
function isUserEditingForm(){
  const a=document.activeElement;
  if(!a) return false;
  if(a.matches && a.matches('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, [contenteditable="true"]')) return true;
  return false;
}
/* 除了「目前正聚焦」的欄位外，任何還開著、尚未送出的表單（例如「評論與資訊」新增框、
   景點編輯框、打包清單新增框）也算「使用者正在編輯」，即使手機鍵盤造成短暫失焦，
   也不能被背景同步強制重繪清空。 */
function isAnyComposerOpen(){
  if(isUserEditingForm()) return true;
  if(document.querySelector('.note-edit-area[style*="display: block"], .note-edit-area[style*="display:block"]')) return true;
  if(document.querySelector('[id^="spot-edit-short-"], [id^="spot-edit-full-"], .transport-extra-form:focus-within')) return true;
  if(document.getElementById('spotEditModal')?.classList.contains('active')) return true;
  if(document.getElementById('formModal')||document.getElementById('photoPosModal')||document.getElementById('mamaModal')) return true;
  if(typeof isPackComposerEditing==='function' && isPackComposerEditing()) return true;
  return false;
}
function queueRemoteRow(row){
  if(!row||!row.key)return;
  const prev=deferredRemoteRows.get(row.key);
  if(!prev || Date.parse(prev.updated_at||0)<=Date.parse(row.updated_at||0)) deferredRemoteRows.set(row.key,row);
}
function flushDeferredRemoteRows(){
  clearTimeout(deferredRemoteTimer);
  deferredRemoteTimer=setTimeout(()=>{
    if(isAnyComposerOpen()||!deferredRemoteRows.size)return;
    const rows=[...deferredRemoteRows.values()];
    deferredRemoteRows.clear();
    rows.forEach(r=>applyRemoteRow(r,true));
  },280);
}
document.addEventListener('focusout',flushDeferredRemoteRows,true);
document.addEventListener('keydown',e=>{if(e.key==='Escape')flushDeferredRemoteRows();},true);

function applyRemoteRow(row, forceApply=false){
  if(!row||typeof row.value==='undefined')return;
  if(!forceApply && isAnyComposerOpen()){ queueRemoteRow(row); return; }
  if(cloudSync.pending&&Object.prototype.hasOwnProperty.call(cloudSync.pending,row.key))return; /* 本機有尚未送出的變更，等推送時再合併 */
  const rt=row.updated_at||new Date().toISOString(), lt=getSyncMeta()[row.key];
  /* 用 >= 而非 >：自己剛推送出去、又被下一次輪詢讀回來的「回聲」時間戳會完全相同，
     不需要（也不應該）再觸發一次整區重繪。 */
  if(lt&&Date.parse(lt)>=Date.parse(rt))return;
  let pushBack=null;
  cloudSync.applyingRemote=true;
  try{
    let remote;try{remote=JSON.parse(row.value);}catch(e){remote=null;}
    if(remote==null)return; /* 雲端內容壞掉／空白時，絕不拿來覆蓋本機資料 */
    const remoteN=normalizeSyncValue(row.key,remote);
    let value=remoteN;
    /* v76：本機若有「還沒同步上去」的變更（和上次同步完成時的內容不同），
       先和雲端版本合併，再把合併結果送回雲端，而不是直接用雲端版本整包蓋掉。 */
    const local=localValueForKey(row.key);
    if(local!=null){
      const localN=normalizeSyncValue(row.key,local),base=getSyncBase()[row.key];
      if(!sameJSON(localN,base)&&!sameJSON(localN,remoteN)){
        value=mergeForSync(row.key,localN,remoteN);
        if(!sameJSON(value,remoteN))pushBack=value;
      }
    }
    replaceLocalJson(row.key,value);setSyncMeta(row.key,rt);setSyncBase(row.key,remoteN);applyStoreUpdate(row.key,JSON.stringify(value));
  }catch(e){console.error('套用家人資料失敗',e);pushBack=null;}finally{cloudSync.applyingRemote=false;}
  if(pushBack)scheduleCloudPush(row.key,pushBack);
}
/* 若目前有任何未送出的編輯表單開著，先記下「稍後要重繪」，
   等表單關閉／送出後再統一補畫一次，避免蓋掉使用者還沒儲存的內容。 */
window._dayRemoteRenderPending = false;
function safeRenderDayContent(){
  if(isAnyComposerOpen()){ window._dayRemoteRenderPending=true; return; }
  window._dayRemoteRenderPending=false;
  if(typeof renderDayContent==='function') renderDayContent();
}
function flushPendingDayRender(){
  if(window._dayRemoteRenderPending && !isAnyComposerOpen()){
    window._dayRemoteRenderPending=false;
    if(typeof renderDayContent==='function') renderDayContent();
  }
}
function applyStoreUpdate(key,jsonStr){
  let parsed;try{parsed=JSON.parse(jsonStr);}catch(e){return;}
  switch(key){case'kyoto_notes':notesStore=parsed;break;case'kyoto_info_overrides':infoOverrideStore=parsed||{};break;case'kyoto_field_overrides':fieldOverrideStore=parsed||{};break;case'kyoto_photos':photoStore=parsed;break;case'kyoto_covers':coverStore=parsed;break;case'kyoto_custom_spots':customSpotsStore=parsed;break;case'kyoto_order':orderStore=parsed;break;case'kyoto_block_order':blockOrderStore=parsed;break;case'kyoto_route_maps':routeMapStore=parsed;break;case'kyoto_transport_extras':transportExtrasStore=parsed||{};break;case'kyoto_foliage_maps':foliageMapStore=Array.isArray(parsed)?parsed:[];renderFoliageMaps();return;case'kyoto_pack':packData=migratePackCategoryNames(parsed);window._packLive=packData;if(isPackComposerEditing()){window._packRemoteRenderPending=true;}else{renderPackList();}return;case'kyoto_shop':shopData=normalizeStructuredList('kyoto_shop',parsed);renderShopList();return;case'kyoto_rules':rulesData=normalizeStructuredList('kyoto_rules',parsed);renderRulesList();return;case'kyoto_todos':todoData=normalizeStructuredList('kyoto_todos',parsed);renderTodos();return;case'kyoto_timeline':timelineStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_reviews':reviewStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_docs':docsData=mergeDocsWithDefaults(parsed);persistDocs();renderDocsList();return;case'kyoto_transport_cards':transportCardsData=normalizeStructuredList('kyoto_transport_cards',parsed);renderTransportCards();return;case'kyoto_eatshop':eatShopStore=normalizeStructuredList('kyoto_eatshop',parsed);if(typeof activeDay==='string')renderDayContent();return;case'kyoto_photo_pos':photoPosStore=parsed||{};safeRenderDayContent();return;case'kyoto_marks':marksStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};renderMarksBar();safeRenderDayContent();return;case'kyoto_livelinks':liveData=normalizeStructuredList('kyoto_livelinks',parsed);renderLive();return;case'kyoto_surprises':surprisesData=normalizeStructuredList('kyoto_surprises',parsed);renderSurpriseAdmin();return;case'kyoto_tips_seen':tipsSeen=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};return;case'kyoto_place_pos':placePosStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};if(typeof activeDay==='string')safeRenderDayContent();return;case'kyoto_sub_spots':subSpotStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_eat_area_custom':eatAreaCustom=Array.isArray(parsed)?parsed:[];safeRenderDayContent();return;case'kyoto_spot_day':spotDayStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};renderDayChips();safeRenderDayContent();return;case'kyoto_eat_area_order':eatAreaOrder=Array.isArray(parsed)?parsed:[];safeRenderDayContent();return;case'kyoto_transport_custom':transportCustomStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_detail_covers':detailCoverStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_hidden_orig':hiddenOrigStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_eat_plan':eatPlanStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};safeRenderDayContent();return;case'kyoto_eat_area':eatAreaStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};if(typeof activeDay==='string')safeRenderDayContent();return;case'kyoto_mama':mamaStore=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?parsed:{};refreshMamaButtons(null);if(document.getElementById('mamaModal'))renderMamaList();return;case'kyoto_hidden_fixed_spots':hiddenFixedSpotsStore=parsed||{};safeRenderDayContent();if(typeof updateSpotCount==='function')updateSpotCount();return;default:return;}
  safeRenderDayContent();if(typeof updateSpotCount==='function')updateSpotCount();
}
function scheduleCloudPush(key,valueObj){
  /* 注意：這裡不再提前把 syncMeta 設成「現在」的用戶端時間。
     舊版一按下編輯就先寫入本機時間戳，若這台裝置的時鐘比家人的快，
     之後家人真正較新的更新反而會被誤判成「比較舊」而被忽略，
     於是這台裝置就會停在自己剛剛的版本、看起來跟家人的不一樣。
     現在改成：真正寫入資料庫成功、拿到資料庫回傳的時間後，才更新 syncMeta（見 flushCloudPush）。 */
  if(!cloudSync.enabled||cloudSync.applyingRemote)return;
  cloudSync.pending[key]=valueObj;
  clearTimeout(cloudSync.timer);cloudSync.timer=setTimeout(flushCloudPush,700);updateSyncStatus(null,'saving');
}
async function flushCloudPush(){
  if(cloudSync.flushing){clearTimeout(cloudSync.timer);cloudSync.timer=setTimeout(flushCloudPush,800);return;}
  const entries=Object.entries(cloudSync.pending);cloudSync.pending={};
  if(!entries.length)return;
  cloudSync.flushing=true;
  try{
  for(let ei=0;ei<entries.length;ei++){const[key,localSnapshot]=entries[ei];
    try{
      /* 推送前先讀一次雲端目前的版本，和這台裝置要送出的內容做合併（聯集），
         而不是直接整包覆蓋過去。這樣就算家人在你按下儲存前的一兩秒內，
         剛好也改了同一分類裡的「不同項目」，兩邊的變更都會保留，
         不會有一邊的資料在同步後憑空消失。 */
      let mergedValue=localSnapshot;
      /* v76：讀不到雲端目前版本時不再「直接用本機版本蓋過去」（那樣可能把家人剛加的資料蓋掉），
         改成整批保留、稍後自動重試。 */
      const remoteRow=await restGetRow(key);
      if(remoteRow){
        let remoteValue=null; try{remoteValue=JSON.parse(remoteRow.value);}catch(e){}
        if(remoteValue!=null) mergedValue=mergeForSync(key,localSnapshot,remoteValue);
      }
      const serverTime=await restUpsert(key,mergedValue);
      if(staleLocal.has(key)&&!Object.prototype.hasOwnProperty.call(cloudSync.pending,key)){replaceLocalJson(key,mergedValue);staleLocal.delete(key);}
      if(JSON.stringify(mergedValue)!==JSON.stringify(localSnapshot)){
        /* 合併後比本機原本的內容多了家人那邊的東西，寫回本機讓這台裝置也看得到 */
        cloudSync.applyingRemote=true;
        try{ replaceLocalJson(key,mergedValue); applyStoreUpdate(key,JSON.stringify(mergedValue)); }
        finally{ cloudSync.applyingRemote=false; }
      }
      setSyncMeta(key,serverTime);setSyncBase(key,mergedValue);
      cloudSync.lastError=null;
    }catch(e){
      cloudSync.lastError=e;console.error('同步寫入失敗',e);updateSyncStatus(e);
      /* v76：寫入失敗（離線、網路不穩、登入過期）時，把這一筆與後面還沒送出的全部放回待送清單，
         之後自動重試；期間背景輪詢不會用雲端舊資料蓋掉這些尚未送出的變更。 */
      entries.slice(ei).forEach(([k,v])=>{if(!Object.prototype.hasOwnProperty.call(cloudSync.pending,k))cloudSync.pending[k]=v;});
      cloudSync.retryDelay=Math.min((cloudSync.retryDelay||2500)*2,60000);
      clearTimeout(cloudSync.timer);cloudSync.timer=setTimeout(flushCloudPush,cloudSync.retryDelay);
      return;
    }
  }
  }finally{cloudSync.flushing=false;}
  cloudSync.retryDelay=0;
  cloudSync.lastOk=Date.now();updateSyncStatus();setTimeout(pollCloudChanges,500);
}
function hasPendingCloudPush(){return Object.keys(cloudSync.pending||{}).length>0;}
/* 切到背景、關閉 App 或恢復網路時，馬上把還沒送出的變更送出去 */
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&cloudSync.enabled&&hasPendingCloudPush()){clearTimeout(cloudSync.timer);flushCloudPush();}});
window.addEventListener('pagehide',()=>{if(cloudSync.enabled&&hasPendingCloudPush()){clearTimeout(cloudSync.timer);flushCloudPush();}});
window.addEventListener('online',()=>{if(cloudSync.enabled&&hasPendingCloudPush()){cloudSync.retryDelay=0;clearTimeout(cloudSync.timer);cloudSync.timer=setTimeout(flushCloudPush,800);}});
function updateSyncStatus(err,state){
  const el=document.getElementById('cloudSyncStatus');if(!el)return;el.style.display='inline-flex';el.classList.toggle('sync-error',!!err);el.classList.toggle('sync-saving',state==='saving'||state==='connecting');
  if(err){el.textContent='⚠️ '+friendlySyncError(err);el.title=String(err&&err.message||err);}
  else if(state==='connecting')el.textContent='☁️ 連線中';else if(state==='saving')el.textContent='☁️ 同步中';else el.textContent='☁️ 已同步';
}
/* ============ HEADER IMAGES ============ */
const headerBgs = [
  {url:"https://caede-kyoto.com/wp/wp-content/uploads/2018/11/%E6%9D%B1%E5%AF%BA%E3%81%AE%E7%B4%85%E8%91%89%E3%80%80%E5%A4%9C%E6%99%AF.jpg", pos:'center 50%'},
  {url:"https://souda-kyoto.jp/blog/pknb6o0000007ogc-img/ogp.jpg", pos:'center 50%'},
  {url:"https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQBPtfFM6kQwqbDkxpbj4Hh5wZRXg_FqIcCwCuUuVmXVfYBLpr_CxeUppSX&s=10", pos:'center 50%'},
  {url:"https://res.klook.com/image/upload/activities/mrjn0ysimpxxnbhjlctx.jpg", pos:'center 50%'},
  {url:"https://tripper.tw/wp-content/uploads/%E8%A5%BF%E6%9C%AC%E9%A1%98%E5%AF%BA%E9%8A%80%E6%9D%8F01.jpg", pos:'center 50%'}
];
/* 標頭改用專屬插畫（images/header.webp），不再隨機載入外部圖片 */

function loadLocalMap(e){
  const f = e.target.files[0];
  if(f){
    document.getElementById('handDrawnMapImg').src = URL.createObjectURL(f);
    document.getElementById('handDrawnMapImg').style.display = 'block';
    document.getElementById('mapFallback').style.display = 'none';
  }
}

/* ============ DATA ============ */
const CAT_SCRIM={food:'92,42,20',attraction:'24,52,44',shopping:'78,68,18',hotel:'58,36,84',activity:'22,62,34',transport:'22,54,68'};
const CAT = {
  food:{label:'美食', cls:'cat-food', emoji:'🍽️'},
  activity:{label:'活動／步道', cls:'cat-activity', emoji:'🥾'},
  shopping:{label:'購物', cls:'cat-shopping', emoji:'🛍️'},
  attraction:{label:'景點', cls:'cat-attraction', emoji:'🏞️'},
  hotel:{label:'住宿', cls:'cat-hotel', emoji:'🏨'},
  transport:{label:'交通', cls:'cat-transport', emoji:'✈️'},
};

function S(name, cat, desc, opts={}){
  return Object.assign({name, cat, desc, tags:[], park:null, tip:null, dur:null, note:null, link:null, linkLabel:'查看網頁', img:null, hours:null, docMap:null, customInfo:null, recDishes:null, fullDesc:null}, opts);
}

const days = [
{dayNum:"1",date:"11/27",weekday:"五",region:"啟程・抵達京都",enRegion:"KIX \u2192 Kyoto Station",drive:"🚆 HARUKA 約 75–90 分鐘",title:"入洛日和",dayDesc:"楓都初章・京都駅前的暖色序曲",wear:"長袖內層＋毛衣／刷毛＋薄羽絨",weatherIco:"🍁",spots:[
    S("08:05 TPE → 11:35 KIX","transport","08:05 桃園起飛，11:35 抵達關西機場。",{dur:"約3.5小時",fullDesc:"抵達後依序完成入境、領取行李與交通票券，避免在抵達日安排跨區景點。",img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("HARUKA特急","transport","由關西機場直達京都站，是攜帶行李時最省力的選擇。",{dur:"約75–90分鐘",fullDesc:"建議預留入境與購票時間；抵達京都後先至 Richmond Hotel 寄放行李，再開始輕鬆散步。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("京都站周邊","attraction","Porta、伊勢丹與車站建築都適合抵達日下午慢慢逛。",{tags:["輕鬆"],fullDesc:"抵達日以熟悉車站動線、購買飲水與補給為主，不建議再拉去醍醐寺。",img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("東福寺","attraction","已預約：夜間貸切 17:30 入場（成人 4 位）。",{tags:["已預約","夜間貸切"],dur:"約60–90分鐘",fullDesc:"抵達日傍晚的夜間貸切，17:30 入場。下午先到飯店寄放行李、休息，17:00 前後從京都站出發。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("Richmond Hotel 京都站","hotel","第一晚與最後一晚住宿，方便搭乘機場交通與寄放行李。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("京豆富不二乃","food","京都站內的豆腐料理選擇。",{tags:["京都料理"],img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("名代とんかつ かつくら","food","適合抵達日快速且有飽足感的炸豬排。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("京都鶏白湯そば 純","food","京都站周邊快速麵食備案。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"2",date:"11/28",weekday:"六",region:"紅葉機動日・四選一",enRegion:"Ohara / Takao / Kurama / Oharano",drive:"🚌 依紅葉與天氣選一條路線",title:"楓信未定",dayDesc:"山里錦秋・四境擇一的紅葉物語",wear:"山區加圍巾、手套、厚襪與防風外套",weatherIco:"🍂",spots:[
    S("三千院＋大原散步","attraction","適合想看苔庭、落葉與安靜村落的低至中強度版本。",{tags:["方案A","最悠閒"],dur:"半日至一日",fullDesc:"大原路線步調最慢，適合紅葉已進入落葉期或前一日移動疲累時選擇。可圍繞三千院與村落散步，不必塞滿寺院。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("高雄：神護寺＋西明寺","attraction","紅葉密度高，但階梯與移動強度較高。",{tags:["方案B","紅葉密度"],dur:"約5–7小時",fullDesc:"以神護寺與西明寺為主，高山寺只在時間與體力充足時加入。若紅葉仍在見頃，這條路線最有季節感。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("鞍馬寺（貴船視體力）","activity","晴朗時適合山林散步；是否翻山至貴船現場決定。",{tags:["方案C","山林"],dur:"約4–7小時",fullDesc:"不預設一定完成鞍馬到貴船的完整健行。路況濕滑、天色轉暗或體力不足時，原路折返即可。",img:"https://images.unsplash.com/photo-1545569341-9eb8b30979d9?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("Daiwa Roynet Hotel 烏丸四條","hotel","連住兩晚，方便回飯店休息與逛烏丸、河原町。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("新風館＋LE LABO","shopping","晚間回市區後的輕鬆逛街組合。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("京都天ぷら天天天","food","正式晚餐候選，建議事先訂位。",{tags:["預約"],img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("京の焼肉処 弘","food","京都燒肉晚餐候選。",{tags:["預約"],img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("空蟬亭","food","晚餐候選，依訂位與當日動線安排。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"3",date:"11/29",weekday:"日",region:"東山・紅葉星期日輕量版",enRegion:"Eikando \u2192 Nanzenji \u2192 Shinnyodo",drive:"🚇 市區大眾運輸＋步行",title:"東山有秋",dayDesc:"東山錦繡・古寺與庭園的秋日長卷",wear:"好走鞋＋可穿脫保暖層",weatherIco:"🍁",spots:[
    S("真如堂","attraction","午餐後由岡崎北上，與相鄰的金戒光明寺一起收尾。",{tags:["午後"],dur:"約60分鐘",fullDesc:"真如堂排在午餐之後；欣賞本堂、三重塔與楓林後，沿寺域南側小路步行到金戒光明寺，不必再搭車。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("永觀堂","attraction","晨間貸切第一站，在開門人潮湧入前慢慢看。",{tags:["必看","晨間貸切"],dur:"約60–90分鐘",fullDesc:"這天以永觀堂晨間貸切開場，在一般開門前的安靜時段參觀，是整天最重要的一站。最後入場 08:30，遲到就不能進；建議 07:45 前後抵達。以 08:30 前入場的人，09:00 一般開放後可以繼續留在寺內（出去就不能再進），堂內與秋季寺寶展 09:00 後才能看。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("南禪寺","attraction","以三門、水路閣與院內散步收尾。",{dur:"約60分鐘",fullDesc:"南禪寺腹地較開闊，適合在永觀堂後舒緩人潮壓力。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("天授庵／無鄰菴二選一","attraction","依預約、人潮與體力只加一座庭園。",{tags:["機動"],fullDesc:"兩者不必都去。若當天已疲累，直接回岡崎、四條或河原町休息逛街。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("DRAGON BURGER","food","東山一帶用餐候選。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("祇園辻利","food","抹茶甜點休息站。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("BAL・Kyoto LOFT・KIDDY LAND","shopping","下午回河原町後再選擇逛街。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("SOU・SOU 一条街","shopping","京都服飾與設計品牌集中區。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"4",date:"11/30",weekday:"一",region:"修學院 → 宇治 → 奈良",enRegion:"Northern Kyoto \u2192 Uji \u2192 Nara",drive:"🚆 大眾運輸跨城移動",title:"茶里鹿影",dayDesc:"洛北茶旅・由修學院走向宇治奈良",wear:"洋蔥式穿搭，行李移動日以輕便為主",weatherIco:"🍵",spots:[
    S("詩仙堂・圓光寺・曼殊院三選二","attraction","上午不要貪多，依紅葉與開門時間選兩處。",{tags:["三選二"],dur:"約3小時",fullDesc:"三座寺院位置相近但仍需步行與轉乘，選兩處才能維持慢旅節奏。修學院離宮若要去需事前預約，且會取代其中一部分行程。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("平等院","attraction","宇治核心景點，安排午後參觀。",{tags:["宇治核心"],dur:"約60–90分鐘",fullDesc:"搭配宇治川散步，不把宇治只當轉車點。旺季若鳳翔館需排隊，保留彈性。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("宇治川＋宇治上神社","attraction","以河岸步行串接兩岸景點。",{dur:"約60分鐘",fullDesc:"河岸氣氛舒適，可依時間增加宇治上神社；避免為了打卡頻繁往返。",img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("興聖寺（機動）","attraction","若時間充足再走琴坂與寺院。",{tags:["可刪"],fullDesc:"宇治至少留三小時，但若前段延誤，興聖寺優先刪除，確保傍晚順利抵達奈良。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("辻利兵衛本店","food","宇治甜點候選。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("クウネルノツヅキ","food","宇治咖啡甜點備案。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("奈良大和魯內飯店","hotel","奈良住宿，晚餐以飯店附近為主。",{img:"https://images.unsplash.com/photo-1584545284372-f22510eb7c26?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"5",date:"12/1",weekday:"二",region:"奈良 → 龜岡 → 保津川／嵐山",enRegion:"Nara \u2192 Kameoka \u2192 Arashiyama",drive:"🚗 奈良取車後前往龜岡",title:"一川嵐色",dayDesc:"川舟嵐影・保津川與嵯峨野的一日",wear:"船上體感冷：防風外套、圍巾、手套",weatherIco:"🚣",spots:[
    S("奈良公園・浮見堂・飛火野","attraction","清晨選一至兩處散步，避開晚一點的人潮。",{tags:["清晨"],dur:"約60–90分鐘",fullDesc:"退房與取車前的輕量行程，不延伸到過多寺院。",img:"https://images.unsplash.com/photo-1584545284372-f22510eb7c26?auto=format&fit=crop&w=1200&q=82"}),
    S("保津川漂流（天氣好版）","activity","依完成取車與抵達龜岡的實際時間預約船班，不再固定趕 11:00。",{tags:["晴天版"],dur:"約2小時",fullDesc:"奈良退房取車後前往龜岡飯店停車寄物，再依已預約且留有緩衝的船班前往乘船處。漂流是當日主體，抵達嵐山後只安排兩個重點；若無法銜接就切換 JR 雨風版。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82",tip:"出發前確認營運、風況、水位與報到時間；船上長時間吹風，務必加強保暖。"}),
    S("JR 嵯峨嵐山（雨風版）","transport","天候不適合漂流時，從龜岡搭 JR 往返嵐山。",{tags:["備案"],fullDesc:"JR 版可把時間留給天龍寺、竹林與一至兩座寺院，但仍不建議塞滿整個嵐山。",img:"https://images.unsplash.com/photo-1545569341-9eb8b30979d9?auto=format&fit=crop&w=1200&q=82"}),
    S("天龍寺","attraction","兩個嵐山重點之一。",{dur:"約60分鐘",fullDesc:"無論漂流版或 JR 版都優先保留；抵達較晚時注意停止入場時間。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("常寂光寺／寶筐院二選一","attraction","下午第二個紅葉重點，依當時紅葉與人潮決定。",{tags:["二選一"],fullDesc:"漂流版只再選一座；JR 版若時間多，可把二尊院列為額外備選。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("Route Inn 龜岡","hotel","車停飯店、行李寄放，輕裝前往保津川與嵐山。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("嵐山商店街","shopping","午餐、咖啡與伴手禮簡單安排，不特別追排隊名店。",{img:"https://images.unsplash.com/photo-1545569341-9eb8b30979d9?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"6",date:"12/2",weekday:"三",region:"龜岡 → 南丹 → 綾部 → 京丹後",enRegion:"Kameoka \u2192 Nantan \u2192 Ayabe \u2192 Kyotango",drive:"🚗 約 150 km／分段慢行",title:"山盡見海",dayDesc:"丹波晚楓・穿越山寺奔向日本海",wear:"山區與丹後加強防風保暖",weatherIco:"🚗",spots:[
    S("玉寶山 龍穩寺","attraction","可能遇到晚楓或落葉紅毯，是此日季節重點。",{tags:["晚楓"],dur:"約60分鐘",fullDesc:"是否仍有紅葉依當年進度而定；即使落葉，參道與山寺氛圍仍適合慢慢散步。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("大本本部 梅松苑","attraction","綾部的重要園區與建築群。",{dur:"約60分鐘",fullDesc:"作為南丹到京丹後途中停靠點，參觀後在綾部簡單午餐，不再增加遠繞景點。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("綾部午餐","food","以順路、停車方便為優先。",{tags:["簡單吃"],fullDesc:"這天的目標是準時抵達京丹後旅館，午餐不追排隊名店。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("シーサイド佐竹","hotel","海邊溫泉旅館，約 15:00 入住並在旅館享用晚餐。",{tags:["旅館晚餐"],img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"7",date:"12/3",weekday:"四",region:"京丹後海岸・旅館休息日",enRegion:"Kyotango Coast",drive:"🚗 海岸短距離移動",title:"海辺無事",dayDesc:"潮騷慢泊・丹後海岸的靜謐休日",wear:"海風強，羽絨或防風外套＋帽子",weatherIco:"🌊",spots:[
    S("立岩＋後ヶ濱海岸","attraction","晴天版的海岸主景。",{tags:["晴天版"],dur:"約60–90分鐘",fullDesc:"天氣晴朗、能見度佳時優先。海邊風大，不需在單點停留過久。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("道之驛 てんきてんき丹後","shopping","海岸途中休息、伴手禮與天候備案。",{tags:["雨天可去"],fullDesc:"晴天可與立岩串接；雨天則作為室內停留與補給點。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("琴引濱＋網野咖啡","attraction","順路版，適合不想往返太多海岸點時。",{tags:["順路版"],fullDesc:"選琴引濱後就搭配網野午餐或咖啡，不再往立岩方向硬繞。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("雨天版：午餐＋道之驛＋咖啡","food","大雨或強風時取消海岸久留。",{tags:["雨天版"],fullDesc:"把時間留給午餐、採買與旅館設施，15:00 準時入住。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("HOTEL＆湖邸 艸花","hotel","15:00 入住，這日把旅館本身當作行程。",{tags:["慢旅"],img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("間人／網野午餐","food","依當天海岸動線選擇，不為餐廳大幅繞路。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"8",date:"12/4",weekday:"五",region:"京丹後 → 天橋立 → 舞鶴",enRegion:"Kyotango \u2192 Amanohashidate \u2192 Maizuru",drive:"🚗 約 70 km",title:"橋立暮景",dayDesc:"海之京都・天橋立與舞鶴之夜",wear:"防風保暖，纜車與展望台體感更冷",weatherIco:"🌉",spots:[
    S("金剛院","attraction","舞鶴山間古寺，12/5 早上的第一站。",{dur:"約60分鐘",fullDesc:"原本排在 12/4，但那天旅館住到退房時間才出發，所以改到 12/5 早上：08:30 從西舞鶴出發，09:00 開門時抵達，人少又安靜。之後再去五老天空塔、紅磚公園。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("府中側：籠神社＋傘松公園","attraction","已搭過 View Land 時選這岸。",{tags:["方案A"],dur:"約2–3小時",fullDesc:"以籠神社與傘松公園為主，不做沙洲完整徒步或繞行。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("文珠側：View Land＋智恩寺","attraction","未看過飛龍觀時選這岸。",{tags:["方案B"],dur:"約2–3小時",fullDesc:"View Land、智恩寺與沙洲前段即可；天橋立只選一岸。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("天橋立午餐","food","依選擇的岸就近用餐。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("Route Inn 西舞鶴","hotel","傍晚入住，晚餐於西舞鶴安排。",{img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"9",date:"12/5",weekday:"六",region:"舞鶴 → 京都",enRegion:"Maizuru \u2192 Kyoto",drive:"🚗 上午舞鶴；下午回京都還車",title:"港町別章",dayDesc:"港町餘韻・舞鶴紅磚與灣景之晨",wear:"展望台風大；回京都後可減少一層",weatherIco:"⚓",spots:[
    S("舞鶴港とれとれセンター","food","早上以海鮮市場早餐／早午餐開始。",{tags:["早餐"],dur:"約60–90分鐘",fullDesc:"先吃再逛，依當日營業攤位選擇，不需要刻意點太多。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("五老天空塔","attraction","俯瞰舞鶴灣的代表展望點。",{tags:["上午"],dur:"約60分鐘",fullDesc:"排在上午以提高能見度；若雲霧太濃，可縮短停留。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"}),
    S("舞鶴紅磚公園","attraction","港町歷史建築群，適合回京都前散步。",{dur:"約60–90分鐘",fullDesc:"作為舞鶴最後一站，結束後直接開車回京都還車。",img:"https://images.unsplash.com/photo-1500534314209-a25ddb2bd4297?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("Richmond Hotel 京都站","hotel","回到京都站住宿，方便隔日前往機場。",{img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("最後晚餐候選","food","京の焼肉処 弘、天天天、空蟬亭或かぼちゃのたね擇一。",{tags:["預約"],img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ]},
{dayNum:"10",date:"12/6",weekday:"日",region:"京都晚楓保險 → 關西機場",enRegion:"Kyoto \u2192 KIX \u2192 TPE",drive:"🚆 15:00 前由京都站前往 KIX",title:"餘白京都",dayDesc:"京洛惜別・銀杏晚楓與歸途",wear:"市區洋蔥式穿搭，機艙備薄外套",weatherIco:"✈️",spots:[
    S("西本願寺","attraction","京都站附近的晨間第一站。",{dur:"約45–60分鐘",fullDesc:"距京都站不遠，適合退房後開始；保持節奏，不延誤後續。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("京都御苑","attraction","作為 12 月初晚楓與銀杏保險。",{tags:["晚楓保險"],dur:"約60分鐘",fullDesc:"腹地大，選擇一段散步即可，不必完整繞行。",img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"}),
    S("下鴨神社＋糺之森","attraction","林蔭與晚楓氣氛，視時間保留。",{tags:["機動"],dur:"約60–90分鐘",fullDesc:"若前段延誤，縮短糺之森散步，務必 14:00 左右回京都站。",img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("19:00 KIX → 21:19 TPE","transport","19:00 關西機場起飛，21:19 抵達桃園。",{dur:"約3小時19分",fullDesc:"15:00 前從京都站出發，預留取行李、機場交通與報到時間。",img:"https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1200&q=82"})
  ],moreSpots:[
    S("イノダコーヒ本店","food","早餐候選，但不為排隊影響離境日節奏。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("まるき製パン所／fiveran","food","麵包外帶候選。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("Point Pour Point","food","甜點咖啡候選。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"}),
    S("ごちそう焼むすび おにまる","food","適合帶走的飯糰。",{img:"https://images.unsplash.com/photo-1528360983277-13d401cdc186?auto=format&fit=crop&w=1200&q=82"})
  ]}
];

/* v43｜依「京都交通明細｜4 人慢旅行版」整理的每日交通速查。 */
const transportPlans = [
  {summary:'KIX 搭 HARUKA 到京都站，先到飯店寄行李休息；傍晚 17:30 東福寺夜間貸切（已預約）。', alert:'東福寺夜間貸切 17:30–19:30（最晚 19:00 入場），在「草坂門」前集合；請 17:00 前後從飯店出發。HARUKA 建議搭 13:10–13:50 間的班次。', routeKey:'v88', routes:[
    {from:'KIX',to:'京都站',mode:'🚆 JR 特急 HARUKA',time:'75–85 分',note:'JR 關西機場站上車，免轉車；建議 13:10–13:50 間的班次'},
    {from:'京都站',to:'Richmond Hotel 京都站',mode:'🚶 步行',time:'5–10 分',note:'寄放行李或入住，休息到傍晚'},
    {from:'飯店',to:'東福寺',mode:'🚕 計程車',time:'10–15 分',note:'17:00 前後出發，行李箱留在飯店；接待地點在東福寺「草坂門」前，工作人員會在那裡等。約 ¥1,500–2,200。也可搭 JR 奈良線或京阪到東福寺站，步行約 10 分'},
    {from:'東福寺',to:'飯店（京都站周邊晚餐）',mode:'🚕 計程車',time:'10–15 分',note:'參觀到 19:30（最晚 19:00 入場）；結束後在京都站周邊晚餐再回飯店'}]},
  {summary:'大原／高雄／鞍馬・貴船／大原野四選一；在「今日時間表」選好方案，這裡會自動展開那條路線。', alert:'11/28 是週六紅葉旺季，山區巴士班次少又擠：提早出門，15:00–15:30 開始回程最安心。', choices:[
    {name:'A 大原（三千院・寶泉院・寂光院）',plan:'A',routes:[{from:'四條站 K09',to:'國際會館 K01',mode:'🚇 地下鐵烏丸線',time:'20–23 分',note:'08:00 出發'},{from:'國際會館',to:'大原',mode:'🚌 京都巴士 19 號',time:'25–40 分',note:'約 20–40 分一班；週六排隊人多，提早到站'},{from:'大原站',to:'三千院',mode:'🚶 步行',time:'10–15 分',note:'沿參道慢慢走上坡；寂光院在巴士站另一側，約 15–20 分'},{from:'國際會館',to:'三千院（備案）',mode:'🚕 計程車',time:'25–35 分',note:'巴士排太長時；約 ¥4,000–5,500／車。回程 15:40 搭巴士，約 17:00 回市區'}]},
    {name:'B 高雄（神護寺・西明寺・高山寺）',plan:'B',key:'choice-1-v96',routes:[{from:'四條烏丸',to:'高雄（山城高雄）',mode:'🚌 市巴士 8 號',time:'約 60 分',note:'07:45 搭車；班次少，先查時刻表。也可從京都站搭 JR 巴士（班次較多）'},{from:'山城高雄',to:'神護寺',mode:'🚶 步行',time:'15–20 分',note:'先下到清瀧川再爬約 350 階石階，慢慢走'},{from:'神護寺',to:'西明寺 → 高山寺',mode:'🚶 步行',time:'各約 15–30 分',note:'沿清瀧川散步到西明寺，午餐後再走到栂尾高山寺'},{from:'栂ノ尾',to:'京都市區',mode:'🚌 JR 巴士／市巴士 8 號',time:'50–70 分',note:'15:30 前後候車，約 17:00 回到市區'}]},
    {name:'C 鞍馬・貴船',plan:'C',key:'choice-2-v96',routes:[{from:'四條烏丸',to:'出町柳',mode:'🚕 計程車／京阪電車',time:'15–30 分',note:'08:00 出發；計程車約 ¥2,000–3,000／車，或走到祇園四條搭京阪'},{from:'出町柳',to:'鞍馬',mode:'🚆 叡山電車鞍馬線',time:'30–35 分',note:'免轉車；約 09:15 到鞍馬'},{from:'鞍馬寺',to:'貴船',mode:'🚶 山路（木之根道）',time:'約 1.5 小時',note:'上下坡多、樹根多，下雨或腿力不夠時改原路回鞍馬站搭車到貴船口'},{from:'貴船',to:'貴船口站',mode:'🚶 步行／🚌 京都巴士 33',time:'約 30 分／5 分',note:'15:00 往回走；巴士約 20–30 分一班'},{from:'貴船口',to:'出町柳 → 四條烏丸',mode:'🚆 叡山電車＋🚕',time:'約 60–90 分',note:'約 16:00 搭車，17:30 前後回飯店'}]},
    {name:'D 大原野（勝持寺・大原野神社・正法寺）',plan:'D',routes:[{from:'烏丸站',to:'東向日站',mode:'🚆 阪急京都線',time:'約 15 分',note:'08:30 出發；準急或普通車（特急不停東向日）'},{from:'東向日',to:'南春日町',mode:'🚌 阪急巴士',time:'約 20 分',note:'班次很少（約 1 小時 1–2 班），先查好時刻；錯過就搭計程車約 15 分'},{from:'南春日町',to:'勝持寺',mode:'🚶 步行',time:'約 20 分',note:'緩上坡；大原野神社、正法寺都在附近步行範圍'},{from:'南春日町',to:'東向日 → 烏丸',mode:'🚌 阪急巴士＋🚆 阪急',time:'約 60–90 分',note:'15:00 前後搭巴士，約 16:30 回市區'}]}]},
  {summary:'計程車直達永觀堂晨間貸切；南禪寺、天授庵、無鄰菴與午餐都在步行範圍，午後搭車上真如堂，步行到金戒光明寺。', alert:'永觀堂晨間貸切 08:00 開始、最晚 08:30 入場，遲到不能進！建議 07:20 從飯店出發，到「永觀堂會館」前集合。清晨巴士少、週日紅葉人潮多，前一晚先用 GO 預約計程車。', routeKey:'v79', routes:[
    {from:'飯店（烏丸四條）',to:'永觀堂',mode:'🚕 計程車',time:'20–30 分',note:'建議 07:20 出發、07:45–07:50 到「永觀堂會館」前（工作人員在那裡等）；08:00 開始，最晚 08:30 入場，開始後人多可能要排隊。約 ¥2,500–3,500／車'},
    {from:'永觀堂',to:'南禪寺',mode:'🚶 步行',time:'約 10 分',note:'想看堂內與秋季寺寶展的話，待到 09:00 後再出發（約 09:45）；沿鹿ヶ谷通往南，平路'},
    {from:'南禪寺',to:'天授庵',mode:'🚶 步行',time:'2–3 分',note:'就在三門南側'},
    {from:'天授庵',to:'無鄰菴',mode:'🚶 步行',time:'約 10 分',note:'經南禪寺參道、仁王門通往西'},
    {from:'無鄰菴',to:'午餐（南禪寺・岡崎）',mode:'🚶 步行',time:'5–10 分',note:'週日熱門店先訂位'},
    {from:'岡崎',to:'真如堂',mode:'🚕 計程車',time:'約 10 分',note:'上坡約 2 公里，搭車保留體力；約 ¥1,200–1,600'},
    {from:'真如堂',to:'金戒光明寺',mode:'🚶 步行',time:'5–10 分',note:'寺域南側小路相連，不必搭車'},
    {from:'金戒光明寺',to:'飯店（烏丸四條）',mode:'🚕 計程車',time:'20–30 分',note:'走到岡崎道或丸太町通較好叫車；約 ¥2,000–2,800'}]},
  {summary:'推薦：行李前一晚寄宅急便到奈良飯店，早上輕裝｜詩仙堂＋圓光寺 → 計程車到京都站 → JR 到宇治（午餐、平等院、宇治川）→ 傍晚到奈良。', alert:'沒寄宅急便的話：早上把行李寄放烏丸四條櫃檯，11:00 從圓光寺先回飯店拿行李（多約 45 分、計程車約 ¥3,300–4,800），再去京都站，到宇治約晚 45 分。', routeKey:'v92', routes:[
    {from:'飯店（烏丸四條）',to:'詩仙堂',mode:'🚕 計程車',time:'30–45 分',note:'08:20 退房，08:30 出發，09:00 開門時抵達；約 ¥3,000–4,300／車'},
    {from:'詩仙堂',to:'圓光寺',mode:'🚶 步行',time:'約 5 分',note:'09:50 移動；圓光寺秋季採預約時，訂 10:00 前後的時段，停留約 1 小時'},
    {from:'圓光寺',to:'京都站',mode:'🚕 計程車',time:'30–40 分',note:'11:00 叫車（先走到一乘寺下松一帶的大路較好叫）；約 ¥3,000–4,000'},
    {from:'京都站',to:'宇治',mode:'🚆 JR 奈良線',time:'17–20 分',note:'11:50 前後搭車，約 12:15 到宇治先吃午餐；普通車約 25–30 分'},
    {from:'宇治',to:'奈良',mode:'🚆 JR 奈良線',time:'35–50 分',note:'13:00 平等院、14:30 宇治川與宇治上神社，約 16:15 搭車、17:00 前後到奈良；依車次銜接'}]},
  {summary:'清晨奈良公園散步 → 退房取車 → 開車約 1.5 小時到龜岡，車停飯店 → 步行搭保津川漂流到嵐山 → 傍晚搭 JR 回龜岡。', alert:'時間以保津川預約班次往回推（冬季班次較少，以官網為準）。取車時順便租 ETC 卡，並請店員把導航目的地設成 Route Inn 龜岡。', routeKey:'v86', routes:[
    {from:'飯店（奈良）',to:'奈良公園',mode:'🚶 步行',time:'20–30 分',note:'建議 06:45–07:00 出門，散步一至兩處（浮見堂、飛火野）；也可搭計程車約 5–10 分'},
    {from:'奈良公園',to:'飯店（退房後去取車）',mode:'🚕 計程車／步行',time:'約 1 小時（含退房、取車手續）',note:'建議 08:30 前回飯店退房；09:00 取車，確認冬季胎、ETC 卡與保險'},
    {from:'奈良取車點',to:'Route Inn 龜岡',mode:'🚗 自駕',time:'約 1 小時 15 分–1 小時 45 分',note:'約 70 km，大多走高速，依導航；建議 09:30 出發、約 11:00 抵達。到飯店先停車、寄行李（入住前停車請先跟飯店確認）'},
    {from:'Route Inn 龜岡',to:'保津川乘船場',mode:'🚶 步行',time:'約 10 分',note:'抵達後預留 30 分報到；建議預約 12:00 前後的船班'},
    {from:'龜岡',to:'嵐山',mode:'🚣 保津川漂流',time:'約 2 小時',note:'天候不佳改搭 JR 嵯峨野線（龜岡 → 嵯峨嵐山 8–12 分）'},
    {from:'嵐山下船處',to:'天龍寺',mode:'🚶 步行',time:'10–20 分',note:'約 14:00 下船；核心區塞車，步行較快'},
    {from:'嵯峨嵐山',to:'Route Inn 龜岡',mode:'🚆 JR 嵯峨野線',time:'8–12 分＋步行',note:'建議 16:30–17:00 回程，龜岡站下車走回飯店；免轉車，約 15–20 分一班'}]},
  {summary:'自駕日｜龜岡 → 南丹 → 綾部 → 京丹後，約 150 km；建議 09:00 出發、15:00 前後到旅館。', alert:'車程為估算，以導航即時路況為準；山路與海岸路放慢。12 月天黑早（約 16:45），山路盡量在天黑前走完。', drive:true, routeKey:'v87', routes:[
    {from:'Route Inn 龜岡',to:'玉寶山 龍穩寺',mode:'🚗 自駕',time:'約 30–45 分',note:'建議 09:00 出發，約 09:40 抵達，參觀約 1 小時'},
    {from:'玉寶山 龍穩寺',to:'大本本部 梅松苑',mode:'🚗 自駕',time:'約 50–70 分',note:'約 10:45 出發，11:45 前後抵達綾部，參觀約 1 小時'},
    {from:'大本本部 梅松苑',to:'綾部站周邊（午餐）',mode:'🚗 自駕',time:'約 5–10 分',note:'12:45–13:30 午餐，選好停車的店'},
    {from:'綾部',to:'シーサイド佐竹',mode:'🚗 自駕',time:'約 1 小時 15 分–1 小時 45 分',note:'13:30 出發，約 15:00 抵達入住；途中可在休息站上廁所'}]},
  {summary:'自駕日｜旅館很好，住到退房時間（約 11:00）再出發；京丹後海岸短距離移動，每段 10–30 分，15:00 前後到下一間旅館。', alert:'車程為估算，以導航即時路況為準；山路與海岸路放慢。強風或大雨時縮短海岸停留，改走道之驛＋咖啡雨備；琴引濱看時間與天氣再決定。', drive:true, routeKey:'v87', routes:[
    {from:'シーサイド佐竹',to:'立岩（後ヶ濱海岸）',mode:'🚗 自駕',time:'約 15–30 分',note:'住到退房時間，約 11:00 出發（退房時間依方案，前一天問櫃檯）；海岸停留約 50 分'},
    {from:'立岩',to:'道之驛 てんきてんき丹後',mode:'🚗 自駕',time:'約 5 分',note:'12:15 前後休息、買伴手禮'},
    {from:'道之驛',to:'間人／網野（午餐）',mode:'🚗 自駕',time:'約 10–30 分',note:'12:45–13:45 午餐，依位置選順路的店'},
    {from:'午餐',to:'琴引濱',mode:'🚗 自駕',time:'約 10–25 分',note:'14:00–14:40 海灘散步、咖啡（累了就省略，直接去旅館）'},
    {from:'琴引濱',to:'HOTEL＆湖邸 艸花',mode:'🚗 自駕',time:'約 10–30 分',note:'15:00 入住，這天把旅館當作行程'}]},
  {summary:'自駕日｜旅館很好，住到退房時間（約 11:00）再出發 → 天橋立午餐＋只逛一岸 → 西舞鶴，約 70 km。金剛院改到 12/5 早上（就在舞鶴）。', alert:'車程為估算，以導航即時路況為準。12 月 16:45 前後天黑，天橋立 15:30 前離開。天橋立只選一岸；強風可能影響纜車、單軌與吊椅。', drive:true, routeKey:'v100', routes:[
    {from:'HOTEL＆湖邸 艸花',to:'天橋立',nav:'天橋立 京都府宮津市',mode:'🚗 自駕',time:'約 50–60 分',note:'住到退房時間，約 11:00 出發（湖邸 11:00、本館 10:00，依你們的房型），12:00 前後到，先午餐'},
    {from:'天橋立',to:'Route Inn 西舞鶴',mode:'🚗 自駕',time:'約 40–50 分',note:'13:00–15:00 只逛一岸，15:30 前離開，約 16:15 入住；晚餐在西舞鶴'}]},
  {summary:'早上舞鶴：金剛院 → 五老天空塔 → 紅磚公園 → とれとれセンター海鮮午餐，13:00 出發回京都還車。', alert:'車程為估算，以導航即時路況為準。金剛院 09:00 開門；回京都車程至少約 2 小時，京都市區傍晚塞車；還車前記得加滿油。', drive:true, routeKey:'v100', routes:[
    {from:'Route Inn 西舞鶴',to:'金剛院',mode:'🚗 自駕',time:'約 20–25 分',note:'08:30 退房出發，09:00 開門時抵達，三重塔與楓林約 1 小時'},
    {from:'金剛院',to:'五老天空塔',mode:'🚗 自駕',time:'約 15–20 分',note:'約 10:00 出發，展望約 40 分'},
    {from:'五老天空塔',to:'舞鶴紅磚公園',mode:'🚗 自駕',time:'約 15 分',note:'約 11:00–11:45 散步'},
    {from:'舞鶴紅磚公園',to:'舞鶴港とれとれセンター',mode:'🚗 自駕',time:'約 20 分',note:'12:00 海鮮午餐；就在舞鶴西 IC 附近，吃完直接上高速'},
    {from:'舞鶴',to:'京都還車點',mode:'🚗 自駕',time:'約 2 小時以上',note:'13:00 出發，約 15:00–15:30 還車；預留市區塞車'},
    {from:'京都站周邊還車點',to:'Richmond Hotel',mode:'🚶／🚕',time:'5–15 分',note:'計程車約 ¥700–1,300'}]},
  {summary:'市區三段計程車最省力；13:15 左右由下鴨神社叫車回飯店，京都站搭 HARUKA。', alert:'建議搭 15:00–15:30 間 HARUKA；19:00 起飛，勿再追加遠距景點。', routes:[
    {from:'飯店',to:'西本願寺',mode:'🚶／🚕',time:'步行 15–20 分',note:'08:30 退房、行李寄放飯店後出發；計程車約 ¥700–1,100'},
    {from:'西本願寺',to:'京都御苑 堺町御門',mode:'🚕 計程車',time:'15–25 分',note:'約 09:45 出發；約 ¥1,600–2,400／車'},
    {from:'京都御苑',to:'下鴨神社',mode:'🚕 計程車',time:'10–15 分',note:'約 11:15 出發；約 ¥1,200–1,800；園內不能上車'},
    {from:'下鴨神社',to:'京都站／飯店',mode:'🚕 計程車',time:'25–40 分',note:'約 ¥2,800–4,000；13:15 左右叫車'},
    {from:'京都站',to:'KIX',mode:'🚆 JR 特急 HARUKA',time:'75–85 分',note:'免轉車'}]}
];

const transportGeneralTips = ['全程準備 ICOCA，日常路段直接刷卡最靈活','KIX 往返京都各買一張 HARUKA 優惠票','4 人無大型行李可搭一般轎車；4 個大型箱需大型車或兩台','GO Taxi 為主，Uber／DiDi／京都 MK App 備用','紅葉旺季計程車實際費用可能高 10%–30%','所有班次請於出發前 1 個月依 2026 秋季特別班表確認'];


/* ============ 京都內容精修（2026-08） ============ */
(function refineKyotoContent(){
  const imageMap = {"08:05 TPE → 11:35 KIX": "https://preview.redd.it/during-my-flight-to-kyoto-v0-hlohiahw1rse1.jpeg?auto=webp&s=2a56c05f02ca2827b16ac9ff3dd224bfe0155136", "京都站周邊": "https://www.agoda.com/wp-content/uploads/2020/02/Shijo-dori-street-Takashimaya-MARUI-Kyoto-shopping-Japan.jpg", "東福寺": "https://caede-kyoto-asia.com/wp/wp-content/uploads/2020/10/01-81.jpg", "Richmond Hotel 京都站": "https://richmondhotel.jp/datas/cache/images/2023/03/16/1920x800_ea1e9d427fb5664c32c517a73e421e58_6b6a3d25465b474f3daed67958cbbf3e53054f50.jpg", "京豆富不二乃": "https://www.kyotofu.co.jp/wordpress/wp-content/uploads/2016/11/742eca49c8febf7bb8071f2fab2d03f8_up.jpg", "名代とんかつ かつくら": "https://www.katsukura.jp/wp/wp-content/uploads/2020/08/%E2%96%B3%E7%89%B9%E4%B8%8A%E3%83%AD%E3%83%BC%E3%82%B9200%EF%BD%9C20180314_6913.jpg", "京都鶏白湯そば 純": "https://www.leafkyoto.net/leaf/wp-content/uploads/2023/02/230225-jun-1-1024x682.jpg", "三千院＋大原散步": "https://www.tabirai.net/tabirai-uploader/img/0040920/s1_0040920.png", "高雄：神護寺＋西明寺": "https://farm66.static.flickr.com/65535/54736539956_fa37fb8581_b.jpg", "鞍馬寺": "https://caede-kyoto-asia.com/wp/wp-content/uploads/2020/10/02-14.jpg", "真如堂": "https://lh4.googleusercontent.com/proxy/LqrQznuDfV3n5sfPn5of1ZChxBeGBieQDVv_P4DtZEtJMoxk6TV6kT2brT1-XHz5raANlle8PKSwmn2PsCW0pNr2HMKi6IR_8jXQ1PG2T-obA7aRaA", "永觀堂": "https://cdn.zekkei-japan.jp/images/articles/2a49a79e5bae0f2b3ae829133ddf8254.jpg", "南禪寺": "https://tw.wamazing.com/media/wp-content/uploads/sites/4/2021/09/pixta_13874853_M-1.jpg.webp", "天授庵": "https://immay.tw/wp-content/uploads/pixnet/1480130872-2300882830.jpg", "無鄰菴": "https://image.walkerplus.com/wpimg/walkertouch/wtd/event/75/n/321275_1.jpg?x=1920&notupsize=1", "Daiwa Roynet Hotel 烏丸四條": "https://www.daiwaroynet.jp/datas/cache/images/2026/05/01/1760x790_ea1e9d427fb5664c32c517a73e421e58_9be1fcf273f3f8b55bfd470c73bf86754c6cdb69.jpg", "新風館＋LE LABO": "https://static.gltjp.com/glt/data/directory/14000/13502/20220821_072100_cddb5e78_w1920.webp", "京都天ぷら天天天": "https://tblg.k-img.com/restaurant/images/Rvw/350587/640x640_rect_f8d6b6be333bd5851317c1ac254c8085.jpg", "京の焼肉処 弘": "https://rimage.hitosara.com/gg/image/0006078791/0006078791F2_740x555y.jpg?t=1779683033", "空蟬亭": "https://live.staticflickr.com/65535/55284753095_a0c5cd61eb_c.jpg", "DRAGON BURGER": "https://media.vogue.com.tw/photos/63b56fd292e09ec5550899a4/2:3/w_2560%2Cc_limit/IMG_1406.jpg", "祇園辻利": "https://tw.tabiiro.travel/lpimg/gourmet/316016/main/img1.jpg", "BAL": "https://www.bal-bldg.com/app/uploads/sites/2/2024/10/kyoto-pop-up.jpg", "Kyoto LOFT": "https://marukoblog.tw/wp-content/uploads/2023/07/loft-_4.jpg", "SOU・SOU 一条街": "https://file001.shop-pro.jp/PA01018/434/shop_img/info/tabi01_sp.jpg", "詩仙堂": "https://caede-kyoto-asia.com/wp/wp-content/uploads/2020/06/04-2.jpg", "圓光寺": "https://farm66.static.flickr.com/65535/54199970608_6cbb5f5f23_b.jpg", "曼殊院": "https://kavana.tw/wp-content/uploads/thumb_20200828122401_50.jpg", "平等院": "https://img.japanyokoso.com/pac_dir/spot/2021/L00781_A_01_fan.jpg", "宇治上神社": "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT8QWfgazaHjXjfET6R2Q5_WoJkJD0ejcM2zYONj487kQVi946hpswXs0ji&s=10", "興聖寺": "https://static.gltjp.com/glt/data/directory/15000/14548/20230721_205450_930c1f08_w640.webp", "辻利兵衛本店": "https://www.tsujirihei.co.jp/shop/images/img13.jpg", "クウネルノツヅキ": "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTEkXIPQW3BlTbBoxf_OBURJ7wYFl-zSMMcov8MfsQXEpwvH2IAP8bucV4&s=10", "Daiwa Roynet Hotel 奈良": "https://www.daiwaroynet.jp/datas/cache/images/2022/01/31/1760x790_ea1e9d427fb5664c32c517a73e421e58_1e3ed9f95d00c160b50aeeed0f36998c4d499d33.jpg", "奈良公園・浮見堂・飛火野": "https://ak-d.tripcdn.com/images/1mi3712000p672el42D70.jpg?proc=source/trip", "保津川漂流": "https://cdn.jeepe.jp/uploads/public_image/image/221/normal_545cb563-d31e-4929-99de-680651f197e6.jpg", "天龍寺": "https://static.japan-food.guide/uploads/ckeditor_asset/data/000/012/365/1562a0d6b690843513e57450a5b0879766183e64dc2b714bfb9be66d7b399b16/image.jpeg", "常寂光寺": "https://farm66.static.flickr.com/65535/54258308911_40eb264834_b.jpg", "寶筐院": "https://lh3.googleusercontent.com/proxy/Dv1UuAW4MxO4yobYsqIyWtbdcMVMI0S-ZDzk05A_Jfr_rCK1PYeAAH4IA26ZpfvAZChfyMl7Uix8adys8D9cyx-N9xkfdHT0yNzL9qziFYdEge_g", "玉寶山 龍穩寺": "https://img.vocus.cc/5oZfPImpIJY-lnsyppvZN0siZt1Cg0DgTpXkqZ61O20/w:740/f:webp/plain/https://images.vocus.cc/498f3673-00c3-474c-ae65-262413c0ed39.jpg", "大本本部 梅松苑": "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcStUHt0pAA-sVoB4xkrOdJVvV3uPDt-kdExpZnWKlMvAVBQfk9ZGzFuJ94&s=10", "シーサイド佐竹": "https://www.kyotango.gr.jp/wp-content/uploads/2019/03/3ee03f2a84c5f48ee7287dbf1648e62d.jpg", "後ヶ濱海岸": "https://www.kyotango.gr.jp/wp-content/uploads/2023/01/fe7fbedcc24d6c1aef81e6e21480e05d.jpg", "道之驛 てんきてんき丹後": "https://www.kyotango.gr.jp/wp-content/uploads/2019/03/b0760acfdbc23c07950bd21d5b2436c3-1.jpg", "HOTEL＆湖邸 艸花": "https://www.kyotango.gr.jp/wp-content/uploads/2022/06/912aa273f1b2884cd4959f013e2177e9.jpg", "金剛院": "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQQY33QTqQOPwtY8a2jDECPvbZnvnv1OE3X457MM1ysBfI8qrVzfnkdavg&s=10", "府中側：籠神社＋傘松公園": "https://farm66.static.flickr.com/65535/55341985802_5d219dc002_b.jpg", "文珠側：View Land＋智恩寺": "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTS6wcfUt3Zl6gR1o-yC-g312RI2CObFOIiL5_nqe7EE2UAlryBKJhnuCI&s=10", "Route Inn 西舞鶴": "https://trvis.r10s.com/d/strg/ctrl/26/184983e9172cb121da6459bedf69d5cb9deb447d.47.9.26.3.jpg", "五老天空塔": "https://www.kyototourism.org/wp/wp-content/uploads/2021/01/Sea_Goro-Sky-Tower-01.jpg", "舞鶴紅磚公園": "https://www.e-japannavi.com/syuyu/kyoto/tango_images/akarenga_park_img700465_01.jpg", "舞鶴港とれとれセンター": "https://toretore.org/wp/wp-content/uploads/2015/10/de2b208e096e93812571d01a60225507-1024x681.jpg", "西本願寺": "https://tripper.tw/wp-content/uploads/%E8%A5%BF%E6%9C%AC%E9%A1%98%E5%AF%BA%E9%8A%80%E6%9D%8F01.jpg", "京都御苑": "https://kyoto-tabiya.com/wp-content/uploads/62a0bd2937ef4acb8fbc6caae2e6f7f2.jpg", "下鴨神社＋糺之森": "https://www.tw-kyoto.yumeyakata.com/wp-content/uploads/2024/11/autumn-leaves1-2-757x1024.jpg", "19:00 KIX → 21:19 TPE": "https://media.cntraveller.com/photos/692844606d000544b56e4083/master/w_1600%2Cc_limit/Japan_271125_GettyImages-1656936311.jpg", "イノダコーヒ本店": "https://ja.kyoto.travel/resource/tourism/2527-1.jpg", "まるき製パン所／fiveran": "https://img.hanako.tokyo/2023/09/02234344/DMA-DSCF5666-768x512.jpg", "Point Pour Point": "https://www.leafkyoto.net/leaf/wp-content/uploads/2025/04/250408-pointpourpoint-1-1024x682.jpg", "ごちそう焼むすび おにまる": "https://www.onimaru-net.com/build/images/index/teaser/menu_hati.78cf1ee9.png"};
  const dayTitles = [
    "楓都初章・京都駅前的暖色序曲",
    "山里錦秋・三境擇一的紅葉物語",
    "東山錦繡・古寺與庭園的秋日長卷",
    "洛北茶旅・由修學院走向宇治奈良",
    "川舟嵐影・保津川與嵯峨野的一日",
    "丹波晚楓・穿越山寺奔向日本海",
    "潮騷慢泊・丹後海岸的靜謐休日",
    "海之京都・天橋立與舞鶴之夜",
    "港町餘韻・舞鶴紅磚與灣景之晨",
    "京洛惜別・銀杏晚楓與歸途"
  ];
  days.forEach((d,i)=>d.title=dayTitles[i]);
  const routeLabels=['關西機場 → 京都站','大原／高雄／鞍馬・貴船','永觀堂 → 南禪寺 → 無鄰菴 → 真如堂','修學院 → 宇治 → 奈良','奈良 → 龜岡 → 嵐山','龜岡 → 南丹 → 綾部 → 京丹後','京丹後海岸','天橋立 → 舞鶴','金剛院 → 舞鶴 → 京都','京都 → 關西機場'];
  days.forEach((d,i)=>d.enRegion=routeLabels[i]);

  const all=()=>days.flatMap(d=>[...d.spots,...d.moreSpots]);
  function find(name){ return all().find(s=>s.name===name); }
  function addTag(s,tag){ if(s && !s.tags.includes(tag)) s.tags.push(tag); }
  function split(dayIndex, oldName, newSpots){
    const d=days[dayIndex], idx=d.spots.findIndex(s=>s.name===oldName);
    if(idx>=0) d.spots.splice(idx,1,...newSpots);
  }
  function moveToMore(dayIndex,name){
    const d=days[dayIndex],idx=d.spots.findIndex(s=>s.name===name);
    if(idx>=0)d.moreSpots.unshift(d.spots.splice(idx,1)[0]);
  }

  // 標題中的機動字樣改為標籤
  all().forEach(s=>{
    const labels=[];
    s.name=s.name.replace(/\s*[（(](機動|二選一|三選二|天氣好版|雨風版)[）)]/g,(_,x)=>{labels.push(x);return "";});
    labels.forEach(x=>addTag(s,x));
  });

  // 拆分合併景點
  split(2,"天授庵／無鄰菴二選一",[
    S("天授庵","attraction","南禪寺塔頭，以枯山水與池泉庭園展現截然不同的秋景。",{tags:["南禪寺塔頭"],dur:"約45–60分鐘",fullDesc:"天授庵緊鄰南禪寺三門，看完南禪寺就近進入，動線最順。前庭以白砂、苔地與幾何石組構成，後庭則有池泉、楓樹與竹林；紅葉旺季空間不大，入口排隊過長時縮短停留即可。"}),
    S("無鄰菴","attraction","明治時代名園，以東山為借景、琵琶湖疏水為庭園注入流動感。",{tags:["建議預約"],dur:"約45–60分鐘",fullDesc:"無鄰菴的魅力不在密集楓紅，而在草地、溪流、石景和遠方東山共同構成的開闊景深。從天授庵沿仁王門通往西步行即到，看完就在岡崎一帶午餐；熱門時段常採預約或分流，建議預約午前的時段。"})
  ]);
  /* v79：11/29 新增午餐與金戒光明寺。加在最後面（不改動既有景點位置，筆記、照片不會錯位），顯示順序見 BUILTIN_ORDER */
  days[2].spots.push(
    S("午餐：南禪寺・岡崎一帶","food","看完無鄰菴就近午餐，再搭車北上真如堂。",{main:true,tags:["午餐"],dur:"約60分鐘",mapQuery:"南禅寺 湯豆腐",fullDesc:"南禪寺參道一帶以湯豆腐老店聞名，岡崎則有洋食與咖啡店，從無鄰菴步行 5–10 分即可。11/29 是星期日，熱門店建議先訂位，或 11:00 前入店避開排隊；不想排隊時改在岡崎周邊簡單吃，保留下午體力。"}),
    S("金戒光明寺","attraction","真如堂南側的「くろ谷さん」，山門、三重塔與墓地坡道可俯瞰京都市街。",{tags:["收尾"],dur:"約45–60分鐘",link:"https://www.kurodani.jp/",linkLabel:"金戒光明寺官方資訊",hours:"境內通常 09:00–16:00；秋季特別公開（御影堂、大方丈、庭園）另有時間與費用，以官網公告為準",fullDesc:"金戒光明寺與真如堂相鄰，步行 5–10 分即到，是這天的最後一站。巨大的山門、阿彌陀堂與三重塔都在坡地上，登上三重塔旁的石階可眺望京都市區與西山。幕末曾是會津藩京都守護職本陣。參觀後由岡崎道一帶叫車回飯店。"})
  );
  split(3,"詩仙堂・圓光寺・曼殊院三選二",[
    S("詩仙堂","attraction","小巧而層次分明的山居庭園，白砂、杜鵑丘與楓色相互映襯。",{tags:["三選二","推薦"],dur:"約45–60分鐘",fullDesc:"詩仙堂由書院望向庭園的框景十分優雅，秋季色彩集中、停留節奏安靜。【推薦】和圓光寺相距約 5 分鐘步行，09:00 開門時先來。入口到庭園有些坡度，建議開門前後抵達；若院內已擁擠，不必久候經典空景。"}),
    S("圓光寺","attraction","十牛之庭與額緣庭園是洛北紅葉代表，落葉期也很有韻味。",{tags:["三選二","推薦","紅葉重點"],dur:"約60–75分鐘",fullDesc:"圓光寺從書院向外望，可看到楓樹、苔庭與石燈籠形成如畫框般的景致；後方高處還能俯瞰京都。【推薦】這天的紅葉重點；秋季可能採預約制，建議訂 10:00 前後的時段。旺季通常需注意預約或入場安排，若當年紅葉狀況最好，可優先保留。"}),
    S("曼殊院","attraction","門跡寺院氣質典雅，白砂庭園與勅使門周邊楓色較沉靜。",{tags:["三選二","備選","較清幽"],dur:"約45–60分鐘",fullDesc:"曼殊院的庭園留白較多，氛圍比圓光寺安靜，適合作為洛北散步的收尾。【備選】圓光寺預約不到、或想人少一點時，改成詩仙堂＋曼殊院。三處全走會壓縮宇治時間，因此只選兩處；若希望少一點人潮，可把曼殊院排進組合。"})
  ]);
  split(4,"常寂光寺／寶筐院二選一",[
    S("常寂光寺","attraction","小倉山坡地上的紅葉名所，仁王門、多寶塔與嵯峨野遠景層層展開。",{tags:["與寶筐院擇一"],dur:"約60分鐘",fullDesc:"常寂光寺需要走一段階梯，但沿途楓樹密度高，登高後視野開闊。搭船抵達嵐山後若體力仍好，這裡較有完整的『山寺紅葉』體驗；雨後石階濕滑，鞋底抓地力要足。"}),
    S("寶筐院","attraction","以細緻苔庭和密集楓樹聞名，庭園近距離、秋色包覆感強。",{tags:["與常寂光寺擇一"],dur:"約45–60分鐘",fullDesc:"寶筐院面積不大，秋季庭園色彩非常集中，適合不想再爬太多坡、想在較小空間細看楓葉的人。入口與庭園通道狹窄，旺季若排隊過長，就選常寂光寺避免消耗時間。"})
  ]);
  // 逛街拆分
  const d3=days[2], shopIdx=d3.moreSpots.findIndex(s=>s.name==="BAL・Kyoto LOFT・KIDDY LAND");
  if(shopIdx>=0)d3.moreSpots.splice(shopIdx,1,
    S("BAL","shopping","河原町一帶偏設計與質感選物的商場，適合傍晚慢逛。",{fullDesc:"京都 BAL 聚集服飾、生活選物、書店與咖啡空間，比大型百貨更偏成熟質感。東山行程提早結束時可來休息，不必為了逛完每層延後晚餐。"}),
    S("Kyoto LOFT","shopping","文具、生活雜貨與旅行小物集中，適合補買實用品。",{fullDesc:"LOFT 適合尋找日系文具、美妝與季節限定商品；把它當成雨天或晚上備案即可，先列購物清單，避免在紅葉日花掉太多時間。"}),
    S("KIDDY LAND","shopping","角色商品與可愛雜貨的輕鬆停靠點。",{fullDesc:"適合在河原町逛街時順路進入，不需專程跨區。熱門角色新品可能排隊，若店內過於擁擠，直接保留體力回飯店。"})
  );

  // 交通與景點分類
  const jr=find("JR 嵯峨嵐山");
  if(jr){ const d=days[4]; d.spots=d.spots.filter(s=>s!==jr); }
  const hozu=find("保津川漂流");
  if(hozu){
    hozu.tags=["天候機動"];
    hozu.desc="晴朗、風小且正常營運時搭船；雨風不適合則改由龜岡搭 JR 前往嵐山。";
    hozu.fullDesc="保津川下り從龜岡沿峽谷順流抵達嵐山，約兩小時，船夫會依水勢操舟，沿途可看溪谷、岩壁與山林。先把車和行李留在 Route Inn 龜岡，再輕裝前往乘船處。雨天、強風、水位或停航時，不另設一張交通卡，直接採雨備方案：從龜岡搭 JR 至嵯峨嵐山，把時間留給天龍寺與一座紅葉寺院。";
    hozu.tip="前一晚與當日早晨再次確認營運；船上體感溫度低，準備防風外套、圍巾與手套。";
  }
  moveToMore(0,"HARUKA特急");
  const market=find("舞鶴港とれとれセンター"); if(market) market.cat="attraction";

  // 飯店與航班
  const nara=find("奈良大和魯內飯店"); if(nara)nara.name="Daiwa Roynet Hotel 奈良";
  const ret=find("19:00 KIX → 21:19 TPE"); if(ret){ret.desc="19:00 關西機場起飛，21:19 抵達桃園。";ret.fullDesc="建議 15:00 前由京都站出發，預留取行李、搭乘機場交通、報到與安檢時間。";}
  const out=find("08:05 TPE → 11:35 KIX"); if(out){out.desc="08:05 桃園起飛，11:35 抵達關西機場。";out.fullDesc="早班機抵達後先完成入境與領取行李，再依票券搭乘 HARUKA 前往京都。抵達日下午先到飯店寄放行李、休息，傍晚 17:30 參加東福寺夜間貸切（已預約）。";}

  // 每日提示移入詳細介紹
  const naraWalk=find("奈良公園・浮見堂・飛火野");
  if(naraWalk){naraWalk.desc="清晨在奈良公園東側選一至兩處散步。";naraWalk.fullDesc="浮見堂適合看鷺池晨光，飛火野則有開闊草地與鹿群；兩者不必都完整走完。退房與取車前只選一至兩處，利用清晨較安靜的時段散步，避開稍晚抵達的團體人潮，也不要再延伸到太多寺院。";}

  // 景點介紹加深
  const details={
    "東福寺":"東福寺以通天橋俯瞰洗玉澗的楓林聞名，深秋時紅、橙、黃葉交疊，落葉期也有層次。11/27 已預約夜間貸切（17:30 入場），在一般參觀結束後的安靜時段參觀。下午先到 Richmond 寄放行李、休息，17:00 前後搭計程車或 JR 奈良線前往，結束後回京都站周邊晚餐。",
    "三千院＋大原散步":"三千院位於大原山里，聚碧園與有清園以苔地、杉木、石佛和柔和楓色構成安靜景觀。比市中心紅葉名所更適合慢走；可沿村落小徑、溪流與土產店散步，不必把周邊寺院全部收集。落葉期的苔庭與紅葉地毯仍很漂亮。",
    "高雄：神護寺＋西明寺":"高雄山區氣溫通常低於市區，紅葉進度也較早。神護寺需走較多階梯，寺域開闊、山谷景觀強烈；西明寺規模較小，朱橋與溪谷更有幽靜感。高山寺只有在時間與體力充足時再加，避免三寺全走變成趕路。",
    "鞍馬寺（貴船視體力）":"鞍馬寺沿山勢而建，從仁王門到本殿金堂一路穿過杉林與石階，秋季氣氛清冽。是否翻山到貴船應依路況、天色與膝力決定；濕滑、接近日落或體力不足時原路折返，仍能完整感受鞍馬山林。",
    "真如堂":"真如堂的三重塔、本堂與楓林相互映襯，是東山北側很有層次的紅葉寺院。這天排在午餐之後，從岡崎搭車上來最省力；看完本堂與塔周邊，沿南側小路步行到相鄰的金戒光明寺收尾。",
    "永觀堂":"永觀堂依山勢形成多層伽藍，放生池、多寶塔與長廊串起京都最具代表性的紅葉景觀。旺季人潮難以避免，仍值得保留為當日核心；若入口排隊過長，就縮減額外庭園，而不是犧牲後續休息。",
    "南禪寺":"南禪寺腹地寬廣，三門、法堂與磚造水路閣展現不同時代的建築語彙。從永觀堂步行而來很順，適合放慢速度散步；若時間有限，集中在三門與水路閣，不必逐一進入所有塔頭。",
    "平等院":"平等院鳳凰堂臨阿字池而建，水面倒影與朱紅建築是宇治代表景觀；鳳翔館則可近看雲中供養菩薩與文物。午後至少留一至一個半小時，若館內排隊明顯，先完成庭園環線，再依剩餘時間決定。",
    "宇治上神社":"宇治上神社藏在宇治川東岸林蔭間，規模不大，氣氛比平等院安靜。本殿與拜殿具有古老而克制的美感，適合與朝霧橋、河岸步道串成一段，不必為了打卡來回穿越河川。",
    "興聖寺":"興聖寺以通往山門的琴坂聞名，兩側楓樹在深秋形成狹長色帶。它位於宇治川上游，步行會增加時間；若修學院行程延誤，優先刪除此站，以確保宇治至少三小時及傍晚順利到奈良。",
    "天龍寺":"天龍寺曹源池庭園以嵐山與龜山為借景，秋末仍能看到山色、池水與庭石的平衡。無論搭船或 JR 都優先保留，抵達後先確認最後入場時間；參觀後從北門銜接嵯峨野，比在商店街來回更順。",
    "玉寶山 龍穩寺":"龍穩寺藏在南丹山間，參道石階、山門與楓樹形成沉靜的晚秋景致。12 月初可能是枝頭晚楓，也可能轉為落葉紅毯；兩種狀態都適合拍攝。山路較窄，放慢車速並依現場指示停車。",
    "大本本部 梅松苑":"梅松苑是大本在綾部的重要聖地，園區包含神苑、長生殿、みろく殿與歷史建築，尺度比一般寺院更大。建築內部可能需預約或受參觀規範限制，現場保持安靜、依指示行走；此站後安排簡單午餐，再直接往丹後。",
    "金剛院":"金剛院位於舞鶴山間，三重塔、山門與楓樹共同形成古樸景觀。12 月初可能已進入落葉期，石階與苔地反而更有深秋氣氛；上午光線與遊客量通常較舒服，參觀後直接前往天橋立。",
    "五老天空塔":"五老岳位於舞鶴灣中央制高點，天氣清楚時可俯瞰曲折海岸、港區與島嶼。展望台風勢常比市區強，排在上午有利於能見度；若低雲籠罩，不必久候，可把時間留給紅磚公園。",
    "舞鶴紅磚公園":"舞鶴紅磚公園保存近代海軍倉庫群，紅磚外牆、港灣與鐵道遺構呈現獨特港町風貌。可挑一至兩棟展館參觀，再沿外圍散步拍照；這是回京都前的最後一站，務必預留還車時間。",
    "舞鶴港とれとれセンター":"舞鶴港とれとれセンター兼具海鮮市場、用餐與地方物產功能，可以先看當日魚貨，再向店家詢問適合現吃的生魚片、烤物或海鮮丼。把它當作舞鶴港的生活型景點，而不只是早餐店；週末熱門時段停車與座位較忙，早到較從容。",
    "西本願寺":"西本願寺靠近京都站，境內寬敞，唐門、御影堂與阿彌陀堂展現桃山至江戶時代的寺院建築。12 月初可留意大銀杏與地面落葉；離境日只走核心區域，不因拍照延誤後續。",
    "京都御苑":"京都御苑腹地廣大，銀杏、楓樹與松林分散在苑內，是紅葉尾聲時的保險景點。選擇一段靠近入口的路線即可，不必環繞整座御苑；留意腳程與回京都站所需時間。",
    "下鴨神社＋糺之森":"糺之森的紅葉通常比京都市區多數寺院晚，12 月初仍可能保有黃紅色林蔭。從森林步道走向下鴨神社本殿，氣氛由自然轉為莊重；若前段延誤，就縮短森林散步，確保 14:00 左右回京都站。"
  };
  Object.entries(details).forEach(([n,v])=>{const s=find(n);if(s)s.fullDesc=v;});

  // D6 午餐與 D8 天橋立餐飲
  days[5].moreSpots.unshift(
    S("綾部站周邊簡餐／外帶","food","以停車方便、出餐穩定為主，避免拖延 15:00 入住。",{tags:["12/2 午餐首選"],fullDesc:"建議在梅松苑參觀後移動到綾部站周邊，用市營停車場停車，再選蕎麥、定食或麵包外帶。這天車程長，餐廳不必追名店；若龍穩寺停留較久，就在綾部買飯糰、麵包或便當上車，途中找安全休息點用餐。"}),
    S("道之驛 京丹波 味夢之里","food","高速道路順路、停車與外帶選擇多的穩健備案。",{tags:["12/2 外帶備案"],fullDesc:"若想提早完成午餐，可在京都縱貫道沿線的道之驛停靠，選丹波食材定食、黑豆或熟食便當。優點是停車容易、時間可控；缺點是會較早吃，後段前往綾部與京丹後仍需一段車程。"})
  );
  days[7].moreSpots.unshift(
    S("つるや食堂","food","府中側午餐首選，可嘗試宮津在地魚介丼。",{tags:["府中側","午餐"],fullDesc:"店在元伊勢籠神社一帶，適合走府中側與傘松公園時安排。可留意金樽鰯等宮津在地魚料理；漁獲與菜單會隨季節變動，12 月出發前再次確認營業與候位狀況。"}),
    S("AmaTerrace","food","傘松公園展望餐廳，適合不想下山再找餐廳的景觀型選擇。",{tags:["府中側","午餐"],fullDesc:"位於傘松公園，能一邊看天橋立一邊吃海鮮丼或輕食。餐點不是精緻會席路線，但動線最省力，適合把時間留給展望台與籠神社。"}),
    S("Cafe du Pin","food","文珠側運河景觀咖啡，供應日替午餐與輕食。",{tags:["文珠側","輕午餐"],fullDesc:"位於廻旋橋附近，大窗可看松並木與運河。若不想吃太重，可選日替餐、三明治或宮津沙丁魚類輕食，再接智恩寺與 View Land。"}),
    S("海鮮工房 はしだて物産・かにめし","food","天橋立站旁可外帶的蟹飯／海鮮便當選擇。",{tags:["外帶","蟹肉便當"],fullDesc:"你想到的『蟹肉便當』多半就是天橋立站附近販售的かにめし類商品：以蟹高湯炊飯再鋪蟹肉，適合時間緊或想帶到車上／飯店吃。數量可能有限，建議當天早些確認並預留購買時間。"}),
    S("HAMAKAZE Café","food","前往西舞鶴途中可在宮津吃晚餐或早晚餐。",{tags:["晚餐備案"],fullDesc:"位於道之驛海の京都宮津，停車方便，提供以當地魚介延伸的咖啡餐與洋風料理。若天橋立結束較晚，可先在宮津吃完再往西舞鶴；若已接近關店時間，改在西舞鶴車站周邊用餐。"}),
    S("天橋立酒店・冬季蟹料理","food","想正式吃蟹，可預約冬季限定午餐或會席。",{tags:["需預約","冬季"],fullDesc:"11 月至 3 月常有蟹御膳、蟹會席或蟹與寒鰤組合，通常需事前預約且用餐約兩小時。若選正式蟹餐，天橋立景點就只排一岸，避免午餐和觀景都趕。"})
  );

  // 圖片套用
  all().forEach(s=>{ if(imageMap[s.name]) s.img=imageMap[s.name]; });
  // 合併名稱的圖片別名
  const alias={"鞍馬寺（貴船視體力）":"鞍馬寺","保津川漂流":"保津川漂流"};
  Object.entries(alias).forEach(([n,k])=>{const s=find(n);if(s&&imageMap[k])s.img=imageMap[k];});
})();



/* ============ 京都內容深度修正（2026-08 v2） ============ */
(function deepenKyotoContent(){
  const all=()=>days.flatMap(d=>[...(d.spots||[]),...(d.moreSpots||[])]);
  const find=n=>all().find(s=>s.name===n);
  const dayTitles=[
    '關西機場 → 京都站',
    '京都北部／西北部・紅葉機動日',
    '東山 Area',
    '修學院 → 宇治 → 奈良',
    '奈良 → 龜岡 → 嵐山',
    '龜岡 → 南丹 → 綾部 → 京丹後',
    '京丹後海岸',
    '京丹後 → 天橋立 → 舞鶴',
    '舞鶴 → 京都',
    '京都 → 關西機場'
  ];
  days.forEach((d,i)=>d.title=dayTitles[i]);

  // HARUKA 固定在食衣住；所有住宿統一排在食衣住最後。
  const haruka=find('HARUKA特急'); if(haruka){haruka.life=true;haruka.name='HARUKA特急';}
  all().filter(x=>x.cat==='hotel').forEach(x=>x.life=true);

  // 航班卡標題。
  const outbound=find('08:05 TPE → 11:35 KIX');
  if(outbound){outbound.desc='早班機由桃園前往關西機場，抵達後銜接京都市區交通。';outbound.customInfo='傍晚 17:30 東福寺夜間貸切已預約；下午先到飯店休息，不要再加其他景點。';}
  const inbound=find('19:00 KIX → 21:19 TPE');
  if(inbound){inbound.desc='晚間由關西機場返回桃園，下午需預留足夠機場移動時間。';inbound.customInfo='建議 15:00 前由京都站出發，並預留取行李、轉乘、報到與安檢時間。';}

  // 鞍馬＋貴船：把體力判斷放入評論與資訊。
  const kurama=all().find(x=>/^鞍馬寺/.test(x.name)||x.name==='鞍馬');
  if(kurama){
    kurama.name='鞍馬＋貴船';
    kurama.desc='由鞍馬山林走向貴船水岸，串起京都北部最具山氣的一段路線。';
    kurama.fullDesc='行程由鞍馬寺仁王門進入，沿杉林、石階與山腰伽藍逐步上行，抵達本殿金堂後可感受鞍馬山沉靜而清冽的氣氛。若繼續翻越木之根道前往貴船，後半段會轉為較自然的山徑與下坡，最後銜接貴船神社與水岸聚落。秋末日照時間短，山區體感也比市中心冷，鞋底抓地力與保暖層都要準備好。即使不完成全程，單走鞍馬寺往返也能保有完整的山寺體驗。';
    kurama.customInfo='貴船段視體力、山徑狀況與天色決定；雨後濕滑、膝蓋不適或接近日落時，從鞍馬原路折返，不勉強翻山。';
    kurama.hours='鞍馬寺通常 09:00–16:15；貴船神社參拜時間依季節公告';
    kurama.note='山區步道可能因天候或維護調整，出發前查看官方公告。';
    kurama.link='https://www.kuramadera.or.jp/'; kurama.linkLabel='鞍馬寺官方資訊';
  }

  // 每張卡：封面一句話；內文至少 3–4 句。戰術資訊放入評論與資訊。
  const tacticByName={
    '京都站周邊':'Porta、伊勢丹與車站建築都適合抵達日下午慢慢逛，不需要再跨區移動。',
    '東福寺':'接待地點在「草坂門」前；17:30 起依序進入通天橋區域，剛開始最擠、可能要排隊；最晚 19:00 入場、法堂 19:20 前進入。不能用腳架、自拍棒；不提供御朱印；晚上冷，帶保暖外套。',
    '真如堂':'午後光線柔和，先看本堂與三重塔周邊，再沿南側小路步行到金戒光明寺。',
    '永觀堂':'接待地點在「永觀堂會館」前；08:00 開始，最晚 08:30 入場，遲到不能進；出寺後不能再入場。御朱印 09:00 起受理。結束後沿鹿ヶ谷通往南步行約 10 分到南禪寺。',
    '南禪寺':'時間有限時集中三門、法堂與水路閣，不必逐一收集所有塔頭。',
    '天授庵':'就在南禪寺三門旁；入口隊伍過長時縮短停留，準時前往無鄰菴。',
    '無鄰菴':'建議預約午前時段，看完就在南禪寺・岡崎一帶午餐。',
    '奈良公園・浮見堂・飛火野':'清晨選一至兩處散步即可，利用較安靜的時段避開稍晚抵達的團體人潮。',
    '保津川漂流':'前一晚與當日早晨確認營運；若因雨、風、水位或停航取消，改搭 JR 前往嵐山。',
    '天龍寺':'抵達嵐山後先確認最後入場時間，再決定常寂光寺或寶筐院的停留長度。',
    '玉寶山 龍穩寺':'山路較窄，慢速行駛並依現場指示停車；不要為追晚楓延誤後段入住。',
    '五老天空塔':'上午能見度通常較穩定；低雲籠罩時不久候，直接把時間留給紅磚公園。',
    '西本願寺':'離境日只走核心區域，確保約 14:00 回京都站取行李。',
    '京都御苑':'選一段靠近出入口的路線即可，不環繞整座御苑。',
    '下鴨神社＋糺之森':'若前段延誤，縮短糺之森散步，確保準時返回京都站。'
  };
  const appendByCat={
    attraction:'此處的價值不只在單一拍照點，而在建築、庭園或周邊街區共同形成的空間感。建議依當天人潮與紅葉進度調整停留，不必為了收集所有角度反覆折返。出發前再核對官方開放資訊，秋季特別公開與最後入場時間可能另行調整。',
    activity:'這段體驗會受到天候、路況與日照時間影響，應把安全與移動餘裕放在完成度之前。穿著抓地力佳的鞋，並把保暖與防風層放在容易取用的位置。若現場條件不理想，採用備案仍能維持整天節奏。',
    food:'這間店適合作為當日動線中的用餐停靠點，而不是為了名店排隊犧牲主要行程。菜單、供應量與候位狀況可能隨季節改變，熱門品項也可能提早售完。建議在出發前確認營業日，必要時準備附近替代選項或外帶方案。',
    shopping:'這裡適合安排在傍晚、雨天或主要景點提早結束時順路停留。先列好想買的品項，能避免在店內停留過久或重複購買。營業樓層與休館日可能因商場公告調整，當天再確認最穩妥。',
    hotel:'這間住宿在行程中主要承擔休息、寄放行李與銜接隔日交通的功能。入住前確認停車、早餐、寄放行李與最晚報到方式，能減少移動日的不確定性。抵達後先完成必要手續，再決定是否追加附近散步或用餐。',
    transport:'這段交通是當日行程的重要銜接，班次與月台資訊應以營運單位當日公告為準。建議保留轉乘、購票與尋找月台的緩衝，不把行程排到剛好銜接。大型行李較多時，優先選擇少轉乘且能保留座位的方案。'
  };
  function sentenceCount(t){return (String(t||'').match(/[。！？]/g)||[]).length;}
  all().forEach((spot)=>{
    if(!spot.desc) spot.desc=`${spot.name}是本日動線中的一站。`;
    spot.desc=String(spot.desc).split(/[。！？]/)[0].trim()+'。';
    let full=String(spot.fullDesc||spot.desc).trim();
    if(sentenceCount(full)<3) full += appendByCat[spot.cat]||appendByCat.attraction;
    if(sentenceCount(full)<4) full += '實際停留長度仍以當天體力、交通與現場狀況彈性調整。';
    spot.fullDesc=full;
    if(tacticByName[spot.name]) spot.customInfo=tacticByName[spot.name];
  });

  // 開放時間、公休日與官方資訊（季節特別公開仍以官網公告為準）。
  const info={
    '東福寺':['11/27（五）夜間貸切 17:30–19:30（最晚 19:00 入場；法堂 19:20 前）','已預約：成人 4 位，申請號碼 E013944766001（JR 東海預約）。接待地點：東福寺「草坂門」前（京都市東山區本町15丁目778）；沒有停車場，搭計程車或電車；不能寄放行李箱；禁止腳架、自拍棒；不提供御朱印','https://tofukuji.jp/','東福寺官方網站'],
    '三千院＋大原散步':['3–10月通常 09:00–17:00；11月約 08:30–17:00；12–2月約 09:00–16:30','全年開放，法務或天候可能調整','https://www.sanzenin.or.jp/','三千院官方網站'],
    '真如堂':['境內通常 06:00–17:00；庭園與堂內拝観另有時間','法要時可能停止堂內參觀','https://shin-nyo-do.jp/','真如堂官方網站'],
    '永觀堂':['11/29（日）晨間貸切 08:00–09:00（最晚 08:30 入場，遲到不能進）；09:00 一般開放後可繼續留在寺內，堂內與秋季寺寶展 09:00 起','已預約：成人 4 位（JR 東海預約）。接待地點：「永觀堂會館」前（京都市左京區永觀堂町48）；沒有停車場，搭計程車；不能寄放行李箱；開始後人多可能要排隊','https://www.eikando.or.jp/','永觀堂官方網站'],
    '南禪寺':['境內自由；方丈庭園通常 08:40–16:30／17:00 依季節','年末可能停止部分拝観','https://www.nanzenji.or.jp/','南禪寺官方網站'],
    '無鄰菴':['通常 09:00–17:00，最後入場約 16:30','12/29–12/31 等維護日可能休園','https://murin-an.jp/','無鄰菴官方網站'],
    '詩仙堂':['通常 09:00–17:00，最後入場約 16:45','5/23 丈山忌等可能停止一般拝観','https://kyoto-shisendo.net/','詩仙堂官方網站'],
    '圓光寺':['通常 09:00–17:00；秋季特別拝観可能採預約制','行事與秋季管制依公告','https://www.enkouji.jp/','圓光寺官方網站'],
    '曼殊院':['通常 09:00–17:00，最後入場約 16:30','法要與維護時可能休止','https://www.manshuinmonzeki.jp/','曼殊院官方網站'],
    '平等院':['庭園通常 08:30–17:30；鳳翔館 09:00–17:00；鳳凰堂內部另排隊','全年開放，內部拝観可能臨時停止','https://www.byodoin.or.jp/','平等院官方網站'],
    '宇治上神社':['境內參拜通常約 09:00–16:30','祭典或維護時調整','https://www.kyoto-uji-kankou.or.jp/tourism/ujigamijinja/','宇治市觀光資訊'],
    '興聖寺':['通常約 09:00–16:00','法要時可能限制拝観','https://www.uji-koushouji.jp/','興聖寺官方網站'],
    '保津川漂流':['通常 09:00 起依季節班次出航；冬季班表另行公告','惡劣天候、增水、強風或河川狀況不佳時停航','https://www.hozugawakudari.jp/','保津川下り官方網站'],
    '天龍寺':['庭園通常 08:30–17:00，最後入場約 16:50','法要與行事時部分區域可能限制','https://www.tenryuji.com/','天龍寺官方網站'],
    '常寂光寺':['通常 09:00–17:00，最後入場約 16:30','寺務與天候時可能調整','https://www.jojakko-ji.or.jp/','常寂光寺官方網站'],
    '寶筐院':['通常 09:00–16:00；秋季可能延長','寺務與維護時可能休止','https://www.houkyouin.jp/','寶筐院官方網站'],
    '大本本部 梅松苑':['園區參觀時間與導覽依官方公告','祭典、行事或宗教活動時可能限制','https://oomoto.or.jp/','大本官方網站'],
    '道之驛 てんきてんき丹後':['商店通常約 09:00–17:00；餐飲時段另見公告','冬季與臨時休館日依官方公告','https://tenkitenki-mura.jp/','官方網站'],
    '金剛院':['通常約 09:00–16:00','寺務與冬季天候時可能調整','https://www.kongoin.or.jp/','金剛院官方網站'],
    '府中側：籠神社＋傘松公園':['籠神社參拜與傘松公園纜車時間依季節公告','纜車可能因強風或維護停駛','https://www.amano-hashidate.com/','傘松公園官方資訊'],
    '文珠側：View Land＋智恩寺':['View Land 通常約 09:00–17:00，依季節調整','單軌／吊椅可能因強風或維護停駛','https://www.viewland.jp/','View Land 官方網站'],
    '五老天空塔':['通常約 09:00–17:00，季節可能調整','惡劣天候與維護時休館','https://goro-sky.jp/','五老天空塔官方網站'],
    '舞鶴港とれとれセンター':['通常約 09:00–17:00','星期三等休館日依月曆公告，旺季可能變更','https://toretore.org/','官方網站'],
    '西本願寺':['境內通常清晨開門至傍晚，季節時間不同','法要期間可能限制部分堂宇','https://www.hongwanji.kyoto/','西本願寺官方網站'],
    '京都御苑':['苑地全天開放；休憩設施另有時間','苑內設施休館日依各設施公告','https://fng.or.jp/kyoto/','京都御苑官方網站'],
    '下鴨神社＋糺之森':['境內通常清晨至傍晚參拜，授與所時間另行公告','祭典時動線與時間可能調整','https://www.shimogamo-jinja.or.jp/','下鴨神社官方網站'],
    'HARUKA特急':['依 JR 西日本當日班表','運休與延誤依 JR 西日本公告','https://www.westjr.co.jp/global/tc/travel/shopping/access/train.html','HARUKA 官方資訊']
  };
  Object.entries(info).forEach(([n,v])=>{const x=find(n);if(x){x.hours=v[0];x.note=v[1]+'；紅葉季、特別公開與最後入場以官網當日公告為準。';x.link=v[2];x.linkLabel=v[3];}});

  // 每日穿搭改為依地區與活動差異化。
  const wears=[
    '機場與車站溫差大：薄發熱衣＋針織層＋可收納外套；傍晚東福寺夜間參觀很冷，加圍巾、手套與保暖外套。',
    '大原／高雄／鞍馬皆比市中心冷：保暖內層、薄羽絨、防風外套、圍巾、手套與抓地鞋。',
    '東山步行量大：排汗內層＋毛衣＋輕羽絨，午後回市區可脫層，鞋底需防滑。',
    '洛北早晨偏冷、宇治午後較溫和：洋蔥式三層穿搭，帶輕便雨具並避免厚重手提包。',
    '奈良清晨與保津川船上體感冷：保暖帽、圍巾、手套、防風外層與不怕濺水的鞋。',
    '自駕移動日避免過厚外套妨礙駕駛；下車參拜時再加羽絨，車內準備暖暖包與乾襪。',
    '海岸風強且濕度高：防風防潑水外套、保暖中層、帽子與可固定的圍巾，避免長裙拖地。',
    '寺院石階與展望台海風並存：抓地鞋、薄羽絨加防風殼，車上備一套乾燥保暖層。',
    '市場與紅磚公園較平坦，但五老岳風大：市區層次穿搭外加防風外套，拍照時再脫厚層。',
    '離境日以輕便可穿脫為主：發熱衣＋針織＋薄羽絨，隨身包保留圍巾並方便機上收納。'
  ];
  const lifeInfo={
    '京都站周邊':['Porta 店舖多為 10:00–20:30 左右；伊勢丹多為 10:00–20:00','各樓層與餐飲店公休日不同'],
    '新風館＋LE LABO':['商場多為 11:00–20:00；餐飲店可能延長','不定休，以新風館公告為準'],
    'BAL':['通常 11:00–20:00','不定休，以館方公告為準'],
    'Kyoto LOFT':['通常約 10:00–20:00','依所在商場休館日調整'],
    'KIDDY LAND':['通常約 11:00–20:00','不定休，以分店公告為準'],
    'SOU・SOU 一条街':['多數店舖通常約 12:00–20:00','各店公休日不同'],
    'Richmond Hotel 京都站':['入住與退房依訂房方案，常見為 14:00／11:00','櫃檯全年服務'],
    'Daiwa Roynet Hotel 烏丸四條':['入住與退房依訂房方案，常見為 14:00／11:00','櫃檯全年服務'],
    'Daiwa Roynet Hotel 奈良':['入住與退房依訂房方案，常見為 14:00／11:00','櫃檯全年服務'],
    'Route Inn 龜岡':['入住與退房依訂房方案，常見為 15:00／10:00','櫃檯全年服務'],
    'シーサイド佐竹':['入住與退房依方案，晚餐入住時間須特別確認','休館日依旅館公告'],
    'HOTEL＆湖邸 艸花':['入住與退房依方案，晚餐入住時間須特別確認','休館日依旅館公告'],
    'Route Inn 西舞鶴':['入住與退房依訂房方案，常見為 15:00／10:00','櫃檯全年服務']
  };
  Object.entries(lifeInfo).forEach(([n,v])=>{const x=find(n);if(x){x.hours=x.hours||v[0];x.note=x.note||v[1]+'；請以預約確認信或官方公告為準。';}});
  days.forEach((d,i)=>d.wear=wears[i]);
})();


/* ============ 最終內容整理：每日標題、簡介與住宿名稱 ============ */
(function finalizeKyotoCopy(){
  const titles=[
    ['入洛日和','楓都初章・京都駅前的暖色序曲'],
    ['楓信未定','山里錦秋・三境擇一的紅葉物語'],
    ['東山有秋','東山錦繡・古寺與庭園的秋日長卷'],
    ['茶里鹿影','洛北茶旅・由修學院走向宇治奈良'],
    ['一川嵐色','川舟嵐影・保津川與嵯峨野的一日'],
    ['山盡見海','丹波晚楓・穿越山寺奔向日本海'],
    ['海辺無事','潮騷慢泊・丹後海岸的靜謐休日'],
    ['橋立暮景','海之京都・天橋立與舞鶴之夜'],
    ['港町別章','港町餘韻・舞鶴紅磚與灣景之晨'],
    ['餘白京都','京洛惜別・銀杏晚楓與歸途']
  ];
  days.forEach((d,i)=>{d.title=titles[i][0];d.dayDesc=titles[i][1];});
  const all=days.flatMap(d=>[...(d.spots||[]),...(d.moreSpots||[])]);
  all.forEach(s=>{ if(s.name==='Daiwa Roynet Hotel 京都四條烏丸'||s.name==='大和魯內飯店 京都四條烏丸')s.name='Daiwa Roynet Hotel 烏丸四條'; });

  const advice=/建議|避免|若|如果|只有|不必|優先|確認|視當|依當|人潮|排隊|預留|出發前|當日|現場|可刪|機動|體力|時間不足|不要|適合.*時|再決定/;
  const factualTail={
    attraction:['空間由建築、庭園與周邊景觀共同構成，步行過程能看到不同角度與層次。','秋末的光線、葉色與落葉狀態會讓同一處景觀呈現不同表情。'],
    activity:['體驗的重點在沿途地形、自然環境與移動過程，而不只在抵達終點。','路線會隨季節呈現不同景觀，秋末尤其能感受到山林或水岸的色彩變化。'],
    food:['餐點以店家代表料理與當地食材為主，適合作為認識區域飲食風格的一站。','店內氛圍與菜單會隨季節調整，秋冬通常能見到較溫暖厚實的料理。'],
    shopping:['店內集合生活雜貨、設計選品或地方特色商品，能補充旅行中的實用品與伴手禮。','不同樓層或品牌各有主題，整體比單一專賣店更容易一次比較。'],
    hotel:['住宿提供旅途中休息、整理行李與銜接翌日行程的基地。','客房與公共空間的設備依房型而異，訂房內容以確認信所列方案為準。'],
    transport:['這段交通串接機場、城市或景點，是當日移動的重要環節。','車廂、座位與行李空間依班次與車型而異，實際運行以營運單位公告為準。']
  };
  all.forEach(s=>{
    const sentences=String(s.fullDesc||'').split(/(?<=[。！？])/).map(x=>x.trim()).filter(Boolean);
    const facts=[],tips=[];
    sentences.forEach(x=>(advice.test(x)?tips:facts).push(x));
    if(tips.length){ const moved=tips.join(''); if(!String(s.customInfo||'').includes(moved)) s.customInfo=[s.customInfo,moved].filter(Boolean).join('\n'); }
    const tails=factualTail[s.cat]||factualTail.attraction;
    while(facts.length<3) facts.push(tails[(facts.length)%tails.length]);
    s.fullDesc=facts.slice(0,4).join('');
  });
})();

/* ============ 筆記/照片/自訂景點系統 (LocalStorage 永久保存) ============ */

/* 共用安全寫入函式：localStorage 容量有限（通常僅 5-10MB／裝置），
   照片存多了可能會寫入失敗。統一在這裡攔截錯誤並提示使用者，
   而不是讓資料默默遺失、卻讓使用者誤以為「上傳照片沒反應」。 */
const staleLocal=new Map(); /* 沒寫進這台裝置的欄位：同步成功後要換掉舊內容，免得下次用舊的蓋回雲端 */
/* 空間滿：頂端出現提示與「整理空間」按鈕，一次就好 */
function storageFull(){
  if(document.getElementById('storageBanner')||!document.querySelector('.app'))return;
  const el=document.createElement('div');el.id='storageBanner';el.className='relogin-banner';
  el.innerHTML='<span>這台裝置的瀏覽器空間滿了（所有旅遊網站共用約 5MB）。整理一下就好，不會刪掉資料。</span><button type="button">整理空間</button>';
  el.querySelector('button').onclick=openStoragePanel;
  document.querySelector('.app').prepend(el);
}
function safeSetItem(key, valueObj){
  let localOk = true;
  try {
    localStorage.setItem(key, JSON.stringify(valueObj));staleLocal.delete(key);
  } catch(e) {
    localOk = false;staleLocal.set(key,valueObj);storageFull();
    console.error('localStorage 寫入失敗：', key, e);
  }
  // 若已啟用家人共享同步，改把資料推上雲端；雲端會自動用它自己的（容量大很多的）
  // 離線快取保存，所以就算這台裝置的 localStorage 滿了也不代表資料真的保不住。
  valueObj=normalizeSyncValue(key,valueObj);
  if (!cloudSync.applyingRemote) scheduleCloudPush(key, valueObj);
  if (!localOk && !cloudSync.enabled) {
    /* 剛打開網站、使用者還沒動手時不跳警告，頂端的「整理空間」提示就夠了 */
    if(document.body.classList.contains('family-locked')||(navigator.userActivity&&!navigator.userActivity.hasBeenActive))return false;
    alert('⚠️ 這台裝置瀏覽器的儲存空間已滿，剛才的變更還沒存好。\n\n請按畫面上方的「整理空間」，整理好會自動補存。');
    return false;
  }
  return true;
}

/* 單層誤刪復原：五秒內可撤銷最近一次刪除。 */
let undoTimer=null;
function offerUndo(message,restore){
  const toast=document.getElementById('undoToast'),text=document.getElementById('undoToastText'),btn=document.getElementById('undoToastButton');
  if(!toast||!text||!btn)return;
  clearTimeout(undoTimer);text.textContent=message;toast.hidden=false;
  /* 沒有東西可以復原的「提示訊息」不顯示復原鈕；可復原的給 8 秒，長輩來得及按 */
  btn.hidden=typeof restore!=='function';
  btn.onclick=()=>{clearTimeout(undoTimer);toast.hidden=true;if(typeof restore==='function')restore();};
  undoTimer=setTimeout(()=>{toast.hidden=true;},typeof restore==='function'?8000:3500);
}
function showToast(message){offerUndo(message,null);}
function escHtml(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}

const NOTE_DRAFT_KEY='kyoto_note_drafts_v1';
function readNoteDrafts(){try{return JSON.parse(localStorage.getItem(NOTE_DRAFT_KEY)||'{}');}catch(e){return {};}}
function saveNoteDraft(key,value){const d=readNoteDrafts();if(value)d[key]=value;else delete d[key];try{localStorage.setItem(NOTE_DRAFT_KEY,JSON.stringify(d));}catch(e){}}
const openNoteEditors=new Set();

let notesStore = JSON.parse(localStorage.getItem('kyoto_notes')) || {};
/* 相容舊版資料：以前每個景點只能存一則筆記（字串），現在改成可以新增多筆 */
Object.keys(notesStore).forEach(k=>{
  if (typeof notesStore[k] === 'string') {
    notesStore[k] = notesStore[k].trim() ? [notesStore[k].trim()] : [];
  }
});
function persistNotes(){ safeSetItem('kyoto_notes', notesStore); }

/* 內建「評論與資訊」也可由使用者修改或刪除。undefined=沿用預設、null=隱藏、字串=自訂版本。 */
let infoOverrideStore = JSON.parse(localStorage.getItem('kyoto_info_overrides') || '{}');
function persistInfoOverrides(){ safeSetItem('kyoto_info_overrides', infoOverrideStore); }
function currentBuiltInInfo(key, fallback){
  return Object.prototype.hasOwnProperty.call(infoOverrideStore,key) ? infoOverrideStore[key] : fallback;
}
/* 內建「營業／開放時間」與「重要提點／門票」也可由使用者編輯或清空。
   undefined=沿用預設、null=清空（隱藏）、字串=自訂版本。 */
let fieldOverrideStore = JSON.parse(localStorage.getItem('kyoto_field_overrides') || '{}');
function persistFieldOverrides(){ safeSetItem('kyoto_field_overrides', fieldOverrideStore); }
function fieldOverrideKey(idx, field){ return idx + '::' + field; }
function currentFieldValue(idx, field, fallback){
  const k = fieldOverrideKey(idx, field);
  return Object.prototype.hasOwnProperty.call(fieldOverrideStore, k) ? fieldOverrideStore[k] : (fallback || null);
}
/* 原始預設文字改存在記憶體登記表，不再塞進 onclick 的 HTML 屬性字串裡——
   如果原文含有雙引號，直接內嵌會把 onclick="..." 屬性截斷，導致按鈕失效。 */
window._spotFieldOriginals = window._spotFieldOriginals || {};
function editSpotField(event, idx, field, label){
  if(event)event.stopPropagation();
  if(field==='mapQuery'){openNavFixModal(idx);return;}
  const k = fieldOverrideKey(idx, field);
  const fallback = (window._spotFieldOriginals[idx] || {})[field] || null;
  let current = currentFieldValue(idx, field, fallback);
  if(field==='mapQuery' && current==null) current = currentFieldValue(idx,'name',(window._spotFieldOriginals[idx]||{}).name) || '';
  const next = prompt('編輯' + label, current == null ? '' : current);
  if(next === null) return;
  const value = next.trim();
  fieldOverrideStore[k] = value || null;
  persistFieldOverrides();
  safeRenderDayContent();
  setTimeout(() => document.getElementById('spot-card-' + idx)?.classList.add('open'), 50);
}
function clearSpotField(event, idx, field){
  event.stopPropagation();
  if(!confirm('要清空這筆資訊嗎？')) return;
  fieldOverrideStore[fieldOverrideKey(idx, field)] = null;
  persistFieldOverrides();
  safeRenderDayContent();
  setTimeout(() => document.getElementById('spot-card-' + idx)?.classList.add('open'), 50);
}

/* ============ 統一編輯視窗：名稱／簡介／營業時間／提點／評論／導航地點 ============ */
let _spotEditModalIdx = null;
function openSpotEditModal(event, idx){
  if(event) event.stopPropagation();
  _spotEditModalIdx = idx;
  const orig = window._spotFieldOriginals[idx] || {};
  const infoOrig = window._spotCustomInfoOriginals[idx] || null;
  document.getElementById('editSpotName').value = currentFieldValue(idx, 'name', orig.name) || '';
  document.getElementById('editSpotDesc').value = currentFieldValue(idx, 'desc', orig.desc) || '';
  document.getElementById('editSpotFullDesc').value = currentFieldValue(idx, 'fullDesc', orig.fullDesc) || '';
  document.getElementById('editSpotHours').value = currentFieldValue(idx, 'hours', orig.hours) || '';
  document.getElementById('editSpotDur').value = currentFieldValue(idx, 'dur', orig.dur) || '';
  document.getElementById('hotelAmenityFields').style.display = orig.cat === 'hotel' ? 'block' : 'none';
  HOTEL_AMENITIES.forEach(a => { document.getElementById('editAmen_'+a.id).value = currentFieldValue(idx, 'amen_'+a.id, null) || ''; });
  document.getElementById('editSpotNote').value = currentFieldValue(idx, 'note', orig.note) || '';
  document.getElementById('editSpotInfo').value = currentBuiltInInfo(idx, infoOrig) || '';
  document.getElementById('editSpotMapQuery').value = currentFieldValue(idx, 'mapQuery', null) || '';
  document.getElementById('spotEditModal').classList.add('active');
}
function closeSpotEditModal(){
  document.getElementById('spotEditModal').classList.remove('active');
  _spotEditModalIdx = null;
  flushPendingDayRender();
}
function saveSpotEditModal(){
  const idx = _spotEditModalIdx;
  if(!idx) return;
  const setField = (field, val) => {
    const v = (val || '').trim();
    fieldOverrideStore[fieldOverrideKey(idx, field)] = v || null;
  };
  setField('name', document.getElementById('editSpotName').value);
  setField('desc', document.getElementById('editSpotDesc').value);
  setField('fullDesc', document.getElementById('editSpotFullDesc').value);
  setField('hours', document.getElementById('editSpotHours').value);
  setField('dur', document.getElementById('editSpotDur').value);
  if((window._spotFieldOriginals[idx]||{}).cat === 'hotel') HOTEL_AMENITIES.forEach(a => setField('amen_'+a.id, document.getElementById('editAmen_'+a.id).value));
  setField('note', document.getElementById('editSpotNote').value);
  setField('mapQuery', document.getElementById('editSpotMapQuery').value);
  persistFieldOverrides();
  const infoVal = document.getElementById('editSpotInfo').value.trim();
  infoOverrideStore[idx] = infoVal || null;
  persistInfoOverrides();
  document.getElementById('spotEditModal').classList.remove('active');
  _spotEditModalIdx = null;
  renderDayContent();
  setTimeout(() => document.getElementById('spot-card-' + idx)?.classList.add('open'), 50);
}
function resetSpotEditModal(){
  const idx = _spotEditModalIdx;
  if(!idx) return;
  if(!confirm('確定要把這個景點的名稱、簡介、營業時間、提點、評論、導航地點全部還原成預設嗎？')) return;
  ['name','desc','fullDesc','hours','dur','note','mapQuery','resv','amen_bath','amen_laundry','amen_breakfast','amen_dinner'].forEach(f => delete fieldOverrideStore[fieldOverrideKey(idx, f)]);
  persistFieldOverrides();
  delete infoOverrideStore[idx];
  persistInfoOverrides();
  document.getElementById('spotEditModal').classList.remove('active');
  _spotEditModalIdx = null;
  renderDayContent();
  setTimeout(() => document.getElementById('spot-card-' + idx)?.classList.add('open'), 50);
}

window._spotCustomInfoOriginals = window._spotCustomInfoOriginals || {};
/* (v73 已改寫) */
function deleteBuiltInInfo(key){
  if(!confirm('要刪除這筆預設評論與資訊嗎？'))return;
  infoOverrideStore[key]=null; persistInfoOverrides(); renderDayContent();
  setTimeout(()=>document.getElementById('spot-card-'+key)?.classList.add('open'),50);
}

function addNote(key) {
  const input = document.getElementById('note-input-'+key);
  if(!input) return;
  const text = input.value.trim();
  if(!text) return;
  if(!notesStore[key]) notesStore[key] = [];
  notesStore[key].push(text);
  saveNoteDraft(key,'');openNoteEditors.add(String(key));
  persistNotes();
  renderDayContent();
  setTimeout(()=>{
    const card = document.getElementById('spot-card-'+key); if(card) card.classList.add('open');
    const editArea = document.getElementById('edit-note-'+key); if(editArea) editArea.style.display = 'block';
    const toggleBtn = document.getElementById('btn-note-'+key); if(toggleBtn) toggleBtn.style.display = 'none';
  }, 50);
}
function deleteNote(key, noteIdx) {
  if(!notesStore[key]) return;
  const removed=notesStore[key].splice(noteIdx, 1)[0];
  persistNotes();
  renderDayContent();
  offerUndo('已刪除一筆評論',()=>{if(!notesStore[key])notesStore[key]=[];notesStore[key].splice(noteIdx,0,removed);persistNotes();renderDayContent();});
  setTimeout(()=>{
    const card = document.getElementById('spot-card-'+key); if(card) card.classList.add('open');
  }, 50);
}
/* (v73 已改寫) */
function toggleEditNote(event, key) {
  event.stopPropagation();
  const editArea = document.getElementById('edit-note-'+key);
  const toggleBtn = document.getElementById('btn-note-'+key);
  if (editArea.style.display === 'none') {
    openNoteEditors.add(String(key));
    editArea.style.display = 'block';
    if(toggleBtn) toggleBtn.style.display = 'none';
  } else {
    openNoteEditors.delete(String(key));
    editArea.style.display = 'none';
    if(toggleBtn) toggleBtn.style.display = 'inline-block';
    flushPendingDayRender();
  }
}

/* 景點照片：改用 base64 存進 LocalStorage，重新整理／關閉頁面後仍會保留。
   上傳時會先自動壓縮（最長邊 1600px、JPEG 品質 0.82），
   避免手機原圖動輒 3-8MB，很快就把裝置的 localStorage 容量塞滿導致上傳失敗。 */
let photoStore = JSON.parse(localStorage.getItem('kyoto_photos')) || {};
function persistPhotos(){ return safeSetItem('kyoto_photos', photoStore); }

/* 景點封面：使用者可指定某張照片（或原始配圖）作為主要亮點卡片的封面，
   而不是每次上傳新照片就自動覆蓋原本的封面 */
let coverStore = JSON.parse(localStorage.getItem('kyoto_covers')) || {};
function persistCover(){ safeSetItem('kyoto_covers', coverStore); }
/* (v54 已改寫) */

/* 自訂新增景點：依「天」儲存在 LocalStorage，重新整理後仍會保留 */
let customSpotsStore = JSON.parse(localStorage.getItem('kyoto_custom_spots')) || {};
let hiddenFixedSpotsStore = JSON.parse(localStorage.getItem('kyoto_hidden_fixed_spots')) || {};
function persistHiddenFixedSpots(){ safeSetItem('kyoto_hidden_fixed_spots', hiddenFixedSpotsStore); }
/* v79：11/29 改成五處都去，舊版「二選一」時隱藏的景點恢復顯示（只做一次；'_v79' 記號會同步給家人） */
(function unhideD3ForV79(){
  try{
    const h=hiddenFixedSpotsStore[2];
    if(Array.isArray(h)&&h.includes('_v79'))return;
    const keep=(Array.isArray(h)?h:[]).filter(k=>!['d2-m0','d2-m1','d2-m2','d2-m3','d2-m4'].includes(k));
    hiddenFixedSpotsStore[2]=[...keep,'_v79'];
    setTimeout(persistHiddenFixedSpots,0);
  }catch(e){}
})();
function hideFixedSpot(dayIdx,key){ if(!confirm('要從這一天隱藏此項目嗎？'))return; if(!hiddenFixedSpotsStore[dayIdx])hiddenFixedSpotsStore[dayIdx]=[]; if(!hiddenFixedSpotsStore[dayIdx].includes(key))hiddenFixedSpotsStore[dayIdx].push(key); persistHiddenFixedSpots(); renderDayContent(); updateSpotCount();offerUndo('已隱藏行程項目',()=>{hiddenFixedSpotsStore[dayIdx]=(hiddenFixedSpotsStore[dayIdx]||[]).filter(k=>k!==key);persistHiddenFixedSpots();renderDayContent();updateSpotCount();}); }
function restoreFixedSpots(dayIdx){ if(dayIdx===2)hiddenFixedSpotsStore[2]=['_v79']; else delete hiddenFixedSpotsStore[dayIdx]; persistHiddenFixedSpots(); renderDayContent(); updateSpotCount(); }
function persistCustomSpots(){ safeSetItem('kyoto_custom_spots', customSpotsStore); }
function getCustomSpots(dayIdx){ return customSpotsStore[dayIdx] || []; }

/* 依關鍵字與分類，自動組出一段景點簡介（離線生成，不需要網路，句型會隨機變化避免制式感） */
function generateAutoDesc(name, catKey, keywordsStr, dur){
  const c = CAT[catKey] || CAT.attraction;
  const kws = (keywordsStr||'').split(/[,，、]/).map(s=>s.trim()).filter(Boolean);
  const pick = arr => arr[Math.floor(Math.random()*arr.length)];

  const openers = {
    food: [`提到在地美食，「${name}」是您這趟旅程特別記下的一站`, `「${name}」是您收藏進口袋名單的用餐選擇`, `說到用餐，「${name}」是您這次特別想去嘗試的地方`],
    activity: [`「${name}」是您安排在行程中的一段體驗`, `「${name}」被您加進了這次的戶外／步道行程`, `這次行程中，「${name}」是您特別想安排的活動`],
    shopping: [`「${name}」是您順路想去逛逛的採購點`, `「${name}」被您列進了這趟旅程的購物清單`, `逛街採買方面，「${name}」是您特別留意到的地方`],
    attraction: [`「${name}」是您私房收藏的景點`, `「${name}」被您加進了這趟旅程的必訪名單`, `這次行程中，「${name}」是您特別想造訪的地方`],
    hotel: [`「${name}」是您這晚安排的住宿／休憩地點`, `「${name}」被您排進了這趟旅程的住宿清單`],
    transport: [`「${name}」是您這段行程安排的交通方式`, `「${name}」是您這趟旅程的交通安排之一`],
  };

  const kwSentence = kws.length
    ? (kws.length > 1
        ? `聽說這裡以「${kws.join('、')}」最受喜愛，很值得留意。`
        : `聽說這裡因「${kws[0]}」讓人印象深刻，很值得留意。`)
    : '';

  const closers = {
    food: ['實際營業時間與是否需要訂位，建議出發前再次確認。', '尖峰用餐時段可能需要稍候，建議預留一點彈性時間。', '若人氣較高，建議提早前往或先查詢是否可訂位。'],
    activity: ['出發前建議留意當天天氣與路況，並穿著合適的鞋子。', '建議依體力與時間彈性調整走訪範圍與路線。', '建議事先查詢開放時間與難易度，安排合適的時段前往。'],
    shopping: ['記得留意營業時間，也保留一點伴手禮預算。', '若剛好順路，很適合安排在移動途中稍作停留。', '建議先查一下營業時間，避免撲空。'],
    attraction: ['可依現場狀況彈性安排拍照與停留時間。', '建議留意人潮與光線，安排合適的造訪時段。', '建議事先查詢是否需要預約或有開放時間限制。'],
    hotel: ['記得提前確認入住與退房時間，以及辦理入住的方式。', '建議提前查看周邊生活機能與停車資訊。'],
    transport: ['建議提前確認實際時刻表與轉乘方式。', '建議預留緩衝時間，避免銜接過於緊湊。'],
  };

  const durSentence = dur ? `這裡建議停留${dur}左右。` : '';
  const full = `${pick(openers[catKey] || openers.attraction)}。${kwSentence}${durSentence}${pick(closers[catKey] || closers.attraction)}`;
  const short = `您親自新增的私房${c.label}景點${kws.length ? '，以「'+kws.join('、')+'」最受期待' : ''}。`;
  return {short, full};
}

/* 嘗試連網搜尋景點資料並生成簡介：這個功能只有在 Claude 對話介面「即時建立的 Artifact 畫布」中才能連線；
   本檔案是以可下載的靜態網頁形式提供，不論是在預覽或下載後開啟，通常都無法連上 Anthropic 伺服器，
   會自動改用上面經過強化的離線生成版本，不會中斷操作 */
async function generateAutoDescOnline(name, catKey, keywordsStr, dur){

  const c = CAT[catKey] || CAT.attraction;
  const kws = (keywordsStr||'').trim();
  const searchHint = kws ? `搜尋時請把「${name}」與關鍵字「${kws}」一起考慮，找出跟這些關鍵字最相關的資訊。` : `請直接搜尋「${name}」這個名稱找相關資訊。`;
  const prompt = `請使用網路搜尋工具，查詢京都・奈良・丹後「${name}」這個${c.label}的公開資訊。${searchHint}找到資料後，用繁體中文寫一段約80–120字、適合放進旅遊行程App的景點簡介，語氣自然口語、不要條列式，盡量帶入搜尋到的具體特色（不要只寫「以...聞名」這類空泛說法）。${dur ? '可自然帶入建議停留時間「'+dur+'」，':''}只回傳簡介本文，不要加前言、引號或任何說明文字。若確實搜尋不到這個名稱的公開資訊，才依名稱、分類與關鍵字合理推測寫一段通用但得體的簡介。`;
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 800,
      messages: [{ role: 'user', content: prompt }],
      tools: [{ type: 'web_search_20250305', name: 'web_search' }]
    })
  });
  if(!resp.ok) throw new Error('API 回應失敗：' + resp.status);
  const data = await resp.json();
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  if(!text) throw new Error('沒有取得簡介文字');
  const short = text.length > 44 ? text.slice(0, 44) + '…' : text;
  return { short, full: text };
}

async function addCustomSpot(dayIdx){
  const nameEl = document.getElementById('newSpotName-'+dayIdx);
  const catEl = document.getElementById('newSpotCat-'+dayIdx);
  const kwEl = document.getElementById('newSpotKw-'+dayIdx);
  const durEl = document.getElementById('newSpotDur-'+dayIdx);
  const btnEl = document.getElementById('addSpotBtn-'+dayIdx);
  const statusEl = document.getElementById('addSpotStatus-'+dayIdx);
  const name = nameEl.value.trim();
  if(!name){ nameEl.focus(); return; }
  const catKey = catEl.value;
  const kw = kwEl.value;
  const dur = durEl.value.trim();

  if(btnEl){ btnEl.disabled = true; btnEl.textContent = '正在建立景點…'; }
  if(statusEl){ statusEl.textContent = '正在依名稱與關鍵字建立可離線使用的簡介。'; }
  const generated=generateAutoDesc(name,catKey,kw,dur);
  const {short,full}=generated,genSource='offline';

  const spot = S(name, catKey, short, { fullDesc: full, dur: dur || null, genSource });
  if(!customSpotsStore[dayIdx]) customSpotsStore[dayIdx] = [];
  customSpotsStore[dayIdx].push(spot);
  persistCustomSpots();
  nameEl.value=''; kwEl.value=''; durEl.value='';
  renderDayContent();
  updateSpotCount();
  if(btnEl){btnEl.disabled=false;btnEl.textContent='＋ 新增並自動生成簡介';}
}
function delCustomSpot(dayIdx, i){
  if(!customSpotsStore[dayIdx]) return;
  /* v81：不再把它從清單「切掉」，只標記為已刪除。
     自訂景點的筆記、照片、評論、副景點都是用「第幾個」對應的；以前切掉後面的景點會往前補位，
     導致下一個景點接收到被刪景點的筆記照片（自己的反而不見）。標記刪除就不會錯位，也能完整復原。 */
  const cur=customSpotsStore[dayIdx][i];if(!cur||cur.deleted)return;
  customSpotsStore[dayIdx][i]={...cur,deleted:true};
  persistCustomSpots();
  renderDayContent();
  updateSpotCount();
  offerUndo('已刪除自訂景點',()=>{const a=customSpotsStore[dayIdx];if(!a||!a[i])return;const r={...a[i]};delete r.deleted;a[i]=r;persistCustomSpots();renderDayContent();updateSpotCount();});
}
function toggleEditSpot(idx){
  const el = document.getElementById('spot-edit-'+idx);
  if(el) el.style.display = (el.style.display === 'none' || !el.style.display) ? 'block' : 'none';
}
function saveSpotEdit(dayIdx, i, idx){
  if(!customSpotsStore[dayIdx] || !customSpotsStore[dayIdx][i]) return;
  const shortEl = document.getElementById('spot-edit-short-'+idx);
  const fullEl = document.getElementById('spot-edit-full-'+idx);
  const spot = customSpotsStore[dayIdx][i];
  const newShort = shortEl ? shortEl.value.trim() : '';
  const newFull = fullEl ? fullEl.value.trim() : '';
  if(newShort) spot.desc = newShort;
  if(newFull) spot.fullDesc = newFull;
  spot.genSource = 'edited';
  persistCustomSpots();
  renderDayContent();
  updateSpotCount();
}
function updateSpotCount(){
  let total = days.reduce((a,d)=>a+d.spots.length + (d.moreSpots?d.moreSpots.length:0),0);
  Object.values(customSpotsStore).forEach(arr => total += (Array.isArray(arr)?arr.filter(x=>x&&!x.deleted).length:0));
  document.getElementById('spotCount').textContent = total;
}

/* ============ 景點排序 (LocalStorage 永久保存) ============ */
const MAIN_CATS = ['attraction','activity','transport'];
const LIFE_CATS = ['food','shopping','hotel'];
let orderStore = JSON.parse(localStorage.getItem('kyoto_order')) || {};
function persistOrder(){ safeSetItem('kyoto_order', orderStore); }
function getOrderKey(dayIdx, listType){ return dayIdx + '-' + listType; }

/* (v52 已改寫) */

/* 內建的預設顯示順序（沒有自己調整過順序時使用）。
   11/29：永觀堂 → 南禪寺 → 天授庵 → 無鄰菴 → 午餐 → 真如堂 → 金戒光明寺 */
const BUILTIN_ORDER={'2-main':['d2-m1','d2-m2','d2-m3','d2-m4','d2-m5','d2-m0','d2-m6'],'8-main':['d7-m0','d8-m1','d8-m2','d8-m0']};
/* 改版前存的順序不含新加入的景點：視為舊順序、不採用（資料不刪除），改用新的內建順序 */
const BUILTIN_ORDER_SINCE={'2-main':'d2-m5','8-main':'d7-m0'};
function savedOrder(okey){
  const o=orderStore[okey];
  if(!o||!o.length)return null;
  const mark=BUILTIN_ORDER_SINCE[okey];
  if(mark&&!o.includes(mark))return null;
  return o;
}
function applyOrder(dayIdx, listType, list){
  const okey = getOrderKey(dayIdx, listType);
  const naturalKeys = list.map(o=>o.key);
  let order = savedOrder(okey) || BUILTIN_ORDER[okey];
  if(!order || !order.length) return list;
  order = order.filter(k=>naturalKeys.includes(k));
  naturalKeys.forEach(k=>{ if(!order.includes(k)) order.push(k); });
  const byKey = {}; list.forEach(o=>byKey[o.key]=o);
  return order.map(k=>byKey[k]).filter(Boolean);
}

function moveSpot(dayIdx, listType, key, dir){
  const natural = getNaturalList(dayIdx, listType);
  const naturalKeys = natural.map(o=>o.key);
  const okey = getOrderKey(dayIdx, listType);
  let order = savedOrder(okey);
  if(!order) order = (BUILTIN_ORDER[okey]||naturalKeys).slice();
  else {
    order = order.filter(k=>naturalKeys.includes(k));
    naturalKeys.forEach(k=>{ if(!order.includes(k)) order.push(k); });
  }
  const i = order.indexOf(key);
  const j = i + dir;
  if(i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  orderStore[okey] = order;
  persistOrder();
  renderDayContent();
}

/* ============ 景點內「資訊與評論」區塊排序 (LocalStorage 永久保存) ============ */
let blockOrderStore = JSON.parse(localStorage.getItem('kyoto_block_order')) || {};
function persistBlockOrder(){ safeSetItem('kyoto_block_order', blockOrderStore); }
function moveBlock(spotKey, blockId, dir, hasBadges, hasInfo){
  const naturalIds = [];
  if(hasBadges) naturalIds.push('badges');
  if(hasInfo) naturalIds.push('info');
  naturalIds.push('note');
  let order = blockOrderStore[spotKey];
  if(!order || !order.length) order = naturalIds.slice();
  else {
    order = order.filter(id=>naturalIds.includes(id));
    naturalIds.forEach(id=>{ if(!order.includes(id)) order.push(id); });
  }
  const i = order.indexOf(blockId);
  const j = i + dir;
  if(i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  blockOrderStore[spotKey] = order;
  persistBlockOrder();
  renderDayContent();
}


let routeMapStore = JSON.parse(localStorage.getItem('kyoto_route_maps')) || {};
function persistRouteMaps(){ safeSetItem('kyoto_route_maps', routeMapStore); }
async function handleRouteMapUpload(e, dayIdx){
  const files = Array.from(e.target.files || []); e.target.value='';
  if(!files.length) return;
  if(!routeMapStore[dayIdx]) routeMapStore[dayIdx] = [];
  updateSyncStatus(null,'saving');
  try{
    const urls=[]; for(const f of files) urls.push(await uploadMediaFile(f,`route-maps/day-${dayIdx}`));
    routeMapStore[dayIdx].push(...urls); persistRouteMaps(); renderDayContent();
  }catch(err){ reportUploadError(err); updateSyncStatus(err); }
}
function removeRouteMap(dayIdx, i){
  if(!routeMapStore[dayIdx]) return;
  const removed=routeMapStore[dayIdx].splice(i, 1)[0];
  persistRouteMaps();
  renderDayContent();
  offerUndo('已刪除路線圖',()=>{if(!routeMapStore[dayIdx])routeMapStore[dayIdx]=[];routeMapStore[dayIdx].splice(i,0,removed);persistRouteMaps();renderDayContent();});
}

/* 每日交通補充：可自行新增集合地點、導航位置、文字提醒及上車點／時刻表圖片。 */
let transportExtrasStore = JSON.parse(localStorage.getItem('kyoto_transport_extras')) || {};
function transportExtrasFor(dayIdx){
  if(!transportExtrasStore[dayIdx])transportExtrasStore[dayIdx]={notes:[],images:[]};
  transportExtrasStore[dayIdx].notes=Array.isArray(transportExtrasStore[dayIdx].notes)?transportExtrasStore[dayIdx].notes:[];
  transportExtrasStore[dayIdx].images=Array.isArray(transportExtrasStore[dayIdx].images)?transportExtrasStore[dayIdx].images:[];
  return transportExtrasStore[dayIdx];
}
function persistTransportExtras(){safeSetItem('kyoto_transport_extras',transportExtrasStore);}
function addTransportExtra(dayIdx,segmentKey='other'){
  const fieldKey=`${dayIdx}-${segmentKey}`;
  const title=document.getElementById(`transportExtraTitle-${fieldKey}`)?.value.trim();
  const detail=document.getElementById(`transportExtraDetail-${fieldKey}`)?.value.trim();
  const location=document.getElementById(`transportExtraLocation-${fieldKey}`)?.value.trim();
  if(!title){alert('請先輸入交通資訊標題');return;}
  transportExtrasFor(dayIdx).notes.push({id:stableItemId('transport',[Date.now(),title]),segmentKey,title,detail,location});
  persistTransportExtras();renderDayContent();
}
function removeTransportExtra(dayIdx,i){
  const list=transportExtrasFor(dayIdx).notes,removed=list.splice(i,1)[0];persistTransportExtras();renderDayContent();
  offerUndo('已刪除交通補充',()=>{list.splice(i,0,removed);persistTransportExtras();renderDayContent();});
}
async function handleTransportImageUpload(e,dayIdx,segmentKey='other'){
  const files=[...(e.target.files||[])];e.target.value='';if(!files.length)return;
  updateSyncStatus(null,'saving');
  try{
    const target=transportExtrasFor(dayIdx).images;
    for(const file of files)target.push({url:await uploadMediaFile(file,`transport/day-${dayIdx}`),segmentKey,title:file.name.replace(/\.[^.]+$/,'')||'交通圖片'});
    persistTransportExtras();renderDayContent();
  }catch(err){reportUploadError(err);updateSyncStatus(err);}
}
function renameTransportImage(dayIdx,i){
  const image=transportExtrasFor(dayIdx).images[i];if(!image)return;
  const next=prompt('圖片名稱（例如：京都站 8 號月台、19 號巴士站牌）',image.title||'');
  if(next===null)return;image.title=next.trim()||'交通圖片';persistTransportExtras();renderDayContent();
}
function removeTransportImage(dayIdx,i){
  const list=transportExtrasFor(dayIdx).images,removed=list.splice(i,1)[0];persistTransportExtras();renderDayContent();
  offerUndo('已移除交通圖片',()=>{list.splice(i,0,removed);persistTransportExtras();renderDayContent();});
}
function transportSegmentExtrasHTML(dayIdx,segmentKey){
  const data=transportExtrasFor(dayIdx);
  const segOf=k=>isOrphanTransportSeg(dayIdx,k)?'other':(k||'other');
  const notes=data.notes.map((n,i)=>({n,i})).filter(x=>segOf(x.n.segmentKey)===segmentKey);
  const images=data.images.map((img,i)=>({img,i})).filter(x=>segOf(x.img.segmentKey)===segmentKey);
  const noteHTML=notes.length?`<div class="transport-extra-notes">${notes.map(({n,i})=>`<article><div><strong>${escHtml(n.title)}</strong>${n.detail?`<p>${escHtml(n.detail)}</p>`:''}</div><div class="transport-extra-actions">${n.location?`<a href="${escAttr(mapsLink(n.location))}" target="_blank" rel="noopener">導航</a>`:''}<button class="edit-only" onclick="removeTransportExtra(${dayIdx},${i})">刪除</button></div></article>`).join('')}</div>`:'';
  const imageHTML=images.length?`<div class="transport-extra-gallery">${images.map(({img,i})=>`<figure><img src="${escAttr(img.url)}" alt="${escAttr(img.title||'交通圖片')}" loading="lazy" onclick="openAttachModal('${escAttr(img.url)}')"><figcaption>${escHtml(img.title||'交通圖片')}</figcaption><div class="edit-only"><button onclick="renameTransportImage(${dayIdx},${i})">改名</button><button onclick="removeTransportImage(${dayIdx},${i})">刪除</button></div></figure>`).join('')}</div>`:'';
  const fieldKey=`${dayIdx}-${segmentKey}`;
  return `<div class="transport-segment-extra">${noteHTML}${imageHTML}<details class="transport-segment-add edit-only"><summary>＋ 補充這一段</summary><div class="transport-extra-form"><input id="transportExtraTitle-${fieldKey}" placeholder="例如：京都站 8 號月台"><textarea id="transportExtraDetail-${fieldKey}" rows="2" placeholder="班次、出口、集合時間或備註"></textarea><input id="transportExtraLocation-${fieldKey}" placeholder="導航位置（可留空）"><div class="transport-segment-buttons"><button onclick="addTransportExtra(${dayIdx},'${segmentKey}')">儲存文字</button><button class="secondary" onclick="document.getElementById('transportExtraFile-${fieldKey}').click()">上傳圖片</button></div></div></details><input id="transportExtraFile-${fieldKey}" type="file" accept="image/*" multiple hidden onchange="handleTransportImageUpload(event,${dayIdx},'${segmentKey}')"></div>`;
}
/* 交通步驟改版（routeKey）後，掛在舊步驟上的補充說明／圖片不會不見，改放到「其他舊版交通補充」 */
function isOrphanTransportSeg(dayIdx,key){
  const plan=transportPlans[dayIdx];
  if(!key||!plan)return false;
  /* 只處理內建交通步驟的 key；不在目前步驟清單裡的，就放到「其他舊版交通補充」，不會消失 */
  if(!/^(route|v\d+|choice-\d+(-v\d+)?)-\d+$|^drive-0$/.test(key))return false;
  const cur=new Set();
  (plan.routes||[]).forEach((r,i)=>cur.add(`${plan.routeKey||'route'}-${i}`));
  (plan.choices||[]).forEach((c,ci)=>(c.routes||[]).forEach((r,i)=>cur.add(`${c.key||'choice-'+ci}-${i}`)));
  if(plan.drive&&!plan.routes)cur.add('drive-0');
  return !cur.has(key);
}
function legacyTransportExtrasHTML(dayIdx){
  const data=transportExtrasFor(dayIdx);
  const isOld=x=>!x.segmentKey||isOrphanTransportSeg(dayIdx,x.segmentKey);
  if(!data.notes.some(isOld)&&!data.images.some(isOld))return '';
  return `<details class="transport-legacy"><summary>其他舊版交通補充</summary>${transportSegmentExtrasHTML(dayIdx,'other')}</details>`;
}

/* ============ RENDER: ITINERARY ============ */
const dayScroll = document.getElementById('dayScroll');
const dayContent = document.getElementById('dayContent');
let activeDay = 0;

const FALLBACK_IMAGE='data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f4dfc1"/><stop offset="1" stop-color="#b9d7d8"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="950" cy="135" r="52" fill="#fff3bd"/><path d="M0 560 Q230 360 460 560 T920 550 T1380 560 V700 H0Z" fill="#749a83" opacity=".85"/><text x="600" y="315" text-anchor="middle" font-size="58" font-family="sans-serif" fill="#6d5141">京都・奈良・丹後</text><text x="600" y="380" text-anchor="middle" font-size="26" font-family="sans-serif" fill="#6d5141">圖片暫時無法載入</text></svg>`);
function imageErrorFallback(img){if(!img||img.dataset.fallbackApplied)return;img.dataset.fallbackApplied='1';img.src=FALLBACK_IMAGE;}
function mapsLink(value){
  const v=String(value||'').trim();
  if(/^https?:\/\//i.test(v))return v;
  if(/^[-+]?\d{1,3}(?:\.\d+)?\s*[,，]\s*[-+]?\d{1,3}(?:\.\d+)?$/.test(v))return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(v.replace('，',','));
  return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(v+' Japan');
}

function tripTodayIndex(now=new Date()){
  const y=now.getFullYear(),m=now.getMonth()+1,d=now.getDate();
  if(y!==2026)return -1;
  return days.findIndex(x=>{const [mm,dd]=x.date.split('/').map(Number);return mm===m&&dd===d;});
}
function goToToday(){
  const i=tripTodayIndex();setActiveDay(i>=0?i:0);
  if(i<0&&typeof showToast==='function'){const now=new Date();showToast(now<new Date(2026,10,27)?'旅程還沒開始，先顯示第 1 天（11/27）':'旅程已結束，顯示第 1 天');}
}
/* 旅途中 App 放在背景過夜，隔天打開時自動切到「今天」（使用者正在看別天時不打擾，只在停在昨天時切換） */
let _lastSeenDate=new Date().toDateString();
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible')return;
  const nowStr=new Date().toDateString();if(nowStr===_lastSeenDate)return;
  _lastSeenDate=nowStr;
  const t=tripTodayIndex();if(t<0)return;
  if(typeof activeDay==='number'&&activeDay===t-1&&!document.getElementById('formModal')){setActiveDay(t);if(typeof showToast==='function')showToast(`早安！已切到今天：D${days[t].dayNum}・${days[t].date}`);}
  else renderDayChips();
});

function renderDayChips(){
  const today=tripTodayIndex();
  dayScroll.innerHTML = `<button class="today-chip" onclick="goToToday()">今日</button>`
    +`<div class="day-chip special-chip ${activeDay==='eat'?'active':''}" onclick="setActiveDay('eat')"><div class="d"><img class="chip-ic" src="images/nav-food.webp" alt=""></div><div class="m">吃·京都</div></div>`
    +`<div class="day-chip special-chip ${activeDay==='shop'?'active':''}" onclick="setActiveDay('shop')"><div class="d"><img class="chip-ic" src="images/nav-shopping.webp" alt=""></div><div class="m">逛·京都</div></div>`
    +`<div class="day-chip special-chip map-chip ${activeDay==='map'?'active':''}" onclick="setActiveDay('map')"><div class="d"><img class="chip-ic" src="images/nav-route.webp" alt=""></div><div class="m">吃逛地圖</div></div>`
    +days.map((d,i)=>`
    <div class="day-chip ${i===activeDay?'active':''} ${i===today?'is-today':''}${dayRainy(i)?' rainy':''}" data-i="${i}"${dayRainy(i)?' title="預報降雨機率高"':''} onclick="setActiveDay(${i})">
      <div class="d">${d.date}</div>
      <div class="m">週${d.weekday}</div>
    </div>`).join('');
  if(typeof renderMarksBar==='function'&&typeof marksStore!=='undefined')renderMarksBar();
  if(typeof renderDayTools==='function')renderDayTools();
}

let activeSubTabStore = {}; /* dayIdx -> 'main' | 'transport' | 'more' | 'routemap' */

function transportPlanHTML(dayIdx){
  const plan=transportPlans[dayIdx];
  if(!plan)return `<section class="transport-plan"><div class="tp-head"><div><small>D${days[dayIdx].dayNum}・${days[dayIdx].date}</small><strong>今日交通</strong></div><img src="images/deer-car.webp" alt="" width="64" height="45"></div>${customTransportHTML(dayIdx)}${transportAddBarHTML(dayIdx)}</section>`;
  const routes=(rows,prefix='route')=>`<div class="transport-steps">${(rows||[]).map((r0,i)=>{const segmentKey=`${prefix}-${i}`;const sk=`tp${dayIdx}-${segmentKey}`;if(currentFieldValue(sk,'hidden',null)==='1')return '';const r={from:currentFieldValue(sk,'from',r0.from)||r0.from,to:currentFieldValue(sk,'to',r0.to)||r0.to,mode:currentFieldValue(sk,'mode',r0.mode)||r0.mode,time:currentFieldValue(sk,'time',r0.time)||r0.time,note:currentFieldValue(sk,'note',r0.note)||r0.note,nav:currentFieldValue(sk,'to',null)?null:(r0.nav||null)};window._tpOrig=window._tpOrig||{};window._tpOrig[sk]=r0;return `<div class="transport-step"><span class="transport-step-no">${i+1}</span><div class="transport-step-main"><div class="transport-points"><strong>${escHtml(r.from)}</strong><span>→</span><strong>${escHtml(r.to)}</strong></div><div class="transport-meta"><b>${escHtml(r.mode)}</b><span>⏱ ${escHtml(r.time)}</span></div><small>${escHtml(r.note)}</small>${tpGoButtonsHTML(dayIdx,r,i===(rows||[]).length-1)}<div class="edit-only tp-step-actions"><button type="button" onclick="editTransportStep('${sk}')">✎ 修改</button><button type="button" onclick="deleteTransportStep('${sk}')">🗑 刪除</button></div>${transportSegmentExtrasHTML(dayIdx,segmentKey)}</div></div>`;}).join('')}</div>`;
  const body=plan.choices?`<div class="transport-choice-list">${(()=>{const pk=dayPlanDecided(dayIdx);const openIdx=Math.max(0,plan.choices.findIndex(c=>c.plan&&c.plan===pk));return plan.choices.map((choice,i)=>`<details class="transport-choice"${i===openIdx?' open':''}><summary>${escHtml(choice.name)}${choice.plan&&choice.plan===pk?'<em class="tc-picked">已選</em>':''}<span>展開路線</span></summary>${routes(choice.routes,choice.key||`choice-${i}`)}</details>`).join('');})()}</div>`:(plan.drive&&!plan.routes)?`<div class="transport-drive-card"><span>🚗</span><div><strong>今天全程自駕</strong><small>按下方按鈕開啟當日主要地點導航；停車、休息站與道路狀況以當日為準。</small>${transportSegmentExtrasHTML(dayIdx,'drive-0')}</div></div>`:routes(plan.routes,plan.routeKey||'route');
  return `<section class="transport-plan"><div class="tp-head"><div><small>D${days[dayIdx].dayNum}・${days[dayIdx].date}</small><strong>今日交通</strong></div><img src="images/deer-car.webp" alt="" width="64" height="45"></div><div class="transport-alert">⚠️ ${escHtml(plan.alert)}</div>${body}${customTransportHTML(dayIdx)}${legacyTransportExtrasHTML(dayIdx)}${transportAddBarHTML(dayIdx)}<div class="transport-actions"><a href="https://www.google.com/maps/dir/?api=1&travelmode=${plan.drive?'driving':'transit'}&destination=${encodeURIComponent(currentFieldValue('day'+dayIdx+'-nav','mapQuery',null)||(days[dayIdx].region+' Japan'))}" target="_blank" rel="noopener">📍 開啟今日導航</a><button type="button" class="edit-only tp-nav-fix" onclick="editSpotField(event,'day${dayIdx}-nav','mapQuery','今日導航目的地（地址、經緯度或關鍵字）')">修正導航</button><button type="button" class="edit-only tp-nav-fix" onclick="restoreTransportSteps(${dayIdx})">↺ 還原本日交通步驟</button></div></section>`;
}

function setActiveDay(i) {
  if(typeof closeSpotDetail==='function')closeSpotDetail();
  activeDay = i;
  renderDayChips();
  renderDayContent();
  document.getElementById('view-itinerary').scrollIntoView({behavior:'smooth', block:'start'});
}

/* 全站搜尋：包含 10 天內建景點、自訂景點、餐廳、購物與住宿。 */
function allSearchableSpots(){
  const out=[];
  days.forEach((day,day0)=>{
    const dayIdx=day0;
    const add=(spot,key)=>{
      const dayIdx=(typeof spotDayOf==='function'?spotDayOf(key):null)??day0;
      const day=days[dayIdx];
      if((hiddenFixedSpotsStore[dayIdx]||[]).includes(key))return;
      const name=currentFieldValue(key,'name',spot.name)||spot.name;
      const desc=currentFieldValue(key,'desc',spot.desc)||spot.desc||'';
      const full=currentFieldValue(key,'fullDesc',spot.fullDesc)||spot.fullDesc||'';
      const info=currentBuiltInInfo(key,spot.customInfo||'')||'';
      const listType=(spot.main||MAIN_CATS.includes(spot.cat))?'main':'more';
      out.push({dayIdx,key,listType,name,desc,cat:spot.cat,text:[name,desc,full,info,(spot.tags||[]).join(' '),day.region,day.title].join(' ').toLocaleLowerCase('zh-Hant')});
    };
    (day.spots||[]).forEach((spot,i)=>add(spot,`d${dayIdx}-m${i}`));
    (day.moreSpots||[]).forEach((spot,i)=>add(spot,`d${dayIdx}-s${i}`));
    (customSpotsStore[dayIdx]||[]).forEach((spot,i)=>{if(!spot.deleted)add(spot,`d${dayIdx}-c${i}`);});
    const plan=transportPlans[dayIdx];
    if(plan){
      const routeText=[...(plan.routes||[]),...(plan.choices||[]).flatMap(c=>c.routes||[])].map(r=>[r.from,r.to,r.mode,r.time,r.note].join(' ')).join(' ');
      out.push({dayIdx,key:'transport-'+dayIdx,listType:'transport',name:'每日交通速查',desc:plan.summary,cat:'transport',text:[plan.summary,plan.alert,routeText,'交通 巴士 地下鐵 電車 計程車 自駕'].join(' ').toLocaleLowerCase('zh-Hant')});
    }
    const extras=transportExtrasStore[dayIdx];
    (extras?.notes||[]).forEach((n,i)=>out.push({dayIdx,key:`transport-extra-${dayIdx}-${i}`,listType:'transport',name:n.title||'交通補充',desc:n.detail||n.location||'',cat:'transport',text:[n.title,n.detail,n.location,'交通補充 集合 月台 班次'].filter(Boolean).join(' ').toLocaleLowerCase('zh-Hant')}));
  });
  return out;
}
function runGlobalSearch(raw){
  const query=String(raw||'').trim().toLocaleLowerCase('zh-Hant');
  document.querySelectorAll('#globalSearchDesktop,#globalSearchMobile').forEach(input=>{if(input.value!==raw)input.value=raw;});
  const targets=[document.getElementById('globalSearchResultsDesktop'),document.getElementById('globalSearchResultsMobile')].filter(Boolean);
  if(!query){targets.forEach(el=>{el.classList.remove('open');el.innerHTML='';});return;}
  const terms=query.split(/\s+/).filter(Boolean);
  const results=allSearchableSpots().filter(item=>terms.every(term=>item.text.includes(term))).slice(0,16);
  const html=results.length?results.map(item=>{
    const day=days[item.dayIdx],cat=CAT[item.cat]||CAT.attraction;
    return `<button class="search-result-item" type="button" onclick="jumpToSearchResult(${item.dayIdx},'${item.key}','${item.listType}')"><span class="search-result-day">D${day.dayNum}<br>${day.date}</span><span class="search-result-copy"><strong>${cat.emoji} ${escHtml(item.name)}</strong><small>${escHtml(item.desc||day.region)}</small></span></button>`;
  }).join(''):`<div class="search-empty">找不到符合「${escHtml(raw)}」的行程</div>`;
  targets.forEach(el=>{el.innerHTML=html;el.classList.add('open');});
}
function jumpToSearchResult(dayIdx,key,listType){
  if(typeof isMasterKey==='function'&&isMasterKey(key)){
    const p=planOf(key);
    if(p!=null){dayIdx=p;listType='more';}
    else{const sp=spotByKey(key);setTab('itinerary');setActiveDay(sp&&sp.cat==='shopping'?'shop':'eat');setTimeout(()=>openSpotDetail(key),80);return;}
  }
  setTab('itinerary');
  activeDay=dayIdx;activeSubTabStore[dayIdx]=listType;
  renderDayChips();renderDayContent();
  document.querySelectorAll('#globalSearchDesktop,#globalSearchMobile').forEach(input=>input.value='');
  document.querySelectorAll('.global-search-results').forEach(el=>{el.classList.remove('open');el.innerHTML='';});
  setTimeout(()=>{
    const card=document.getElementById('spot-card-'+key);
    if(card){card.classList.add('open');openSpotCardKeys.add(String(key));card.scrollIntoView({behavior:'smooth',block:'center'});}
    else if(listType==='transport')document.querySelector('.transport-plan')?.scrollIntoView({behavior:'smooth',block:'start'});
  },80);
}
document.addEventListener('keydown',event=>{if(event.key==='Escape')runGlobalSearch('');});
document.addEventListener('click',event=>{
  if(!event.target.closest?.('.global-search-input-wrap,.global-search-results')){
    document.querySelectorAll('.global-search-results').forEach(el=>el.classList.remove('open'));
  }
});
document.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.target.matches?.('#globalSearchDesktop,#globalSearchMobile')){
    const scope=event.target.id==='globalSearchDesktop'?'#globalSearchResultsDesktop':'#globalSearchResultsMobile';
    document.querySelector(scope+' .search-result-item')?.click();
  }
});

/* 保留景點卡片展開狀態，避免背景同步重繪後自動收合。 */
const openSpotCardKeys = new Set();
function rememberOpenSpotCards(){
  document.querySelectorAll('[id^="spot-card-"].open').forEach(card=>{
    openSpotCardKeys.add(card.id.replace('spot-card-',''));
  });
}
function restoreOpenSpotCards(){
  openSpotCardKeys.forEach(key=>{
    const card=document.getElementById('spot-card-'+key);
    if(card) card.classList.add('open');
  });
}
/* (v56 已改寫) */

function spotCardHTML(spot, key, isMainSpot, customMeta, orderInfo, fixedMeta){
  const idx = key;
  const c = CAT[spot.cat];
  const badges = [];
  if(spot.tags){
    spot.tags.forEach(t=>{
      if(t==='必吃') badges.push('<span class="badge b-eat">🍴 必吃</span>');
      if(t==='必買') badges.push('<span class="badge b-buy">🎁 必買</span>');
      if(t==='必拍') badges.push('<span class="badge b-photo">📸 必拍</span>');
    });
  }
  
  const infoBits = [];
  window._spotFieldOriginals[idx] = { cat: spot.cat, dur: spot.dur || null, hours: spot.hours || null, note: spot.note || null, name: spot.name || null, desc: spot.desc || null, fullDesc: spot.fullDesc || null };
  const displayName = currentFieldValue(idx, 'name', spot.name) || spot.name;
  const displayDesc = currentFieldValue(idx, 'desc', spot.desc) || spot.desc;
  const displayFullDesc = currentFieldValue(idx, 'fullDesc', spot.fullDesc) || displayDesc;
  const navQuery = currentFieldValue(idx, 'mapQuery', null) || spot.mapQuery || displayName;
  const safeName=escHtml(displayName),safeDesc=escHtml(displayDesc),safeFullDesc=escHtml(displayFullDesc);
  const durVal = currentFieldValue(idx, 'dur', spot.dur);
  if(durVal) infoBits.push(`<div class="info-item"><div class="k field-k-row">建議停留<span class="field-edit-actions"><button onclick="event.stopPropagation(); editSpotField(event,'${idx}','dur','建議停留時間')" title="編輯">編輯</button><button onclick="event.stopPropagation(); clearSpotField(event,'${idx}','dur')" title="清空">✕</button></span></div><div class="v">${escHtml(durVal)}</div></div>`);
  else infoBits.push(`<div class="info-item is-empty"><div class="k">建議停留</div><div class="v"><button class="field-add-btn" onclick="event.stopPropagation(); editSpotField(event,'${idx}','dur','建議停留時間')">＋ 新增</button></div></div>`);
  if(spot.cat==='hotel') infoBits.unshift(hotelAmenityBlock(idx));
  const hoursVal = currentFieldValue(idx, 'hours', spot.hours);
  if(hoursVal) infoBits.push(`<div class="info-item"><div class="k field-k-row">營業／開放時間<span class="field-edit-actions"><button onclick="event.stopPropagation(); editSpotField(event,'${idx}','hours','營業／開放時間')" title="編輯">編輯</button><button onclick="event.stopPropagation(); clearSpotField(event,'${idx}','hours')" title="清空">✕</button></span></div><div class="v info-hours">${escHtml(hoursVal)}</div></div>`);
  else infoBits.push(`<div class="info-item is-empty"><div class="k">營業／開放時間</div><div class="v"><button class="field-add-btn" onclick="event.stopPropagation(); editSpotField(event,'${idx}','hours','營業／開放時間')">＋ 新增</button></div></div>`);
  const noteVal = currentFieldValue(idx, 'note', spot.note);
  if(noteVal) infoBits.push(`<div class="info-item full-w important-info"><div class="k field-k-row">重要提點／門票<span class="field-edit-actions"><button onclick="event.stopPropagation(); editSpotField(event,'${idx}','note','重要提點／門票')" title="編輯">編輯</button><button onclick="event.stopPropagation(); clearSpotField(event,'${idx}','note')" title="清空">✕</button></span></div><div class="v">${brText(noteVal)}</div></div>`);
  else infoBits.push(`<div class="info-item full-w is-empty"><div class="k">重要提點／門票</div><div class="v"><button class="field-add-btn" onclick="event.stopPropagation(); editSpotField(event,'${idx}','note','重要提點／門票')">＋ 新增</button></div></div>`);
  
  const userPhotos = photoStore[idx] || [];
  const thumbImgs = [];
  const thumbImgsAreUserPhotos = false;
  const coverUrl = coverUrlFor(idx, spot);
  const bg = coverUrl || FALLBACK_IMAGE;
  const detailUrl = detailUrlFor(idx, spot);

  /* 使用者新增的資訊：可新增多筆，各自獨立刪除，不會互相覆蓋 */
  let userNotes = notesStore[idx] || [];
  let notesListHTML = userNotes.length ? userNotes.map((n,ni)=>`<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; margin-top:6px; padding-top:6px; border-top:1px dashed rgba(0,0,0,0.12);"><span style="flex:1; white-space:pre-line;">${escHtml(n)}</span><span class="note-actions"><button onclick="event.stopPropagation(); editNote('${idx}', ${ni})" title="編輯">編輯</button><button onclick="event.stopPropagation(); deleteNote('${idx}', ${ni})" title="刪除">刪除</button></span></div>`).join('') : '';
  const builtInInfo = currentBuiltInInfo(idx, spot.customInfo || null);
  window._spotCustomInfoOriginals[idx] = spot.customInfo || null;
  let displayInfo = '';
  if (builtInInfo) displayInfo += `<div class="built-in-info-row"><span class="built-in-info-text">${brText(builtInInfo)}</span><span class="note-actions built-in-actions"><button onclick="event.stopPropagation(); editBuiltInInfo('${idx}')" title="編輯這筆">編輯</button><button onclick="event.stopPropagation(); deleteBuiltInInfo('${idx}')" title="刪除這筆">刪除</button></span></div>`;
  if (notesListHTML) displayInfo += `<div class="user-info-list" style="margin-top:${builtInInfo ? '8px' : '0'};"><span class="user-info-label">✏️ 您新增的資訊：</span>${notesListHTML}</div>`;

  let customInfoBox = '';
  if (displayInfo) {
    customInfoBox = `<div class="custom-info-box" onclick="event.stopPropagation()"><div class="custom-info-heading"><b>💬 評論與資訊</b><button class="custom-info-add" onclick="toggleEditNote(event, '${idx}')">＋ 新增</button></div>${displayInfo}</div>`;
  }

  const noteDraft=readNoteDrafts()[idx]||'';
  const noteEditorOpen=openNoteEditors.has(String(idx))||!!noteDraft;
  let noteEditArea = `<div class="note-edit-area" style="margin-top:10px; display:${noteEditorOpen?'block':'none'};" id="edit-note-${idx}" onclick="event.stopPropagation()"><textarea id="note-input-${idx}" placeholder="新增一筆攻略、必點菜單或提醒...（可重複新增多筆）" oninput="saveNoteDraft('${idx}',this.value);openNoteEditors.add('${idx}')" style="width:100%; border:1px solid var(--line); border-radius:8px; padding:8px; font-size:12px; font-family:inherit; resize:vertical; min-height:60px; outline:none; margin-bottom:6px;">${escHtml(noteDraft)}</textarea><div style="display:flex; gap:6px;"><button onclick="addNote('${idx}')" style="padding:6px 14px; font-size:11px; background:var(--blue); color:#fff; border:none; border-radius:6px; cursor:pointer; font-weight:700;">💾 新增這筆</button><button onclick="toggleEditNote(event, '${idx}')" style="padding:6px 14px; font-size:11px; background:#f2f3ec; color:var(--ink); border:none; border-radius:6px; cursor:pointer; font-weight:700;">收合</button></div></div>${!displayInfo ? `<button class="btn-note-toggle" onclick="toggleEditNote(event, '${idx}')" style="${noteEditorOpen?'display:none;':''}background:transparent; border:1px dashed #c1c8cf; border-radius:999px; padding:6px 12px; font-size:11.5px; color:#7A5A42; cursor:pointer; font-family:inherit; margin-top:6px; margin-bottom:10px;" id="btn-note-${idx}">➕ 新增評論與資訊</button>` : ''}`;

  let miniStripHTML = thumbImgs.length > 0 ? `<div class="mini-photo-strip" onclick="event.stopPropagation();">` + thumbImgs.map((u, i) => `<div style="position:relative; display:inline-block;"><img src="${u}"${photoPosAttr(u)} onclick="openAttachModal('${u}')">${thumbImgsAreUserPhotos ? `<button class="photo-remove" onclick="removePhoto(event, '${idx}', ${i})" style="position:absolute; top:2px; right:2px; width:16px; height:16px; font-size:8px;">✕</button>` : ''}</div>`).join('') + `</div>` : '';

  const pStrip = photoManagerHTML(idx, spot);

  const badgesHTML = badges.length ? `<div class="badges" style="margin-bottom:6px;">${badges.join('')}</div>` : '';
  const infoHTML = infoBits.length ? `<div class="info-grid">${infoBits.join('')}</div>` : '';
  const noteHTML = `${customInfoBox}${noteEditArea}`;
  const blockDefs = [];
  if(badgesHTML) blockDefs.push({id:'badges', html: badgesHTML});
  if(infoHTML) blockDefs.push({id:'info', html: infoHTML});
  blockDefs.push({id:'note', html: noteHTML});
  const naturalBlockIds = blockDefs.map(b=>b.id);
  let blockOrder = blockOrderStore[idx];
  if(blockOrder && blockOrder.length){
    blockOrder = blockOrder.filter(id=>naturalBlockIds.includes(id));
    naturalBlockIds.forEach(id=>{ if(!blockOrder.includes(id)) blockOrder.push(id); });
  } else {
    blockOrder = naturalBlockIds.slice();
  }
  const byBlockId = {}; blockDefs.forEach(b=>byBlockId[b.id]=b);
  const orderedBlocks = blockOrder.map(id=>byBlockId[id]).filter(Boolean);
  const hasBadgesFlag = badgesHTML ? 'true' : 'false';
  const hasInfoFlag = infoHTML ? 'true' : 'false';
  const reorderableBlocksHTML = orderedBlocks.map((b,pos)=>{
    const upBtn = pos > 0 ? `<button onclick="event.stopPropagation(); moveBlock('${idx}','${b.id}',-1,${hasBadgesFlag},${hasInfoFlag})" style="background:#eef1e6; border:none; cursor:pointer; font-size:13px; color:#9aa3ad; padding:9px 13px; border-radius:8px; line-height:1; min-height:38px;">⬆</button>` : '';
    const downBtn = pos < orderedBlocks.length - 1 ? `<button onclick="event.stopPropagation(); moveBlock('${idx}','${b.id}',1,${hasBadgesFlag},${hasInfoFlag})" style="background:#eef1e6; border:none; cursor:pointer; font-size:13px; color:#9aa3ad; padding:9px 13px; border-radius:8px; line-height:1; min-height:38px;">⬇</button>` : '';
    return (orderedBlocks.length > 1 ? `<div class="block-order-actions" style="display:flex; justify-content:flex-end; gap:4px; margin:2px 0;">${upBtn}${downBtn}</div>` : '') + b.html;
  }).join('');

  const genLabel = spot.genSource === 'edited' ? '✏️ 簡介已由您編輯' : (spot.genSource === 'online' ? '🔍 簡介已透過網路搜尋生成' : (spot.genSource === 'offline' ? '📝 簡介為簡易生成（未連上網路）' : '🆕 自訂景點'));
  const orderBtns = orderInfo ? `<button onclick="event.stopPropagation(); moveSpot(${orderInfo.dayIdx}, '${orderInfo.listType}', '${idx}', -1)" style="background:#eef1e6; color:var(--ink-soft); border:none; padding:4px 9px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;">⬆ 上移</button><button onclick="event.stopPropagation(); moveSpot(${orderInfo.dayIdx}, '${orderInfo.listType}', '${idx}', 1)" style="background:#eef1e6; color:var(--ink-soft); border:none; padding:4px 9px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;">⬇ 下移</button>` : '';
  const fixedDelBtn = (fixedMeta&&fixedMeta.planned) ? `<button onclick="event.stopPropagation(); unplanItem('${idx}')" style="background:#fff0ec; color:#AD1E17; border:none; padding:4px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap;">移出當天</button>` : fixedMeta ? `<button onclick="event.stopPropagation(); hideFixedSpot(${fixedMeta.dayIdx}, '${idx}')" style="background:#fff0ec; color:#AD1E17; border:none; padding:4px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap;">➖ 刪減此項</button>` : '';
  const delBtn = customMeta ? `<button onclick="event.stopPropagation(); delCustomSpot(${customMeta.dayIdx}, ${customMeta.i})" style="background:#fff0ec; color:#c1502f; border:none; padding:4px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap;">🗑️ 刪除此景點</button>` : '';
  const editBtn = customMeta ? `<button onclick="event.stopPropagation(); toggleEditSpot('${idx}')" style="background:#eef3fb; color:var(--blue); border:none; padding:4px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap;">✏️ 編輯簡介</button>` : '';
  const canMoveDay = !(fixedMeta&&fixedMeta.planned) && spot.cat!=='hotel' && typeof naturalDayOf==='function' && naturalDayOf(idx)!=null && !(typeof isMasterKey==='function'&&isMasterKey(idx));
  const moveDayBtn = canMoveDay ? `<button class="move-day-btn" onclick="event.stopPropagation(); openSpotDayModal('${idx}')">📅 改日期</button>` : '';
  const movedBadge = (canMoveDay && isSpotMoved(idx)) ? `<span class="badge moved-badge">原本 D${days[naturalDayOf(idx)].dayNum}・${days[naturalDayOf(idx)].date}</span>` : '';
  const editInfoBtn = `<button onclick="event.stopPropagation(); openSpotEditModal(event,'${idx}')" style="background:#fff0f5; color:#c1502f; border:none; padding:4px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap;">✎ 編輯景點資訊</button>`;
  const customBar = `<div class="spot-management-bar" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; flex-wrap:wrap;"><span style="display:flex; gap:6px; flex-wrap:wrap;">${movedBadge}${customMeta ? `<span class="badge" style="background:#eef3fb; color:var(--blue);">${genLabel}</span>` : ''}</span><span style="display:flex; gap:6px; flex-wrap:wrap;">${orderBtns}${moveDayBtn}${editInfoBtn}${editBtn}${delBtn}${fixedDelBtn}</span></div>`;
  const editSpotAreaHTML = customMeta ? `<div id="spot-edit-${idx}" style="display:none; margin-bottom:10px; background:#f7f9fc; border:1px dashed #c7d6ea; border-radius:8px; padding:10px;" onclick="event.stopPropagation()">
      <div style="font-size:11px; font-weight:700; color:var(--ink-soft); margin-bottom:4px;">簡短介紹（列表中顯示）</div>
      <textarea id="spot-edit-short-${idx}" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:6px; font-size:12px; font-family:inherit; resize:vertical; min-height:40px; outline:none; margin-bottom:8px; box-sizing:border-box;">${(spot.desc||'').replace(/</g,'&lt;')}</textarea>
      <div style="font-size:11px; font-weight:700; color:var(--ink-soft); margin-bottom:4px;">完整簡介（展開後顯示）</div>
      <textarea id="spot-edit-full-${idx}" style="width:100%; border:1px solid var(--line); border-radius:6px; padding:6px; font-size:12px; font-family:inherit; resize:vertical; min-height:80px; outline:none; margin-bottom:8px; box-sizing:border-box;">${(spot.fullDesc||spot.desc||'').replace(/</g,'&lt;')}</textarea>
      <div style="display:flex; gap:6px;">
        <button onclick="saveSpotEdit(${customMeta.dayIdx}, ${customMeta.i}, '${idx}')" style="padding:6px 14px; font-size:11px; background:var(--blue); color:#fff; border:none; border-radius:6px; cursor:pointer; font-weight:700;">💾 儲存</button>
        <button onclick="toggleEditSpot('${idx}')" style="padding:6px 14px; font-size:11px; background:#f2f3ec; color:var(--ink); border:none; border-radius:6px; cursor:pointer; font-weight:700;">取消</button>
      </div>
    </div>` : '';

  if (!isMainSpot) {
    return `<div class="sub-spot-card sub-spot-${spot.cat || 'other'}" id="spot-card-${idx}"><div class="sub-spot-header${coverUrl?' has-thumb':''}" onclick="toggleSpotDetails('${idx}')">${coverUrl?`<div class="gh-thumb sm">${coverImgHTML('guide-cover-img',coverUrl)}</div>`:''}<div class="sub-spot-header-content"><h4>${safeName} ${statusChipHTML(idx)}</h4><p class="short-desc">${safeDesc}</p>${bookPeekHTML(idx)}${miniStripHTML}</div>${favBtnHTML(idx,"inline")}<div class="chevron">▼</div></div><div class="sub-spot-details-wrap"><div class="sub-spot-details" onclick="event.stopPropagation()">${photoViewerHTML(idx,spot)}${customBar}${editSpotAreaHTML}<p class="full-desc">${safeFullDesc}</p>${marksBoxHTML(idx)}${spot.recDishes ? `<div class="dish-tag">🍲 必點推薦：${escHtml(spot.recDishes)}</div>` : ''}${reorderableBlocksHTML}<div class="action-row" style="margin-top:10px;"><a class="btn btn-map" href="${escAttr(mapsLink(navQuery))}" target="_blank" rel="noopener">導航</a><button class="btn btn-photo edit-only" onclick="event.stopPropagation(); editSpotField(event,'${idx}','mapQuery','導航位置（Google Maps 網址、地址、經緯度或關鍵字；留空＝用景點名稱）')">修正導航</button>${spot.link ? `<a class="btn btn-photo" href="${escAttr(spot.link)}" target="_blank" rel="noopener">${escHtml(spot.linkLabel)}</a>` : ''}<button class="btn btn-photo" onclick="document.getElementById('file-${idx}').click()">上傳照片</button>${resvButtonsHTML(idx,spot)}${mamaBtnHTML(idx)}${(typeof eatAreaStore!=='undefined'&&eatAreaStore[idx]==='none'&&(spot.cat==='food'||spot.cat==='shopping'))?`<button class="btn btn-photo" onclick="event.stopPropagation();restoreEatShopItem('${idx}')">加回${spot.cat==='food'?'吃':'逛'}·京都</button>`:''}</div><input type="file" accept="image/*" id="file-${idx}" style="display:none" multiple onchange="handlePhoto(event, '${idx}')">${subSpotsHTML(idx)}${pStrip}${collapseBtnHTML(idx)}</div></div></div>`;
  }

  return `<div class="guide-card" id="spot-card-${idx}"><div class="guide-header" style="--scrim:${CAT_SCRIM[spot.cat]||'34,22,14'}" onclick="toggleSpotDetails('${idx}')"><div class="gh-thumb"><img class="guide-cover-img" src="${escAttr(bg)}"${photoPosAttr(bg)} alt="" loading="lazy" onerror="imageErrorFallback(this)"><button class="photo-pos-btn edit-only" type="button" data-src="${escAttr(bg)}" onclick="openPhotoPosEditor(event,this)">調整位置</button></div><div class="guide-header-content"><div class="gh-meta"><span class="cat-label ${c.cls}">${c.emoji} ${c.label}</span>${statusChipHTML(idx)}</div><h3>${safeName}</h3><p class="short-desc">${safeDesc}</p>${bookPeekHTML(idx)}</div>${favBtnHTML(idx,"on-cover")}<div class="chevron">▼</div></div><div class="guide-details-wrap"><div class="guide-details" onclick="event.stopPropagation()">${photoViewerHTML(idx,spot)}${customBar}${editSpotAreaHTML}<p class="full-desc">${safeFullDesc}</p>${marksBoxHTML(idx)}${reorderableBlocksHTML}${spot.tip?`<div class="tip-box"><b>📸 拍照與自駕小解密：</b>${escHtml(spot.tip)}</div>`:''}${spot.docMap?`<div class="tip-box" style="background: linear-gradient(120deg,#e8f8ee,#fff); border-color:#D0F4FC; color:#22513f;"><b>🗺️ 官方步道地圖與狀態：</b><a href="${escAttr(spot.docMap)}" target="_blank" rel="noopener" style="color:var(--blue); font-weight:700; text-decoration:underline;">點此開啟</a></div>`:''}${spot.park?`<div class="park-box"><b>🅿️ 停車＆自駕補給：</b>${escHtml(spot.park)}</div>`:''}<div class="action-row" style="margin-top:10px;"><a class="btn btn-map" href="${escAttr(mapsLink(navQuery))}" target="_blank" rel="noopener">導航導出</a><button class="btn btn-photo edit-only" onclick="event.stopPropagation(); editSpotField(event,'${idx}','mapQuery','導航位置（Google Maps 網址、地址、經緯度或關鍵字；留空＝用景點名稱）')">修正導航</button>${spot.link ? `<a class="btn btn-photo" href="${escAttr(spot.link)}" target="_blank" rel="noopener">${escHtml(spot.linkLabel)}</a>` : ''}<button class="btn btn-photo" onclick="document.getElementById('file-${idx}').click()">上傳照片</button>${resvButtonsHTML(idx,spot)}${mamaBtnHTML(idx)}</div><input type="file" accept="image/*" id="file-${idx}" style="display:none" multiple onchange="handlePhoto(event, '${idx}')">${subSpotsHTML(idx)}${pStrip}${collapseBtnHTML(idx)}</div></div></div>`;
}

/* 讀取檔案並自動壓縮：長邊限制在 1600px、轉存為 JPEG(品質0.82)，
   一般手機相片可從 3-8MB 壓到數百KB，大幅降低 localStorage 塞滿導致上傳失敗的機率。
   若圖片無法被瀏覽器解碼（極少數情況），則退回存原始檔案。 */
function fileToDataURL(file){
  return new Promise((resolve, reject)=>{
    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        try {
          const MAX_DIM = 1600;
          let w = img.naturalWidth, h = img.naturalHeight;
          if (w > MAX_DIM || h > MAX_DIM) {
            if (w > h) { h = Math.round(h * MAX_DIM / w); w = MAX_DIM; }
            else { w = Math.round(w * MAX_DIM / h); h = MAX_DIM; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        } catch(err) {
          resolve(rawDataUrl);
        }
      };
      img.onerror = () => resolve(rawDataUrl);
      img.src = rawDataUrl;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
async function handlePhoto(e, idx){
  const files = Array.from(e.target.files || []); e.target.value='';
  if(!files.length) return;
  if(!photoStore[idx]) photoStore[idx] = [];
  updateSyncStatus(null,'saving');
  try{
    const urls=[]; for(const f of files) urls.push(await uploadMediaFile(f,`spot-photos/${idx.replace(/[^a-zA-Z0-9_-]/g,'_')}`));
    photoStore[idx].push(...urls); persistPhotos(); renderDayContent();
    setTimeout(()=>{ const card=document.getElementById('spot-card-'+idx); if(card) card.classList.add('open'); },50);
  }catch(err){ reportUploadError(err); updateSyncStatus(err); }
}
function movePhoto(e, idx, photoIdx, dir) {
  if(e)e.stopPropagation();
  const arr = photoStore[idx];
  if (!arr) return;
  const target = photoIdx + dir;
  if (target < 0 || target >= arr.length) return;
  [arr[photoIdx], arr[target]] = [arr[target], arr[photoIdx]];
  const sel = coverStore[idx];
  if (sel === photoIdx) coverStore[idx] = target;
  else if (sel === target) coverStore[idx] = photoIdx;
  persistCover();
  persistPhotos();
  renderDayContent();
  setTimeout(()=>{ const card = document.getElementById('spot-card-'+idx); if(card) card.classList.add('open'); }, 50);
}

/* (v54 已改寫) */

/* (v54 已改寫) */
function closeAttachModal() { const m=document.getElementById('attachModal');m.classList.remove('active','zoomed');document.getElementById('attachModalImg').classList.remove('zoomed'); }

/* (v49 已改寫，見檔案後段) */

function fuelPricePanel(day){
  if(!day.gas) return '';
  return `<div class="fuel-price-panel"><div class="fuel-price-head"><span>${escHtml(day.gas)}</span><a href="https://www.google.com/maps/search/gas+station+Kyoto+Japan" target="_blank" rel="noopener">🚗 查看沿途加油站</a></div><small>油價與營業狀況請以現場及地圖資訊為準。</small></div>`;
}

function renderDayContent(){
  if(typeof activeDay!=='string'&&typeof destroyPlaceMap==='function')destroyPlaceMap();
  if(window._detailKey)setTimeout(()=>{if(document.getElementById('spotDetailSheet'))renderSpotDetail(false);},0);
  if(activeDay==='map'){renderPlaceMapView();renderDayTools();return;}
  if(typeof activeDay==='string'){renderEatShopView(activeDay);renderDayTools();return;}
  renderDayTools();
  rememberOpenSpotCards();
  const previousScrollY = window.scrollY;
  const d = days[activeDay];
  const curSubTab = activeSubTabStore[activeDay] || 'main';
  const stayList=dayStays(activeDay);
  const stayBtns=stayList.length?`<span class="stay-quick-btns"><a class="stay-quick-nav" href="${escAttr(mapsLink(stayList[0].nav))}" target="_blank" rel="noopener">導航</a><button class="stay-quick-driver" type="button" data-name="${escAttr(stayList[0].name)}" data-nav="${escAttr(stayList[0].nav)}" onclick="showDriverCard(this.dataset.name,this.dataset.nav)">給司機看</button><button class="stay-quick-fix edit-only" type="button" onclick="editSpotField(event,'${stayList[0].key}','mapQuery','導航位置（Google Maps 網址、地址、經緯度或關鍵字）')">修正</button></span>`:'';
  const stayQuickHTML=stayList.length?`<div class="stay-quick-card"><div class="stay-quick-top"><div class="stay-quick-icon"><img src="images/nav-lodging.webp" alt="" width="34" height="34"></div><div class="stay-quick-copy"><small>今晚住宿${stayList.some(x=>x.cont)?'（連住第 2 晚）':''}</small><strong>${stayList.map(x=>escHtml(x.name)).join('、')}</strong></div></div>${stayList.map((x,i)=>`<div class="stay-quick-amen">${stayList.length>1?`<em>${escHtml(x.name)}</em>`:''}${hotelAmenityChips(x.key)}${i===stayList.length-1?stayBtns:''}</div>`).join('')}</div>`:emptyStayCardHTML(activeDay);

  const mainList = applyOrder(activeDay, 'main', getNaturalList(activeDay, 'main'));
  const lifeList = applyOrder(activeDay, 'life', getNaturalList(activeDay, 'life'));

  let mainSpotsHTML = mainList.map(o=>spotCardHTML(o.spot, o.key, true, o.customMeta, {dayIdx:activeDay, listType:'main'}, o.fixedMeta)).join('');
  if(!mainSpotsHTML) mainSpotsHTML = '<div class="empty">此區域今天暫無排定主要亮點。</div>';

  let secondaryCardsHTML = lifeList.map(o=>spotCardHTML(o.spot, o.key, false, o.customMeta, {dayIdx:activeDay, listType:'life'}, o.fixedMeta)).join('');
  if(!secondaryCardsHTML) secondaryCardsHTML = '<div class="empty">此區域今天暫無排定食衣住項目，歡迎在下方新增您的私房景點。</div>';

  const addSpotFormHTML = `
    <div class="section-card edit-only" style="margin-top:4px;">
      <h3 style="margin:0 0 10px;">✨ 新增景點／食衣住項目</h3>
      <div style="display:flex; flex-direction:column; gap:8px;">
        <input type="text" id="newSpotName-${activeDay}" placeholder="景點名稱（必填）" style="padding:10px 12px; border:1px solid var(--line); border-radius:8px; font-family:inherit; font-size:13px;">
        <select id="newSpotCat-${activeDay}" style="padding:10px 12px; border:1px solid var(--line); border-radius:8px; font-family:inherit; font-size:13px;">
          ${Object.keys(CAT).map(k=>`<option value="${k}">${CAT[k].emoji} ${CAT[k].label}</option>`).join('')}
        </select>
        <input type="text" id="newSpotKw-${activeDay}" placeholder="關鍵字，如：夜景、羊駝、手作巧克力（可留空）" style="padding:10px 12px; border:1px solid var(--line); border-radius:8px; font-family:inherit; font-size:13px;">
        <input type="text" id="newSpotDur-${activeDay}" placeholder="建議停留時間，如：約1小時（可留空）" style="padding:10px 12px; border:1px solid var(--line); border-radius:8px; font-family:inherit; font-size:13px;">
        <button id="addSpotBtn-${activeDay}" onclick="addCustomSpot(${activeDay})" style="background:linear-gradient(135deg, var(--blue), #FC7D2E); color:#fff; border:none; padding:11px; border-radius:999px; font-family:inherit; font-size:13px; font-weight:700; cursor:pointer;">＋ 新增並自動生成簡介</button>
      </div>
      <div style="font-size:11px; color:var(--ink-soft); margin-top:8px; line-height:1.5;" id="addSpotStatus-${activeDay}">新增後會依景點名稱與關鍵字在裝置上組出簡介，不需要傳送內容給外部 AI；之後可在景點卡片中繼續編輯完整介紹與導航位置。</div>
    </div>`;

  const routeMaps = routeMapStore[activeDay] || [];
  const routeMapGalleryHTML = routeMaps.length ? `<div class="route-map-gallery">${routeMaps.map((u,i)=>`<div class="route-map-item"><img src="${u}" onclick="openAttachModal('${u}')" alt="Day ${d.dayNum} 路線圖"><button class="route-map-remove" onclick="removeRouteMap(${activeDay}, ${i})">✕</button></div>`).join('')}</div>` : '<div class="empty">尚未上傳今天的行動路線圖。</div>';
  const routeMapHTML = `
    <div class="section-card" style="margin-top:4px;">
      <h3 style="margin:0 0 10px;">🗺️ 我的當日行動路線圖</h3>
      ${routeMapGalleryHTML}
      <div class="edit-only"><button onclick="document.getElementById('routeMapFile-${activeDay}').click()" style="background:linear-gradient(135deg, var(--blue), #FC7D2E); color:#fff; border:none; padding:11px 16px; border-radius:999px; font-family:inherit; font-size:13px; font-weight:700; cursor:pointer;">📷 上傳路線圖</button>
      <input type="file" accept="image/*" id="routeMapFile-${activeDay}" style="display:none" multiple onchange="handleRouteMapUpload(event, ${activeDay})">
      <div style="font-size:11px; color:var(--ink-soft); margin-top:8px; line-height:1.5;">可上傳自己規劃或手繪的當日路線圖／導航截圖，並同步給家人。</div></div>
    </div>`;
  const transportHTML=transportPlanHTML(activeDay);

  dayContent.innerHTML = `${todayRemindHTML()}<div id="dayRainSlot">${dayRainBannerHTML(activeDay)}</div>
    <div class="day-card-head">
      <div class="region">【Day ${d.dayNum}｜${d.date}】${d.title}</div>
      ${d.gas ? `<div class="gas-info">${d.gas}</div>` : ''}
      ${d.dayDesc ? `<h2>${d.dayDesc}</h2>` : ''}
      <div class="weather-strip"><div class="ico${DAY_ICON_IMG[activeDay]!==undefined?' img-ico':''}">${dayIconHTML(activeDay,d.weatherIco)}</div><div class="txt"><b style="font-family:'Zen Kaku Gothic New', sans-serif; font-size:14px;">${d.enRegion}</b><br><span style="font-size:11.5px; opacity:0.85;">${d.wear}</span></div></div>
      ${stayQuickHTML}
    </div>
    ${dayTimelineHTML(activeDay)}
    <div id="day-card-${activeDay}">
      <div class="subtab-content${['weather','transport','routemap','eat'].includes(curSubTab)?'':' active'}" data-type="spots">
        <div class="spots-seg" role="tablist"><button type="button" role="tab" data-view="main" class="${curSubTab==='more'?'':'on'}" onclick="setSpotsView(${activeDay},'main')">今日亮點<em>${mainList.length}</em></button><button type="button" role="tab" data-view="life" class="${curSubTab==='more'?'on':''}" onclick="setSpotsView(${activeDay},'life')">食衣住<em>${lifeList.length}</em></button></div>
        <div class="spots-pane${curSubTab==='more'?'':' active'}" data-view="main">${mainSpotsHTML}<button onclick="setSpotsView(${activeDay},'life'); setTimeout(()=>document.getElementById('newSpotName-${activeDay}')?.focus(),200)" class="restore-default-btn">＋ 新增景點／食衣住項目</button></div>
        <div class="spots-pane${curSubTab==='more'?' active':''}" data-view="life">${secondaryCardsHTML}${addSpotFormHTML}</div>
      </div>
      <div class="subtab-content${curSubTab==='weather'?' active':''}" data-type="weather">${curSubTab==='weather'?dayWeatherPanelHTML(activeDay):''}</div>
      <div class="subtab-content${curSubTab==='transport'?' active':''}" data-type="transport">${transportHTML}</div>
      <div class="subtab-content${curSubTab==='routemap'?' active':''}" data-type="routemap" style="background:#f4f6f0; border-radius:var(--r-lg); padding:12px; margin-bottom:16px;">${routeMapHTML}</div>
      <div class="subtab-content${curSubTab==='eat'?' active':''}" data-type="eat">${curSubTab==='eat'?dayEatPanelHTML(activeDay):''}</div>
    </div>
  `;
  dayContent.insertAdjacentHTML('beforeend',dayReviewHTML(activeDay));
  dayContent.insertAdjacentHTML('beforeend',`<div class="end-mama">${mamaBtnHTML('day'+activeDay,'wide')}<small>放不進任何景點的資訊，都可以記在這裡</small></div>`);
  {
    const _ei=Math.floor(Math.random()*CRITTER_IMGS.length);
    dayContent.insertAdjacentHTML('beforeend','<div class="end-note"><img class="bob" src="'+CRITTER_IMGS[_ei]+'" alt="" loading="lazy"><span>'+escHtml(END_NOTE_QUOTES[_ei%END_NOTE_QUOTES.length])+'</span></div>');
  }
  try{ensureRainForDay(activeDay);}catch(e){}
  restoreOpenSpotCards();
  /* 背景同步重繪時維持目前閱讀位置，避免畫面突然跳到其他地方。 */
  if(Math.abs(window.scrollY-previousScrollY)>2){
    requestAnimationFrame(()=>window.scrollTo({top:previousScrollY, behavior:'auto'}));
  }
}

/* ============ RENDER: ENHANCED LIVE WEATHER & OUTFIT ============ */
const CITIES = {
  'Kyoto': {lat:35.0116, lon:135.7681, label:'京都市區'},
  'Ohara': {lat:35.1190, lon:135.8270, label:'大原／三千院'},
  'Kurama': {lat:35.1196, lon:135.7683, label:'鞍馬／貴船'},
  'Arashiyama': {lat:35.0094, lon:135.6776, label:'嵐山'},
  'Uji': {lat:34.8845, lon:135.7998, label:'宇治'},
  'Nara': {lat:34.6851, lon:135.8048, label:'奈良'},
  'Kameoka': {lat:35.0134, lon:135.5736, label:'龜岡'},
  'Kyotango': {lat:35.6244, lon:135.0610, label:'京丹後'},
  'Amanohashidate': {lat:35.5704, lon:135.1910, label:'天橋立'},
  'Maizuru': {lat:35.4748, lon:135.3859, label:'舞鶴'},
};
const WMO = {
  0:['☀️','晴朗'],1:['🌤️','大致晴朗'],2:['⛅','局部多雲'],3:['☁️','多雲'],
  45:['🌫️','有霧'],48:['🌫️','霧淞'],
  51:['🌦️','毛毛雨'],53:['🌦️','毛毛雨'],55:['🌦️','強毛毛雨'],
  61:['🌧️','小雨'],63:['🌧️','中雨'],65:['🌧️','大雨'],
  71:['🌨️','小雪'],73:['🌨️','中雪'],75:['❄️','大雪'],
  80:['🌦️','陣雨'],81:['🌧️','強陣雨'],82:['⛈️','劇烈陣雨'],
  95:['⛈️','雷雨'],96:['⛈️','雷雨挾冰雹'],99:['⛈️','強雷雨挾冰雹'],
};
function wmoInfo(code){ return WMO[code] || ['🌡️','—']; }
/* v77：天氣圖示改用小鹿插畫（依天氣代碼、風速與氣溫挑選） */
function wxIconName(code,temp,wind){
  code=Number(code);
  if([95,96,99].includes(code))return 'weather-06-thunderstorm';
  if([71,73,75,77,85,86].includes(code))return 'weather-07-snow';
  if([80,81,82].includes(code))return 'weather-05-showers';
  if([51,53,55,56,57,61,63,65,66,67].includes(code))return 'weather-04-rain';
  if([45,48].includes(code))return 'weather-08-fog';
  if(Number(wind)>=30)return 'weather-09-windy';
  if(temp!=null&&Number(temp)<=3)return 'weather-10-cold';
  if(code===0||code===1)return 'weather-01-sunny';
  if(code===2)return 'weather-02-partly-cloudy';
  if(code===3)return 'weather-03-cloudy';
  return 'weather-02-partly-cloudy';
}
function wxIconHTML(code,temp,wind,cls){
  const desc=wmoInfo(code)[1];
  return `<img class="wx-ic ${cls||''}" src="images/${wxIconName(code,temp,wind)}.webp" alt="${escAttr(desc)}" width="72" height="72" loading="lazy">`;
}

function getDynamicTip(temp, code) {
  let tip = "";
  if(temp < 10) tip += "🌡️ 氣溫較低，建議穿著保暖防風衣物。";
  else if(temp > 20) tip += "🌡️ 氣溫舒適，可洋蔥式穿搭。";
  else tip += "🌡️ 氣溫涼爽，建議攜帶薄外套。";
  
  if([51,53,55,61,63,65,80,81,82,95,96,99].includes(code)) tip += " ☔ 有降雨機率，請務必攜帶雨具！";
  if([0,1,2].includes(code)) tip += " 🕶️ 紫外線較強，請注意防曬與配戴墨鏡。";
  if([71,73,75].includes(code)) tip += " ❄️ 降雪機率高，請注意保暖與行車安全！";
  return tip;
}

function getUVStars(uv) {
  if(!uv) return '未知';
  if(uv <= 2) return '★☆☆☆☆ (低)';
  if(uv <= 5) return '★★☆☆☆ (中)';
  if(uv <= 7) return '★★★☆☆ (高)';
  if(uv <= 10) return '★★★★☆ (甚高)';
  return '★★★★★ (極高)';
}

let liveWeatherCache = {};

/* ---- 天氣離線快取 (localStorage) ---- */
const WEATHER_CACHE_KEY = 'kyoto_weather_cache_v1';
function loadWeatherCache(){
  try{ return JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY)) || {}; }catch(e){ return {}; }
}
function saveWeatherCacheEntry(k, entry){
  try{
    const cache = loadWeatherCache();
    cache[k] = entry;
    localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(cache));
  }catch(e){ /* storage full or unavailable, ignore */ }
}

async function fetchWeatherFor(k, attempt){
  const {lat, lon} = CITIES[k];
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(), 9000);
  try{
    if(!navigator.onLine) throw new Error('OFFLINE');
    const base = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,precipitation,weather_code&daily=sunrise,sunset,uv_index_max,temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&forecast_days=16&timezone=Asia%2FTokyo`;
    /* 優先使用日本氣象廳（JMA）模式的數值；若該模式暫時無資料，自動退回一般預報，避免整個天氣頁空白。 */
    let res = await fetch(base + '&models=jma_seamless', { signal: controller.signal }).catch(()=>null);
    let data = (res && res.ok) ? await res.json().catch(()=>null) : null;
    if(!data || !data.current || data.current.temperature_2m == null){
      res = await fetch(base, { signal: controller.signal });
      if(!res.ok) throw new Error('HTTP '+res.status);
      data = await res.json();
    }
    clearTimeout(timeout);
    liveWeatherCache[k] = { data, error:null, stale:false, fetchedAt: Date.now() };
    saveWeatherCacheEntry(k, liveWeatherCache[k]);
  }catch(err){
    clearTimeout(timeout);
    if(!attempt && navigator.onLine){
      await new Promise(r=>setTimeout(r, 1200));
      return fetchWeatherFor(k, 1);
    }
    const cached = loadWeatherCache()[k];
    if(cached && cached.data){
      liveWeatherCache[k] = { data: cached.data, error:null, stale:true, fetchedAt: cached.fetchedAt };
    } else {
      liveWeatherCache[k] = { data:null, error: (err && err.name === 'AbortError') ? '連線逾時' : (err && err.message === 'OFFLINE' ? '目前離線' : '連線失敗') };
    }
  }
  renderOneLiveCity(k);
}

function renderWeatherFromCache(){
  const wrap = document.getElementById('liveWeatherList');
  if(!wrap) return;
  const cache = loadWeatherCache();
  const hasAny = Object.keys(CITIES).some(k=>cache[k] && cache[k].data);
  wrap.innerHTML = weatherSkeletonHTML();
  Object.keys(CITIES).forEach(k=>{
    if(cache[k] && cache[k].data){
      liveWeatherCache[k] = { data: cache[k].data, error:null, stale:true, fetchedAt: cache[k].fetchedAt };
      renderOneLiveCity(k);
    }
  });
  const timeEl = document.getElementById('liveWeatherTime');
  if(timeEl && hasAny){
    const times = Object.keys(CITIES).map(k=>cache[k] && cache[k].fetchedAt).filter(Boolean);
    const latest = times.length ? new Date(Math.max(...times)).toLocaleString('zh-TW', {hour12:false}) : '—';
    timeEl.textContent = navigator.onLine
      ? `顯示上次快取資料（更新於 ${latest}），正在取得最新資訊...`
      : `⚠️ 目前離線，顯示上次快取資料（更新於 ${latest}）`;
  }
  return hasAny;
}

async function loadLiveWeather(){
  const wrap = document.getElementById('liveWeatherList');
  if(!wrap) return;
  const timeEl = document.getElementById('liveWeatherTime');

  if(!navigator.onLine){
    const hasAny = renderWeatherFromCache();
    if(!hasAny && timeEl) timeEl.textContent = '⚠️ 目前離線，且尚無快取資料可顯示，請連上網路後再試一次。';
    return;
  }

  wrap.innerHTML = weatherSkeletonHTML();
  if(timeEl) timeEl.textContent = '即時資料抓取中...';

  await Promise.all(Object.keys(CITIES).map(k=>fetchWeatherFor(k, 0)));
  prefetchRain(true);

  const failCount = Object.values(liveWeatherCache).filter(v=>v && v.error).length;
  const staleCount = Object.values(liveWeatherCache).filter(v=>v && v.stale).length;
  if(timeEl){
    if(staleCount && staleCount === Object.keys(CITIES).length){
      const times = Object.values(liveWeatherCache).map(v=>v.fetchedAt).filter(Boolean);
      timeEl.textContent = `⚠️ 目前離線，顯示快取資料（更新於 ${times.length?new Date(Math.max(...times)).toLocaleString('zh-TW',{hour12:false}):'—'}）`;
    } else if(failCount){
      timeEl.textContent = `即時資料更新於：${new Date().toLocaleString('zh-TW', {hour12:false})}（${failCount} 個地點連線失敗，可點擊下方「重新整理」再試一次）`;
    } else {
      timeEl.textContent = '即時資料更新於：' + new Date().toLocaleString('zh-TW', {hour12:false});
    }
  }
}

function renderOneLiveCity(k){
  const el = document.getElementById('live-'+k);
  if(!el) return;
  const entry = liveWeatherCache[k];
  const data = entry && entry.data;
  if(!data || !data.current){
    const reason = (entry && entry.error) ? entry.error : '暫時無法取得氣象資料';
    el.innerHTML = `<div class="weather-error"><span>${CITIES[k].label}：${reason}</span><button onclick="fetchWeatherFor('${k}', 0)">🔄 重試</button></div>`;
    return;
  }

  const cw = data.current;
  const [ico, desc] = wmoInfo(cw.weather_code);
  const temp = Math.round(cw.temperature_2m);
  const wind = cw.wind_speed_10m;
  const precip = cw.precipitation;
  const sr = data.daily && data.daily.sunrise ? data.daily.sunrise[0].substring(11, 16) : '--:--';
  const ss = data.daily && data.daily.sunset ? data.daily.sunset[0].substring(11, 16) : '--:--';
  const uvRaw = data.daily && data.daily.uv_index_max && data.daily.uv_index_max[0] != null ? Number(data.daily.uv_index_max[0]) : null;
  const uvText = uvRaw==null ? '未知' : uvRaw < 3 ? '低' : uvRaw < 6 ? '中' : uvRaw < 8 ? '高' : '很高';
  const tip = getDynamicTip(temp, cw.weather_code);
  const badgeHtml = entry.stale
    ? `<span class="live-badge stale"><span class="dot"></span>快取${entry.fetchedAt ? '・' + new Date(entry.fetchedAt).toLocaleString('zh-TW',{hour12:false, month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'}) : ''}</span>`
    : `<span class="live-badge"><span class="dot"></span>即時</span>`;

  const MW_TIMES = { Kyoto:'市區各寺院轉色速度不同，東山與洛北請分開判斷。', Ohara:'山區通常比京都市區更早轉色，也更早落葉。', Nara:'奈良公園多為銀杏、櫸木與楓葉交錯，晚秋色調較柔和。', Kameoka:'保津峽約在 11 月中下旬進入觀賞期，風雨後落葉速度會加快。', Kyotango:'海岸以海景為主，紅葉集中在山寺與內陸路段。', Amanohashidate:'可留意成相寺與府中側山區的晚楓。', Maizuru:'金剛院可能保有晚楓或落葉紅毯，紅磚區則以港景為主。' };

  const isOpen=(window._weatherOpen||(window._weatherOpen=new Set())).has(k);
  el.innerHTML = `
    <details class="weather-city-card wc-details" ${isOpen?'open':''} ontoggle="weatherToggle('${k}',this.open)">
      <summary class="weather-primary wc-sum">
        <div class="wc-name"><strong>${CITIES[k].label}</strong>${badgeHtml}</div>
        <span class="wc-ico">${wxIconHTML(cw.weather_code,temp,wind)}</span>
        <div class="wc-temp"><b>${temp}<small>°C</small></b><em>${desc}</em></div>
        <i class="wc-chev" aria-hidden="true">▾</i>
      </summary>
      <div class="wc-body">
        <div class="weather-metrics" aria-label="氣象數據">
          <span>風 ${wind} km/h</span>
          <span>雨量 ${precip} mm</span>
          <span>UV ${uvText}</span>
        </div>
        <div class="weather-sun-row">
          <span>日出 ${sr}</span>
          <span>日落 ${ss}</span>
        </div>
        ${rainLineHTML(k)}
        <div class="weather-tenki-row"><a href="${TENKI_LINKS[k]||'https://tenki.jp/'}" target="_blank" rel="noopener">開啟 tenki.jp ${CITIES[k].label}預報（逐時・10 天）</a></div>
        <div class="weather-travel-note"><b>紅葉提醒</b><span>${MW_TIMES[k]}</span></div>
        <div class="weather-wear-note"><b>穿搭</b><span>${tip}</span></div>
      </div>
    </details>
  `;
}


/* ============ 內嵌 Windy 天氣圖 ============ */
function initRainRadar(){ refreshRainRadar(); }
function refreshRainRadar(){
  const el = document.getElementById('rainRadarMap');
  const timeEl = document.getElementById('rainRadarTime');
  if(!el) return;
  if(!navigator.onLine){
    el.innerHTML='<div class="satellite-offline">☁️ 目前離線，無法載入 Windy 即時圖。恢復網路後按「重新整理」。</div>';
    if(timeEl) timeEl.textContent='Windy 即時圖需要網路連線。';
    return;
  }
  const src='https://embed.windy.com/embed.html?type=map&location=coordinates&metricRain=mm&metricTemp=%C2%B0C&metricWind=km%2Fh&zoom=5&overlay=satellite&product=satellite&level=surface&lat=35.25&lon=135.55';
  el.innerHTML=`<iframe class="windy-satellite-frame" src="${src}" title="京都・丹後 Windy 即時圖" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
  if(timeEl) timeEl.textContent='Windy 即時天氣圖';
  simplifyMetServiceButton();
}
function simplifyMetServiceButton(){
  document.querySelectorAll('a,button').forEach(el=>{
    const t=(el.textContent||'').trim();
    if(/MetService/i.test(t)) el.textContent='🔗 查看 MetService';
  });
}

/* ============ GUIDE LISTS ============ */
/* 這四份清單（打包／購物／規範／票券）過去只存在記憶體中，
   重新整理頁面就會整個消失、勾選與照片也不會保留。
   現在改為讀取與寫入 LocalStorage，行為和景點筆記／照片一致。 */
const PACK_SUBCATS = {
  '🎒 隨身背包':['證件與金錢','電子用品','健康與隨身用品','機上用品','其他'],
  '👜 手提行李':['攝影器材','電子用品','衣物備用','易碎／貴重物品','其他'],
  '🧳 託運行李':['外套與保暖層','上衣與褲裝','鞋襪與配件','盥洗與保養','藥品與備品','其他']
};
function jsQuote(v){ return String(v).replace(/\\/g,'\\\\').replace(/'/g,"\\'"); }

const defaultPackData = {
  '🎒 隨身背包':[{name:'護照＋機票／訂房憑證',qty:1,checked:false},{name:'ICOCA／交通票券',qty:1,checked:false},{name:'行動電源＋充電線',qty:2,checked:false},{name:'折疊傘',qty:1,checked:false},{name:'常備藥品',qty:1,checked:false}],
  '👜 手提行李':[{name:'相機＋記憶卡',qty:1,checked:false},{name:'機上保暖外套',qty:1,checked:false},{name:'貴重物品',qty:1,checked:false}],
  '🧳 託運行李':[{name:'薄羽絨／防風外套',qty:1,checked:false},{name:'毛衣或刷毛中層',qty:2,checked:false},{name:'好走防滑鞋',qty:1,checked:false},{name:'圍巾＋手套＋厚襪',qty:1,checked:false},{name:'保濕與護唇用品',qty:1,checked:false}]
};
function migratePackCategoryNames(data){
  // 相容舊資料：把舊版類別名稱「🧳 托運行李（衣物防寒）」自動搬到新的簡化名稱「🧳 託運行李」
  if (data && data['🧳 托運行李（衣物防寒）']) {
    if (!data['🧳 託運行李']) data['🧳 託運行李'] = data['🧳 托運行李（衣物防寒）'];
    delete data['🧳 托運行李（衣物防寒）'];
  }
  if(!data) data = structuredClone(defaultPackData);
  Object.keys(data).forEach(cat=>{
    const fallback=(packSubcatsFor(cat))[0];
    data[cat]=(data[cat]||[]).map(it=>({...it, subcat:it.subcat || fallback}));
  });
  return data;
}
let packData = migratePackCategoryNames(JSON.parse(localStorage.getItem('kyoto_pack')) || structuredClone(defaultPackData));
window._packLive = packData;
function persistPack(){ safeSetItem('kyoto_pack', packData); }

const defaultShopData = [{name:'京都限定伴手禮',qty:1,checked:false,img:null,cat:'souvenir',location:'京都'},{name:'丹後海產／加工品',qty:1,checked:false,img:null,cat:'souvenir',location:'京丹後・舞鶴'},{name:'旅途中飲水與暖暖包',qty:1,checked:false,img:null,cat:'supermarket',location:''}];
let shopData = normalizeStructuredList('kyoto_shop', JSON.parse(localStorage.getItem('kyoto_shop')) || defaultShopData);
function persistShop(){ safeSetItem('kyoto_shop', shopData); }
const SHOP_CATS = {supermarket:{label:'🛒 超市', color:'#2f8a52'}, drugstore:{label:'💊 藥妝', color:'#3b7fc4'}, snack:{label:'🍬 零食飲料', color:'#d9822b'}, icecream:{label:'🍦 冰品', color:'#5aa9c9'}, souvenir:{label:'🎁 紀念品', color:'#c1502f'}};

const listSectionOpen = { pack:{}, shop:{supermarket:false, souvenir:false} };
function toggleListSection(type, key){
  if(!listSectionOpen[type]) listSectionOpen[type] = {};
  listSectionOpen[type][key] = !listSectionOpen[type][key];
  if(type === 'pack') renderPackList(); else renderShopList();
}
function escAttr(v){ return String(v ?? '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function capturePackComposerState(){
  const composer=document.getElementById('packComposer');
  const input=document.getElementById('newPackItem');
  return {
    open:!!composer?.classList.contains('open'),
    value:input?.value||'',
    focused:document.activeElement===input,
    start:input?.selectionStart??null,
    end:input?.selectionEnd??null,
    cat:window._packSelectedCat,
    subcat:window._packSelectedSubcat
  };
}
function isPackComposerEditing(){
  const composer=document.getElementById('packComposer');
  const input=document.getElementById('newPackItem');
  return !!(composer?.classList.contains('open') && (document.activeElement===input || (input?.value||'').trim()));
}
function restorePackComposerState(state){
  if(!state)return;
  if(state.cat)window._packSelectedCat=state.cat;
  if(state.subcat)window._packSelectedSubcat=state.subcat;
  renderPackSubcatChips();
  const input=document.getElementById('newPackItem');
  const composer=document.getElementById('packComposer');
  if(composer)composer.classList.toggle('open',!!state.open);
  if(input){
    input.value=state.value||'';
    if(state.focused){
      requestAnimationFrame(()=>{
        input.focus({preventScroll:true});
        if(state.start!=null)try{input.setSelectionRange(state.start,state.end??state.start);}catch(e){}
      });
    }
  }
}
function renderPackList(){
  const wrap = document.getElementById('packListWrap');
  if(!wrap) return;
  window._packLive = packData;
  const composerState=capturePackComposerState();
  const groups = Object.keys(packData).map((cat,catIdx)=>{
    const isOpen = listSectionOpen.pack[cat] === true;
    const done = packData[cat].filter(it=>it.checked).length;
    const subcats = packSubcatsFor(cat);
    const subHTML = subcats.map(sub=>{
      const entries=packData[cat].map((it,i)=>({it,i})).filter(x=>effectivePackSubcat(cat,x.it,subcats)===sub);
      if(!entries.length) return '';
      return `<div class="pack-subgroup"><div class="pack-subgroup-title">${escHtml(sub)}</div>${entries.map(({it,i})=>`<div class="pack-item ${it.checked?'checked':''}"><input type="checkbox" ${it.checked?'checked':''} onchange="togglePack('${jsQuote(cat)}',${i})"><div class="name shop-item-title">${escHtml(it.name)}</div><div class="qty"><button onclick="changeQty('${jsQuote(cat)}',${i},-1)">－</button><span>${Number(it.qty)||1}</span><button onclick="changeQty('${jsQuote(cat)}',${i},1)">＋</button></div><button class="pack-edit-btn edit-only" onclick="editPackItem('${jsQuote(cat)}',${i})">✎</button><button class="del" onclick="delPack('${jsQuote(cat)}',${i})">✕</button></div>`).join('')}</div>`;
    }).join('');
    return `<section class="checklist-group pack-group pack-group-${catIdx}"><button class="checklist-group-head" onclick="toggleListSection('pack', '${jsQuote(cat)}')" aria-expanded="${isOpen}"><span>${cat}</span><small>${done}/${packData[cat].length}</small><b>${isOpen?'⌃':'⌄'}</b></button><div class="checklist-group-body ${isOpen?'open':''}">${subHTML || '<div class="empty compact">此分類目前沒有項目。</div>'}</div></section>`;
  }).join('');
  wrap.innerHTML = groups + `<button class="pack-add-trigger" onclick="togglePackComposer()">＋ 新增行李品項</button><div id="packComposer" class="pack-composer"><div class="composer-label">放在哪一類？</div><div class="pack-type-grid">${Object.keys(packData).map((c,i)=>`<button class="pack-type-btn ${i===0?'active':''}" onclick="choosePackCategory('${jsQuote(c)}',this)">${c}</button>`).join('')}</div><div class="composer-label">細分類</div><div id="packSubcatChips" class="pack-subcat-chips"></div><div class="pack-entry-row"><input type="text" id="newPackItem" placeholder="輸入品項，例如：充電線" onkeydown="if(event.key==='Enter') addPackItem()"><button onclick="addPackItem()">加入清單</button></div><button class="composer-cancel" onclick="togglePackComposer(false)">取消</button></div>`;
  window._packSelectedCat = window._packSelectedCat || Object.keys(packData)[0];
  window._packSelectedSubcat = window._packSelectedSubcat || (packSubcatsFor(window._packSelectedCat))[0];
  restorePackComposerState(composerState);
}
function togglePackComposer(force){ const el=document.getElementById('packComposer'); if(!el)return; const show=typeof force==='boolean'?force:!el.classList.contains('open'); el.classList.toggle('open',show); if(show){setTimeout(()=>document.getElementById('newPackItem')?.focus(),80);}else if(window._packRemoteRenderPending){window._packRemoteRenderPending=false;renderPackList();} }
function choosePackCategory(cat,btn){ window._packSelectedCat=cat; window._packSelectedSubcat=(packSubcatsFor(cat))[0]; document.querySelectorAll('.pack-type-btn').forEach(b=>b.classList.toggle('active',b===btn)); renderPackSubcatChips(); }
/* renderPackSubcatChips 已改寫，見 v47 區塊 */
function choosePackSubcat(sub){ window._packSelectedSubcat=sub; renderPackSubcatChips(); }
function syncPackSubcatOptions(){ renderPackSubcatChips(); }
function togglePack(cat,i){ packData[cat][i].checked = !packData[cat][i].checked; persistPack(); renderPackList(); }
function changeQty(cat,i,delta){ packData[cat][i].qty = Math.max(1, packData[cat][i].qty+delta); persistPack(); renderPackList(); }
function delPack(cat,i){ const removed=packData[cat].splice(i,1)[0]; persistPack(); renderPackList();offerUndo('已刪除行李品項',()=>{packData[cat].splice(i,0,removed);persistPack();renderPackList();}); }
function addPackItem(){ const cat=window._packSelectedCat||Object.keys(packData)[0]; const subcat=window._packSelectedSubcat||(packSubcatsFor(cat))[0]; const input=document.getElementById('newPackItem'); if(input&&input.value.trim()){ packData[cat].push({name:input.value.trim(),qty:1,checked:false,subcat,manual:true}); persistPack(); listSectionOpen.pack[cat]=true; window._packSelectedCat=cat; window._packSelectedSubcat=subcat; renderPackList(); setTimeout(()=>togglePackComposer(true),0); } }

function shopImgs(it){
  if(Array.isArray(it.imgs)) return it.imgs;
  return it.img ? [it.img] : [];
}
/* renderShopList 已改寫，見檔案最後 v47 區塊 */
async function handleShopPhoto(e,i){
  const files=Array.from(e.target.files||[]);
  e.target.value='';
  if(!files.length)return;
  try{
    if(!Array.isArray(shopData[i].imgs))shopData[i].imgs=shopImgs(shopData[i]);
    shopData[i].img=null;
    updateSyncStatus(null,'saving');
    const urls=await Promise.all(files.map(f=>uploadMediaFile(f,'shopping')));
    shopData[i].imgs=mergeUniqueUrls(shopData[i].imgs,urls);
    persistShop();renderShopList();
  }catch(err){reportUploadError(err);updateSyncStatus(err);}
}
function removeShopImg(i, photoIdx){ const imgs = shopImgs(shopData[i]);const removed=imgs.splice(photoIdx,1)[0]; shopData[i].imgs = imgs; shopData[i].img = null; persistShop(); renderShopList();offerUndo('已刪除商品照片',()=>{shopImgs(shopData[i]).splice(photoIdx,0,removed);shopData[i].imgs=shopImgs(shopData[i]);persistShop();renderShopList();}); }
function toggleShop(i){ shopData[i].checked = !shopData[i].checked; persistShop(); renderShopList(); }
function changeShopQty(i,delta){ shopData[i].qty = Math.max(1, shopData[i].qty+delta); persistShop(); renderShopList(); }
function delShop(i){ const removed=shopData.splice(i,1)[0]; persistShop(); renderShopList();offerUndo('已刪除購物項目',()=>{shopData.splice(i,0,removed);persistShop();renderShopList();}); }
function addShopItem(){ const input = document.getElementById('newShopItem'); const cat = document.getElementById('newShopCat')?.value || 'supermarket'; if(input && input.value.trim()){ shopData.push({id:'shop-'+crypto.randomUUID(),name:input.value.trim(), qty:1, checked:false, imgs:[], cat, location:''}); persistShop(); listSectionOpen.shop[cat] = true; renderShopList(); } }
function setShopCat(i, val){ shopData[i].cat = val; persistShop(); renderShopList(); }
function setShopLocation(i, val){ shopData[i].location = val; persistShop(); }

/* ============ CUSTOM TRAVEL RULES ============ */
const defaultRulesData = [
  {title:'🍁 紅葉機動原則',text:'11/28 三千院、高雄、鞍馬只選一區；出發前 2–3 天依紅葉與天氣決定。',img:null},
  {title:'🚣 保津川雙版本',text:'晴朗且風小才搭漂流；陰雨或風大改搭 JR。漂流後嵐山只留兩個重點。',img:null},
  {title:'🚗 冬季自駕',text:'京丹後與舞鶴建議預約冬季胎車輛；山區與海岸留意低溫、強風與日落時間。',img:null},
  {title:'🕓 寺院時間',text:'12 月日落早，多數寺院 16:00–17:00 停止入場，戶外景點盡量在 16:00 前完成。',img:null}
];
let rulesData = normalizeStructuredList('kyoto_rules', JSON.parse(localStorage.getItem('kyoto_rules')) || defaultRulesData);
function persistRules(){ safeSetItem('kyoto_rules', rulesData); }

/* ============ v85：出發前待辦（全家共用，誰勾的會顯示名字） ============ */
const TODO_SEED=[
  {id:'todo-vjw',text:'每個人填好 Visit Japan Web（入境與海關資料），截圖 QR Code',due:'2026-11-20'},
  {id:'todo-insurance',text:'保旅遊平安險＋旅遊不便險',due:'2026-11-13'},
  {id:'todo-license',text:'開車的人到監理站辦「駕照日文譯本」，和台灣駕照一起帶',due:'2026-11-06'},
  {id:'todo-car',text:'確認租車：12/1 奈良取車、12/5 京都還車；冬季胎、保險、取車地點與時間',due:'2026-11-13'},
  {id:'todo-eikando',text:'永觀堂晨間貸切：確認預約、集合時間與地點（改到「給司機看」卡片上）',due:'2026-11-13'},
  {id:'todo-murinan',text:'預約無鄰菴 11/29 午前時段',due:'2026-11-15'},
  {id:'todo-lunch1129',text:'11/29（週日）南禪寺・岡崎午餐訂位',due:'2026-11-20'},
  {id:'todo-dinner',text:'晚餐訂位：京都天ぷら天天天、京の焼肉処 弘（標「預約」的店）',due:'2026-11-13'},
  {id:'todo-hozu',text:'預約保津川漂流（12/1），記下停航時的改搭方式',due:'2026-11-13'},
  {id:'todo-haruka',text:'買 KIX⇄京都 HARUKA 優惠票，準備 ICOCA',due:'2026-11-20'},
  {id:'todo-sim',text:'買網卡／eSIM，或開通漫遊',due:'2026-11-20'},
  {id:'todo-yen',text:'換日幣（小額現金：寺院門票、小店）',due:'2026-11-20'},
  {id:'todo-go',text:'手機下載 GO Taxi，綁好信用卡',due:'2026-11-20'},
  {id:'todo-login',text:'每位家人都用自己的手機登入這個網站一次，並在 ⚙️ 下載離線圖片',due:'2026-11-24'},
  {id:'todo-hotel',text:'確認每間飯店的入住時間、行李寄放與早晚餐',due:'2026-11-20'},
  {id:'todo-flight',text:'確認航班時間，線上報到',due:'2026-11-26'},
  {id:'todo-foliage',text:'看紅葉與天氣預報，決定 11/28 去大原、高雄還是鞍馬',due:'2026-11-25'},
  {id:'todo-taxi1129',text:'11/28 晚上用 GO 預約 11/29 早上到永觀堂的計程車',due:'2026-11-28'},
  {id:'todo-enkoji',text:'預約圓光寺 11/30 10:00 前後的時段（秋季特別拝観若採預約制）',due:'2026-11-10'},
  {id:'todo-takkyubin',text:'11/29 晚上在烏丸四條飯店櫃檯寄宅急便：行李箱送到 Daiwa Roynet 奈良（先問奈良飯店能否代收、11/30 送達）',due:'2026-11-29'},
  {id:'todo-checkout',text:'確認シーサイド佐竹（12/3）與艸花（12/4）的退房時間，想住到最晚再走（佐竹約 10:00–11:00、湖邸 11:00／本館 10:00，依方案）',due:'2026-11-20'}
].map(t=>({...t,done:false,note:''}));
let todoData=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_todos'));return Array.isArray(v)?normalizeStructuredList('kyoto_todos',v):structuredClone(TODO_SEED);}catch(e){return structuredClone(TODO_SEED);}})();
function persistTodos(){safeSetItem('kyoto_todos',todoData);}
(function addTodoSeedV3(){
  try{
    if(localStorage.getItem('kyoto_todo_seed_v3'))return;
    localStorage.setItem('kyoto_todo_seed_v3','1');
    if(!localStorage.getItem('kyoto_todos'))return;
    const add=[{id:'todo-checkout',text:'確認シーサイド佐竹（12/3）與艸花（12/4）的退房時間，想住到最晚再走（佐竹約 10:00–11:00、湖邸 11:00／本館 10:00，依方案）',due:'2026-11-20'}]
      .filter(t=>!todoData.some(x=>x.id===t.id)).map(t=>({...t,done:false,note:''}));
    if(add.length){todoData.push(...add);persistTodos();}
  }catch(e){}
})();
(function addTodoSeedV2(){
  try{
    if(localStorage.getItem('kyoto_todo_seed_v2'))return;
    localStorage.setItem('kyoto_todo_seed_v2','1');
    if(!localStorage.getItem('kyoto_todos'))return; /* 新手機：清單會從雲端或預設清單來，不在這裡寫入，避免把別人刪掉的項目帶回來 */
    const add=[
      {id:'todo-enkoji',text:'預約圓光寺 11/30 10:00 前後的時段（秋季特別拝観若採預約制）',due:'2026-11-10'},
      {id:'todo-takkyubin',text:'11/29 晚上在烏丸四條飯店櫃檯寄宅急便：行李箱送到 Daiwa Roynet 奈良（先問奈良飯店能否代收、11/30 送達）',due:'2026-11-29'}
    ].filter(t=>!todoData.some(x=>x.id===t.id)).map(t=>({...t,done:false,note:''}));
    if(add.length){todoData.push(...add);setTimeout(persistTodos,0);}
  }catch(e){}
})();
function todoWho(){
  try{const e=(familyAuthSession&&familyAuthSession.email)||(readAuthSession()&&readAuthSession().email)||'';return e?e.split('@')[0]:'';}catch(e){return '';}
}
function todoDaysLeft(due){
  if(!due)return null;const m=String(due).match(/^(\d{4})-(\d{2})-(\d{2})$/);if(!m)return null;
  const d=new Date(Number(m[1]),Number(m[2])-1,Number(m[3]));const t=new Date();t.setHours(0,0,0,0);
  return Math.round((d-t)/86400000);
}
function todoDueHTML(due,done){
  const n=todoDaysLeft(due);if(n==null)return '';
  const m=due.slice(5).replace('-','/').replace(/^0/,'');
  if(done)return `<span class="td-due">${m}</span>`;
  const cls=n<0?'late':n<=3?'soon':'';
  const txt=n<0?`${m}・已過 ${-n} 天`:n===0?`${m}・今天`:`${m}・還有 ${n} 天`;
  return `<span class="td-due ${cls}">${txt}</span>`;
}
function todoSorted(){
  const key=t=>t.due||'9999-99-99';
  return todoData.map((t,i)=>({t,i})).sort((a,b)=>(a.t.done-b.t.done)||key(a.t).localeCompare(key(b.t))||(a.i-b.i));
}
function renderTodos(){
  const wrap=document.getElementById('todoListWrap');
  const left=todoData.filter(t=>!t.done).length,total=todoData.length;
  if(wrap){
    const rows=todoSorted();
    const row=({t})=>`<div class="td-item${t.done?' done':''}"><label class="td-check"><input type="checkbox" ${t.done?'checked':''} onchange="toggleTodo('${jsQuote(t.id)}',this.checked)"><span class="td-box" aria-hidden="true"></span></label><div class="td-main"><div class="td-text">${escHtml(t.text)}</div>${t.note?`<div class="td-note">${brText(t.note)}</div>`:''}<div class="td-meta">${todoDueHTML(t.due,t.done)}${t.done&&t.doneBy?`<span class="td-by">✓ ${escHtml(t.doneBy)} 完成</span>`:''}</div></div><div class="td-acts edit-only"><button type="button" onclick="editTodo('${jsQuote(t.id)}')">修改</button><button type="button" class="del" onclick="deleteTodo('${jsQuote(t.id)}')">刪除</button></div></div>`;
    const undone=rows.filter(x=>!x.t.done),done=rows.filter(x=>x.t.done);
    wrap.innerHTML=`<div class="td-progress"><div class="td-bar"><i style="width:${total?Math.round((total-left)/total*100):0}%"></i></div><b>${left?`還有 ${left} 項`:'全部完成 🎉'}</b><small>已完成 ${total-left} / ${total}</small></div>
      <div class="td-list">${undone.map(row).join('')||'<div class="empty compact">都完成了！</div>'}</div>
      ${done.length?`<details class="td-done"><summary>已完成（${done.length}）</summary>${done.map(row).join('')}</details>`:''}
      <button type="button" class="td-add" onclick="addTodo()">＋ 新增待辦</button>`;
  }
  renderTodoBanner();
  const peek=document.getElementById('todoPeek');if(peek)peek.textContent=left?`還有 ${left} 項`:'全部完成 🎉';
  applyTodoCollapsed();
}
/* v101：出發前待辦可以收起來（記在這支手機上） */
function todoCollapsed(){try{return localStorage.getItem('kyoto_todo_closed')==='1';}catch(e){return false;}}
function applyTodoCollapsed(){const sec=document.getElementById('todoSection');if(!sec)return;const c=todoCollapsed();sec.classList.toggle('closed',c);document.getElementById('todoHead')?.setAttribute('aria-expanded',String(!c));}
function toggleTodoSection(){try{todoCollapsed()?localStorage.removeItem('kyoto_todo_closed'):localStorage.setItem('kyoto_todo_closed','1');}catch(e){}applyTodoCollapsed();}
function toggleTodo(id,checked){
  const t=todoData.find(x=>x.id===id);if(!t)return;
  t.done=!!checked;if(checked){t.doneBy=todoWho();t.doneAt=new Date().toISOString();}else{delete t.doneBy;delete t.doneAt;}
  persistTodos();renderTodos();
}
function todoFields(t){return [
  {id:'text',label:'要做什麼',type:'textarea',rows:2,value:t.text||'',placeholder:'例：預約保津川漂流'},
  {id:'due',label:'最晚哪天前完成（選填）',type:'date',value:t.due||''},
  {id:'note',label:'備註（選填：預約編號、網址、誰負責…）',type:'textarea',rows:3,value:t.note||''}];}
function addTodo(){
  openFormModal({title:'新增出發前待辦',fields:todoFields({}),saveText:'新增',onSave:v=>{
    if(!v.text){alert('請輸入要做什麼');return false;}
    todoData.push({id:newItemId('todo'),text:v.text,due:v.due,note:v.note,done:false});persistTodos();renderTodos();}});
}
function editTodo(id){
  const t=todoData.find(x=>x.id===id);if(!t)return;
  openFormModal({title:'修改待辦',fields:todoFields(t),saveText:'儲存',onSave:v=>{
    if(!v.text){alert('內容不能是空的');return false;}
    Object.assign(t,{text:v.text,due:v.due,note:v.note});persistTodos();renderTodos();},onDelete:()=>deleteTodo(id,true)});
}
function deleteTodo(id,skipConfirm){
  const i=todoData.findIndex(x=>x.id===id);if(i<0)return;
  if(!skipConfirm&&!confirm(`刪除待辦「${todoData[i].text}」？（8 秒內可復原）`))return;
  const removed=todoData.splice(i,1)[0];persistTodos();renderTodos();
  offerUndo('已刪除待辦',()=>{todoData.splice(Math.min(i,todoData.length),0,removed);persistTodos();renderTodos();});
}
/* 行程頁頂端：出發前才顯示「出發前待辦還有幾項」，點了直接跳到清單 */
function renderTodoBanner(){
  const host=document.getElementById('view-itinerary');if(!host)return;
  let el=document.getElementById('todoBanner');
  const left=todoData.filter(t=>!t.done);
  const beforeTrip=new Date()<new Date(2026,10,27);
  if(!beforeTrip||!left.length){el?.remove();return;}
  const late=left.filter(t=>{const n=todoDaysLeft(t.due);return n!=null&&n<=3;}).length;
  if(!el){el=document.createElement('button');el.type='button';el.id='todoBanner';el.className='todo-banner';el.onclick=goToTodos;host.prepend(el);}
  el.innerHTML=`<span class="tb-ic">✅</span><span class="tb-txt"><b>出發前待辦還有 ${left.length} 項</b>${late?`<small>${late} 項快到期或已過期</small>`:'<small>點這裡查看、勾選</small>'}</span><em>›</em>`;
}
function goToTodos(){try{localStorage.removeItem('kyoto_todo_closed');}catch(e){}applyTodoCollapsed();setTab('guide');setTimeout(()=>document.getElementById('todoSection')?.scrollIntoView({behavior:'smooth',block:'start'}),80);}
/* ============ v92：今日時間表（每天一張，可在編輯模式改，同步給家人） ============ */
const DAY_TIMELINE=[
`11:35 抵達關西機場，入境、領行李
13:10 搭 HARUKA 到京都站（13:10–13:50 間的班次）
15:00 到 Richmond 寄行李、休息
17:00 搭計程車到東福寺（行李留在飯店）
17:30 東福寺夜間貸切｜草坂門前集合，最晚 19:00 入場
19:30 京都站周邊晚餐
21:00 回飯店休息`,
`07:20 出發（依當天選的方案：大原／高雄／鞍馬／大原野）
08:30 抵達山區，慢慢散步
12:00 當地午餐
15:00 開始回程（山區班次少，不要拖太晚）
17:00 回到烏丸四條休息
18:30 晚餐（天ぷら天天天／京の焼肉処 弘）`,
`07:20 搭計程車出發（前一晚用 GO 預約）
07:45 永觀堂會館前集合
08:00 永觀堂晨間貸切｜最晚 08:30 入場
09:45 步行到南禪寺（約 10 分）
10:30 天授庵
11:15 無鄰菴
12:15 午餐（南禪寺・岡崎一帶）
13:30 計程車到真如堂（約 10 分）
14:45 步行到金戒光明寺
16:00 搭計程車回飯店休息
18:00 晚餐`,
`08:20 退房（行李前一晚已寄宅急便到奈良）
08:30 搭計程車到詩仙堂
09:00 詩仙堂
10:00 圓光寺（秋季預約時段）
11:00 計程車到京都站
11:50 JR 奈良線到宇治
12:15 宇治午餐
13:00 平等院
14:30 宇治川＋宇治上神社
16:15 JR 奈良線往奈良
17:00 入住 Daiwa Roynet 奈良
18:00 飯店附近晚餐`,
`06:45 出門，散步奈良公園（浮見堂、飛火野）
08:30 回飯店退房
09:00 取車（冬季胎、ETC 卡、保險）
09:30 開車往龜岡（約 1.5 小時）
11:00 到 Route Inn 龜岡停車、寄行李
12:00 保津川漂流（約 2 小時）
14:00 嵐山下船、簡單午餐
15:00 天龍寺
16:00 常寂光寺或寶筐院（擇一）
16:45 JR 嵯峨野線回龜岡
18:00 晚餐`,
`09:00 從龜岡開車出發
09:40 玉寶山 龍穩寺
10:45 開往綾部
11:45 大本本部 梅松苑
12:45 綾部午餐
13:30 開往京丹後（約 1.5 小時）
15:00 入住シーサイド佐竹
18:00 旅館晚餐`,
`08:00 慢慢吃早餐、泡湯、看海｜旅館很好，不趕
11:00 退房出發｜退房時間依方案，前一天問櫃檯
11:20 立岩・後ヶ濱海岸
12:15 道之驛 てんきてんき丹後
12:45 午餐（間人／網野）
14:00 琴引濱（累了就省略）
15:00 入住 HOTEL＆湖邸 艸花
18:00 晚餐`,
`08:00 慢慢吃早餐、享受湖邊｜旅館很好，不趕
11:00 退房出發｜湖邸 11:00、本館 10:00，依房型
12:00 天橋立午餐
13:00 傘松公園或 View Land（只選一岸）
15:30 開往西舞鶴（約 45 分）
16:15 入住 Route Inn 西舞鶴
18:00 晚餐`,
`08:30 退房出發
09:00 金剛院｜從 12/4 移過來，開門時人最少
10:20 五老天空塔
11:00 舞鶴紅磚公園
12:00 舞鶴港とれとれセンター海鮮午餐
13:00 開車回京都（約 2 小時）
15:00 加油、還車
16:00 入住 Richmond Hotel 京都站
18:00 最後一晚晚餐`,
`08:30 退房、行李寄放飯店
08:45 西本願寺
09:45 京都御苑
11:15 下鴨神社＋糺之森
13:15 計程車回飯店拿行李
14:00 京都站
15:00 搭 HARUKA 到關西機場（15:00–15:30 間）
16:45 航空公司報到
19:00 起飛 → 21:19 抵達桃園`
];
var timelineStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_timeline'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistTimeline(){safeSetItem('kyoto_timeline',timelineStore);}
/* v96：有多個方案的日子（11/28 四選一）。決定的方案存在 timelineStore['1_plan']，全家同步；各方案的時間表各自可改 */
const DAY_PLANS={1:[
  {id:'A',name:'大原',sub:'三千院・寶泉院・寂光院',level:'步行中等｜最推薦',tl:`08:00 四條烏丸出發｜地鐵到國際會館，轉京都巴士 19 號到大原
09:00 大原站，沿參道散步
09:15 三千院｜聚碧園、有清園、童地藏
10:50 寶泉院｜額緣庭園、喝抹茶
11:40 實光院｜欣賞庭園（累了可以跳過）
12:15 大原午餐｜湯豆腐、味噌鍋或京野菜料理
13:15 沿鄉間小路散步到寂光院｜約 20 分
14:00 寂光院｜平家物語的歷史古寺
15:00 走回大原巴士站｜沿途逛漬物、土產店
15:40 搭巴士回京都市區｜約 17:00 到
18:30 晚餐｜天ぷら天天天／京の焼肉処 弘`},
  {id:'B',name:'高雄',sub:'神護寺・西明寺・高山寺',level:'石階多｜紅葉最密',tl:`07:45 四條烏丸搭市巴士 8 號往高雄｜約 1 小時
08:45 高雄巴士站，沿清瀧川散步
09:00 神護寺｜金堂、山門石階（約 350 階）與紅葉
10:45 沿清瀧川走到西明寺
11:15 西明寺｜指月橋與寺院
12:00 清瀧川沿岸午餐
13:00 步行前往栂尾
13:30 高山寺｜石水院、世界遺產
14:45 栂尾附近散步、休息
15:30 搭巴士回京都市區｜約 17:00 到
18:30 晚餐｜天ぷら天天天／京の焼肉処 弘`},
  {id:'C',name:'鞍馬・貴船',sub:'鞍馬寺・木之根道・貴船神社',level:'山路最多｜體力需求高',tl:`08:00 四條烏丸出發｜經出町柳搭叡山電車到鞍馬
09:15 鞍馬站、天狗像、仁王門
09:40 鞍馬寺｜本殿金堂、金剛床
10:30 木之根道、奧之院魔王殿｜山路下到貴船約 1.5 小時；濕滑就改搭電車
12:00 貴船午餐｜川床季已結束，選一般日式料理
13:15 貴船神社本宮｜紅燈籠石階、水占籤
14:00 結社、奧宮參拜
15:00 走回貴船口站｜約 30 分，或搭巴士 33 號
16:00 叡山電車回出町柳，再回四條烏丸｜約 17:30 到
18:30 晚餐｜天ぷら天天天／京の焼肉処 弘`},
  {id:'D',name:'大原野',sub:'勝持寺・大原野神社・正法寺',level:'人最少｜巴士班次少',tl:`08:30 四條烏丸搭阪急到東向日｜轉往南春日町的巴士（班次少，先查時刻）
09:30 南春日町下車，步行到勝持寺｜約 20 分緩上坡
10:00 勝持寺｜紅葉庭園與古寺
11:15 步行到大原野神社
11:35 大原野神社｜紅葉參道、鹿神使、鯉澤池
12:30 大原野周邊午餐或茶屋
13:30 正法寺｜庭園與遠山景觀
14:30 走回南春日町巴士站
15:00 搭巴士回京都市區｜約 16:30 到
18:30 晚餐｜天ぷら天天天／京の焼肉処 弘`}]};
const tlViewPlan={};
/* v99：使用者自己點的動作一定要馬上重畫；safeRenderDayContent 是給背景同步用的，
   在某些手機（例如 Samsung 瀏覽器）會誤判「正在編輯」而不重畫，造成點了沒反應 */
function userRender(){const go=()=>{if(document.getElementById('formModal'))return void setTimeout(go,60);window._dayRemoteRenderPending=false;renderDayContent();};go();}
function dayPlanDecided(i){const v=timelineStore[i+'_plan'];return (DAY_PLANS[i]||[]).some(p=>p.id===v)?v:'';}
function dayPlanView(i){const ps=DAY_PLANS[i];if(!ps)return '';return ps.some(p=>p.id===tlViewPlan[i])?tlViewPlan[i]:(dayPlanDecided(i)||ps[0].id);}
function tlKey(i){const p=dayPlanView(i);return p?i+'_'+p:i;}
function timelineText(i){const k=tlKey(i);if(typeof timelineStore[k]==='string')return timelineStore[k];const p=dayPlanView(i);return p?DAY_PLANS[i].find(x=>x.id===p).tl:(DAY_TIMELINE[i]||'');}
function viewDayPlan(i,id){tlViewPlan[i]=id;userRender();}
function decideDayPlan(i,id){
  const prev=timelineStore[i+'_plan'];timelineStore[i+'_plan']=id;tlViewPlan[i]=id;persistTimeline();userRender();
  const p=DAY_PLANS[i].find(x=>x.id===id);
  offerUndo(`決定了：${p.id} ${p.name}！全家都會看到 🍁`,()=>{if(prev===undefined)delete timelineStore[i+'_plan'];else timelineStore[i+'_plan']=prev;persistTimeline();userRender();});
}
function dayPlanBarHTML(i){
  const ps=DAY_PLANS[i];if(!ps)return '';
  const view=dayPlanView(i),dec=dayPlanDecided(i),cur=ps.find(p=>p.id===view);
  return `<div class="tl-plans"><div class="tl-plan-status">${dec?`✅ 已決定：<b>${dec} ${escHtml(ps.find(p=>p.id===dec).name)}</b>`:'🤔 還沒決定，先點點看各方案'}</div><div class="tl-plan-tabs" role="tablist">${ps.map(p=>`<button type="button" role="tab" aria-selected="${p.id===view}" class="tl-plan-tab${p.id===view?' on':''}${p.id===dec?' decided':''}" onclick="viewDayPlan(${i},'${p.id}')"><b>${p.id} ${escHtml(p.name)}</b><small>${escHtml(p.level)}</small>${p.id===dec?'<i>已選</i>':''}</button>`).join('')}</div><div class="tl-plan-sub">${escHtml(cur.sub)}</div>${view!==dec?`<button type="button" class="tl-plan-decide" onclick="decideDayPlan(${i},'${view}')">✅ 就決定 ${view} ${escHtml(cur.name)}！</button>`:''}</div>`;
}
function parseTimeline(text){
  return String(text||'').split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{
    const m=l.match(/^(\d{1,2})[:：](\d{2})\s*(.*)$/);
    return m?{t:`${m[1].padStart(2,'0')}:${m[2]}`,text:m[3]}:{t:'',text:l};
  });
}
function nowHHMM(){const d=new Date();return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');}
function dayTimelineHTML(i){
  const rows=parseTimeline(timelineText(i));if(!rows.length)return '';
  const isToday=typeof tripTodayIndex==='function'&&tripTodayIndex()===i;
  let nextIdx=-1;
  if(isToday){const now=nowHHMM();nextIdx=rows.findIndex(r=>r.t&&r.t>=now);}
  const items=rows.map((r,k)=>{
    const cls=isToday?(nextIdx>=0&&k<nextIdx-1?' past':k===nextIdx-1&&nextIdx>0?' now':k===nextIdx?' next':(nextIdx<0&&r.t?' past':'')):'';
    const [title,...rest]=r.text.split('｜');
    return `<li class="tl-row${cls}" role="button" tabindex="0" title="點一下修改這一項" onclick="editTimelineRow(${i},${k})"><span class="tl-time">${escHtml(r.t||'')}</span><span class="tl-dot" aria-hidden="true"></span><span class="tl-text"><b>${escHtml(title)}</b>${rest.length?`<small>${escHtml(rest.join('｜'))}</small>`:''}${cls===' now'?'<em>進行中</em>':cls===' next'?'<em>下一個</em>':''}</span><span class="tl-pen" aria-hidden="true">✏️</span></li>`;
  }).join('');
  const edited=typeof timelineStore[tlKey(i)]==='string';
  let closed=false;try{closed=!isToday&&!!localStorage.getItem('kyoto_tl_closed_'+i);}catch(e){}
  const peek=rows.find(r=>r.t)||rows[0];
  return `<div class="day-timeline${closed?' closed':''}" data-tl-day="${i}"><button type="button" class="tl-head" aria-expanded="${!closed}" onclick="toggleTimeline(this)"><span class="tl-head-title"><img class="tl-icon" src="images/tl-deer.webp" alt="" width="34" height="34">今日時間表</span><span class="tl-head-hint"><span class="tl-when-open">收起 ▲</span><span class="tl-when-closed">點開看 ▼</span></span></button><div class="tl-peek">${peek?`${escHtml(peek.t||'')} ${escHtml(peek.text.split('｜')[0])}… 共 ${rows.length} 項`:''}</div><div class="tl-body">${dayPlanBarHTML(i)}<ol class="tl-list">${items}</ol><div class="tl-foot"><span>點任一行就能修改；時間是建議，依現場調整。</span><span class="tl-btns"><button type="button" class="tl-add" onclick="editTimelineRow(${i},-1)">＋ 新增一項</button><button type="button" onclick="editTimeline(${i})">整張修改</button>${edited?`<button type="button" class="tl-reset" onclick="resetTimeline(${i})">還原建議</button>`:''}</span></div></div></div>`;
}
function toggleTimeline(btn){
  const card=btn.closest('.day-timeline');if(!card)return;
  const closed=!card.classList.contains('closed');card.classList.toggle('closed',closed);btn.setAttribute('aria-expanded',String(!closed));
  try{const k='kyoto_tl_closed_'+card.dataset.tlDay;closed?localStorage.setItem(k,'1'):localStorage.removeItem(k);}catch(e){}
}
function editTimeline(i){
  openFormModal({title:`修改時間表：D${days[i].dayNum}・${days[i].date}`,fields:[{id:'t',label:'一行一項，開頭寫時間，例如「07:20 搭計程車出發」。想加小字說明，用「｜」隔開。',type:'textarea',rows:14,value:timelineText(i)}],saveText:'儲存',
    onSave:v=>{if(!v.t){alert('時間表不能是空的；要回到建議版請按「還原建議」。');return false;}const k=tlKey(i),prev=timelineStore[k];timelineStore[k]=v.t;persistTimeline();userRender();offerUndo('已更新時間表',()=>{if(prev===undefined)delete timelineStore[k];else timelineStore[k]=prev;persistTimeline();userRender();});}});
}
/* 單行修改：時間＋內容＋小字說明；k=-1 代表新增 */
function timelineLine(r){return (r.t?r.t+' ':'')+r.text;}
function saveTimelineRows(i,rows,msg){
  // 依時間排序（沒寫時間的行跟著前一行），保持原本相對順序
  let last='';const keyed=rows.map((r,n)=>{if(r.t)last=r.t;return {r,n,key:r.t||last};});
  keyed.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.n-b.n);
  const text=keyed.map(x=>timelineLine(x.r)).join('\n');
  const k=tlKey(i),prev=timelineStore[k];timelineStore[k]=text;persistTimeline();userRender();
  offerUndo(msg,()=>{if(prev===undefined)delete timelineStore[k];else timelineStore[k]=prev;persistTimeline();userRender();});
}
function hhmmToMin(t){const m=/^(\d{1,2}):(\d{2})$/.exec(t||'');return m?(+m[1])*60+(+m[2]):null;}
function minToHHMM(n){n=((n%1440)+1440)%1440;return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}
/* v94：直觀的時間調整器：大大的時間、± 按鈕、前後項目即時預覽、可整段往後挪 */
function timeAdjHTML(t,hasLater){
  const steps=[[-60,'−1 小時'],[-30,'−30 分'],[-10,'−10 分'],[-5,'−5 分'],[5,'+5 分'],[10,'+10 分'],[30,'+30 分'],[60,'+1 小時']];
  return `<input type="hidden" data-f="t" value="${escAttr(t)}"><div class="ta">
    <div class="ta-ctx ta-prev"></div>
    <div class="ta-clock"><button type="button" class="ta-big" aria-label="點一下用轉盤選時間"><span class="ta-val">${t||'--:--'}</span><small>點這裡用轉盤選</small></button><input type="time" class="ta-native" tabindex="-1" aria-hidden="true" value="${escAttr(t)}"></div>
    <div class="ta-steps">${steps.map(([d,l])=>`<button type="button" data-d="${d}" class="${d<0?'minus':'plus'}">${l}</button>`).join('')}</div>
    <div class="ta-ctx ta-next"></div>
    <div class="ta-opts"><button type="button" class="ta-clear">不寫時間</button>${hasLater?'<label class="ta-shift"><input type="checkbox" data-f="shift"> <span>後面的時間也一起挪 <b class="ta-delta"></b></span></label>':''}</div>
  </div>`;
}
function initTimeAdj(wrap,rows,k,origT){
  const hid=wrap.querySelector('[data-f="t"]'),val=wrap.querySelector('.ta-val'),nat=wrap.querySelector('.ta-native');
  const prevEl=wrap.querySelector('.ta-prev'),nextEl=wrap.querySelector('.ta-next'),delta=wrap.querySelector('.ta-delta');
  const others=rows.map((r,n)=>({r,n})).filter(x=>x.n!==k&&x.r.t);
  const label=r=>escHtml(r.text.split('｜')[0]);
  const refresh=()=>{
    const t=hid.value,m=hhmmToMin(t);val.textContent=t||'--:--';nat.value=t||'';
    const before=m==null?null:others.filter(x=>hhmmToMin(x.r.t)<=m).pop();
    const after=m==null?null:others.find(x=>hhmmToMin(x.r.t)>m);
    prevEl.innerHTML=before?`<span>前一項</span><b>${before.r.t}</b> ${label(before.r)}`:(m==null?'沒寫時間的話，會留在原本的位置':'<span>這會是今天第一項</span>');
    nextEl.innerHTML=after?`<span>下一項</span><b>${after.r.t}</b> ${label(after.r)}`:(m==null?'':'<span>這會是今天最後一項</span>');
    if(delta){const o=hhmmToMin(origT),d=(o==null||m==null)?0:m-o;delta.textContent=d?`（${d>0?'+':'−'}${Math.abs(d)} 分）`:'';wrap.querySelector('.ta-shift').classList.toggle('dim',!d);}
  };
  wrap.querySelectorAll('.ta-steps button').forEach(b=>b.onclick=()=>{const m=hhmmToMin(hid.value);hid.value=minToHHMM((m==null?hhmmToMin(origT)??540:m)+Number(b.dataset.d));refresh();});
  nat.addEventListener('click',()=>{try{nat.showPicker&&nat.showPicker();}catch(e){}});
  nat.addEventListener('input',()=>{if(nat.value){hid.value=nat.value.slice(0,5);refresh();}});
  nat.addEventListener('change',()=>{if(nat.value){hid.value=nat.value.slice(0,5);refresh();}});
  wrap.querySelector('.ta-clear').onclick=()=>{hid.value='';refresh();};
  refresh();
}
function editTimelineRow(i,k){
  const rows=parseTimeline(timelineText(i));const isNew=k<0||!rows[k];
  const cur=isNew?{t:'',text:''}:rows[k];const [title,...rest]=cur.text.split('｜');
  let startT=cur.t;
  if(isNew){const last=[...rows].reverse().find(r=>r.t);startT=last?minToHHMM(hhmmToMin(last.t)+30):'09:00';}
  const hasLater=!isNew&&!!cur.t&&rows.some((r,n)=>n>k&&r.t);
  openFormModal({title:isNew?'＋ 新增一項':'✏️ 修改這一項',fields:[
    {id:'title',label:'要做什麼',value:isNew?'':title,placeholder:'例如：搭計程車去詩仙堂'},
    {id:'t',type:'custom',label:'幾點？',html:timeAdjHTML(startT,hasLater),init:w=>initTimeAdj(w,rows,isNew?-1:k,cur.t),noFocus:!isNew},
    {id:'note',label:'小字說明（選填）',value:rest.join('｜'),placeholder:'例如：約 25 分、¥3,000'}],saveText:'儲存',
    onDelete:isNew?null:()=>{if(rows.length<=1){alert('至少要留一項；要回到建議版請按「還原建議」。');return;}rows.splice(k,1);saveTimelineRows(i,rows,'已刪除這一項');},
    onSave:v=>{
      const t=(v.title||'').replace(/[\n｜]/g,' ').trim();if(!t){alert('請寫上要做什麼。');return false;}
      const note=(v.note||'').replace(/\n/g,' ').trim();
      const tm=/^\d{1,2}:\d{2}/.test(v.t||'')?v.t.slice(0,5).padStart(5,'0'):'';
      const row={t:tm,text:note?`${t}｜${note}`:t};
      let msg=isNew?'已新增一項':'已修改這一項';
      if(!isNew&&v.shift&&cur.t&&tm){
        const d=hhmmToMin(tm)-hhmmToMin(cur.t);
        if(d){let moved=0;rows.forEach((r,n)=>{if(n>k&&r.t){r.t=minToHHMM(hhmmToMin(r.t)+d);moved++;}});msg=`已修改，後面 ${moved} 項也${d>0?'延後':'提早'} ${Math.abs(d)} 分`;}
      }
      if(isNew)rows.push(row);else rows[k]=row;
      saveTimelineRows(i,rows,msg);
    }});
}
function resetTimeline(i){
  if(!confirm('把這天的時間表還原成建議版本？'))return;
  const k=tlKey(i),prev=timelineStore[k];delete timelineStore[k];persistTimeline();userRender();
  offerUndo('已還原建議時間表',()=>{timelineStore[k]=prev;persistTimeline();userRender();});
}

/* ============ v92：每日回顧（每個帳號各寫一則，全家都看得到） ============ */
var reviewStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_reviews'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistReviews(){safeSetItem('kyoto_reviews',reviewStore);}
/* v94：小鹿心情（圖片 icon）；舊版的 great/good/ok/tired 自動對應 */
const REVIEW_MOODS=[
  ['excited','超開心！','開心到跳起來～'],
  ['content','好滿足～','吃飽飽、心滿滿'],
  ['touched','好感動','眼眶有點濕濕的'],
  ['surprised','哇！好驚喜','今天有意外收穫'],
  ['accomplished','任務達成！','行程全部完成 ✔'],
  ['tired','走到腿軟…','但是很值得'],
  ['sleepy','想睡覺 zzz','眼睛快閉起來了'],
  ['disappointed','有點可惜','明天會更好的！']];
const OLD_MOOD_MAP={great:'excited',good:'content',ok:'content'};
function moodInfo(m){m=OLD_MOOD_MAP[m]||m;const x=REVIEW_MOODS.find(z=>z[0]===m);return x?{key:x[0],label:x[1],sub:x[2],img:`images/mood-${x[0]}.webp`}:null;}
/* v95：心情可複選，存成 "excited,touched"（舊的單一值也相容） */
function moodList(m){const seen=new Set();return String(m||'').split(',').map(x=>OLD_MOOD_MAP[x.trim()]||x.trim()).filter(x=>x&&!seen.has(x)&&seen.add(x)&&REVIEW_MOODS.some(z=>z[0]===x));}
function myReviewName(){const w=todoWho();return w||'這支手機';}
function myEmail(){try{return (familyAuthSession&&familyAuthSession.email)||(readAuthSession()&&readAuthSession().email)||'';}catch(e){return '';}}
function dayReviewHTML(i){
  const day=reviewStore[i]||{},me=accountKey();
  const entries=Object.entries(day).filter(([,r])=>r&&(r.text||r.img||r.mood)).sort((a,b)=>(a[0]===me?-1:b[0]===me?1:String(a[1].at||'').localeCompare(String(b[1].at||''))));
  const card=([k,r])=>{const ms=moodList(r.mood).map(moodInfo);const mi=ms[0];return `<div class="rv-item${k===me?' mine':''}"><div class="rv-head">${mi?`<img class="rv-deer" src="${mi.img}" alt="${escAttr(mi.label)}" width="56" height="56">`:`<span class="rv-av">${escHtml(String(r.name||'?').slice(0,1).toUpperCase())}</span>`}<div class="rv-who"><b>${escHtml(r.name||'家人')}${k===me?'<em>（我）</em>':''}</b></div></div>${ms.length?`<div class="rv-moods">${ms.map((x,n)=>`<span class="rv-mood">${n?`<img src="${x.img}" alt="" width="26" height="26">`:''}${escHtml(x.label)}</span>`).join('')}</div>`:''}${r.text?`<p>${brText(r.text)}</p>`:''}${r.img?`<img class="rv-img" src="${escAttr(r.img)}" data-src="${escAttr(r.img)}" alt="" loading="lazy" onclick="openAttachModal(this.dataset.src)">`:''}${k===me?`<div class="rv-acts"><button type="button" onclick="editMyReview(${i})">修改</button><button type="button" class="rv-del" onclick="deleteMyReview(${i})">刪除</button></div>`:''}</div>`;};
  const mine=day[me]&&(day[me].text||day[me].img||day[me].mood);
  const email=myEmail();
  return `<section class="day-review"><h3><img src="images/mood-content.webp" alt="" width="40" height="40">今日回顧</h3><p class="rv-sub">今天過得怎麼樣呀？選幾隻小鹿代表你的心情，再說說今天最喜歡的瞬間～全家都看得到喔 🍁</p>${entries.map(card).join('')||'<div class="rv-empty">還沒有人寫喔～<br>睡前來跟小鹿說說今天吧！</div>'}${mine?'':`<button type="button" class="rv-add" onclick="editMyReview(${i})">＋ 寫我的回顧</button>`}<p class="rv-acct">${email?`目前用 <b>${escHtml(email)}</b> 寫`:'目前沒有登入'}・<button type="button" class="rv-switch" onclick="logoutFamily()">不是你？換帳號</button></p></section>`;
}
function moodPickerHTML(cur){
  const sel=moodList(cur);
  return `<input type="hidden" data-f="mood" value="${escAttr(sel.join(','))}"><div class="mood-grid" role="group">${REVIEW_MOODS.map(([k,l,sub])=>`<button type="button" class="mood-opt${sel.includes(k)?' on':''}" data-mood="${k}" role="checkbox" aria-checked="${sel.includes(k)}"><i class="mood-check" aria-hidden="true">✓</i><img src="images/mood-${k}.webp" alt="" width="64" height="64"><b>${escHtml(l)}</b><small>${escHtml(sub)}</small></button>`).join('')}</div>`;
}
function initMoodPicker(wrap){
  const hid=wrap.querySelector('[data-f="mood"]');
  wrap.querySelectorAll('.mood-opt').forEach(b=>b.onclick=()=>{const on=!b.classList.contains('on');b.classList.toggle('on',on);b.setAttribute('aria-checked',on);
    let sel=moodList(hid.value).filter(x=>x!==b.dataset.mood);if(on)sel.push(b.dataset.mood);hid.value=sel.join(',');});
}
function editMyReview(i){
  const me=accountKey(),cur=(reviewStore[i]||{})[me]||{};
  openFormModal({title:`🦌 D${days[i].dayNum}・${days[i].date} 的我`,fields:[
    {id:'mood',type:'custom',label:'今天的心情是哪幾隻小鹿？（可以選好幾隻喔）',html:moodPickerHTML(cur.mood),init:initMoodPicker,noFocus:true},
    {id:'text',label:'今天最喜歡的瞬間是…？',type:'textarea',rows:5,value:cur.text||'',placeholder:'例如：永觀堂的紅葉在陽光下好像在發光！'},
    {id:'file',label:cur.img?'換一張照片（選填；不選就保留原本的）':'放一張今天最喜歡的照片（選填）',type:'file'},
    {id:'name',label:'大家看到的名字',value:cur.name||myReviewName()}],saveText:'存起來 🍁',
    onSave:v=>{
      if(!v.mood&&!v.text&&!v.file&&!cur.img){alert('先選一隻小鹿，或寫一句話吧～');return false;}
      return (async()=>{
        let img=cur.img||'';
        if(v.file){try{img=await uploadMediaFile(v.file,'reviews');}catch(err){reportUploadError(err);return false;}}
        (reviewStore[i]=reviewStore[i]||{})[me]={name:v.name||myReviewName(),mood:v.mood||'',text:v.text,img,at:new Date().toISOString()};
        persistReviews();userRender();
        showToast('記下來了！今天辛苦了 🦌');
      })();
    }});
}
/* v94：晚上 22:00–24:00 打開 app，若今天（旅行中）還沒寫回顧，小鹿會來提醒 */
function maybeNightReviewPrompt(){
  try{
    if(document.body.classList.contains('family-locked'))return;
    const now=new Date();if(now.getHours()<22)return;
    const i=tripTodayIndex(now);if(i<0)return;
    const mine=(reviewStore[i]||{})[accountKey()];if(mine&&(mine.text||mine.img||mine.mood))return;
    const k='kyoto_rv_nag_'+i,snooze=Number(localStorage.getItem(k)||0);if(Date.now()<snooze)return;
    if(document.getElementById('formModal')||document.getElementById('nightReview'))return;
    const w=document.createElement('div');w.id='nightReview';w.className='night-rv';
    w.innerHTML=`<div class="night-rv-card" role="dialog" aria-label="寫今日回顧"><img src="images/mood-sleepy.webp" alt="" width="150" height="100"><h3>今天辛苦了～</h3><p>睡覺前，跟小鹿說說今天吧！<br>選個心情、寫一句話就好 🍁</p><button type="button" class="night-go">好呀，現在寫</button><button type="button" class="night-later">等一下再說</button></div>`;
    document.body.appendChild(w);
    const close=()=>w.remove();
    w.querySelector('.night-go').onclick=()=>{close();if(typeof setActiveDay==='function'&&activeDay!==i)setActiveDay(i);editMyReview(i);};
    w.querySelector('.night-later').onclick=()=>{try{localStorage.setItem(k,String(Date.now()+30*60000));}catch(e){}close();};
  }catch(e){}
}
document.addEventListener('DOMContentLoaded',()=>setTimeout(maybeNightReviewPrompt,2500));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')setTimeout(maybeNightReviewPrompt,800);});
/* v94：登出／換帳號（先把還沒上傳的改動送出，再清掉登入） */
async function logoutFamily(){
  const email=myEmail();
  if(!confirm(`${email?`目前登入：${email}\n\n`:''}要登出，換成別的帳號嗎？\n行程資料會留在這支手機上，不會不見。`))return;
  try{if(typeof cloudSync!=='undefined'&&cloudSync.enabled&&navigator.onLine)await Promise.race([flushCloudPush(),new Promise(r=>setTimeout(r,4000))]);}catch(e){}
  saveAuthSession(null);
  try{localStorage.removeItem('kyoto_rv_nag_'+tripTodayIndex());}catch(e){}
  location.reload();
}
function deleteMyReview(i){
  const me=accountKey(),day=reviewStore[i];if(!day||!day[me])return;
  if(!confirm('刪除我這天的回顧？（8 秒內可復原）'))return;
  const prev=day[me];delete day[me];persistReviews();userRender();
  offerUndo('已刪除回顧',()=>{(reviewStore[i]=reviewStore[i]||{})[me]=prev;persistReviews();userRender();});
}


function renderRulesList() {
  const wrap = document.getElementById('rulesListWrap');
  if(!wrap) return;
  wrap.innerHTML = rulesData.map((r, i) => {
    // 相容舊資料：舊格式把標題用 <b>...</b> 包在 text 開頭，這裡拆出來當標題
    let title = r.title, body = r.text;
    if(!title && body){
      const m = body.match(/^<b>(.*?)<\/b>\s*[：:]?\s*/);
      if(m){ title = m[1]; body = body.slice(m[0].length); }
    }
    return `
    <div class="rule-item" style="align-items:flex-start; background:#f9f9f9; padding:10px; border-radius:8px; border:1px solid #eee;">
      <span class="dot" style="margin-top:2px;">●</span>
      <div style="flex:1;">
        ${title ? `<div style="font-weight:900; font-size:13.5px; color:var(--ink); margin-bottom:3px;">${escHtml(title)}</div>` : ''}
        <div style="font-size:12.5px; color:var(--ink-soft); line-height:1.6;">${escHtml(body)}</div>
        ${ruleImgsHTML(r,i)}
      </div>
      <button class="del" onclick="delRule(${i})" style="margin-top:2px;">✕</button>
    </div>
  `;
  }).join('') + `
    <div class="add-row rule-add-row" style="flex-direction:column; align-items:stretch; gap:8px;">
      <input type="text" id="newRuleTitle" placeholder="標題（例如：行李限重）...">
      <div style="display:flex; gap:8px;">
        <input type="text" id="newRuleItem" placeholder="內文說明...">
        <button onclick="addRuleItem()">＋</button>
      </div>
    </div>
  `;
}
/* v76：每則規範可以放多張附圖 */
function ruleImgs(r){return mergeUniqueUrls(r&&r.imgs,r&&r.img?[r.img]:[]);}
function ruleImgsHTML(r,i){
  const imgs=ruleImgs(r);
  const th=imgs.map((u,k)=>`<div class="rule-ph"><img src="${escAttr(u)}" data-src="${escAttr(u)}" alt="規範附圖 ${k+1}" loading="lazy" onclick="openAttachModal(this.dataset.src)"><button type="button" class="edit-only" aria-label="移除這張附圖" onclick="removeRuleImg(${i},${k})">✕</button></div>`).join('');
  return `<div class="rule-phs${imgs.length?'':' no-img'}">${th}<label class="rule-ph-add edit-only">📷 ${imgs.length?'再加附圖':'新增附圖'}<input type="file" accept="image/*" multiple hidden onchange="handleRulePhoto(event, ${i})"></label></div>`;
}
async function handleRulePhoto(e,i){
  const files=[...(e.target.files||[])];e.target.value='';if(!files.length)return;
  const id=rulesData[i]&&rulesData[i].id;const urls=[];
  updateSyncStatus(null,'saving');
  for(const f of files){try{urls.push(await uploadMediaFile(f,'rules'));}catch(err){reportUploadError(err);updateSyncStatus(err);break;}}
  if(!urls.length)return;
  const r=rulesData.find(x=>x.id===id)||rulesData[i];if(!r)return;
  r.imgs=[...ruleImgs(r),...urls];r.img=null;persistRules();renderRulesList();
}
function removeRuleImg(i,k){
  const r=rulesData[i];if(!r)return;
  if(!confirm('移除這張附圖？（5 秒內可復原）'))return;
  const imgs=ruleImgs(r);const removed=imgs.splice(k,1)[0];r.imgs=imgs;r.img=null;persistRules();renderRulesList();
  offerUndo('已移除規範附圖',()=>{const t=rulesData.find(x=>x.id===r.id);if(!t)return;const a=ruleImgs(t);a.splice(Math.min(k,a.length),0,removed);t.imgs=a;t.img=null;persistRules();renderRulesList();});
}
function delRule(i) { const removed=rulesData.splice(i, 1)[0]; persistRules(); renderRulesList();offerUndo('已刪除旅遊規範',()=>{rulesData.splice(i,0,removed);persistRules();renderRulesList();}); }
function addRuleItem() {
  const titleInput = document.getElementById('newRuleTitle');
  const input = document.getElementById('newRuleItem');
  if(input && input.value.trim()){
    rulesData.push({ id:'rule-'+crypto.randomUUID(), title: titleInput ? titleInput.value.trim() : '', text: input.value.trim(), img: null, imgs: [] });
    persistRules(); renderRulesList();
  }
}

/* ============ DYNAMIC DOCS/VOUCHERS ============ */
const defaultDocsData = [
  {ic:'✈️',t:'去程航班 TPE → KIX',s:'11/27 08:05 → 11:35',chip:'待確認',link:'',img:null,confirmed:false},
  {ic:'🚆',t:'HARUKA特急',s:'11/27 KIX → 京都站',chip:'待確認',link:'',img:null,confirmed:false},
  {ic:'🍁',t:'東福寺 夜間貸切',s:'11/27（五）17:30–19:30（最晚 19:00 入場）・草坂門前接待・成人 4 位・申請號碼 E013944766001',chip:'已預約',link:'',img:null,confirmed:true},
  {ic:'🍁',t:'永觀堂 晨間貸切',s:'11/29（日）08:00–09:00（最晚 08:30 入場）・永觀堂會館前接待・成人 4 位',chip:'已預約',link:'',img:null,confirmed:true},
  {ic:'🏨',t:'京都站 Richmond',s:'11/27、12/5',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'Daiwa Roynet Hotel 烏丸四條',s:'11/28–11/29',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'Daiwa Roynet Hotel 奈良',s:'11/30',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'Route Inn 龜岡',s:'12/1',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'シーサイド佐竹',s:'12/2',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'HOTEL＆湖邸 艸花',s:'12/3',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🏨',t:'Route Inn 西舞鶴',s:'12/4',chip:'住宿',link:'',img:null,confirmed:false},
  {ic:'🚗',t:'奈良租車／京都還車',s:'12/1–12/5・確認冬季胎',chip:'待確認',link:'',img:null,confirmed:false},
  {ic:'🚣',t:'保津川漂流',s:'12/1・依天候與營運確認',chip:'機動',link:'',img:null,confirmed:false},
  {ic:'✈️',t:'回程航班 KIX → TPE',s:'12/6 19:00 → 21:19',chip:'待確認',link:'',img:null,confirmed:false}
];
function mergeDocsWithDefaults(value){
  const existing=normalizeStructuredList('kyoto_docs', Array.isArray(value)?value:[]);
  const map=new Map(existing.map(d=>[String(d.t||'').trim(),d]));
  defaultDocsData.forEach(def=>{
    const key=String(def.t||'').trim();
    map.set(key,map.has(key)?{...def,...map.get(key)}:{...def});
  });
  return [...map.values()];
}
let docsData = mergeDocsWithDefaults(JSON.parse(localStorage.getItem('kyoto_docs')||'null'));
/* 把舊版缺少的住宿卡補回本機／雲端。 */
setTimeout(()=>persistDocs(),0);
function persistDocs(){ safeSetItem('kyoto_docs', docsData); }

const DOC_ICON_MAP={'🏨':'lodging','🚗':'route','🚙':'route','🚕':'route','🍽️':'food','🛍️':'shopping'};
function docIconHTML(ic){const k=DOC_ICON_MAP[ic]||'itinerary';return `<img class="doc-ic" src="${NAV_IC[k]}" alt="" width="34" height="34">`;}
function renderDocsList() {
  const wrap = document.getElementById('docsListWrap');
  if(!wrap) return;
  wrap.innerHTML = docsData.map((d, i) => `
    <article class="voucher-card ${d.confirmed?'is-confirmed':''}">
      <div class="voucher-main" onclick="handleDocClick(${i})">
        <div class="voucher-icon">${docIconHTML(d.ic)}</div>
        <div class="voucher-copy">
          <div class="voucher-title">${escHtml(d.t)}</div>
          <div class="voucher-sub">${escHtml(d.s)}</div>
        </div>
      </div>
      <div class="voucher-actions">
        <button class="voucher-status" onclick="toggleDocConfirmed(${i})">${d.confirmed?'已確認':(d.chip||'待確認')}</button>
        ${d.img ? `<button class="voucher-upload has-file" onclick="openAttachModal('${d.img}')">📱 顯示截圖</button>
                   <button class="voucher-remove" onclick="removeDocImg(${i})">移除截圖</button>`
                : `<button class="voucher-upload" onclick="document.getElementById('docFile-${i}').click()">📎 上傳截圖</button>`}
        <input type="file" id="docFile-${i}" accept="image/*" style="display:none" onchange="handleDocPhoto(event, ${i})">
      </div>
    </article>
  `).join('');
}
function toggleDocConfirmed(i){ docsData[i].confirmed=!docsData[i].confirmed; persistDocs(); renderDocsList(); }
function handleDocClick(i) { const d = docsData[i]; if(d.img) openAttachModal(d.img); else if(d.link) window.open(d.link, '_blank'); }
async function handleDocPhoto(e,i){const f=e.target.files[0];e.target.value='';if(!f)return;try{docsData[i].img=await uploadMediaFile(f,'documents');persistDocs();renderDocsList();}catch(err){reportUploadError(err);updateSyncStatus(err);}}
function removeDocImg(i) { const removed=docsData[i].img;docsData[i].img = null; persistDocs(); renderDocsList();offerUndo('已移除憑證截圖',()=>{docsData[i].img=removed;persistDocs();renderDocsList();}); }


/* 舊版曾把圖片 Base64 放進 localStorage。首次載入新版時，逐張搬到 Supabase Storage，
   成功後只保留短網址，從根本解決 QuotaExceededError。 */
async function migrateLegacyMediaToCloud(){
  if(!navigator.onLine) return false;
  const progress={done:0,total:0};
  const stores={
    kyoto_photos:photoStore,
    kyoto_covers:coverStore,
    kyoto_route_maps:routeMapStore,
    kyoto_transport_extras:transportExtrasStore,
    kyoto_shop:shopData,
    kyoto_rules:rulesData,
    kyoto_docs:docsData
  };
  let changed=false;
  for(const [key,value] of Object.entries(stores)){
    const before=JSON.stringify(value);
    const migrated=await migrateMediaTree(value,`legacy/local/${key}`,progress);
    if(JSON.stringify(migrated)!==before) changed=true;
    if(key==='kyoto_photos') photoStore=migrated;
    else if(key==='kyoto_covers') coverStore=migrated;
    else if(key==='kyoto_route_maps') routeMapStore=migrated;
    else if(key==='kyoto_transport_extras') transportExtrasStore=migrated||{};
    else if(key==='kyoto_shop') shopData=migrated;
    else if(key==='kyoto_rules') rulesData=migrated;
    else if(key==='kyoto_docs') docsData=migrated;
    replaceLocalJson(key,migrated);
  }
  if(changed){
    renderDayContent();renderShopList();renderRulesList();renderDocsList();
  }
  return progress.done>0;
}

async function startFamilyCloud(){
  if(cloudSync.ready||cloudSync.starting)return;
  cloudSync.starting=true;
  try{
    updateSyncStatus(null,'connecting');
    await migrateLegacyMediaToCloud();
    await initCloudSync();
  }catch(err){console.error('圖片搬移／同步啟動失敗',err);updateSyncStatus(err);}
  finally{cloudSync.starting=false;}
}

/* ============ 線上／離線狀態 ============ */
function updateNetStatus(){
  const el = document.getElementById('netStatus');
  if(!el) return;
  const online = navigator.onLine;
  el.classList.toggle('online', online);
  el.classList.toggle('offline', !online);
  el.innerHTML = online
    ? '<span class="net-dot online"></span><span class="net-txt">線上</span>'
    : '<span class="net-dot offline"></span><span class="net-txt">離線</span>';
}
window.addEventListener('online', async()=>{ updateNetStatus(); loadLiveWeather(); refreshRainRadar();if(readAuthSession()){familyAuthSession=readAuthSession();try{await ensureAuthToken();hideReloginBanner();startFamilyCloud();}catch(e){updateSyncStatus(e);if(/登入已過期/.test(String(e&&e.message||e)))showReloginBanner();}} });
window.addEventListener('offline', updateNetStatus);

/* ============ Service Worker（離線快取整個網頁） ============ */
if (navigator.serviceWorker) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js?v=110').then(()=>navigator.serviceWorker.ready).catch(()=>{});
  });
}
document.addEventListener('error',e=>{if(e.target?.tagName==='IMG')imageErrorFallback(e.target);},true);

/* ============ TABS ============ */
function setTab(tab) {
  document.querySelectorAll('.tab-btn, .nav-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll(`[onclick="setTab('${tab}')"]`).forEach(b => b.classList.add('active'));
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-'+tab).classList.add('active');
  window.scrollTo({top:0, behavior:'smooth'});
  if(tab === 'weather'){ setTimeout(refreshRainRadar, 100); }
}

/* ============ 路線摘要：可收合 ============ */
function toggleRouteSummary(force){
  const card = document.getElementById('routeSummaryCard');
  const heading = document.getElementById('routeSummaryHeading');
  if(!card) return;
  const collapsed = typeof force === 'boolean' ? force : !card.classList.contains('collapsed');
  card.classList.toggle('collapsed', collapsed);
  if(heading) heading.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  try{ localStorage.setItem('kyoto_route_summary_collapsed', collapsed ? '1' : '0'); }catch(e){}
}
(function initRouteSummaryState(){
  let collapsed = false;
  try{ collapsed = localStorage.getItem('kyoto_route_summary_collapsed') === '1'; }catch(e){}
  document.addEventListener('DOMContentLoaded', () => toggleRouteSummary(collapsed));
})();

function removeUnneededUtilityUI(){
  const patterns=[/跨裝置資料備份/,/匯出備份/,/匯入備份/,/輸出.*行程/,/儲存.*行程/];
  document.querySelectorAll('button,a,section,.card,.guide-card,.utility-card').forEach(el=>{
    const text=(el.textContent||'').replace(/\s+/g,' ').trim();
    if(patterns.some(r=>r.test(text))){
      const card=el.closest('section,.card,.guide-card,.utility-card') || el;
      card.style.display='none';
    }
  });
}



/* ============ 餐飲內容精修：每間店改為具體介紹，不再套用通用句型 ============ */
(function refineKyotoFoodCopy(){
  const all=()=>days.flatMap(d=>[...(d.spots||[]),...(d.moreSpots||[])]);
  const copy={
    '京豆富不二乃':{
      desc:'京都站伊勢丹內的豆腐料理專門店，以京豆腐、湯葉與豆乳料理組成套餐。',
      fullDesc:'京豆富不二乃位於 JR 京都伊勢丹，以京都藤野豆腐的豆腐、湯葉與豆乳製品為核心。套餐通常會把冷豆腐、湯豆腐、田樂、湯葉或豆乳甜點依不同形式組合，口味清雅但品項豐富。座位在車站百貨內，抵達日不用再拖行李跨區移動，特別適合想吃一頓安穩京都料理的人。它不是追求濃重調味的店，而是用大豆香氣與細緻口感呈現京都家常料理的溫和層次。'
    },
    '名代とんかつ かつくら':{
      desc:'京都起家的炸豬排店，主打厚切豬排、現磨芝麻醬與麥飯高麗菜。',
      fullDesc:'名代とんかつ かつくら是京都發跡的炸豬排品牌，特色是麵衣薄而酥、肉排仍保有水分。上桌前可自行研磨芝麻，再加入店家的濃口或甘口醬汁調整味道。套餐通常搭配麥飯、味噌湯與高麗菜，適合剛抵達京都、需要一頓飽足但不必研究菜單太久的晚餐。京都站店交通方便，尖峰時段容易候位，可把它視為車站內的可靠選項而非一定要久排的名店。'
    },
    '京都鶏白湯そば 純':{
      desc:'以濃厚雞白湯為主角的拉麵店，湯頭乳白滑順並搭配雞叉燒。',
      fullDesc:'京都鶏白湯そば 純以長時間熬煮的雞白湯為主軸，湯色乳白、質地濃稠，卻比豚骨少一點厚重油脂感。麵體與雞叉燒會承接湯汁，常見配料包含洋蔥、蔥與調味蛋，讓濃湯多一些清爽層次。它適合抵達日想快速吃熱食、又不想安排正式會席的情況。店面座位與供應數量有限，若現場排隊太長，可直接改吃京都站 Porta 內其他麵店。'
    },
    '京都天ぷら天天天':{
      desc:'以現炸天婦羅搭配季節食材的料理店，適合安排較完整的晚餐。',
      fullDesc:'京都天ぷら天天天以現點現炸的天婦羅為核心，會依季節使用蔬菜、魚介與京都食材。天婦羅分批上桌，可依食材選擇鹽、天露或檸檬，口感比一次盛盤更能維持酥脆。秋冬菜色通常會出現根菜、菇類與較有旨味的魚介，適合在紅葉行程後慢慢用餐。這類店的價值在炸製節奏與食材狀態，建議預約並保留完整用餐時間，不要塞在需要趕路的晚上。'
    },
    '京の焼肉処 弘':{
      desc:'京都在地燒肉品牌，擅長以多部位和牛與內臟拼盤呈現肉質差異。',
      fullDesc:'京の焼肉処 弘是京都常見的在地燒肉品牌，菜單從赤身、霜降部位到內臟都有完整選擇。適合多人點拼盤共享，用不同厚度與油脂比例比較各部位，而不是只集中點高霜降肉。部分分店由町家改造，空間較有京都氣氛，但各店菜單與座位型態不完全相同。晚餐熱門時段建議先訂位，並確認預約的是哪一家分店，避免跑錯地址。'
    },
    '空蟬亭':{
      desc:'以熟成豬肉與炸豬排為特色的小店，重點是肉質甜味與低溫火候。',
      fullDesc:'空蟬亭以豬肉料理與炸豬排聞名，會依肉品部位與熟成狀態調整炸製方式。成品通常保留柔嫩中心與細緻肉汁，和傳統全熟、厚重醬汁型炸豬排的方向不同。店內座位不多，用餐節奏偏向專心品嘗主菜，而不是快速翻桌的大型餐廳。若想安排這家，建議事前確認當日供應與預約方式，避免到了現場才發現售完。'
    },
    'DRAGON BURGER':{
      desc:'東福寺附近的京都風漢堡店，把九條蔥、柴漬等元素放進漢堡。',
      fullDesc:'DRAGON BURGER 位於東福寺周邊，特色是以漢堡形式結合京都食材與日式調味。菜單常見九條蔥、柴漬、柚子或味噌等元素，整體仍保留牛肉漢堡的飽足感。店面適合從東福寺或東山行程中間停下來吃一頓，不需要再進市中心找午餐。紅葉旺季周邊人流大，若候位過久，應以不影響永觀堂與南禪寺入場時間為優先。'
    },
    '祇園辻利':{
      desc:'祇園老字號宇治茶店，可品嘗抹茶甜點、茶飲與季節限定品。',
      fullDesc:'祇園辻利以宇治茶與抹茶製品為主，從單純茶飲到聖代、霜淇淋與伴手禮都有選擇。抹茶甜點的重點在茶味與苦甜平衡，不只是鮮綠色外觀。若只想補充體力，可外帶茶飲或霜淇淋；想坐下休息則要把候位時間算進去。祇園店在觀光旺季經常排隊，不必為了吃到指定品項犧牲東山主要景點。'
    },
    '辻利兵衛本店':{
      desc:'宇治老茶舖的本店茶寮，以濃厚抹茶甜點與日式庭院空間見長。',
      fullDesc:'辻利兵衛本店位於宇治，茶寮由老建築改造，保留較安靜的庭院與町家氛圍。甜點常把抹茶用在聖代、蛋糕、蕨餅與冰品中，茶味通常比一般觀光區甜點更鮮明。它適合宇治行程中安排一段完整休息，而不是匆忙外帶後邊走邊吃。若平等院與宇治上神社停留較久，可改選簡單茶飲，以免壓縮前往奈良的時間。'
    },
    'クウネルノツヅキ':{
      desc:'宇治的個性甜點店，以造型鮮明的甜點與季節水果作品受到注意。',
      fullDesc:'クウネルノツヅキ以帶有設計感的甜點聞名，作品常結合季節水果、奶油、慕斯與酥脆元素。相較傳統抹茶茶寮，它更像現代甜點工作室，適合想在宇治行程中穿插不同風格的人。品項會隨季節與當日製作量改變，看到想吃的款式不一定每天都有。若是外帶，需留意甜點保存與後續移動時間，尤其當天還要前往奈良。'
    },
    'ごちそう焼むすび おにまる':{
      desc:'把炙燒配料鋪在飯糰上的外帶店，適合離境日快速解決午餐。',
      fullDesc:'ごちそう焼むすび おにまる主打份量較大的烤飯糰，會在米飯上搭配肉類、魚卵、蛋或蔬菜等配料。它比一般便利商店飯糰更像一份可以手拿的完整餐點，適合需要掌握時間的離境日。可依當天路線帶回京都站、車上或機場前食用，但含醬汁與配料的款式不一定方便邊走邊吃。選購時以一至兩個主食搭配飲品即可，避免買太多增加隨身行李。'
    },
    'イノダコーヒ本店':{
      desc:'京都代表性老咖啡館，本店以復古洋館、早餐與深焙咖啡著稱。',
      fullDesc:'イノダコーヒ本店是京都老牌咖啡館，本店由町家與洋館空間構成，氣氛帶有昭和時代的端正感。招牌咖啡偏深焙，傳統喝法會預先加入砂糖與牛奶，也可依喜好另外調整。早餐、三明治與甜點都屬經典洋食風格，適合作為京都最後一天較從容的開場。週末早晨可能需要候位，若離境時間緊，就不適合在此久等。'
    },
    'つるや食堂':{
      desc:'籠神社附近的食堂，以宮津魚介與在地丼飯銜接府中側行程。',
      fullDesc:'つるや食堂位於天橋立府中側，從籠神社與傘松公園動線前往較自然。料理重點是宮津灣與丹後周邊魚介，常見丼飯、定食或依漁獲調整的在地料理。它的優勢不是豪華擺盤，而是能在觀景前後吃到有地域感、份量適中的午餐。漁獲與供應內容會依季節變動，當天若已售完，直接改用傘松公園餐廳最省時間。'
    },
    'AmaTerrace':{
      desc:'傘松公園內的展望餐廳，可邊看天橋立邊吃海鮮丼與輕食。',
      fullDesc:'AmaTerrace 位於傘松公園展望區，不必下山就能完成午餐，特別適合只走府中側的安排。餐點以海鮮丼、咖哩、麵食與輕食為主，料理本身走觀景設施餐廳路線。最大優點是窗外或露台就能看天橋立，省下重新停車和找餐廳的時間。若纜車因強風停駛或餐廳休業，則需回到籠神社周邊用餐。'
    },
    'Cafe du Pin':{
      desc:'廻旋橋旁的水岸咖啡館，以運河景觀、日替午餐和輕食為主。',
      fullDesc:'Cafe du Pin 位於文珠側廻旋橋附近，窗邊可看到運河、松並木與船隻通行。菜單以日替午餐、三明治、咖啡與甜點為主，適合不想吃太重、但需要坐下休息的人。它的位置便於接續智恩寺與天橋立 View Land，不必另外開車移動。遇到廻旋橋開啟或觀光船進出時，景觀很有趣，但熱門座位不一定能指定。'
    },
    '海鮮工房 はしだて物産・かにめし':{
      desc:'天橋立站周邊的外帶蟹飯，以蟹高湯炊飯鋪上蟹肉，適合帶走。',
      fullDesc:'這類かにめし以蟹高湯炊煮米飯，再鋪上蟹肉或蟹鬆，是丹後冬季很直觀的外帶選擇。它比正式蟹會席省時，也更適合當天還要前往西舞鶴的行程。可帶到車上、海邊休息點或飯店食用，但購買後仍應留意保存溫度與食用時間。冬季與假日數量可能有限，若確定想吃，抵達天橋立後先詢問預留最穩妥。'
    },
    'HAMAKAZE Café':{
      desc:'道之驛海の京都宮津內的咖啡餐廳，停車方便並供應在地魚介料理。',
      fullDesc:'HAMAKAZE Café 位於道之驛海の京都宮津，適合自駕離開天橋立後順路停靠。菜單把宮津魚介放進洋食、咖哩、漢堡或套餐中，選擇比純海鮮食堂更容易配合不同口味。停車與洗手間都方便，可作為較晚午餐、早晚餐或簡單休息點。若天橋立行程拖到接近關店時間，應直接前往西舞鶴，不要為了這一站繞路久候。'
    },
    '天橋立酒店・冬季蟹料理':{
      desc:'冬季限定的蟹御膳或蟹會席，適合願意用兩小時換一頓完整蟹料理。',
      fullDesc:'天橋立酒店冬季常推出以松葉蟹或紅楚蟹為主題的御膳與會席，可能包含蟹刺身、燒蟹、蟹鍋與蟹飯。這種安排能一次品嘗不同烹調方式，完整度遠高於便當或單點。相對地，用餐時間通常較長，且多數方案需要預約，取消規定也較嚴格。若選擇正式蟹餐，當天景點只走天橋立一岸，才能避免整天都在趕時間。'
    },
    '道之驛 京丹波 味夢之里':{
      desc:'京都縱貫道旁的大型休息站，可吃丹波食材定食並採買便當熟食。',
      fullDesc:'道之驛 京丹波 味夢之里結合餐廳、熟食、農產與伴手禮，停車和洗手間都比市區餐廳方便。餐飲常見丹波黑豆、栗子、蔬菜、肉類與地方加工品，能快速完成一頓有在地感的午餐。若不想坐下內用，也可買飯糰、麵包或便當帶走，掌握前往綾部與京丹後的時間。它適合作為穩定的移動日備案，不必因排隊名店打亂 15:00 左右入住旅館的目標。'
    },
    '綾部站周邊簡餐／外帶':{
      desc:'利用綾部站周邊停車與商店快速補給，重點是準時銜接京丹後入住。',
      fullDesc:'綾部站周邊適合在梅松苑參觀後短暫停車，選擇蕎麥、定食、麵包或飯糰。這不是指定單一餐廳，而是為長途移動日保留的彈性用餐區。若龍穩寺與梅松苑停留順利，可以坐下吃一頓簡餐；若已落後，就改買外帶並在安全休息點食用。核心原則是不要讓午餐拖延京丹後旅館的入住與晚餐時間。'
    },
    '舞鶴港とれとれセンター':{
      desc:'舞鶴港旁的海鮮市場，可選現場魚介料理、壽司與燒物作早餐或早午餐。',
      fullDesc:'舞鶴港とれとれセンター集合鮮魚店、海產加工品與可現場食用的料理攤位。可依當日漁獲選生魚片、壽司、烤魚、海鮮丼或貝類，不必全桌人都點同一套套餐。市場型態適合早上邊看邊選，也方便採買冷藏或常溫伴手禮。各店開門時間、休市日與可料理品項不完全一致，出發前需確認當日營業狀況。'
    },
    '天橋立午餐':{
      desc:'依府中側或文珠側擇一用餐，優先選與當日觀景動線相同的一岸。',
      fullDesc:'天橋立午餐不應為了單一店家跨岸往返，先決定走府中側或文珠側，再從同岸選餐廳。府中側可安排籠神社周邊魚介料理或傘松公園 AmaTerrace；文珠側則可選廻旋橋附近咖啡、海鮮或蟹飯外帶。想吃正式冬季蟹料理，需要預約並預留約兩小時。只想快速補充體力時，蟹飯或海鮮便當最符合傍晚前往西舞鶴的節奏。'
    },
    '綾部午餐':{
      desc:'以綾部市區的定食、蕎麥或外帶為主，保留下午前往京丹後的車程。',
      fullDesc:'綾部午餐的重點是位置與出餐速度，而不是安排一頓耗時的目的型餐廳。可在車站周邊找定食或蕎麥，也可使用麵包、飯糰與便當作外帶。當天前段還有龍穩寺與梅松苑，實際抵達時間可能浮動，因此不適合訂無法延遲的精緻餐廳。吃完後應直接往京丹後移動，避免壓縮旅館入住與晚餐。'
    },
    '間人／網野午餐':{
      desc:'在間人或網野選海鮮、定食或咖啡輕食，配合當天海岸路線決定。',
      fullDesc:'這天 11:00 退房後才開始海岸慢遊，午餐可依天候和路線在間人或網野解決。晴天走立岩與後ヶ濱，可優先找間人一帶魚介料理；走琴引濱與網野，則選網野市區定食或咖啡更順。若前一晚旅館早餐較豐盛，可把午餐延後並選輕食。冬季海岸店家營業較不固定，當天應準備道之驛或便利商店備案。'
    },
    '雨天版：午餐＋道之驛＋咖啡':{
      desc:'遇到強風或降雨時，用室內午餐、道之驛與咖啡取代長時間海岸停留。',
      fullDesc:'丹後海岸遇到強風或持續降雨時，不必勉強在礁岸與沙灘久留。可先找一間海鮮定食或麵店坐下吃午餐，再到道之驛採買丹後食品與伴手禮。下午以網野或峰山的咖啡店作休息點，提早前往 HOTEL＆湖邸 艸花。這個版本仍保留在地飲食與購物，但把濕滑、低溫和海風暴露降到最低。'
    },
    '最後晚餐候選':{
      desc:'回到京都後依還車與入住時間，從天婦羅、燒肉或熟成豬排中擇一。',
      fullDesc:'最後一晚不必再跨區蒐集景點，晚餐應依還車、進飯店與行李整理的實際時間選擇。想吃較完整的料理可預約京都天ぷら天天天；多人想共享可選京の焼肉処 弘；偏好豬肉主菜則考慮空蟬亭。三者風格與用餐時間不同，不建議同時保留多個熱門預約。若舞鶴回程延誤，就直接改吃京都站周邊，讓最後一晚保持從容。'
    }
  };
  all().forEach(s=>{if(s.cat==='food'&&copy[s.name])Object.assign(s,copy[s.name]);});
})();

/* ============ INIT ============ */
const initialTodayIndex=tripTodayIndex();
if(initialTodayIndex>=0)activeDay=initialTodayIndex;
updateSpotCount();

/* =====================================================================
   v47 新增功能區塊
   長輩大字模式／住宿設施／照片位置調整／可編輯交通提醒／吃·逛京都／購物圖庫／行李細項／tenki 連結
   ===================================================================== */

/* ---------- 通用表單視窗（沿用景點編輯視窗的樣式） ---------- */
function openFormModal({title,fields,onSave,onDelete,saveText='儲存'}){
  closeFormModal(true);
  const wrap=document.createElement('div');
  wrap.className='spot-edit-modal active';wrap.id='formModal';
  wrap.addEventListener('click',e=>{if(e.target===wrap)closeFormModal();});
  const fieldHTML=fields.map(f=>{
    let input;
    if(f.type==='textarea') input=`<textarea data-f="${f.id}" rows="${f.rows||3}" placeholder="${escAttr(f.placeholder||'')}">${escHtml(f.value||'')}</textarea>`;
    else if(f.type==='file') input=`<input type="file" data-f="${f.id}" accept="image/*">`;
    else if(f.type==='date') input=`<input type="date" data-f="${f.id}" value="${escAttr(f.value||'')}">`;
    else if(f.type==='time') input=`<input type="time" data-f="${f.id}" value="${escAttr(f.value||'')}">`;
    else if(f.type==='files') input=`<input type="file" data-f="${f.id}" data-multi="1" accept="image/*" multiple>`;
    else if(f.type==='select') input=`<select data-f="${f.id}">${f.options.map(o=>`<option value="${escAttr(o.value)}" ${o.value===f.value?'selected':''}>${escHtml(o.label)}</option>`).join('')}</select>`;
    else if(f.type==='custom') return `<div class="spot-edit-field">${f.label?`<span>${escHtml(f.label)}</span>`:''}${f.html}</div>`;
    else input=`<input type="text" data-f="${f.id}" value="${escAttr(f.value||'')}" placeholder="${escAttr(f.placeholder||'')}">`;
    return `<label class="spot-edit-field"><span>${escHtml(f.label)}</span>${input}</label>`;
  }).join('');
  wrap.innerHTML=`<div class="spot-edit-modal-card"><div class="spot-edit-modal-head"><h3>${escHtml(title)}</h3><button class="spot-edit-modal-close" type="button" data-close>✕</button></div><div class="spot-edit-modal-body">${fieldHTML}</div><div class="spot-edit-modal-actions">${onDelete?'<button type="button" class="spot-edit-reset" data-del>刪除</button>':''}<button type="button" class="spot-edit-save" data-save>${saveText}</button></div></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('[data-close]').onclick=()=>closeFormModal();
  wrap.querySelector('[data-save]').onclick=()=>{
    const v={};wrap.querySelectorAll('[data-f]').forEach(el=>{v[el.dataset.f]=el.type==='file'?(el.dataset.multi?[...(el.files||[])]:((el.files&&el.files[0])||null)):el.type==='checkbox'?el.checked:el.value.trim();});
    const r=onSave(v);
    if(r&&typeof r.then==='function'){const btn=wrap.querySelector('[data-save]');btn.disabled=true;btn.textContent='儲存中…';r.then(ok=>{if(ok===false){btn.disabled=false;btn.textContent=saveText;}else closeFormModal();}).catch(()=>{btn.disabled=false;btn.textContent=saveText;});}
    else if(r!==false)closeFormModal();
  };
  const del=wrap.querySelector('[data-del]');
  if(del)del.onclick=()=>{if(confirm('確定要刪除嗎？（刪除後 5 秒內可按「復原」）')){onDelete();closeFormModal();}};
  fields.forEach(f=>{if(typeof f.init==='function')f.init(wrap);});
  if(!fields.some(f=>f.noFocus))setTimeout(()=>wrap.querySelector('[data-f]:not([type=hidden])')?.focus(),60);
}
function closeFormModal(silent){
  document.getElementById('formModal')?.remove();
  if(!silent&&typeof flushPendingDayRender==='function')flushPendingDayRender();
}
function safeUrl(u){u=String(u||'').trim();return /^https?:\/\//i.test(u)?u:'';}
function linksToText(links){return (links||[]).map(l=>`${l.label} | ${l.url}`).join('\n');}
function parseLinkLines(text){
  return String(text||'').split('\n').map(l=>l.trim()).filter(Boolean).map(line=>{
    const parts=line.split(/\s*[|｜]\s*/);
    const url=safeUrl(parts.length>1?parts[parts.length-1]:parts[0]);
    if(!url)return null;
    const label=parts.length>1?parts.slice(0,-1).join(' '):url.replace(/^https?:\/\/(www\.)?/,'').split('/')[0];
    return {label,url};
  }).filter(Boolean);
}
function newItemId(prefix){return prefix+'-'+(crypto.randomUUID?crypto.randomUUID().slice(0,8):Date.now().toString(36)+Math.random().toString(36).slice(2,6));}

/* ---------- 1. 長輩大字模式 ---------- */
/* 三段字級：0=標準、1=放大、2=特大（舊版「大字」＝放大） */
/* (v49 已改寫，見檔案後段) */
/* (v49 已改寫，見檔案後段) */
/* (v49 已改寫，見檔案後段) */
/* 文字大小只有兩段：標準／特大 */
function setTextSize(level,{persist=true}={}){
  const big=Number(level)>=1;
  document.body.classList.toggle('large-text',big);
  document.body.classList.remove('xlarge-text');
  if(persist)try{localStorage.setItem('kyoto_text_size_v2',big?'1':'0');}catch(e){}
  if(typeof syncHeaderControls==='function')syncHeaderControls();
}
(function(){let v=null;try{v=localStorage.getItem('kyoto_text_size_v2');}catch(e){}if(v==null)v=localStorage.getItem('kyoto_large_text_v1')==='1'?'1':'0';setTextSize(Number(v)>=1?1:0,{persist:false});})();
document.addEventListener('DOMContentLoaded',()=>setTextSize(document.body.classList.contains('large-text')?1:0,{persist:false}));


/* ---------- 11. 住宿設施（浴缸／免費洗衣機／早餐／晚餐） ---------- */
const HOTEL_AMENITIES=[
  {id:'bath',label:'浴缸',yes:'🛁 有浴缸',no:'🚿 無浴缸'},
  {id:'laundry',label:'免費洗衣機',yes:'🧺 有免費洗衣機',no:'🧺 無免費洗衣機'},
  {id:'breakfast',label:'早餐',yes:'🍳 有早餐',no:'🍳 無早餐'},
  {id:'dinner',label:'晚餐',yes:'🍽️ 有晚餐',no:'🍽️ 無晚餐'}
];
function hotelAmenityChips(key){
  return HOTEL_AMENITIES.map(a=>{
    const v=currentFieldValue(key,'amen_'+a.id,null);
    const cls=v==='yes'?'yes':v==='no'?'no':'ask';
    const txt=v==='yes'?'有':v==='no'?'無':'待確認';
    return `<button type="button" class="amen-chip amen-${cls}" onclick="cycleAmenity(event,'${key}','${a.id}')"><i></i><span>${a.label}</span><b>${txt}</b></button>`;
  }).join('');
}
function hotelAmenityBlock(key){
  return `<div class="info-item full-w hotel-amen"><div class="k">住宿設施<span class="amen-hint edit-only">（編輯模式下點一下可切換：待確認 → 有 → 無）</span></div><div class="v amen-row">${hotelAmenityChips(key)}</div></div>`;
}
function cycleAmenity(event,key,id){
  event.stopPropagation();
  if(!document.body.classList.contains('mode-edit'))return;   /* 旅行模式只顯示，不誤觸更動 */
  const cur=currentFieldValue(key,'amen_'+id,null);
  const next=cur==null?'yes':cur==='yes'?'no':null;
  fieldOverrideStore[fieldOverrideKey(key,'amen_'+id)]=next;
  persistFieldOverrides();
  renderDayContent();
  setTimeout(()=>document.getElementById('spot-card-'+key)?.classList.add('open'),50);
}
function dayStays(i){
  const d=days[i],hidden=new Set(hiddenFixedSpotsStore[i]||[]),out=[];
  const add=(s,key)=>{if(s.cat!=='hotel'||hidden.has(key))return;const name=currentFieldValue(key,'name',s.name)||s.name;out.push({key,name,nav:currentFieldValue(key,'mapQuery',null)||name});};
  (d.spots||[]).forEach((s,j)=>add(s,`d${i}-m${j}`));
  (d.moreSpots||[]).forEach((s,j)=>add(s,`d${i}-s${j}`));
  (customSpotsStore[i]||[]).forEach((s,j)=>{if(!s.deleted)add(s,`d${i}-c${j}`);});
  /* 連住的第二晚：沿用前一天的同一張住宿卡（設施、筆記共用），例如 11/29 續住 Daiwa Roynet 烏丸四條 */
  if(!out.length&&STAY_CONTINUE[i]){
    STAY_CONTINUE[i].forEach(key=>{const sp=spotByKey(key);const di=naturalDayOf(key);if(!sp||(hiddenFixedSpotsStore[di]||[]).includes(key))return;const name=currentFieldValue(key,'name',sp.name)||sp.name;out.push({key,name,nav:currentFieldValue(key,'mapQuery',null)||name,cont:true});});
  }
  return out;
}
const STAY_CONTINUE={2:['d1-s0']};

/* ---------- 10. 照片位置調整 ---------- */
let photoPosStore=(()=>{try{return JSON.parse(localStorage.getItem('kyoto_photo_pos'))||{};}catch(e){return {};}})();
function persistPhotoPos(){safeSetItem('kyoto_photo_pos',photoPosStore);}
function photoPosAttr(url){
  const p=photoPosStore[url];if(!p)return '';
  const fit=p.fit==='contain'?'contain':'cover';
  const x=Math.min(100,Math.max(0,Number(p.x)));const y=Math.min(100,Math.max(0,Number(p.y)));
  return ` style="object-fit:${fit};object-position:${isNaN(x)?50:x}% ${isNaN(y)?50:y}%;"`;
}
function openPhotoPosEditor(event,btn){
  if(event)event.stopPropagation();
  const url=btn.dataset.src;
  const hw=16,hh=9;   /* 展開後的大封面是 16:9，以此比例預覽 */
  const cur=photoPosStore[url]||{};
  const st={x:isNaN(Number(cur.x))||cur.x==null?50:Number(cur.x),y:isNaN(Number(cur.y))||cur.y==null?50:Number(cur.y),fit:cur.fit==='contain'?'contain':'cover'};
  const fw=Math.min(360,window.innerWidth-56),fh=Math.round(fw*hh/hw);
  document.getElementById('photoPosModal')?.remove();
  const wrap=document.createElement('div');wrap.className='spot-edit-modal active';wrap.id='photoPosModal';
  wrap.innerHTML=`<div class="spot-edit-modal-card"><div class="spot-edit-modal-head"><h3>🖼️ 調整照片位置</h3><button class="spot-edit-modal-close" type="button" data-close>✕</button></div><p class="pp-help">用手指（或滑鼠）在下方畫面上<b>拖曳照片</b>，調整封面要露出哪一段。這裡看到的就是封面實際顯示的樣子。</p><div class="pp-frame" style="width:${fw}px;height:${fh}px;"><img src="${escAttr(url)}" draggable="false" alt=""></div><div class="pp-fit"><button type="button" data-fit="cover">填滿封面（會裁切邊緣）</button><button type="button" data-fit="contain">完整顯示整張照片</button></div><div class="spot-edit-modal-actions"><button type="button" class="spot-edit-reset" data-reset>還原預設</button><button type="button" class="spot-edit-save" data-save>💾 儲存位置</button></div></div>`;
  document.body.appendChild(wrap);
  const frame=wrap.querySelector('.pp-frame'),img=frame.querySelector('img');
  const apply=()=>{img.style.objectFit=st.fit;img.style.objectPosition=`${st.x}% ${st.y}%`;wrap.querySelectorAll('[data-fit]').forEach(b=>b.classList.toggle('active',b.dataset.fit===st.fit));frame.classList.toggle('no-drag',st.fit==='contain');};
  apply();
  const clamp=v=>Math.min(100,Math.max(0,v));
  let drag=null;
  frame.addEventListener('pointerdown',e=>{drag={sx:e.clientX,sy:e.clientY,x:st.x,y:st.y};try{frame.setPointerCapture(e.pointerId);}catch(_e){}});
  frame.addEventListener('pointermove',e=>{
    if(!drag||st.fit==='contain')return;
    const nw=img.naturalWidth,nh=img.naturalHeight;if(!nw||!nh)return;
    const scale=Math.max(fw/nw,fh/nh),ow=nw*scale-fw,oh=nh*scale-fh;
    if(ow>1)st.x=clamp(drag.x-(e.clientX-drag.sx)/ow*100);
    if(oh>1)st.y=clamp(drag.y-(e.clientY-drag.sy)/oh*100);
    apply();
  });
  const end=()=>{drag=null;};
  frame.addEventListener('pointerup',end);frame.addEventListener('pointercancel',end);
  wrap.querySelectorAll('[data-fit]').forEach(b=>b.onclick=()=>{st.fit=b.dataset.fit;apply();});
  const close=()=>{wrap.remove();flushPendingDayRender();};
  wrap.addEventListener('click',e=>{if(e.target===wrap)close();});
  wrap.querySelector('[data-close]').onclick=close;
  wrap.querySelector('[data-reset]').onclick=()=>{delete photoPosStore[url];persistPhotoPos();close();renderDayContent();};
  wrap.querySelector('[data-save]').onclick=()=>{photoPosStore[url]={x:Math.round(st.x),y:Math.round(st.y),fit:st.fit};persistPhotoPos();close();renderDayContent();};
}

/* ---------- 4. 可修改／刪除的交通提醒（環線頁） ---------- */
let transportCardsData=[];
let _transportSeed=[];
function parseTransportSeed(){
  const out=[];
  const pr=document.querySelector('.transport-principles');
  if(pr){
    const items=[...pr.querySelectorAll('.transport-principles-body ul li')].map(li=>li.textContent.trim());
    const links=[...pr.querySelectorAll('.transport-link-row a')].map(a=>({label:a.textContent.trim(),url:a.getAttribute('href')}));
    out.push({id:'tp-principles',kind:'principle',day:'',title:pr.querySelector('.transport-principles-head h4')?.textContent.trim()||'票券、叫車與搭乘原則',text:items.join('\n'),links});
  }
  document.querySelectorAll('.transport-grid .transport-card').forEach((card,i)=>{
    const day=card.querySelector('.transport-day')?.textContent.trim()||'';
    const body=card.querySelector(':scope > div:last-child');
    out.push({id:'tc-'+i+'-'+day.replace(/[^A-Za-z0-9]/g,''),kind:'card',day,title:body?.querySelector('h4')?.textContent.trim()||'交通提醒',text:body?.querySelector('p')?.textContent.trim()||'',links:[...(body?.querySelectorAll('.transport-link-row a')||[])].map(a=>({label:a.textContent.trim(),url:a.getAttribute('href')}))});
  });
  return out;
}
function initTransportCards(){
  _transportSeed=parseTransportSeed();
  let stored=null;try{stored=JSON.parse(localStorage.getItem('kyoto_transport_cards'));}catch(e){}
  transportCardsData=Array.isArray(stored)?normalizeStructuredList('kyoto_transport_cards',stored):structuredClone(_transportSeed);
  /* v79：D3 交通提醒若還是舊版預設文字（沒被改過），換成新的路線說明 */
  const OLD_D3='以地下鐵東西線加步行串接真如堂、永觀堂與南禪寺；紅葉旺季減少依賴容易塞車的市巴士。';
  const seedD3=_transportSeed.find(x=>x.day==='D3');
  const c3=transportCardsData.find(x=>x.day==='D3'&&x.text===OLD_D3);
  if(c3&&seedD3&&seedD3.text!==OLD_D3){c3.text=seedD3.text;setTimeout(persistTransportCards,0);}
  renderTransportCards();
}
function persistTransportCards(){safeSetItem('kyoto_transport_cards',transportCardsData);}
const openTransportIds=new Set();
function tcLinksHTML(links){
  const ok=(links||[]).filter(l=>safeUrl(l.url));
  return ok.length?`<div class="transport-link-row">${ok.map(l=>`<a href="${escAttr(l.url)}" target="_blank" rel="noopener">${escHtml(l.label||l.url)}</a>`).join('')}</div>`:'';
}
function renderTransportCards(){
  const grid=document.querySelector('.transport-grid'),nav=document.getElementById('transportQuickNav');
  if(!grid)return;
  const cards=transportCardsData.filter(c=>c.kind==='card');
  grid.innerHTML=cards.map((c,i)=>`<details class="transport-card transport-card-compact" id="route-transport-${i}" ${openTransportIds.has(c.id)?'open':''} ontoggle="this.open?openTransportIds.add('${c.id}'):openTransportIds.delete('${c.id}')"><summary><span class="transport-day">${escHtml(c.day||'•')}</span><span class="transport-compact-title"><strong>${escHtml(c.title)}</strong><small>點擊查看提醒與官方連結</small></span><em>＋</em></summary><div class="transport-card-body"><p class="tc-text">${escHtml(c.text)}</p>${tcLinksHTML(c.links)}<div class="edit-only tc-edit-row"><button type="button" onclick="editTransportCard('${c.id}')">✎ 修改</button><button type="button" class="tc-del" onclick="deleteTransportCard('${c.id}')">🗑 刪除</button></div></div></details>`).join('')||'<div class="empty compact">目前沒有交通提醒。</div>';
  if(nav)nav.innerHTML=cards.map((c,i)=>`<button type="button" onclick="openRouteTransportCard(${i})">${escHtml(c.day||'•')}</button>`).join('');
  const pr=document.querySelector('.transport-principles'),p=transportCardsData.find(c=>c.kind==='principle');
  if(pr){
    pr.style.display=p?'':'none';
    if(p){
      const h=pr.querySelector('.transport-principles-head h4');if(h)h.textContent=p.title||'票券、叫車與搭乘原則';
      const body=pr.querySelector('.transport-principles-body');
      if(body)body.innerHTML=`<ul>${String(p.text||'').split('\n').filter(x=>x.trim()).map(x=>`<li>${escHtml(x)}</li>`).join('')}</ul>${tcLinksHTML(p.links)}<div class="edit-only tc-edit-row"><button type="button" onclick="editTransportCard('${p.id}')">✎ 修改</button><button type="button" class="tc-del" onclick="deleteTransportCard('${p.id}')">🗑 刪除</button></div>`;
    }
  }
  let row=document.getElementById('transportEditRow');
  if(!row){row=document.createElement('div');row.id='transportEditRow';row.className='edit-only tc-add-row';grid.insertAdjacentElement('afterend',row);}
  row.innerHTML='<button type="button" onclick="addTransportCard()">＋ 新增交通提醒</button><button type="button" onclick="restoreTransportCards()">↺ 還原預設內容</button>';
}
function transportCardFields(c){
  const isP=c.kind==='principle';
  return [
    ...(isP?[]:[{id:'day',label:'日期／標籤（例如 D3）',value:c.day}]),
    {id:'title',label:'標題',value:c.title},
    {id:'text',label:isP?'內容（每行一條）':'提醒內容',type:'textarea',rows:isP?7:5,value:c.text},
    {id:'links',label:'連結（每行一筆，格式：名稱 | 網址）',type:'textarea',rows:4,value:linksToText(c.links),placeholder:'京都巴士時刻 | https://www.kyotobus.jp/…'}
  ];
}
function editTransportCard(id){
  const c=transportCardsData.find(x=>x.id===id);if(!c)return;
  openFormModal({title:'✎ 修改交通提醒',fields:transportCardFields(c),
    onSave:v=>{if(!v.title){alert('請輸入標題');return false;}Object.assign(c,{day:v.day??c.day,title:v.title,text:v.text,links:parseLinkLines(v.links)});persistTransportCards();renderTransportCards();},
    onDelete:()=>deleteTransportCard(id,true)});
}
function deleteTransportCard(id,skipConfirm){
  if(!skipConfirm&&!confirm('確定刪除這則交通提醒？（5 秒內可復原）'))return;
  const i=transportCardsData.findIndex(x=>x.id===id);if(i<0)return;
  const removed=transportCardsData.splice(i,1)[0];persistTransportCards();renderTransportCards();
  offerUndo('已刪除交通提醒',()=>{transportCardsData.splice(i,0,removed);persistTransportCards();renderTransportCards();});
}
function addTransportCard(){
  const c={id:newItemId('tc'),kind:'card',day:'',title:'',text:'',links:[]};
  openFormModal({title:'＋ 新增交通提醒',fields:transportCardFields(c),saveText:'💾 新增',
    onSave:v=>{if(!v.title){alert('請輸入標題');return false;}c.day=v.day||'';c.title=v.title;c.text=v.text;c.links=parseLinkLines(v.links);transportCardsData.push(c);openTransportIds.add(c.id);persistTransportCards();renderTransportCards();}});
}
function restoreTransportCards(){
  if(!confirm('要把交通提醒還原成原本內建的內容嗎？你新增與修改過的內容會被取代。'))return;
  const backup=structuredClone(transportCardsData);
  transportCardsData=structuredClone(_transportSeed);persistTransportCards();renderTransportCards();
  offerUndo('已還原預設交通提醒',()=>{transportCardsData=backup;persistTransportCards();renderTransportCards();});
}
/* 每日「🚉 交通」分頁：每個步驟可修改／刪除 */
function editTransportStep(sk){
  const o=(window._tpOrig||{})[sk];if(!o)return;
  const val=f=>currentFieldValue(sk,f,o[f])||o[f]||'';
  openFormModal({title:'✎ 修改交通步驟',fields:[{id:'from',label:'起點',value:val('from')},{id:'to',label:'終點',value:val('to')},{id:'mode',label:'交通方式／路線',value:val('mode')},{id:'time',label:'預估時間',value:val('time')},{id:'note',label:'備註',type:'textarea',rows:3,value:val('note')}],
    onSave:v=>{['from','to','mode','time','note'].forEach(f=>{fieldOverrideStore[fieldOverrideKey(sk,f)]=v[f]||null;});persistFieldOverrides();safeRenderDayContent();},
    onDelete:()=>deleteTransportStep(sk,true)});
}
function deleteTransportStep(sk,skipConfirm){
  if(!skipConfirm&&!confirm('確定刪除這個交通步驟？'))return;
  const k=fieldOverrideKey(sk,'hidden');fieldOverrideStore[k]='1';persistFieldOverrides();safeRenderDayContent();
  offerUndo('已刪除交通步驟',()=>{delete fieldOverrideStore[k];persistFieldOverrides();safeRenderDayContent();});
}
function restoreTransportSteps(dayIdx){
  if(!confirm('要還原這一天所有交通步驟的修改與刪除嗎？'))return;
  Object.keys(fieldOverrideStore).filter(k=>k.startsWith(`tp${dayIdx}-`)).forEach(k=>delete fieldOverrideStore[k]);
  persistFieldOverrides();renderDayContent();
}

/* ---------- 9. 吃·京都／逛·京都 ---------- */
let eatShopStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_eatshop'));return Array.isArray(v)?v:[];}catch(e){return [];}})();
function persistEatShop(){safeSetItem('kyoto_eatshop',eatShopStore);}
/* (v51 已改寫) */
/* (v49 已改寫，見檔案後段) */
function walkLink(fromQ,toQ){
  const q=v=>/^https?:\/\//i.test(v)?'':encodeURIComponent(v+' Kyoto Japan');
  const o=q(fromQ),d=q(toQ);
  return (o&&d)?`https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${d}&travelmode=walking`:mapsLink(toQ);
}
/* (v49 已改寫，見檔案後段) */
function eatShopFields(c,groups){
  return [
    {id:'name',label:'名稱',value:c.name},
    {id:'area',label:'放在哪個住宿點附近',type:'select',value:c.area||'',options:[{value:'',label:'（未分區）'},...groups.map(g=>({value:g.label,label:g.label}))]},
    {id:'note',label:'附註（營業時間、想點什麼、預約等）',type:'textarea',rows:3,value:c.note},
    {id:'mapQuery',label:'導航位置（地址、Google Maps 網址、經緯度或關鍵字；留空＝用名稱）',value:c.mapQuery}
  ];
}
/* (v75 已改寫) */
function editEatShop(id){
  const c=eatShopStore.find(x=>x.id===id);if(!c)return;
  const cp=placePosStore['es:'+id];
  openFormModal({title:'✎ 修改',fields:[...eatShopFields(c,stayGroups()),{id:'pos',label:'位置（經緯度或 Google 地圖完整網址；清空＝移除位置）',value:cp?`${cp.lat},${cp.lng}`:''}],onSave:v=>{if(!v.name){alert('請輸入名稱');return false;}
    const {pos,...rest}=v;Object.assign(c,rest);persistEatShop();
    if(pos){const p=parseLatLng(pos);if(!p){alert('位置看不出座標，請貼「緯度,經度」或含座標的 Google 地圖完整網址。');return false;}setPlacePos('es:'+id,p.lat,p.lng);}else if(placePosStore['es:'+id]){clearPlacePos('es:'+id);}
    renderDayContent();},onDelete:()=>deleteEatShop(id,true)});
}
function deleteEatShop(id,skip){
  if(!skip&&!confirm('確定刪除？'))return;
  const i=eatShopStore.findIndex(x=>x.id===id);if(i<0)return;
  const removed=eatShopStore.splice(i,1)[0];persistEatShop();if(marksStore['es:'+id])setMark('es:'+id,{fav:0,status:'',info:'',remind:'',remindDate:''});renderDayContent();
  offerUndo('已刪除',()=>{eatShopStore.splice(i,0,removed);persistEatShop();renderDayContent();});
}

/* ---------- 5/6. 購物清單：五大分類、可改名與附註、旅行模式大圖圖庫 ---------- */
/* (v52 已改寫) */
/* (v52 已改寫) */
function shopGalMove(cat,dir){
  const t=document.querySelector(`.shop-gal-track[data-cat="${cat}"]`);if(!t)return;
  t.scrollBy({left:dir*t.clientWidth,behavior:'smooth'});
}
function updateShopGalCount(t){
  const el=t.parentElement.querySelector('.shop-gal-count');if(!el||!t.clientWidth)return;
  el.textContent=`${Math.round(t.scrollLeft/t.clientWidth)+1} / ${t.children.length}`;
}
/* (v52 已改寫) */
function editShopItem(i){
  const it=shopData[i];if(!it)return;
  openFormModal({title:'✎ 修改購物項目',fields:[
    {id:'name',label:'名稱',value:it.name},
    {id:'cat',label:'分類',type:'select',value:it.cat||'supermarket',options:Object.keys(SHOP_CATS).map(k=>({value:k,label:SHOP_CATS[k].label}))},
    {id:'location',label:'附註（品牌、規格、想買的店、預算…）',type:'textarea',rows:3,value:it.location||''}],
    onSave:v=>{if(!v.name){alert('請輸入名稱');return false;}it.name=v.name;it.cat=v.cat;it.location=v.location;persistShop();listSectionOpen.shop[v.cat]=true;renderShopList();},
    onDelete:()=>{delShop(i);}});
}
/* 舊版只有「超市／紀念品」，其他一律歸超市；購物清單顯示與分類都已擴充成五類 */

/* ---------- 7. 行李打包：每個大類下再分細項（可自訂） ---------- */
function packSubcatsFor(cat){
  const base=(PACK_SUBCATS[cat]||['其他']).filter(x=>x!=='其他');
  const extra=[];
  const src=window._packLive&&window._packLive[cat];
  if(src)src.forEach(it=>{if(it.subcat&&it.subcat!=='其他'&&!base.includes(it.subcat)&&!extra.includes(it.subcat))extra.push(it.subcat);});
  return [...base,...extra,'其他'];
}
const PACK_GUESS={
  '🎒 隨身背包':[['證件與金錢',/護照|機票|憑證|證|錢|現金|日幣|信用卡|IC|票券|保險|駕照|訂房/],['電子用品',/電|充|線|手機|耳機|轉接|網卡|SIM|Wi-?Fi/i],['機上用品',/頸枕|眼罩|耳塞|機上|筆/],['健康與隨身用品',/藥|口罩|傘|衛生|濕紙巾|眼鏡|水|暖暖包|護唇|面紙|消毒/]],
  '👜 手提行李':[['攝影器材',/相機|記憶卡|鏡頭|腳架|底片/],['電子用品',/電|充|線|平板|筆電|耳機/],['易碎／貴重物品',/貴重|易碎|珠寶|首飾|藥|眼鏡/],['衣物備用',/外套|衣|襪|保暖|圍巾/]],
  '🧳 託運行李':[['鞋襪與配件',/鞋|襪|圍巾|手套|帽|腰帶/],['外套與保暖層',/外套|羽絨|刷毛|毛衣|中層|保暖|發熱/],['上衣與褲裝',/上衣|褲|裙|T恤|襯衫|睡衣|內衣|內褲/],['盥洗與保養',/盥洗|牙|洗|保濕|護唇|保養|乳|防曬|刮鬍|化妝|隱形/],['藥品與備品',/藥|備品|針線|塑膠袋|折疊袋/]]
};
function guessPackSubcat(cat,name){
  const rules=PACK_GUESS[cat]||[];
  for(const [sub,re] of rules)if(re.test(name||''))return sub;
  return null;
}
/* 舊資料的細項預設是每類第一項；沒手動指定過的品項依名稱自動歸到合適細項（只影響顯示，不改資料） */
function effectivePackSubcat(cat,it,subcats){
  const first=subcats[0];let sub=it.subcat||first;
  if(!it.manual&&sub===first){const g=guessPackSubcat(cat,it.name);if(g&&subcats.includes(g))sub=g;}
  return subcats.includes(sub)?sub:'其他';
}
function renderPackSubcatChips(){
  const el=document.getElementById('packSubcatChips');if(!el)return;
  const list=packSubcatsFor(window._packSelectedCat).slice();
  const sel=window._packSelectedSubcat;
  if(sel&&!list.includes(sel))list.splice(list.length-1,0,sel);
  if(!sel)window._packSelectedSubcat=list[0];
  el.innerHTML=list.map(s=>`<button class="pack-subcat-chip ${s===window._packSelectedSubcat?'active':''}" onclick="choosePackSubcat('${jsQuote(s)}')">${escHtml(s)}</button>`).join('')+`<button class="pack-subcat-chip add" onclick="addPackSubcat()">＋ 新細項</button>`;
}
function addPackSubcat(){
  const n=(prompt('新細項名稱（例如：嬰幼兒用品、登山裝備）','')||'').trim();
  if(!n)return;
  window._packSelectedSubcat=n;renderPackSubcatChips();
}
function editPackItem(cat,i){
  const it=packData[cat][i];if(!it)return;
  const subcats=packSubcatsFor(cat);
  openFormModal({title:'✎ 修改行李品項',fields:[
    {id:'name',label:'品項名稱',value:it.name},
    {id:'subcat',label:'細項分類',type:'select',value:effectivePackSubcat(cat,it,subcats),options:subcats.map(s=>({value:s,label:s}))},
    {id:'newsub',label:'或建立新細項（留空則使用上方選擇）',value:''}],
    onSave:v=>{if(!v.name){alert('請輸入品項名稱');return false;}it.name=v.name;it.subcat=v.newsub||v.subcat;it.manual=true;persistPack();renderPackList();},
    onDelete:()=>delPack(cat,i)});
}


/* ---------- 備份／還原／每日本機快照（參考紐西蘭版） ---------- */
const SNAPSHOT_KEY='kyoto_snapshots_v1';
function collectBackup(){
  const data={};
  SYNC_KEYS.forEach(k=>{const v=localValueForKey(k);if(v!=null)data[k]=v;});
  return {app:'kyoto-trip',version:47,exportedAt:new Date().toISOString(),data};
}
function backupSummary(b){
  const d=(b&&b.data)||{};
  const n=k=>{const v=d[k];return !v?0:Array.isArray(v)?v.length:Object.keys(v).length;};
  return `筆記 ${n('kyoto_notes')}・自訂景點 ${Object.values(d.kyoto_custom_spots||{}).reduce((a,x)=>a+(x||[]).length,0)}・購物 ${n('kyoto_shop')}・行李 ${Object.values(d.kyoto_pack||{}).reduce((a,x)=>a+(x||[]).length,0)}・交通提醒 ${n('kyoto_transport_cards')}`;
}
function downloadBackup(){
  const b=collectBackup();
  const blob=new Blob([JSON.stringify(b,null,1)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download=`kyoto-trip-backup-${new Date().toISOString().slice(0,10)}.json`;
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
async function applyBackupData(data){
  cloudSync.applyingRemote=true;
  try{
    for(const k of SYNC_KEYS){
      if(!(k in data))continue;
      const v=normalizeSyncValue(k,data[k]);
      replaceLocalJson(k,v);applyStoreUpdate(k,JSON.stringify(v));
    }
  }finally{cloudSync.applyingRemote=false;}
  /* 還原＝以備份為準：直接覆蓋雲端（不做合併），並重設同步基準，否則刪除的項目會被雲端補回來 */
  if(cloudSync.enabled){
    for(const k of SYNC_KEYS){
      if(!(k in data))continue;
      try{const t=await restUpsert(k,normalizeSyncValue(k,data[k]));setSyncMeta(k,t);setSyncBase(k,normalizeSyncValue(k,data[k]));}
      catch(e){console.error('還原後同步失敗',k,e);updateSyncStatus(e);}
    }
  }
  renderDayChips();renderDayContent();renderPackList();renderShopList();renderRulesList();renderDocsList();renderTransportCards();renderLive();renderMarksBar();
}
function restoreBackupFromObject(obj,label){
  const b=obj&&obj.data&&obj.app==='kyoto-trip'?obj:null;
  if(!b){alert('這不是有效的京都行程備份檔。');return;}
  if(!confirm(`要還原「${label}」嗎？\n\n備份內容：${backupSummary(b)}\n\n目前這台裝置與雲端的資料會被備份內容取代。系統會先自動存一份「還原前」快照，之後還能從快照救回。`))return;
  saveSnapshot('還原前自動備份',true);
  applyBackupData(b.data).then(()=>alert('✅ 已還原。'));
}
function restoreBackupFile(ev){
  const f=ev.target.files&&ev.target.files[0];ev.target.value='';if(!f)return;
  const r=new FileReader();
  r.onload=()=>{try{restoreBackupFromObject(JSON.parse(r.result),f.name);}catch(e){alert('備份檔讀取失敗：'+e.message);}};
  r.readAsText(f);
}
/* v111：快照改存 IndexedDB，不再佔用各網站共用的 5MB */
async function readSnapshots(){
  let old=[];try{old=JSON.parse(localStorage.getItem(SNAPSHOT_KEY))||[];}catch(e){}
  if(!Array.isArray(old))old=[];
  try{
    let list=(await TripStore.get(SNAPSHOT_KEY))||[];
    if(old.length){
      const ids=new Set(list.map(x=>x.id));
      list=[...list,...old.filter(x=>!ids.has(x.id))].sort((a,b)=>String(b.at).localeCompare(String(a.at)));
      await TripStore.set(SNAPSHOT_KEY,list);localStorage.removeItem(SNAPSHOT_KEY);
    }
    return list;
  }catch(e){return old;}
}
let snapQueue=Promise.resolve();
function saveSnapshot(label,force){
  const bk=collectBackup(),now=new Date().toISOString(),today=now.slice(0,10);   /* 先取當下內容，再慢慢寫入 */
  return snapQueue=snapQueue.then(async()=>{
    const list=await readSnapshots();
    if(!force&&list.some(x=>x.day===today&&x.label==='每日自動'))return;
    if(!force&&!Object.keys(bk.data).length)return;   /* 空資料不存，避免把好的快照擠掉 */
    list.unshift({id:newItemId('sn'),day:today,label:label||'每日自動',at:now,backup:bk});
    await TripStore.set(SNAPSHOT_KEY,list.slice(0,5));
  }).catch(e=>console.warn('快照儲存失敗',e));
}
/* ---------- 儲存空間 ---------- */
function mb(n){return (n/1048576).toFixed(n<104858?2:1)+' MB';}
function downloadJSON(name,obj){const u=URL.createObjectURL(new Blob([JSON.stringify(obj)],{type:'application/json'})),l=document.createElement('a');l.href=u;l.download=name;document.body.appendChild(l);l.click();l.remove();setTimeout(()=>URL.revokeObjectURL(u),5000);}
async function openStoragePanel(){
  closeToolsSheet();
  document.getElementById('storagePanel')?.remove();
  const u=TripStore.usage(),pct=Math.min(100,Math.round(u.total/u.limit*100));
  let arch=[];try{arch=await TripStore.archived();}catch(e){}
  const w=document.createElement('div');w.id='storagePanel';w.className='sheet-wrap';
  w.innerHTML=`<div class="sheet" role="dialog" aria-label="儲存空間"><div class="sheet-grab"></div><div class="sheet-head"><b>儲存空間</b><button type="button" data-close aria-label="關閉">✕</button></div><div class="sheet-body">
    <section><p class="st-total">用了約 <b>${mb(u.total)}</b>，上限約 5 MB</p><div class="st-bar"><i style="width:${pct}%"></i></div>
    <div class="sheet-row one"><button type="button" data-tidy>整理空間</button></div>
    <p class="sheet-note">把其他旅遊網站較舊的快照搬到另一個比較大的空間，每個網站留最新一份。行程、筆記、照片都不會動。</p></section>
    <section><h4>哪個網站用了多少</h4>${u.sites.map((s,i)=>`<div class="st-row"><span><b>${escHtml(s.name)}</b><small>${mb(s.size)}${s.snap>10240?`，其中快照 ${mb(s.snap)}`:''}</small></span>${/這個網站|其他/.test(s.name)?'':`<button type="button" data-clear="${i}">下載後清掉</button>`}</div>`).join('')}
    <p class="sheet-note">「下載後清掉」只清這台裝置上的資料，適合已經不用的舊網站。舊的紐西蘭 2026 如果沒有開家人同步，資料只在這台裝置上，請先確認下載的檔案有存好。</p></section>
    ${arch.length?'<section><h4>搬走的舊快照</h4><div class="sheet-row one"><button type="button" data-arch>下載舊快照</button></div></section>':''}
  </div></div>`;
  document.body.appendChild(w);
  w.onclick=e=>{if(e.target===w)w.remove();};w.querySelector('[data-close]').onclick=()=>w.remove();
  w.querySelector('[data-tidy]').onclick=async e=>{
    e.target.disabled=true;e.target.textContent='整理中…';
    let freed=0;try{await readSnapshots();freed=await TripStore.tidy();}catch(err){alert('整理沒有完成，資料都沒有動。\n'+(err&&err.message||err));}
    afterStorageFreed();await openStoragePanel();
    showToast(freed>1024?`清出 ${mb(freed)}`:'沒有可以搬的舊快照了，可以清掉不用的舊網站');
  };
  w.querySelectorAll('[data-clear]').forEach(b=>b.onclick=()=>{
    const s=u.sites[+b.dataset.clear],data={};s.keys.filter(k=>!/session|trusted/.test(k)).forEach(k=>data[k]=localStorage.getItem(k));
    downloadJSON(`${s.name}-${new Date().toISOString().slice(0,10)}.json`,{site:s.name,savedAt:new Date().toISOString(),localStorage:data});
    setTimeout(()=>{
      if(!confirm(`備份檔已經開始下載。\n\n確認檔案有存好之後，再按「確定」清掉這台裝置上「${s.name}」的資料。\n\n還沒同步到雲端的內容會一起清掉，之後打開那個網站要重新登入。`))return;
      s.keys.forEach(k=>localStorage.removeItem(k));afterStorageFreed();openStoragePanel();showToast(`已清掉「${s.name}」`);
    },1200);
  });
  const ab=w.querySelector('[data-arch]');if(ab)ab.onclick=async()=>{const o={};for(const k of arch)o[k.replace('archive:','')]=await TripStore.get(k);downloadJSON('旅遊網站舊快照.json',o);};
}
/* 有空間了：把剛才沒寫進去的補寫，登入資料也搬回來 */
function afterStorageFreed(){
  if(familyAuthSession)storeSession(JSON.stringify(familyAuthSession));
  for(const [k,v] of [...staleLocal])try{localStorage.setItem(k,JSON.stringify(v));staleLocal.delete(k);}catch(e){}
  let ok=true;try{localStorage.setItem('kyoto_probe','x'.repeat(20000));}catch(e){ok=false;}localStorage.removeItem('kyoto_probe');
  if(ok)document.getElementById('storageBanner')?.remove();
}
async function showSnapshots(){
  const list=await readSnapshots();
  if(!list.length){alert('這台裝置目前沒有快照。網站每天第一次開啟時會自動保留最近 5 份。');return;}
  const wrap=document.createElement('div');wrap.className='spot-edit-modal active';wrap.id='formModal';
  wrap.addEventListener('click',e=>{if(e.target===wrap)closeFormModal();});
  wrap.innerHTML=`<div class="spot-edit-modal-card"><div class="spot-edit-modal-head"><h3>🕘 本機快照</h3><button class="spot-edit-modal-close" type="button" data-close>✕</button></div><div class="spot-edit-modal-body">${list.map(x=>`<div class="snap-row"><div><strong>${escHtml(x.label)}</strong><small>${new Date(x.at).toLocaleString('zh-TW',{hour12:false})}</small><small>${escHtml(backupSummary(x.backup))}</small></div><button type="button" data-snap="${x.id}">還原</button></div>`).join('')}</div></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('[data-close]').onclick=()=>closeFormModal();
  wrap.querySelectorAll('[data-snap]').forEach(b=>b.onclick=()=>{const x=list.find(s=>s.id===b.dataset.snap);closeFormModal(true);if(x)restoreBackupFromObject(x.backup,x.label+' '+new Date(x.at).toLocaleDateString('zh-TW'));});
}
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!document.activeElement?.isContentEditable){
    const el=document.getElementById(window.innerWidth>=1050?'globalSearchDesktop':'globalSearchMobile');
    if(el){e.preventDefault();setTab('itinerary');el.focus();}
  }
});
setTimeout(()=>{try{saveSnapshot();}catch(e){}},4000);

/* ---------- 8. 天氣：JMA 模型＋ tenki.jp 連結 ---------- */
const TENKI_LINKS={
  Kyoto:'https://tenki.jp/forecast/6/29/6110/26100/',
  Ohara:'https://tenki.jp/forecast/6/29/6110/26104/',
  Nara:'https://tenki.jp/forecast/6/30/6410/29201/',
  Kameoka:'https://tenki.jp/forecast/6/29/6110/26205/',
  Kyotango:'https://tenki.jp/forecast/6/29/6120/26212/',
  Amanohashidate:'https://tenki.jp/forecast/6/29/6120/26207/',
  Maizuru:'https://tenki.jp/forecast/6/29/6120/26202/'
};

/* =====================================================================
   v48：收藏／預約狀態／提醒、自駕即時路況、版本與同步比對
   ===================================================================== */
const APP_VERSION='v113-2026-12-25';

/* ---------- 收藏 ★／預約狀態／提醒 ---------- */
let marksStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_marks'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistMarks(){safeSetItem('kyoto_marks',marksStore);}
const BOOK_STATUS={todo:{label:'🔖 待訂',cls:'todo'},booked:{label:'✅ 已訂',cls:'booked'},paid:{label:'💳 已付款',cls:'paid'}};
function marksFor(key){return marksStore[key]||{};}
function setMark(key,patch){
  const m={...marksFor(key),...patch};
  ['fav','status','info','remind','remindDate'].forEach(f=>{if(!m[f])delete m[f];});
  if(Object.keys(m).length)marksStore[key]=m;else delete marksStore[key];
  persistMarks();renderMarksBar();
}
function localDateStr(d=new Date()){const p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;}
function toggleFav(event,key){
  if(event){event.stopPropagation();event.preventDefault();}
  const on=!marksFor(key).fav;
  setMark(key,{fav:on?1:0});
  document.querySelectorAll('[data-fav]').forEach(b=>{if(b.dataset.fav===String(key)){b.classList.toggle('on',on);b.textContent=on?'★':'☆';b.setAttribute('aria-pressed',on);}});
  renderMarksBar();
  if(typeof activeDay==='string'&&window._eatFavOnly)renderDayContent();
}
function favBtnHTML(key,extra=''){const on=!!marksFor(key).fav;return `<button type="button" class="mark-star ${extra} ${on?'on':''}" data-fav="${escAttr(key)}" aria-pressed="${on}" aria-label="收藏" onclick="toggleFav(event,'${jsQuote(key)}')">${on?'★':'☆'}</button>`;}
/* v104：有預約資訊的，卡片不用展開就看得到（最多兩行，點開看完整） */
function bookPeekHTML(key){const m=marksFor(key);if(!m.info)return '';const s=BOOK_STATUS[m.status];return `<div class="book-peek${s?' '+s.cls:''}"><span aria-hidden="true">📌</span><span>${escHtml(String(m.info).trim())}</span></div>`;}
function statusChipHTML(key){const m=marksFor(key),s=BOOK_STATUS[m.status];return s?`<span class="book-chip ${s.cls}">${s.label}</span>`:'';}
function marksBoxHTML(key){
  const m=marksFor(key),s=BOOK_STATUS[m.status];
  const has=!!(s||m.info||m.remind);
  const rows=[];
  if(s)rows.push(`<div class="mb-row"><span class="book-chip ${s.cls}">${s.label}</span>${m.info?`<span class="mb-info">${escHtml(m.info)}</span>`:''}</div>`);
  else if(m.info)rows.push(`<div class="mb-row"><span class="mb-info">${escHtml(m.info)}</span></div>`);
  if(m.remind)rows.push(`<div class="mb-row remind">⏰ ${m.remindDate?`<b>${escHtml(m.remindDate)}</b> `:''}${escHtml(m.remind)}</div>`);
  return `<div class="marks-box ${has?'':'is-empty'}" onclick="event.stopPropagation()">${rows.join('')}<button type="button" class="edit-only mb-edit" onclick="event.stopPropagation();editMarks('${jsQuote(key)}')">📌 設定預約／提醒</button></div>`;
}
/* (v51 已改寫) */
function editMarks(key){
  const m=marksFor(key);
  openFormModal({title:'📌 預約／提醒：'+markLabel(key),fields:[
    {id:'status',label:'預約狀態',type:'select',value:m.status||'',options:[{value:'',label:'（不需要預約／未設定）'},{value:'todo',label:'🔖 待訂'},{value:'booked',label:'✅ 已訂'},{value:'paid',label:'💳 已付款'}]},
    {id:'info',label:'預約資訊（時間、人數、確認碼、電話…）',type:'textarea',rows:3,value:m.info||''},
    {id:'remindDate',label:'提醒日期（選填，格式 2026-12-01；當天會在行程頁最上方提醒）',value:m.remindDate||'',placeholder:'2026-12-01'},
    {id:'remind',label:'提醒內容（例如：出發前 3 天要打電話確認）',type:'textarea',rows:2,value:m.remind||''}],
    onSave:v=>{
      if(v.remindDate&&!/^\d{4}-\d{2}-\d{2}$/.test(v.remindDate)){alert('提醒日期格式請填 2026-12-01 這樣的年-月-日');return false;}
      setMark(key,{status:v.status,info:v.info,remindDate:v.remindDate,remind:v.remind});
      renderMarksBar();safeRenderDayContent();
    },
    onDelete:()=>{setMark(key,{status:'',info:'',remindDate:'',remind:''});renderMarksBar();safeRenderDayContent();}});
}
/* 所有「可被標記」的項目：景點（含自訂）與吃逛收藏 */
function markTargets(){
  const map=new Map();
  allSearchableSpots().forEach(it=>{if(it.listType==='transport')return;map.set(it.key,{name:it.name,dayIdx:it.dayIdx,listType:it.listType});});
  eatShopStore.forEach(c=>map.set('es:'+c.id,{name:c.name,kind:c.kind}));
  return map;
}
function marksCounts(){
  const t=markTargets(),c={fav:0,todo:0,booked:0,remind:0};
  Object.entries(marksStore).forEach(([k,m])=>{
    if(!t.has(k))return;
    if(m.fav)c.fav++;if(m.status==='todo')c.todo++;if(m.status==='booked'||m.status==='paid')c.booked++;if(m.remind)c.remind++;
  });
  return c;
}
/* (v49 已改寫，見檔案後段) */
/* (v49 已改寫，見檔案後段) */
function todayRemindHTML(){
  const today=localDateStr(),t=markTargets(),items=[];
  Object.entries(marksStore).forEach(([k,m])=>{
    if(!m.remind||!t.has(k))return;
    const x=t.get(k);
    if(m.remindDate?m.remindDate===today:(x.dayIdx===activeDay))items.push({name:x.name,text:m.remind});
  });
  if(!items.length)return '';
  return `<div class="remind-banner"><b>⏰ 提醒</b>${items.map(i=>`<div>${escHtml(i.name)}：${escHtml(i.text)}</div>`).join('')}</div>`;
}

/* ---------- 自駕即時路況與緊急聯絡（可修改、刪除、新增、還原） ---------- */
const LIVE_SEED=[
  {id:'lv-road-sp',kind:'link',group:'官方即時路況',title:'京都府道路情報（手機版）',text:'通行規制全年顯示；冬期模式（依往年公告約 12/1 起至 3/15）提供積雪資訊與路面監視攝影機。D5–D9 自駕出發前先看。',url:'https://dobokubousai.pref.kyoto.jp/sp/'},
  {id:'lv-road-pc',kind:'link',group:'官方即時路況',title:'京都府道路情報（電腦版）',text:'同一系統的大畫面版本，適合出發前在住宿處先看。',url:'https://dobokubousai.pref.kyoto.jp/pc/'},
  {id:'lv-tango-cam',kind:'link',group:'官方即時路況',title:'丹後地區路面監視攝影機說明',text:'京都府丹後土木事務所頁面：冬季路面攝影機與冬用裝備提醒（京丹後・天橋立・舞鶴一帶）。',url:'https://www.pref.kyoto.jp/tango/tango-doboku/road-surface-camera.html'},
  {id:'lv-kkr',kind:'link',group:'官方即時路況',title:'京都國道事務所（國道 9 號等）',text:'國道 9 號老之坂一帶（京都市西京區～龜岡）降雪時曾實施封路；經龜岡方向請先確認。',url:'https://www.kkr.mlit.go.jp/kyoto/index.html'},
  {id:'lv-nexco',kind:'link',group:'官方即時路況',title:'NEXCO 西日本（京都縱貫道 E9、舞鶴若狭道）',text:'高速道路封路與交通資訊。24 小時客服 0120-924-863（日本國內電話）。',url:'https://www.w-nexco.co.jp/'},
  {id:'lv-jartic',kind:'link',group:'官方即時路況',title:'JARTIC 日本道路交通情報',text:'全國道路壅塞與規制，可看行進路線整體狀況。',url:'https://www.jartic.or.jp/'},
  {id:'lv-jma',kind:'link',group:'天氣警報',title:'氣象廳 警報・注意報',text:'大雪、強風、大雨警報以此為準；可切換到京都府北部（丹後）與南部。',url:'https://www.jma.go.jp/bosai/warning/'},
  {id:'lv-bousai',kind:'link',group:'天氣警報',title:'京都府 きょうと危機管理WEB',text:'京都府防災入口：避難、氣象、交通機關運航與道路資訊。',url:'https://www.bousai.pref.kyoto.lg.jp/dis_portal/'},
  {id:'lv-rule',kind:'rule',group:'看到警示時怎麼決定',title:'自駕判斷順序',text:'1. 通行止め（封路）：不出發，也不要靠 Google Maps 抄小路繞行；改走官方公告的迂回路線或換交通方式。\n2. チェーン規制／冬用タイヤ規制：只有租車已含冬季胎且有合規雪鏈、會安裝才出發；租車公司規定優先。\n3. 大雪、強風警報或路面凍結：避開清晨與入夜，放慢速度、加大車距；山路與海岸路段可延後或改天。\n4. 天黑前抵達：12 月初日落約 16:45 前後，山區更早暗，最後一段山路盡量在 16:00 前完成。\n5. 卡住或拋錨：先把車停到安全處、開警示燈，聯絡租車公司；山區訊號弱，出發前先下載離線地圖。',url:''},
];
let liveData=[];
function initLive(){
  let stored=null;try{stored=JSON.parse(localStorage.getItem('kyoto_livelinks'));}catch(e){}
  liveData=Array.isArray(stored)?normalizeStructuredList('kyoto_livelinks',stored):structuredClone(LIVE_SEED);
  const before=liveData.length;
  liveData=liveData.filter(x=>x.id!=='lv-emg'&&x.group!=='緊急聯絡');   /* 已移除「緊急聯絡」欄 */
  if(Array.isArray(stored)&&liveData.length!==before)persistLive();
  renderLive();
}
function persistLive(){safeSetItem('kyoto_livelinks',liveData);}
function renderLive(){
  const wrap=document.getElementById('liveRoadWrap');if(!wrap)return;
  const groups=[];liveData.forEach(it=>{let g=groups.find(x=>x.name===it.group);if(!g){g={name:it.group||'其他',items:[]};groups.push(g);}g.items.push(it);});
  wrap.innerHTML=groups.map(g=>`<div class="live-group"><h4>${escHtml(g.name)}</h4>${g.items.map(it=>{
    const editBtns=`<div class="edit-only tc-edit-row"><button type="button" onclick="editLive('${it.id}')">✎ 修改</button><button type="button" class="tc-del" onclick="deleteLive('${it.id}')">🗑 刪除</button></div>`;
    if(it.kind==='rule')return `<div class="live-rule"><strong>${escHtml(it.title)}</strong><p class="tc-text">${escHtml(it.text)}</p>${editBtns}</div>`;
    const u=safeUrl(it.url);
    return `<div class="live-link">${u?`<a href="${escAttr(u)}" target="_blank" rel="noopener"><strong>${escHtml(it.title)}</strong><small>${escHtml(it.text)}</small></a>`:`<div><strong>${escHtml(it.title)}</strong><small>${escHtml(it.text)}</small></div>`}${editBtns}</div>`;
  }).join('')}</div>`).join('')||'<div class="empty compact">目前沒有項目。</div>';
  wrap.insertAdjacentHTML('beforeend','<div class="edit-only tc-add-row"><button type="button" onclick="addLive()">＋ 新增</button><button type="button" onclick="restoreLive()">↺ 還原預設內容</button></div>');
}
function liveFields(it){
  return [{id:'group',label:'分類',value:it.group},{id:'title',label:'標題',value:it.title},{id:'text',label:'說明',type:'textarea',rows:it.kind==='rule'?7:3,value:it.text},...(it.kind==='rule'?[]:[{id:'url',label:'網址（https://…）',value:it.url}])];
}
function editLive(id){
  const it=liveData.find(x=>x.id===id);if(!it)return;
  openFormModal({title:'✎ 修改',fields:liveFields(it),onSave:v=>{if(!v.title){alert('請輸入標題');return false;}if(it.kind!=='rule'&&v.url&&!safeUrl(v.url)){alert('網址需以 http:// 或 https:// 開頭');return false;}Object.assign(it,{group:v.group||'其他',title:v.title,text:v.text,url:it.kind==='rule'?'':v.url});persistLive();renderLive();},onDelete:()=>deleteLive(id,true)});
}
function deleteLive(id,skip){
  if(!skip&&!confirm('確定刪除？（5 秒內可復原）'))return;
  const i=liveData.findIndex(x=>x.id===id);if(i<0)return;
  const removed=liveData.splice(i,1)[0];persistLive();renderLive();
  offerUndo('已刪除',()=>{liveData.splice(i,0,removed);persistLive();renderLive();});
}
function addLive(){
  const it={id:newItemId('lv'),kind:'link',group:'官方即時路況',title:'',text:'',url:''};
  openFormModal({title:'＋ 新增連結',fields:liveFields(it),saveText:'💾 新增',onSave:v=>{if(!v.title){alert('請輸入標題');return false;}if(v.url&&!safeUrl(v.url)){alert('網址需以 http:// 或 https:// 開頭');return false;}Object.assign(it,{group:v.group||'其他',title:v.title,text:v.text,url:v.url});liveData.push(it);persistLive();renderLive();}});
}
function restoreLive(){
  if(!confirm('要還原成內建的路況連結與判斷規則嗎？你新增與修改的內容會被取代。'))return;
  const backup=structuredClone(liveData);liveData=structuredClone(LIVE_SEED);persistLive();renderLive();
  offerUndo('已還原預設',()=>{liveData=backup;persistLive();renderLive();});
}

/* ---------- 版本與同步狀態、雲端比對（解決「家人看到的不一樣」） ---------- */
function stableStr(v){
  if(Array.isArray(v))return '['+v.map(stableStr).join(',')+']';
  if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stableStr(v[k])).join(',')+'}';
  return JSON.stringify(v===undefined?null:v);
}
function fmtTime(ms){return ms?new Date(ms).toLocaleString('zh-TW',{hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'尚未';}
async function renderDeviceStatus(){
  const el=document.getElementById('deviceStatusBody');if(!el)return;
  let swState='不支援';
  if(navigator.serviceWorker){try{const reg=await navigator.serviceWorker.getRegistration();swState=reg?(navigator.serviceWorker.controller?'已啟用（離線可用）':'已註冊，重新整理後啟用'):'未註冊';}catch(e){swState='無法取得';}}
  const email=(typeof familyAuthSession!=='undefined'&&familyAuthSession&&familyAuthSession.email)||(readAuthSession()&&readAuthSession().email)||'未登入';
  const rows=[['網站版本',APP_VERSION],['登入帳號',email],['雲端同步',cloudSync.enabled?'已連線':'未連線（離線或未登入）'],['最後成功同步',fmtTime(cloudSync.lastOk)],['離線快取',swState],['網路',navigator.onLine?'線上':'離線']];
  el.innerHTML=rows.map(([k,v])=>`<div class="ds-row"><span>${k}</span><b>${escHtml(v)}</b></div>`).join('');
}
async function forceRefreshApp(){
  if(!confirm('會清除這台裝置的網站快取並重新載入，取得最新版本。你的行程資料、照片與登入狀態不會被刪除。要繼續嗎？'))return;
  try{if(navigator.serviceWorker){const reg=await navigator.serviceWorker.getRegistration();if(reg)await reg.unregister();}}catch(e){}
  try{if(window.caches){const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('kyoto-')&&!k.endsWith('-local-media')).map(k=>caches.delete(k)));}}catch(e){}
  location.reload();
}
async function syncNowManual(){
  if(!cloudSync.enabled){alert('目前沒有連上雲端同步。請確認網路與登入狀態。');return;}
  try{await flushCloudPush();await pollCloudChanges();cloudSync.lastOk=Date.now();renderDeviceStatus();alert('✅ 已同步。');}
  catch(e){alert('同步失敗：'+String(e.message||e));}
}
async function diagnoseCloud(){
  if(!cloudSync.enabled||!navigator.onLine){alert('需要在線上且已登入家人同步，才能和雲端比對。');return;}
  let rows;try{rows=await restGetRows();}catch(e){alert('讀取雲端失敗：'+String(e.message||e));return;}
  const remote=new Map(rows.map(r=>[r.key,r]));
  const res=SYNC_KEYS.map(k=>{
    const lv=localValueForKey(k),r=remote.get(k);let rv=null;try{if(r)rv=JSON.parse(r.value);}catch(e){}
    const lBlank=isBlankSyncValue(lv),rBlank=isBlankSyncValue(rv);
    let st='same';
    if(lBlank&&rBlank)st='empty';else if(lBlank)st='cloud';else if(rBlank)st='local';else if(stableStr(normalizeSyncValue(k,lv))!==stableStr(normalizeSyncValue(k,rv)))st='diff';
    return {k,st,at:r&&r.updated_at};
  });
  const label={same:'✅ 相同',empty:'— 都是空的',cloud:'☁️ 只有雲端有',local:'📱 只有這台有',diff:'⚠️ 內容不同'};
  const diffs=res.filter(x=>x.st!=='same'&&x.st!=='empty');
  closeFormModal(true);
  const wrap=document.createElement('div');wrap.className='spot-edit-modal active';wrap.id='formModal';
  wrap.addEventListener('click',e=>{if(e.target===wrap)closeFormModal();});
  wrap.innerHTML=`<div class="spot-edit-modal-card"><div class="spot-edit-modal-head"><h3>🔍 這台 vs 雲端</h3><button class="spot-edit-modal-close" type="button" data-close>✕</button></div><div class="spot-edit-modal-body"><p class="pp-help">${diffs.length?`有 ${diffs.length} 項不一致。通常按「立即同步」就會自動合併；若仍不一致，可選擇以哪一邊為準（系統會先自動存一份快照，可救回）。`:'✅ 這台與雲端完全一致。'}</p>${res.map(x=>`<div class="ds-row"><span>${escHtml(x.k.replace('kyoto_',''))}</span><b>${label[x.st]}</b></div>`).join('')}${diffs.length?'<div class="pp-fit"><button type="button" data-pull>☁️ 以雲端為準（覆蓋這台）</button><button type="button" data-push>📱 以這台為準（覆蓋雲端）</button></div>':''}</div></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('[data-close]').onclick=()=>closeFormModal();
  const pull=wrap.querySelector('[data-pull]'),push=wrap.querySelector('[data-push]');
  if(pull)pull.onclick=async()=>{
    if(!confirm('這台裝置的資料會被雲端取代。系統會先存一份快照。確定？'))return;
    saveSnapshot('以雲端覆蓋前',true);closeFormModal(true);
    cloudSync.applyingRemote=true;
    try{
      for(const k of SYNC_KEYS){
        const r=remote.get(k);let v=null;try{if(r)v=JSON.parse(r.value);}catch(e){}
        if(v!=null&&!isBlankSyncValue(v)){v=normalizeSyncValue(k,v);replaceLocalJson(k,v);applyStoreUpdate(k,JSON.stringify(v));setSyncMeta(k,r.updated_at);setSyncBase(k,v);}
        else localStorage.removeItem(k);   /* 雲端沒有＝這台也清掉，重新載入後會回到內建預設 */
      }
    }finally{cloudSync.applyingRemote=false;}
    alert('✅ 已改成雲端版本，頁面將重新載入。');
    try{location.reload();}catch(e){}
  };
  if(push)push.onclick=async()=>{
    if(!confirm('雲端資料會被這台裝置取代（家人的裝置之後也會變成這個版本）。系統會先存一份快照。確定？'))return;
    saveSnapshot('以這台覆蓋雲端前',true);closeFormModal(true);
    try{for(const k of SYNC_KEYS){const v=localValueForKey(k);if(v==null)continue;const nv=normalizeSyncValue(k,v);const t=await restUpsert(k,nv);setSyncMeta(k,t);setSyncBase(k,nv);}cloudSync.lastOk=Date.now();alert('✅ 已把這台的資料寫入雲端。');}
    catch(e){alert('寫入失敗：'+String(e.message||e));}
  };
}
/* 新版通知：不再自動重新載入（會打斷正在編輯的家人），改為顯示橫幅由使用者決定 */
function showUpdateBanner(){
  if(document.getElementById('updateBanner'))return;
  const b=document.createElement('div');b.id='updateBanner';b.className='update-banner';
  b.innerHTML='🆕 網站有新版本 <button type="button" id="updateBannerBtn">立即更新</button><button type="button" id="updateBannerClose" aria-label="關閉">✕</button>';
  document.body.appendChild(b);
  document.getElementById('updateBannerBtn').onclick=()=>location.reload();
  document.getElementById('updateBannerClose').onclick=()=>b.remove();
}
if(navigator.serviceWorker){
  navigator.serviceWorker.addEventListener('message',e=>{if(e.data&&e.data.type==='SW_ACTIVATED'&&sessionStorage.getItem('kyoto_sw_seen'))showUpdateBanner();sessionStorage.setItem('kyoto_sw_seen','1');});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)navigator.serviceWorker.getRegistration().then(r=>r&&r.update()).catch(()=>{});});
}
/* 版本改變時，自動先存一份快照，萬一新版有問題可救回 */
(function(){
  let old=null;try{old=localStorage.getItem('kyoto_app_version');}catch(e){}
  if(old&&old!==APP_VERSION){try{saveSnapshot(`更新前自動備份（${old}→${APP_VERSION}）`,true);}catch(e){}}
  try{localStorage.setItem('kyoto_app_version',APP_VERSION);}catch(e){}
})();
document.addEventListener('DOMContentLoaded',()=>{initLive();renderMarksBar();renderDeviceStatus();});

/* =====================================================================
   v49：手機優先改版（新標頭與圖示、逛吃畫廊、MaMa 專頁、App 安裝）
   ===================================================================== */
const DAY_CITIES=[['Kyoto'],['Ohara','Kurama','Kyoto'],['Kyoto'],['Kyoto','Uji','Nara'],['Nara','Kameoka','Arashiyama'],['Kameoka','Kyotango'],['Kyotango'],['Amanohashidate','Maizuru'],['Maizuru','Kyoto'],['Kyoto']];
const NAV_IC={itinerary:'images/nav-itinerary.webp',route:'images/nav-route.webp',guide:'images/nav-guide.webp',weather:'images/nav-weather.webp',food:'images/nav-food.webp',shopping:'images/nav-shopping.webp',lodging:'images/nav-lodging.webp'};
function icImg(name,cls='ic-img'){return `<img class="${cls}" src="${NAV_IC[name]}" alt="" width="28" height="28" decoding="async">`;}

/* ---------- 標頭控制 ---------- */
function currentUiMode(){return document.body.classList.contains('mode-edit')?'edit':'travel';}
/* v81：按鈕寫「按了會做什麼」；進入編輯模式先確認一次，避免長輩誤觸後看到一堆刪除鈕 */
function toggleUiMode(){
  if(currentUiMode()==='edit'){setUiMode('travel');return;}
  let asked=false;try{asked=sessionStorage.getItem('kyoto_edit_confirmed')==='1';}catch(e){}
  if(!asked&&!confirm('要進入「編輯模式」嗎？\n\n編輯模式可以修改、新增、刪除行程內容。\n只想看行程的話，請按「取消」。'))return;
  try{sessionStorage.setItem('kyoto_edit_confirmed','1');}catch(e){}
  setUiMode('edit');
}
function toggleTextSize(){setTextSize(document.body.classList.contains('large-text')?0:1);}
function syncHeaderControls(){
  const m=document.getElementById('modeBtn');
  if(m){const e=currentUiMode()==='edit';m.textContent=e?'✓ 完成編輯':'✎ 編輯';m.classList.toggle('edit',e);m.title=e?'改完了，回到只看行程的旅行模式':'進入編輯模式，可以修改行程';m.setAttribute('aria-label',m.title);}
  const t=document.getElementById('sizeBtn');
  if(t){const big=document.body.classList.contains('large-text');t.textContent=big?'字縮小':'字放大';t.classList.toggle('on',big);t.setAttribute('aria-label',big?'把字縮回標準大小':'把字放大');}
  let bar=document.getElementById('editModeBar');
  if(!bar&&document.querySelector('.app')){bar=document.createElement('div');bar.id='editModeBar';bar.className='edit-mode-bar';bar.innerHTML='<span>✎ 編輯模式中：可以修改、新增、刪除</span><button type="button" onclick="setUiMode(\'travel\')">完成編輯</button>';document.querySelector('.app').prepend(bar);}
}
document.addEventListener('DOMContentLoaded',syncHeaderControls);

/* ---------- 收藏面板（右上角 ★） ---------- */
function renderMarksBar(){
  const b=document.getElementById('favBadge');if(!b)return;
  const n=marksCounts().fav;
  b.textContent=n>99?'99+':String(n);b.style.display=n?'':'none';
}
function openMarksPanel(filter){
  filter=filter||'fav';
  const names={fav:'★ 收藏',todo:'🔖 待訂',booked:'✅ 已訂',remind:'⏰ 提醒'};
  const t=markTargets(),c=marksCounts();
  const rows=Object.entries(marksStore).filter(([k,m])=>t.has(k)&&(filter==='fav'?m.fav:filter==='todo'?m.status==='todo':filter==='booked'?(m.status==='booked'||m.status==='paid'):m.remind)).map(([k,m])=>({k,m,t:t.get(k)}));
  rows.sort((a,b)=>(a.t.dayIdx??99)-(b.t.dayIdx??99));
  closeFormModal(true);
  const wrap=document.createElement('div');wrap.className='spot-edit-modal active';wrap.id='formModal';
  wrap.addEventListener('click',e=>{if(e.target===wrap)closeFormModal();});
  const tabs=Object.keys(names).map(f=>`<button type="button" class="mk-tab ${f===filter?'on':''}" data-tab="${f}">${names[f]} <b>${c[f]}</b></button>`).join('');
  const body=rows.length?rows.map(({k,m,t:x})=>`<div class="snap-row"><div><strong>${escHtml(x.name)}</strong><small>${x.dayIdx!=null?`D${days[x.dayIdx].dayNum}・${days[x.dayIdx].date}`:(x.kind==='eat'?'吃·京都 我的收藏':'逛·京都 我的收藏')}</small>${statusChipHTML(k)}${m.info?`<small>${escHtml(m.info)}</small>`:''}${m.remind?`<small>⏰ ${m.remindDate?escHtml(m.remindDate)+' ':''}${escHtml(m.remind)}</small>`:''}</div><button type="button" data-go="${escAttr(k)}">前往</button></div>`).join(''):`<div class="empty-art"><img src="images/deer-heart.webp" alt="" loading="lazy"><p>目前沒有項目。<br>在景點或餐廳卡片點 ☆ 收藏，<br>或在編輯模式設定預約／提醒。</p></div>`;
  wrap.innerHTML=`<div class="spot-edit-modal-card"><div class="spot-edit-modal-head"><h3>收藏與預約</h3><button class="spot-edit-modal-close" type="button" data-close>✕</button></div><div class="mk-tabs">${tabs}</div><div class="spot-edit-modal-body">${body}</div></div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('[data-close]').onclick=()=>closeFormModal();
  wrap.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>openMarksPanel(b.dataset.tab));
  wrap.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.go,x=t.get(k);closeFormModal(true);
    if(!x)return;
    if(x.dayIdx!=null)jumpToSearchResult(x.dayIdx,k,x.listType);
    else{setTab('itinerary');setActiveDay(x.kind);}
  });
}

/* ---------- 封面圖、蒐集景點、畫廊卡片 ---------- */
/* (v54 已改寫) */
function collectSpots(filterFn){
  const out=[];
  days.forEach((day,dayIdx)=>{
    const add=(spot,key)=>{
      const di=(typeof spotDayOf==='function'?spotDayOf(key):null)??dayIdx;
      if((hiddenFixedSpotsStore[di]||[]).includes(key)||!filterFn(spot,di,key))return;
      const name=currentFieldValue(key,'name',spot.name)||spot.name;
      out.push({dayIdx:di,key,cat:spot.cat,name,desc:currentFieldValue(key,'desc',spot.desc)||spot.desc||'',hours:currentFieldValue(key,'hours',spot.hours)||'',tags:spot.tags||[],nav:currentFieldValue(key,'mapQuery',null)||name,img:spotCoverFor(key,spot)});
    };
    (day.spots||[]).forEach((s,i)=>add(s,`d${dayIdx}-m${i}`));
    (day.moreSpots||[]).forEach((s,i)=>add(s,`d${dayIdx}-s${i}`));
    (customSpotsStore[dayIdx]||[]).forEach((s,i)=>{if(!s.deleted)add(s,`d${dayIdx}-c${i}`);});
  });
  return out;
}
/* (v51 已改寫) */
/* (v51 已改寫) */
/* (v56 已改寫) */

/* ---------- 吃·京都／逛·京都（畫廊） ---------- */
/* (v51 已改寫) */

/* ---------- 每日「天氣／交通／路線圖／逛吃」 ---------- */
function weatherEntryFor(k){return liveWeatherCache[k]||loadWeatherCache()[k]||null;}
/* (v51 已改寫) */
async function refreshDayWeather(){
  if(!navigator.onLine){alert('目前離線，無法更新。');return;}
  const cities=DAY_CITIES[activeDay]||['Kyoto'];
  try{await Promise.all([...cities.map(k=>fetchWeatherFor(k,0)),fetchJMA(true)]);}catch(e){}
  if(typeof activeDay==='number')renderDayContent();
}
/* (v52 已改寫) */
/* (v51 已改寫) */
/* (v51 已改寫) */
function applySpotsView(container,view){
  container.querySelectorAll('.spots-seg button').forEach(b=>b.classList.toggle('on',b.dataset.view===view));
  container.querySelectorAll('.spots-pane').forEach(p=>p.classList.toggle('active',p.dataset.view===view));
}
function setSpotsView(dayIdx,view){
  activeSubTabStore[dayIdx]=view==='life'?'more':'main';
  const c=document.getElementById(`day-card-${dayIdx}`);if(c)applySpotsView(c,view);
}
function switchSubTab(dayIdx,tabType){
  const isTool=['weather','transport','routemap','eat'].includes(tabType);
  activeSubTabStore[dayIdx]=isTool?tabType:(tabType==='more'?'more':'main');
  if(activeDay===dayIdx)renderDayTools();
  const container=document.getElementById(`day-card-${dayIdx}`);
  if(!container)return;
  const showing=isTool?tabType:'spots';
  container.querySelectorAll('.subtab-content').forEach(c=>c.classList.toggle('active',c.dataset.type===showing));
  if(tabType==='weather'||tabType==='eat'){
    const panel=container.querySelector(`.subtab-content[data-type="${tabType}"]`);
    if(panel)panel.innerHTML=tabType==='weather'?dayWeatherPanelHTML(dayIdx):dayEatPanelHTML(dayIdx);
  }
  if(tabType==='weather'){
    const cities=DAY_CITIES[dayIdx]||['Kyoto'];
    if(navigator.onLine&&cities.some(k=>!(liveWeatherCache[k]&&liveWeatherCache[k].data))){Promise.all(cities.map(k=>fetchWeatherFor(k,0))).then(()=>{if(activeDay===dayIdx&&activeSubTabStore[dayIdx]==='weather')renderDayContent();}).catch(()=>{});}
  }
  if(!isTool)applySpotsView(container,tabType==='more'?'life':'main');
}

/* ---------- MaMa 專頁（可貼上整篇部落格文章） ---------- */
let mamaStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_mama'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistMama(){safeSetItem('kyoto_mama',mamaStore);}
function mamaCount(key){return (mamaStore[key]||[]).length;}
/* (v51 已改寫) */
function linkifyText(t){return escHtml(t).replace(/(https?:\/\/[^\s<>"']+)/g,u=>`<a href="${u}" target="_blank" rel="noopener">${u}</a>`);}
function mamaTitle(text){const first=String(text||'').split('\n').find(l=>l.trim())||'（空白）';return first.trim().slice(0,48);}
const mamaUI={key:null,editing:null,open:new Set()};
/* (v56 已改寫) */
function closeMama(silent){
  const w=document.getElementById('mamaModal');if(w)w.remove();
  document.body.classList.remove('mama-open');mamaUI.key=null;
  if(!silent){refreshMamaButtons(null);if(typeof flushPendingDayRender==='function')flushPendingDayRender();}
}
/* (v51 已改寫) */
/* (v56 已改寫) */
/* (v56 已改寫) */
function deleteMamaEntry(id){
  if(!confirm('確定刪除這則筆記？（5 秒內可復原）'))return;
  const key=mamaUI.key,arr=mamaStore[key]||[],i=arr.findIndex(x=>x.id===id);if(i<0)return;
  const removed=arr.splice(i,1)[0];if(!arr.length)delete mamaStore[key];
  persistMama();renderMamaList();refreshMamaButtons(key);
  offerUndo('已刪除筆記',()=>{(mamaStore[key]=mamaStore[key]||[]).splice(Math.min(i,(mamaStore[key]||[]).length),0,removed);persistMama();if(mamaUI.key===key)renderMamaList();refreshMamaButtons(key);});
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.getElementById('mamaModal'))closeMama();});

/* ---------- 工具面板（備份、版本、安裝成 App） ---------- */
let deferredInstall=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredInstall=e;});
window.addEventListener('appinstalled',()=>{deferredInstall=null;});
function isStandalone(){return !!((window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||navigator.standalone);}
function closeToolsSheet(){document.getElementById('toolsSheet')?.remove();}
function openToolsSheet(){
  closeToolsSheet();
  const ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
  const install=isStandalone()?'<p class="sheet-note">✅ 已用 App 模式開啟。</p>':(deferredInstall?'<button type="button" class="sheet-btn primary" data-act="install">📲 安裝到主畫面</button>':(ios?'<p class="sheet-note">iPhone／iPad：用 <b>Safari</b> 開啟 → 點下方「分享」→「加入主畫面」。</p>':'<p class="sheet-note">用 Chrome 開啟 → 右上角選單 →「安裝應用程式」或「加到主畫面」。</p>'));
  const wrap=document.createElement('div');wrap.id='toolsSheet';wrap.className='sheet-wrap';
  wrap.innerHTML=`<div class="sheet" role="dialog" aria-label="工具與設定"><div class="sheet-grab"></div><div class="sheet-head"><b>⚙️ 工具與設定</b><button type="button" data-close aria-label="關閉">✕</button></div><div class="sheet-body">
    <section><h4>📱 畫面</h4><p class="sheet-note">如果最上面的按鈕被手機的時間列擋住、或最下面的選單被手機按鈕擋住，按這裡切換。</p><div class="sheet-row one"><button type="button" data-act="syspad">上下留空間：${({auto:'自動',on:'開（一定留空間）',off:'關'})[sysPadMode()]}</button></div></section>
    <section><h4>👤 帳號</h4><p class="sheet-note">目前登入：<b>${escHtml(myEmail()||'沒有登入')}</b></p><div class="sheet-row one"><button type="button" data-act="logout">登出／換帳號</button></div></section>
    <section><h4>📲 安裝成 App</h4>${install}</section>
    <section><h4>離線使用</h4><p class="sheet-note" id="offlineStatusRow">檢查中…</p><div class="sheet-row one"><button type="button" data-act="precache">下載全部圖片到這台裝置</button></div><p class="sheet-note" style="margin-top:6px">網頁本身與你的資料會自動保留；圖片需要下載一次，之後沒網路也能看。</p></section>
    <section><h4>小驚喜</h4><div class="sheet-row one"><button type="button" data-act="surprise">來一則小知識／笑話</button></div></section>
    <section><h4>🛟 備份與還原</h4><div class="sheet-row"><button type="button" data-act="backup">⬇️ 下載備份</button><button type="button" data-act="restore">⬆️ 還原</button><button type="button" data-act="snap">🕘 快照</button></div><div class="sheet-row one"><button type="button" data-act="storage">儲存空間</button></div></section>
    <section><h4>📱 版本與同步</h4><div id="deviceStatusBody" class="ds-body"></div><div class="sheet-row"><button type="button" data-act="sync">🔄 同步</button><button type="button" data-act="diag">🔍 比對雲端</button><button type="button" data-act="force">⬇️ 強制更新</button></div></section>
  </div></div>`;
  document.body.appendChild(wrap);
  wrap.addEventListener('click',e=>{if(e.target===wrap)closeToolsSheet();});
  wrap.querySelector('[data-close]').onclick=closeToolsSheet;
  const acts={
    install:async()=>{if(!deferredInstall)return;deferredInstall.prompt();try{await deferredInstall.userChoice;}catch(e){}deferredInstall=null;closeToolsSheet();},
    backup:()=>downloadBackup(),
    restore:()=>{closeToolsSheet();document.getElementById('restoreFile').click();},
    snap:()=>{closeToolsSheet();showSnapshots();},
    storage:()=>openStoragePanel(),
    sync:()=>syncNowManual(),
    diag:()=>{closeToolsSheet();diagnoseCloud();},
    precache:()=>startOfflinePrecache(true),
    surprise:()=>{closeToolsSheet();showSurprise();},
    force:()=>{closeToolsSheet();forceRefreshApp();},
    logout:()=>{closeToolsSheet();logoutFamily();},
    syspad:()=>cycleSysPad()
  };
  wrap.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>acts[b.dataset.act]&&acts[b.dataset.act]());
  renderDeviceStatus();updateOfflineRow();
}

/* =====================================================================
   v51：吃逛依區域、小驚喜、日出日落、MaMa 按鈕整合
   ===================================================================== */

/* ---------- 每日工具列：行程／天氣／交通／路線圖／逛吃 ---------- */
let lastNumericDay=0;
function renderDayTools(){
  const el=document.getElementById('dayTools');if(!el)return;
  if(typeof activeDay==='number')lastNumericDay=activeDay;
  const numeric=typeof activeDay==='number';
  const cur=numeric?(activeSubTabStore[activeDay]||'main'):'';
  const tools=[['itinerary','行程'],['weather','天氣'],['transport','交通'],['routemap','路線圖'],['eat','逛吃']];
  const isOn=t=>t==='itinerary'?(numeric&&(cur==='main'||cur==='more')):cur===t;
  el.innerHTML=tools.map(([t,l])=>`<button type="button" class="day-tool t-${t}${isOn(t)?' active':''}" data-type="${t}" aria-pressed="${isOn(t)}" onclick="goDayTool('${t}')">${l}</button>`).join('');
}
function goDayTool(t){
  setTab('itinerary');
  if(typeof activeDay!=='number'){activeDay=lastNumericDay;renderDayChips();renderDayContent();}
  if(t==='itinerary'){switchSubTab(activeDay,'main');const h=document.getElementById('dayScroll');if(h)h.scrollIntoView({behavior:'smooth',block:'start'});return;}
  const cur=activeSubTabStore[activeDay]||'main';
  switchSubTab(activeDay,cur===t?'main':t);
}
function toggleDayTool(t){goDayTool(t);}

/* ---------- MaMa 按鈕（放在導航等按鈕同一區，帶線條圖示） ---------- */
const MAMA_SVG='<svg class="mama-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 9h6M9 13h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
function mamaInner(n){return `${MAMA_SVG}<span>MaMa</span>${n?`<b>${n}</b>`:''}`;}
function mamaBtnHTML(key,variant){
  const n=mamaCount(key);
  return `<button type="button" class="btn btn-mama${variant==='wide'?' wide':''}" data-mama="${escAttr(key)}" onclick="event.stopPropagation();openMama('${jsQuote(key)}')">${mamaInner(n)}</button>`;
}
function refreshMamaButtons(key){
  document.querySelectorAll('.btn-mama').forEach(b=>{if(key&&b.dataset.mama!==String(key))return;b.innerHTML=mamaInner(mamaCount(b.dataset.mama));});
}
function markLabel(key){
  const t=markTargets().get(key);if(t)return t.name;
  let m=String(key).match(/^day(\d+)$/);if(m&&days[Number(m[1])])return `D${days[Number(m[1])].dayNum}・${days[Number(m[1])].date} 其他筆記`;
  m=String(key).match(/^list-(eat|shop)$/);if(m)return m[1]==='eat'?'吃·京都 其他筆記':'逛·京都 其他筆記';
  return key;
}

/* ---------- 吃·逛京都：依區域（京都站／烏丸四條／三條河原町），只列京都市區 ---------- */
const EAT_AREAS=['京都站周邊','烏丸四條','三條河原町'];
let eatAreaCustom=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_eat_area_custom'));return Array.isArray(v)?v:[];}catch(e){return [];}})();
function persistEatAreaCustom(){safeSetItem('kyoto_eat_area_custom',eatAreaCustom);}
/* v76：區域順序可以自己調整（編輯模式的 ▲▼），同步給家人 */
var eatAreaOrder=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_eat_area_order'));return Array.isArray(v)?v:[];}catch(e){return [];}})();
function persistEatAreaOrder(){safeSetItem('kyoto_eat_area_order',eatAreaOrder);}
function allEatAreas(){
  const base=[...EAT_AREAS,...eatAreaCustom.filter(x=>!EAT_AREAS.includes(x))];
  const ord=(eatAreaOrder||[]).filter(a=>base.includes(a));
  return [...new Set([...ord,...base])];
}
function moveEatArea(name,dir){
  const list=allEatAreas(),i=list.indexOf(name),j=i+dir;
  if(i<0||j<0||j>=list.length)return;
  [list[i],list[j]]=[list[j],list[i]];
  eatAreaOrder=list;persistEatAreaOrder();safeRenderDayContent();
  setTimeout(()=>{const el=[...document.querySelectorAll('.eatshop-group h3 span')].find(x=>x.textContent===name);el?.closest('.eatshop-group')?.scrollIntoView({behavior:'smooth',block:'center'});},60);
}
function isCustomArea(a){return !EAT_AREAS.includes(a);}
const AREA_ORIGIN={'京都站周邊':'Richmond Hotel 京都站','烏丸四條':'Daiwa Roynet Hotel 烏丸四條','三條河原町':'三条河原町'};
const EAT_DAY_AREA={0:'京都站周邊',1:'烏丸四條',2:'三條河原町',8:'京都站周邊',9:'三條河原町'};
const EAT_NAME_AREA={'DRAGON BURGER':'京都站周邊'};
let eatAreaStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_eat_area'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistEatArea(){safeSetItem('kyoto_eat_area',eatAreaStore);}
function eatAreaFor(o){
  const ov=eatAreaStore[o.key];
  if(ov==='none')return null;
  if(ov&&allEatAreas().includes(ov))return ov;
  return EAT_NAME_AREA[o.name]||EAT_DAY_AREA[o.dayIdx]||null;
}
function stayGroups(){return allEatAreas().map(a=>({label:a,nav:AREA_ORIGIN[a]||a,dayIdxs:[]}));}
function collectEatShop(kind){
  const cat=kind==='eat'?'food':'shopping';
  return collectSpots(s=>s.cat===cat&&!s.main).map(o=>({...o,area:eatAreaFor(o)})).filter(o=>o.area);
}
function editEatArea(key){
  const all=collectSpots(()=>true).find(o=>o.key===key);
  const cur=eatAreaStore[key]||(all?(eatAreaFor(all)||'none'):'none');
  openFormModal({title:'調整區域：'+(all?all.name:key),fields:[{id:'area',label:'放在哪個區域',type:'select',value:cur,options:[...allEatAreas().map(a=>({value:a,label:a})),{value:'none',label:'（不列入吃逛京都）'}]}],
    onSave:v=>{
      const had=Object.prototype.hasOwnProperty.call(eatAreaStore,key),prev=eatAreaStore[key];
      eatAreaStore[key]=v.area;persistEatArea();safeRenderDayContent();
      if(v.area==='none')offerUndo(`已把「${all?all.name:key}」移出吃逛京都（可在頁面最下方「已移出的店家」加回）`,()=>{if(had)eatAreaStore[key]=prev;else delete eatAreaStore[key];persistEatArea();safeRenderDayContent();});
    }});
}
/* v84：被設成「不列入吃逛京都」的內建店家，可以再加回來 */
function removedEatShop(kind){
  const cat=kind==='eat'?'food':'shopping';
  return collectSpots(s=>s.cat===cat&&!s.main).filter(o=>eatAreaStore[o.key]==='none');
}
function restoreEatShopItem(key){
  const o=collectSpots(()=>true).find(x=>x.key===key);if(!o)return;
  const natural=EAT_NAME_AREA[o.name]||EAT_DAY_AREA[o.dayIdx]||null;
  if(natural){
    delete eatAreaStore[key];persistEatArea();safeRenderDayContent();
    offerUndo(`已把「${o.name}」加回 ${natural}`,()=>{eatAreaStore[key]='none';persistEatArea();safeRenderDayContent();});
  }else{
    openFormModal({title:'加回吃逛京都：'+o.name,fields:[{id:'area',label:'放在哪個區域',type:'select',value:allEatAreas()[0],options:allEatAreas().map(a=>({value:a,label:a}))}],saveText:'加回',
      onSave:v=>{eatAreaStore[key]=v.area;persistEatArea();safeRenderDayContent();showToast(`已把「${o.name}」加回 ${v.area}`);}});
  }
}
function removedEatShopHTML(kind){
  const list=removedEatShop(kind);if(!list.length)return '';
  return `<details class="eatshop-removed"><summary>已移出${kind==='eat'?'吃':'逛'}·京都的店家（${list.length}）<em>點開可加回</em></summary>${list.map(o=>`<div class="er-row"><div><b>${escHtml(o.name)}</b><small>原本在 D${days[o.dayIdx].dayNum}・${days[o.dayIdx].date}</small></div><button type="button" onclick="restoreEatShopItem('${jsQuote(o.key)}')">加回</button></div>`).join('')}</details>`;
}
/* (v52 已改寫) */
/* (v52 已改寫) */

/* ---------- 日出日落（依日期天文計算，離線也能用） ---------- */
function sunTimes(lat,lon,y,m,d){
  const rad=Math.PI/180,deg=180/Math.PI;
  const jd0=Date.UTC(y,m-1,d,12)/86400000+2440587.5;             /* 當日 UTC 正午的儒略日 */
  const n=Math.ceil(jd0-2451545.0+0.0008);
  const Js=n-lon/360;
  const M=(357.5291+0.98560028*Js)%360;
  const C=1.9148*Math.sin(M*rad)+0.02*Math.sin(2*M*rad)+0.0003*Math.sin(3*M*rad);
  const lam=(M+C+180+102.9372)%360;
  const Jt=2451545.0+Js+0.0053*Math.sin(M*rad)-0.0069*Math.sin(2*lam*rad);
  const sd=Math.sin(lam*rad)*Math.sin(23.4397*rad),cd=Math.cos(Math.asin(sd));
  const cw=(Math.sin(-0.833*rad)-Math.sin(lat*rad)*sd)/(Math.cos(lat*rad)*cd);
  if(cw>1||cw<-1)return null;
  const w0=Math.acos(cw)*deg;
  const fmt=J=>{const ms=(J-2440587.5)*86400000+9*3600000;const t=new Date(ms);const p=x=>String(x).padStart(2,'0');return p(t.getUTCHours())+':'+p(t.getUTCMinutes());};
  return {rise:fmt(Jt-w0/360),set:fmt(Jt+w0/360)};
}
function daySunText(dayIdx,cityKey){
  const c=CITIES[cityKey],dd=(days[dayIdx].date||'').split('/');
  if(!c||dd.length<2)return '';
  const r=sunTimes(c.lat,c.lon,2026,Number(dd[0]),Number(dd[1]));
  return r?`日出 ${r.rise}　日落 ${r.set}`:'';
}
function dayWeatherPanelHTML(i){
  setTimeout(()=>refreshJMAAndRender(false),0);
  const d=days[i],cities=DAY_CITIES[i]||['Kyoto'];
  const cards=cities.map(k=>{
    const e=weatherEntryFor(k),cw=e&&e.data&&e.data.current;
    const sun=daySunText(i,k);
    const tenki=`<a class="dw-tenki" href="${escAttr(TENKI_LINKS[k]||'https://tenki.jp/')}" target="_blank" rel="noopener">tenki.jp 預報 ↗</a>`;
    const sunRow=sun?`<div class="dw-sun"><span>${d.date} ${sun}</span></div>`:'';
    if(!cw)return `<div class="dw-card"><div class="dw-place">${escHtml(CITIES[k].label)}</div>${sunRow}<div class="dw-empty">尚未取得即時氣象，按下方「更新」。</div>${tenki}</div>`;
    const [ico,desc]=wmoInfo(cw.weather_code),temp=Math.round(cw.temperature_2m);
    const when=e.fetchedAt?new Date(e.fetchedAt).toLocaleString('zh-TW',{hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    return `<div class="dw-card"><div class="dw-place">${escHtml(CITIES[k].label)}${e.stale?'<em>快取</em>':''}</div>${sunRow}<div class="dw-main"><span>${wxIconHTML(cw.weather_code,temp,cw.wind_speed_10m)}</span><b>${temp}°C</b><i>${desc}</i></div><div class="dw-metrics">風 ${cw.wind_speed_10m} km/h　雨量 ${cw.precipitation} mm</div>${when?`<small>目前氣象更新 ${when}</small>`:''}${tenki}</div>`;
  }).join('');
  return `<div class="day-panel"><div class="dp-title"><span>今日天氣與穿搭</span></div><div class="dw-wear"><span>建議穿搭：${escHtml(d.wear||'')}</span>${cities.some(k=>{const e=weatherEntryFor(k),c=e&&e.data&&e.data.current&&e.data.current.weather_code;return [51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(c);})?'<img class="dw-art" src="images/deer-rain.webp" alt="" width="54" height="69">':''}</div>${dayForecastHTML(i)}<div class="dw-now-title">🕒 現在的天氣（不是 ${d.date} 的預報）</div><div class="dw-grid">${cards}</div><button type="button" class="dp-btn" onclick="refreshDayWeather()">更新天氣</button><p class="dp-note">日出日落依 ${d.date} 日期計算。上方預報來自日本氣象廳（大區域：京都南部／北部、奈良），細的地點用 Open-Meteo 預報補上。</p><button type="button" class="dp-link" onclick="setTab('weather')">看完整天氣與雨雲圖 ›</button></div>`;
}

/* ---------- 小驚喜（點角落的小動物：小知識、笑話、旅程照片；同帳號盡量不重複） ---------- */
const SURPRISE_SEED=[
  {id:'sd-t01',type:'tip',text:'京都在 794 年成為日本首都（當時叫平安京），直到 1868 年遷都東京前，都城地位延續了約一千年。'},
  {id:'sd-t02',type:'tip',text:'奈良在 710 年成為首都（平城京），比京都早八十多年。'},
  {id:'sd-t03',type:'tip',text:'奈良公園的鹿被視為春日大社神明的使者。買鹿仙貝時，有些鹿會點頭像鞠躬，是討食的小把戲。'},
  {id:'sd-t04',type:'tip',text:'天橋立是日本三景之一，全長約 3.6 公里的沙嘴，名字的意思是「通往天上的橋」。'},
  {id:'sd-t05',type:'tip',text:'在天橋立可以背對海面、彎腰從兩腿之間倒著看，據說景色會像一座橫跨天空的橋，這種看法叫「股のぞき」。'},
  {id:'sd-t06',type:'tip',text:'宇治的平等院鳳凰堂，就是日本 10 日圓硬幣背面的建築。'},
  {id:'sd-t07',type:'tip',text:'日本海的松葉蟹漁期從 11 月上旬開始，京丹後的「間人蟹」是其中最有名的品牌，這趟剛好趕上季節。'},
  {id:'sd-t08',type:'tip',text:'京都市巴士通常從中間門上車、前門下車付費，跟台灣習慣相反。'},
  {id:'sd-t09',type:'tip',text:'京都約有 1,600 座寺院與 400 座神社，就算每天參拜一座也要好幾年才走得完。'},
  {id:'sd-t10',type:'tip',text:'日語「清水の舞台から飛び降りる」意思是下定決心做大事，典故來自京都清水寺的舞台。'},
  {id:'sd-t11',type:'tip',text:'東大寺大佛殿有一根柱子的洞據說和大佛的鼻孔一樣大，傳說鑽過去的人會健康平安。'},
  {id:'sd-t12',type:'tip',text:'關西的手扶梯通常靠右站、左邊讓人通行，跟關東相反。'},
  {id:'sd-t13',type:'tip',text:'伊根的「舟屋」一樓停船、二樓住人，整排面海而建，是丹後很特別的漁村風景。'},
  {id:'sd-j01',type:'joke',text:'為什麼鹿旅行不用帶地圖？因為牠們走到哪都「鹿」（路）得通。'},
  {id:'sd-j02',type:'joke',text:'螃蟹為什麼不愛吃紅葉？因為牠早就「蟹」（謝）了。'},
  {id:'sd-j03',type:'joke',text:'行李箱最怕聽到什麼？「你怎麼回程又變重了？」'},
  {id:'sd-j04',type:'joke',text:'楓葉為什麼臉紅？因為看到太多人對牠拍照。'},
  {id:'sd-j05',type:'joke',text:'京都的地圖為什麼特別好認？因為每條路都很有「格」（棋盤格）局。'},
  {id:'sd-w01',type:'tip',text:'走累了就找間老喫茶店坐一下，京都最好的風景，有時候在一杯咖啡的時間裡。'}
];
let surprisesData=[];
let tipsSeen=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_tips_seen'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function initSurprises(){
  let stored=null;try{stored=JSON.parse(localStorage.getItem('kyoto_surprises'));}catch(e){}
  surprisesData=Array.isArray(stored)?normalizeStructuredList('kyoto_surprises',stored):structuredClone(SURPRISE_SEED);
  renderSurpriseAdmin();
}
function persistSurprises(){safeSetItem('kyoto_surprises',surprisesData);}
function hash36(str){let h=5381;for(let i=0;i<str.length;i++)h=((h<<5)+h+str.charCodeAt(i))|0;return (h>>>0).toString(36);}
function accountKey(){
  let email='';
  try{email=(typeof familyAuthSession!=='undefined'&&familyAuthSession&&familyAuthSession.email)||(readAuthSession()&&readAuthSession().email)||'';}catch(e){}
  return 'a'+hash36(String(email||'guest').toLowerCase());
}
/* (v54 已改寫) */
const SURPRISE_LABEL={tip:'小知識',joke:'笑話',photo:'旅程照片'};
function closeSurprise(){document.getElementById('surpriseCard')?.remove();}
/* (v54 已改寫) */
/* 內容庫管理（指南頁，只在編輯模式出現） */
function renderSurpriseAdmin(){
  const wrap=document.getElementById('surpriseAdminWrap');if(!wrap)return;
  wrap.innerHTML=`<div class="sa-list">${surprisesData.map(x=>`<div class="sa-row"><span class="sa-tag ${x.type}">${SURPRISE_LABEL[x.type]||x.type}</span><div class="sa-text">${x.img?`<img src="${escAttr(x.img)}" alt="">`:''}<span>${escHtml(x.text||'（照片）')}</span></div><div class="sa-btns"><button type="button" onclick="editSurprise('${x.id}')">修改</button><button type="button" class="del" onclick="deleteSurprise('${x.id}')">刪除</button></div></div>`).join('')||'<div class="empty compact">還沒有內容。</div>'}</div><div class="tc-add-row"><button type="button" onclick="addSurprise()">＋ 新增小驚喜</button><button type="button" onclick="showSurprise()">預覽一則</button><button type="button" onclick="restoreSurprises()">還原預設內容</button></div>`;
}
/* (v54 已改寫) */
async function saveSurpriseFromForm(target,v,isNew){
  if(!v.text&&!v.file&&!target.img){alert('請輸入文字或選擇照片');return false;}
  if(v.type==='photo'&&!v.file&&!target.img){alert('「旅程照片」類型需要選一張照片');return false;}
  try{
    if(v.file){updateSyncStatus(null,'saving');target.img=await uploadMediaFile(v.file,'surprises');}
  }catch(err){alert('⚠️ 照片上傳失敗：'+String(err.message||err));updateSyncStatus(err);return false;}
  target.type=v.type;target.text=v.text;
  if(isNew)surprisesData.push(target);
  persistSurprises();renderSurpriseAdmin();
}
function addSurprise(){const x={id:newItemId('sd'),type:'tip',text:'',img:''};openFormModal({title:'＋ 新增小驚喜',fields:surpriseFields(x),saveText:'儲存',onSave:v=>saveSurpriseFromForm(x,v,true)});}
function editSurprise(id){const x=surprisesData.find(s=>s.id===id);if(!x)return;openFormModal({title:'修改小驚喜',fields:surpriseFields(x),onSave:v=>saveSurpriseFromForm(x,v,false),onDelete:()=>deleteSurprise(id,true)});}
function deleteSurprise(id,skip){
  if(!skip&&!confirm('確定刪除？（5 秒內可復原）'))return;
  const i=surprisesData.findIndex(s=>s.id===id);if(i<0)return;
  const removed=surprisesData.splice(i,1)[0];persistSurprises();renderSurpriseAdmin();
  offerUndo('已刪除',()=>{surprisesData.splice(i,0,removed);persistSurprises();renderSurpriseAdmin();});
}
function restoreSurprises(){
  if(!confirm('要還原成內建的小知識與笑話嗎？你新增與修改的內容會被取代。'))return;
  const backup=structuredClone(surprisesData);surprisesData=structuredClone(SURPRISE_SEED);persistSurprises();renderSurpriseAdmin();
  offerUndo('已還原預設',()=>{surprisesData=backup;persistSurprises();renderSurpriseAdmin();});
}

/* ---------- 角落的小動物：不常出現，只從左下／右下角邊緣探頭，點了才有小驚喜 ---------- */
const CRITTER_IMGS=[1,2,3,4,5].map(n=>`images/other-${n}.webp`);
/* 每張角落插圖配一句不同的話，索引對齊 CRITTER_IMGS（之後加進來的插圖沿用最後一句） */
const END_NOTE_QUOTES=['今天也慢慢走，平安玩。','累了就停下來，看看眼前的紅葉。','放慢腳步，風景才追得上你。','今天辛苦了，明天繼續慢慢晃。','別趕路，京都的巷子值得多繞一下。'];
const critter={last:'',timer:null};
function reducedMotion(){return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);}
function critterLayer(){let l=document.getElementById('critterLayer');if(!l){l=document.createElement('div');l.id='critterLayer';l.setAttribute('aria-hidden','true');document.body.appendChild(l);}return l;}
function critterBusy(){
  return document.hidden||reducedMotion()||document.body.classList.contains('mama-open')||document.body.classList.contains('family-locked')||!!document.getElementById('formModal')||!!document.getElementById('toolsSheet')||!!document.getElementById('surpriseCard')||!!document.getElementById('spotEditModal')?.classList.contains('active');
}
function pickCritter(){let img,n=0;do{img=CRITTER_IMGS[Math.floor(Math.random()*CRITTER_IMGS.length)];n++;}while(img===critter.last&&n<6);critter.last=img;return img;}
function leafBurst(x,y){
  const l=critterLayer();
  for(let i=0;i<5;i++){
    const p=document.createElement('i');p.className='leaf-bit';
    p.style.left=x+'px';p.style.top=y+'px';
    p.style.setProperty('--dx',(Math.random()*120-60)+'px');p.style.setProperty('--dr',(Math.random()*540-270)+'deg');
    p.style.background=['#d34631','#e8892b','#f0b43a'][i%3];
    l.appendChild(p);setTimeout(()=>p.remove(),1700);
  }
}
function spawnPeek(){
  if(critterBusy())return false;
  const l=critterLayer();if(l.querySelector('.critter-peek'))return false;
  const side=Math.random()<.5?'left':'right';
  const el=document.createElement('div');el.className='critter-peek '+side;
  el.innerHTML=`<img src="${pickCritter()}" alt="" style="width:${44+Math.round(Math.random()*10)}px" draggable="false">`;
  el.addEventListener('click',()=>{const r=el.getBoundingClientRect();leafBurst(r.left+r.width/2,r.top+r.height/2);el.classList.add('hop');setTimeout(()=>el.classList.remove('in'),500);showSurprise();});
  l.appendChild(el);
  requestAnimationFrame(()=>requestAnimationFrame(()=>el.classList.add('in')));
  setTimeout(()=>el.classList.remove('in'),9000);
  setTimeout(()=>el.remove(),10500);
  return true;
}
/* (v54 已改寫) */   /* 之後約每 4–8 分鐘一次 */
/* (v54 已改寫) */
document.addEventListener('DOMContentLoaded',()=>{startCritters();initSurprises();});

/* =====================================================================
   v52：吃逛資料以「吃·京都／逛·京都」為本體、可排入某天的食衣住；
        購物清單畫廊（一品項一張卡、多圖左右滑）；天氣可收合；離線圖片下載
   ===================================================================== */
function brText(t){return escHtml(String(t==null?'':t).replace(/<br\s*\/?>/gi,'\n'));}

/* ---------- 吃逛資料本體與「排入日期」 ---------- */
let eatPlanStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_eat_plan'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistEatPlan(){safeSetItem('kyoto_eat_plan',eatPlanStore);}
function eatCustomSpot(c){return S(c.name,c.kind==='shop'?'shopping':'food',c.note||'',{mapQuery:c.mapQuery||null});}
function spotByKey(key){
  let m=String(key).match(/^d(\d+)-([msc])(\d+)$/);
  if(m){const di=Number(m[1]),j=Number(m[3]),d=days[di];if(!d)return null;return m[2]==='m'?d.spots[j]:m[2]==='s'?(d.moreSpots||[])[j]:((x=>x&&!x.deleted?x:null)(getCustomSpots(di)[j]));}
  m=String(key).match(/^es:(.+)$/);
  if(m){const c=eatShopStore.find(x=>x.id===m[1]);return c?eatCustomSpot(c):null;}
  return null;
}
function masterKeySet(){
  const set=new Set();
  collectEatShop('eat').forEach(o=>set.add(o.key));
  collectEatShop('shop').forEach(o=>set.add(o.key));
  return set;
}
function isMasterKey(key){return masterKeySet().has(key);}
/* 這個項目排在哪一天：使用者選過就用選的；沒選過時，內建項目維持原本所屬的那天；自己新增的預設不排入 */
function planOf(key){
  const v=eatPlanStore[key];
  if(v==='none')return null;
  if(typeof v==='number'&&days[v])return v;
  const m=String(key).match(/^d(\d+)-/);
  return m&&days[Number(m[1])]?Number(m[1]):null;
}
function plannedEntriesFor(dayIdx){
  const out=[];
  masterKeySet().forEach(key=>{if(planOf(key)===dayIdx){const spot=spotByKey(key);if(spot)out.push({spot,key,fixedMeta:{dayIdx,planned:true}});}});
  eatShopStore.forEach(c=>{if(planOf('es:'+c.id)===dayIdx)out.push({spot:eatCustomSpot(c),key:'es:'+c.id,fixedMeta:{dayIdx,planned:true}});});
  return out;
}
/* v76：景點可以改到別天（依紅葉狀況調整）。資料仍掛在原本的 key 上，筆記、照片、評論都跟著走。 */
var spotDayStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_spot_day'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistSpotDay(){safeSetItem('kyoto_spot_day',spotDayStore);}
function naturalDayOf(key){const m=String(key).match(/^d(\d+)-[msc]\d+$/);return m&&days[Number(m[1])]?Number(m[1]):null;}
/* v100：內建的預設搬移（12/4 退房延後，金剛院改到 12/5 早上）；使用者自己搬過的優先 */
const BUILTIN_SPOT_DAY={'d7-m0':8};
function spotDayOf(key){
  const v=(spotDayStore||{})[key];
  if(typeof v==='number'&&days[v])return v;
  if(Object.prototype.hasOwnProperty.call(BUILTIN_SPOT_DAY,key))return BUILTIN_SPOT_DAY[key];
  return naturalDayOf(key);
}
function isSpotMoved(key){const n=naturalDayOf(key),e=spotDayOf(key);return n!=null&&e!==n;}
/* 所有「放在 dayIdx 這天」的內建與自訂景點（含從別天移過來的） */
function spotsShownOnDay(dayIdx){
  const fixed=[],custom=[];
  days.forEach((d,di)=>{
    d.spots.forEach((s,i)=>{const key=`d${di}-m${i}`;if(spotDayOf(key)===dayIdx)fixed.push({spot:s,key,fixedMeta:{dayIdx}});});
    (d.moreSpots||[]).forEach((s,i)=>{const key=`d${di}-s${i}`;if(spotDayOf(key)===dayIdx)fixed.push({spot:s,key,fixedMeta:{dayIdx}});});
    getCustomSpots(di).forEach((s,i)=>{const key=`d${di}-c${i}`;if(!s.deleted&&spotDayOf(key)===dayIdx)custom.push({spot:s,key,customMeta:{dayIdx:di,i}});});
  });
  return {fixed,custom};
}
function openSpotDayModal(key){
  const spot=spotByKey(key);if(!spot)return;
  const cur=spotDayOf(key),nat=naturalDayOf(key);
  const name=currentFieldValue(key,'name',spot.name)||spot.name;
  openFormModal({title:'改日期：'+name,fields:[{id:'day',label:'要放在哪一天？（筆記、照片、評論都會一起搬過去）',type:'select',value:String(cur),options:days.map((d,i)=>({value:String(i),label:`D${d.dayNum}・${d.date}（週${d.weekday}）${d.title}${i===nat?'　← 原本':''}`}))}],saveText:'搬過去',
    onSave:v=>{
      const to=Number(v.day);if(!days[to]||to===cur)return;
      const prev=Object.prototype.hasOwnProperty.call(spotDayStore,key)?spotDayStore[key]:undefined;
      if(to===nat&&!Object.prototype.hasOwnProperty.call(BUILTIN_SPOT_DAY,key))delete spotDayStore[key];else spotDayStore[key]=to;
      persistSpotDay();
      if(hiddenFixedSpotsStore[to]&&hiddenFixedSpotsStore[to].includes(key)){hiddenFixedSpotsStore[to]=hiddenFixedSpotsStore[to].filter(k=>k!==key);persistHiddenFixedSpots();}
      renderDayChips();renderDayContent();updateSpotCount&&updateSpotCount();
      offerUndo(`已把「${name}」搬到 D${days[to].dayNum}・${days[to].date}`,()=>{if(prev===undefined)delete spotDayStore[key];else spotDayStore[key]=prev;persistSpotDay();renderDayChips();renderDayContent();});
    }});
}
function getNaturalList(dayIdx, listType){
  const cats = listType === 'main' ? MAIN_CATS : LIFE_CATS;
  const hidden = new Set(hiddenFixedSpotsStore[dayIdx] || []);
  const master = masterKeySet();
  const shown = spotsShownOnDay(dayIdx);
  const allFixed = shown.fixed.filter(o=>!hidden.has(o.key));
  const allCustom = shown.custom;
  const belongs=(o)=> listType==='life' ? (!o.spot.main && (o.spot.life || cats.includes(o.spot.cat))) : (o.spot.main || (!o.spot.life && cats.includes(o.spot.cat)));
  let result=allFixed.filter(belongs).concat(allCustom.filter(belongs)).filter(o=>!master.has(o.key));
  if(listType==='life'){
    result=result.concat(plannedEntriesFor(dayIdx));
    result.sort((a,b)=>(a.spot.cat==='hotel')-(b.spot.cat==='hotel'));
  }
  return result;
}
function afterPlanChange(){
  renderDayChips();renderDayContent();
  if(document.getElementById('spotDetailSheet'))renderSpotDetail(false);
}
function openPlanModal(key){
  const cur=planOf(key);
  const name=(spotByKey(key)||{}).name||key;
  openFormModal({title:'排入哪一天：'+name,fields:[{id:'day',label:'日期（排入後，會出現在該日的「食衣住」）',type:'select',value:cur==null?'':String(cur),options:[{value:'',label:'不排入行程'},...days.map((d,i)=>({value:String(i),label:`D${d.dayNum}・${d.date}（週${d.weekday}）${d.title}`}))]}],
    onSave:v=>{eatPlanStore[key]=v.day===''?'none':Number(v.day);persistEatPlan();afterPlanChange();}});
}
function unplanItem(key){
  const prev=eatPlanStore[key];
  eatPlanStore[key]='none';persistEatPlan();afterPlanChange();
  offerUndo('已移出當天，資料仍保留在吃·逛京都',()=>{if(prev===undefined)delete eatPlanStore[key];else eatPlanStore[key]=prev;persistEatPlan();afterPlanChange();});
}
function planTodayQuick(key,dayIdx){eatPlanStore[key]=dayIdx;persistEatPlan();afterPlanChange();}

/* ---------- 吃·逛京都：畫廊卡片與詳情頁 ---------- */
/* (v56 已改寫) */
/* 自己新增的吃逛項目：卡片要用詳情頁上傳的照片當封面，名稱／簡介也以詳情頁修改後的為準 */
function esCardData(c){
  const key='es:'+c.id,spot=eatCustomSpot(c);
  const name=currentFieldValue(key,'name',c.name)||c.name;
  return {key,name,desc:currentFieldValue(key,'desc',c.note)||c.note,nav:currentFieldValue(key,'mapQuery',null)||c.mapQuery||name,img:spotCoverFor(key,spot)};
}
function renderEatShopView(kind){
  const isEat=kind==='eat',word=isEat?'吃':'逛';
  const items=collectEatShop(kind);
  const custom=eatShopStore.filter(x=>x.kind===kind);
  const used=new Set();
  const sections=allEatAreas().map((a,gi)=>{
    const its=items.filter(it=>it.area===a),cus=custom.filter(c=>c.area===a);
    cus.forEach(c=>used.add(c.id));
    const emptyArea=!its.length&&!cus.length;
    if(emptyArea&&!isCustomArea(a))return '';
    const cards=its.map(it=>gallCardHTML({...it,kind,walkFrom:(AREA_ORIGIN[a]||a),areaKey:it.key})).join('')
      +cus.map(c=>gallCardHTML({...esCardData(c),kind,editId:c.id})).join('');
    const qa=jsQuote(a),nAreas=allEatAreas().length;
    const ctl=`<span class="edit-only area-ctl">${gi>0?`<button type="button" onclick="moveEatArea('${qa}',-1)" aria-label="往上移">▲ 上移</button>`:''}${gi<nAreas-1?`<button type="button" onclick="moveEatArea('${qa}',1)" aria-label="往下移">▼ 下移</button>`:''}${isCustomArea(a)?`<button type="button" onclick="renameEatArea('${qa}')">改名</button><button type="button" class="del" onclick="deleteEatArea('${qa}')">刪除</button>`:''}</span>`;
    return `<section class="eatshop-group${emptyArea?' empty-area':''}" id="eatshop-g${gi}"><h3><span>${escHtml(a)}</span><small>${its.length+cus.length} 個</small>${ctl}</h3>${emptyArea?'<div class="dp-empty edit-only">這個區域還沒有項目：按下方「＋ 新增」，或在任一張卡片按「區域」改到這裡。</div>':`<div class="gall-grid">${cards}</div>`}</section>`;
  }).join('');
  const orphan=custom.filter(c=>!used.has(c.id));
  const orphanHTML=orphan.length?`<section class="eatshop-group"><h3><span>我的收藏（未分區）</span></h3><div class="gall-grid">${orphan.map(c=>gallCardHTML({...esCardData(c),kind,editId:c.id})).join('')}</div></section>`:'';
  const chips=allEatAreas().map((a,gi)=>({a,gi})).filter(({a})=>items.some(it=>it.area===a)||custom.some(c=>c.area===a)).map(({a,gi})=>`<button type="button" onclick="document.getElementById('eatshop-g${gi}')?.scrollIntoView({behavior:'smooth',block:'start'})">${escHtml(a)}</button>`).join('');
  destroyPlaceMap();
  dayContent.innerHTML=`<button type="button" class="eatshop-mapbtn" onclick="setActiveDay('map')"><img src="images/nav-route.webp" alt=""><span><b>打開吃逛地圖</b><small>看位置、距離、吃完順路逛哪裡</small></span><em>›</em></button>${chips?`<div class="eatshop-chips">${chips}</div>`:''}
    ${sections||emptyArtHTML('目前沒有候選項目。')}${orphanHTML}
    <div class="edit-only eatshop-add"><button type="button" onclick="addEatShop('${kind}')">＋ 新增我的${isEat?'私房餐廳':'逛街地點'}</button><button type="button" onclick="addEatArea()">＋ 新增區域</button></div>
    ${removedEatShopHTML(kind)}
    <div class="end-mama">${mamaBtnHTML('list-'+kind,'wide')}<small>放不進任何店家的資訊，記在這裡</small></div>`;
}
/* v76：吃逛地圖獨立成一個晶片，不用再從吃·京都滑很久 */
function renderPlaceMapView(){
  destroyPlaceMap();
  dayContent.innerHTML=placeMapHTML();
  initPlaceMap();
}
function openPlaceOnMap(key,pick){
  mapUI.sel=key;mapUI.area='';mapUI.focusSel=true;
  const o=placeByKey(key);
  if(o&&mapUI.show!=='all'&&mapUI.show!==o.kind)mapUI.show='all';
  if(typeof closeSpotDetail==='function')closeSpotDetail();
  activeDay='map';renderDayChips();renderDayContent();
  if(pick)setTimeout(()=>placePickFor(key),200);
  setTimeout(()=>document.querySelector('.pm-card')?.scrollIntoView({behavior:'smooth',block:'start'}),60);
}
/* 詳情頁：沿用景點卡的完整功能（評論與資訊、上傳照片、修正導航、MaMa…） */
function openSpotDetail(key){
  if(document.getElementById('spot-card-'+key)&&!document.getElementById('spotDetailSheet')){
    const p=planOf(key);if(p!=null){jumpToSearchResult(p,key,'more');return;}
  }
  if(!spotByKey(key))return;
  window._detailKey=key;renderSpotDetail(true);
}
function renderSpotDetail(fresh){
  const key=window._detailKey;if(!key)return;
  const spot=spotByKey(key);if(!spot){closeSpotDetail();return;}
  let wrap=document.getElementById('spotDetailSheet');
  const prevScroll=wrap?(wrap.querySelector('.detail-body')||{}).scrollTop||0:0;
  if(!wrap){wrap=document.createElement('div');wrap.id='spotDetailSheet';wrap.className='detail-sheet';document.body.appendChild(wrap);document.body.classList.add('detail-open');}
  const p=planOf(key);
  const name=currentFieldValue(key,'name',spot.name)||spot.name;
  const card=spotCardHTML(spot,key,false,null,null,null).replace('class="sub-spot-card','class="sub-spot-card open');
  wrap.innerHTML=`<div class="detail-top"><button type="button" class="detail-back" onclick="closeSpotDetail()">‹ 返回</button><div class="detail-title">${escHtml(name)}</div></div>
    <div class="detail-body"><div class="detail-plan"><div><small>排入行程</small><b>${p!=null?`D${days[p].dayNum}・${days[p].date}（週${days[p].weekday}）`:'尚未排入'}</b></div><button type="button" onclick="openPlanModal('${jsQuote(key)}')">${p!=null?'改日期':'選擇日期'}</button></div>${card}</div>`;
  const body=wrap.querySelector('.detail-body');if(body&&!fresh)body.scrollTop=prevScroll;
}
function closeSpotDetail(){
  document.getElementById('spotDetailSheet')?.remove();window._detailKey=null;document.body.classList.remove('detail-open');
}
/* 每天的「逛吃」分頁：今天已排入 + 已收藏但還沒排入的候選 */
function dayEatPanelHTML(i){
  const master=[...collectEatShop('eat').map(o=>({...o,kind:'eat'})),...collectEatShop('shop').map(o=>({...o,kind:'shop'}))];
  const customs=eatShopStore.map(c=>({...esCardData(c),kind:c.kind,editId:null}));
  const all=[...master,...customs];
  const planned=all.filter(o=>planOf(o.key)===i);
  const own=collectSpots((s,di,key)=>di===i&&(s.cat==='food'||s.cat==='shopping')&&!isMasterKey(key)&&marksFor(key).fav).map(o=>({...o,kind:o.cat==='shopping'?'shop':'eat'}));
  const cand=all.filter(o=>marksFor(o.key).fav&&planOf(o.key)!==i);
  const grid=list=>`<div class="gall-grid">${list.map(o=>gallCardHTML({...o,planDay:i})).join('')}</div>`;
  const sec=(t,list,empty)=>`<h4 class="dp-sub">${t}</h4>${list.length?grid(list):`<div class="dp-empty">${empty}</div>`}`;
  return `<div class="day-panel"><div class="dp-title"><span>今天的逛吃</span></div>
    ${sec('今天已排入',[...planned,...own],'還沒有排入。到「吃·京都」「逛·京都」挑好，按「排入日期」。')}
    ${cand.length?sec('已收藏，尚未排入今天',cand,''):''}
    <div class="dp-two"><button type="button" onclick="setActiveDay('eat')">看全部 吃·京都</button><button type="button" onclick="setActiveDay('shop')">看全部 逛·京都</button></div></div>`;
}

/* ---------- 購物清單：一個品項一張卡、多圖左右滑、說明文字在下方 ---------- */
function shopCardHTML(it,i){
  const imgs=shopImgs(it),meta=SHOP_CATS[it.cat||'supermarket']||SHOP_CATS.supermarket;
  const many=imgs.length>1;
  const slides=imgs.length?imgs.map(src=>`<div class="shop-car-slide" data-src="${escAttr(src)}" onclick="openAttachModal(this.dataset.src)"><img src="${escAttr(src)}" alt="${escAttr(it.name)}" loading="lazy" draggable="false"></div>`).join(''):`<div class="shop-car-slide ph"><img src="${NAV_IC.shopping}" alt=""></div>`;
  return `<article class="shop-card ${it.checked?'is-done':''}" data-shop="${i}"><div class="shop-car"><div class="shop-car-track">${slides}</div>${many?`<button type="button" class="shop-car-nav prev" onclick="shopCarMove(${i},-1)" aria-label="上一張">‹</button><button type="button" class="shop-car-nav next" onclick="shopCarMove(${i},1)" aria-label="下一張">›</button><div class="shop-car-dots">${imgs.map((_,k)=>`<i class="${k===0?'on':''}"></i>`).join('')}</div><span class="shop-car-count">1 / ${imgs.length}</span>`:''}<span class="shop-cat-tag" style="background:${meta.color}">${escHtml(meta.label.replace(/^\S+\s*/,''))}</span></div><div class="shop-card-body"><label class="shop-card-title"><input type="checkbox" ${it.checked?'checked':''} onchange="toggleShop(${i})"><span>${escHtml(it.name)}</span><em>× ${Number(it.qty)||1}</em></label>${it.location?`<p class="shop-card-note">${escHtml(it.location)}</p>`:''}</div></article>`;
}
function shopCarMove(i,dir){
  const t=document.querySelector(`.shop-card[data-shop="${i}"] .shop-car-track`);if(!t)return;
  t.scrollBy({left:dir*t.clientWidth,behavior:'smooth'});
}
function bindShopCarousels(root){
  root.querySelectorAll('.shop-car-track').forEach(t=>{
    const car=t.parentElement,dots=car.querySelectorAll('.shop-car-dots i'),cnt=car.querySelector('.shop-car-count');
    if(!dots.length)return;
    t.addEventListener('scroll',()=>{
      const k=Math.round(t.scrollLeft/Math.max(1,t.clientWidth));
      dots.forEach((d,x)=>d.classList.toggle('on',x===k));
      if(cnt)cnt.textContent=`${k+1} / ${dots.length}`;
    },{passive:true});
  });
}
function setShopFilter(f){window._shopFilter=f;renderShopList();}
function shopGalleryHTML(){
  const filter=window._shopFilter||'all';
  const counts={all:shopData.length};Object.keys(SHOP_CATS).forEach(k=>counts[k]=shopData.filter(x=>(x.cat||'supermarket')===k).length);
  const chips=[['all','全部'],...Object.keys(SHOP_CATS).map(k=>[k,SHOP_CATS[k].label.replace(/^\S+\s*/,'')])].filter(([k])=>k==='all'||counts[k]>0).map(([k,l])=>`<button type="button" class="${filter===k?'on':''}" onclick="setShopFilter('${k}')">${escHtml(l)}<b>${counts[k]}</b></button>`).join('');
  const list=shopData.map((it,i)=>({it,i})).filter(x=>filter==='all'||(x.it.cat||'supermarket')===filter);
  const done=list.filter(x=>x.it.checked).length;
  if(!shopData.length)return '<div class="empty-art"><img src="images/other-3.webp" alt="" loading="lazy"><p>購物清單還是空的。<br>切到編輯模式新增項目與照片。</p></div>';
  return `<div class="shop-filter">${chips}</div><div class="shop-progress">已買 ${done} / ${list.length}</div><div class="shop-cards">${list.map(x=>shopCardHTML(x.it,x.i)).join('')}</div>`;
}
function shopItemEditHTML(it,i){
  const imgs=shopImgs(it);
  const photosHTML=imgs.length?`<div class="shop-photo-row">${imgs.map((src,pi)=>`<div class="shop-photo"><img src="${escAttr(src)}" data-src="${escAttr(src)}" onclick="openAttachModal(this.dataset.src)"><button onclick="removeShopImg(${i},${pi})">✕</button></div>`).join('')}</div>`:'';
  return `<div class="pack-item shop-item ${it.checked?'checked':''}"><input type="checkbox" ${it.checked?'checked':''} onchange="toggleShop(${i})"><div class="name shop-item-title">${escHtml(it.name)}</div><div class="qty"><button onclick="document.getElementById('shopFile-${i}').click()" class="camera-btn">照片</button><button onclick="changeShopQty(${i},-1)">－</button><span>${Number(it.qty)||1}</span><button onclick="changeShopQty(${i},1)">＋</button></div><button class="pack-edit-btn" onclick="editShopItem(${i})" title="修改名稱、分類與說明">✎</button><button class="del" onclick="delShop(${i})">✕</button><input type="file" id="shopFile-${i}" accept="image/*" multiple style="display:none" onchange="handleShopPhoto(event, ${i})"><div class="shop-extra"><textarea rows="2" placeholder="說明：品牌、規格、想買的店…（旅行模式會顯示在圖片下方）" onchange="setShopLocation(${i}, this.value)">${escHtml(it.location||'')}</textarea></div>${photosHTML}</div>`;
}
function renderShopList(){
  const wrap=document.getElementById('shopListWrap');if(!wrap)return;
  const edit=Object.keys(SHOP_CATS).map(catKey=>{
    const meta=SHOP_CATS[catKey];
    const entries=shopData.map((it,i)=>({it,i})).filter(x=>(x.it.cat||'supermarket')===catKey);
    const isOpen=listSectionOpen.shop[catKey]===true;
    const done=entries.filter(x=>x.it.checked).length;
    const itemsHTML=entries.length?entries.map(({it,i})=>shopItemEditHTML(it,i)).join(''):'<div class="empty compact">此清單目前沒有項目。</div>';
    return `<section class="checklist-group shop-group shop-${catKey}"><button class="checklist-group-head" onclick="toggleListSection('shop','${catKey}')" aria-expanded="${isOpen}"><span>${meta.label}</span><small>${done}/${entries.length}</small><b>${isOpen?'⌃':'⌄'}</b></button><div class="checklist-group-body ${isOpen?'open':''}">${itemsHTML}</div></section>`;
  }).join('');
  const addRow=`<div class="add-row shop-add-row"><select id="newShopCat" class="pill-select">${Object.keys(SHOP_CATS).map(k=>`<option value="${k}">${SHOP_CATS[k].label}</option>`).join('')}</select><input type="text" id="newShopItem" placeholder="新增購物項目..." onkeydown="if(event.key==='Enter')addShopItem()"><button onclick="addShopItem()">＋</button></div>`;
  const scroll=window.scrollY;
  wrap.innerHTML=`<div class="shop-edit-wrap">${edit}${addRow}</div><div class="shop-gallery-wrap">${shopGalleryHTML()}</div>`;
  bindShopCarousels(wrap);
  if(Math.abs(window.scrollY-scroll)>2)window.scrollTo({top:scroll,behavior:'auto'});
}

/* ---------- 天氣：每個地點可展開／收合 ---------- */
function weatherToggle(k,open){const s=window._weatherOpen||(window._weatherOpen=new Set());if(open)s.add(k);else s.delete(k);}
function weatherExpandAll(open){
  window._weatherOpen=new Set(open?Object.keys(CITIES):[]);
  document.querySelectorAll('#liveWeatherList details.wc-details').forEach(d=>{d.open=open;});
}

/* ---------- 離線：把所有圖片存到這台裝置（換版本也不會被清掉） ---------- */
const IMAGE_CACHE_NAME='kyoto-images-persist';
function collectAllImageUrls(){
  const set=new Set();
  const isImg=v=>typeof v==='string'&&/^https?:\/\//i.test(v);
  const walk=v=>{if(!v)return;if(isImg(v)){set.add(v);return;}if(Array.isArray(v))v.forEach(walk);else if(typeof v==='object')Object.values(v).forEach(walk);};
  days.forEach(d=>[...(d.spots||[]),...(d.moreSpots||[])].forEach(s=>{if(isImg(s.img))set.add(s.img);}));
  [photoStore,coverStore,routeMapStore,foliageMapStore,transportExtrasStore].forEach(walk);
  (customSpotsStore&&Object.values(customSpotsStore)||[]).forEach(arr=>(arr||[]).forEach(s=>{if(s&&isImg(s.img))set.add(s.img);}));
  shopData.forEach(it=>walk([it.img,it.imgs]));
  rulesData.forEach(r=>walk(r.img));docsData.forEach(d=>walk(d.img));
  surprisesData.forEach(x=>walk(x.img));
  return [...set];
}
const precacheState={done:0,failed:0,total:0,running:false};
async function offlineImageStatus(){
  const urls=collectAllImageUrls();
  if(!window.caches)return {cached:0,total:urls.length,supported:false};
  const c=await caches.open(IMAGE_CACHE_NAME);let cached=0;
  for(const u of urls){if(await c.match(u))cached++;}
  return {cached,total:urls.length,supported:true};
}
async function startOfflinePrecache(manual){
  if(!navigator.serviceWorker||!navigator.serviceWorker.controller){if(manual)alert('離線功能需要「重新整理一次」後才會啟用。請重新整理再試。');return;}
  if(!navigator.onLine){if(manual)alert('目前離線，無法下載。');return;}
  const urls=collectAllImageUrls();
  precacheState.running=true;precacheState.done=0;precacheState.failed=0;precacheState.total=urls.length;
  updateOfflineRow();
  navigator.serviceWorker.controller.postMessage({type:'PRECACHE_IMAGES',urls});
}
async function updateOfflineRow(){
  const el=document.getElementById('offlineStatusRow');if(!el)return;
  if(precacheState.running){el.textContent=`下載中… ${precacheState.done + precacheState.failed} / ${precacheState.total}`;return;}
  const st=await offlineImageStatus();
  el.textContent=st.supported?`圖片已存 ${st.cached} / ${st.total} 張（沒網路也看得到）`:'這個瀏覽器不支援離線圖片';
}
if(navigator.serviceWorker){
  navigator.serviceWorker.addEventListener('message',e=>{
    const d=e.data||{};
    if(d.type==='PRECACHE_PROGRESS'){
      precacheState.done=d.done;precacheState.failed=d.failed;precacheState.total=d.total;
      if(d.done+d.failed>=d.total){precacheState.running=false;try{localStorage.setItem('kyoto_precache_at',String(Date.now()));}catch(_e){}}
      updateOfflineRow();
    }
  });
}
function maybeAutoPrecache(){
  try{
    const last=Number(localStorage.getItem('kyoto_precache_at')||0);
    if(Date.now()-last<20*3600*1000)return;
    if(navigator.connection&&navigator.connection.saveData)return;
    startOfflinePrecache(false);
  }catch(e){}
}
document.addEventListener('DOMContentLoaded',()=>{setTimeout(maybeAutoPrecache,9000);});

/* ---------- 內建景點順序護欄：萬一日後內建行程有調整，先自動備份 ---------- */
function builtinIndex(){
  const idx={};
  days.forEach((d,di)=>{(d.spots||[]).forEach((s,j)=>{idx[`d${di}-m${j}`]=s.name;});(d.moreSpots||[]).forEach((s,j)=>{idx[`d${di}-s${j}`]=s.name;});});
  return idx;
}
function checkBuiltinIndex(){
  try{
    const now=builtinIndex(),raw=localStorage.getItem('kyoto_builtin_index_v1');
    if(raw){
      const old=JSON.parse(raw);let changed=0;
      Object.keys(old).forEach(k=>{if(now[k]!==old[k])changed++;});
      if(changed){try{saveSnapshot('內建行程調整前備份（'+changed+' 處）',true);}catch(e){}window._builtinChanged=changed;}
    }
    localStorage.setItem('kyoto_builtin_index_v1',JSON.stringify(now));
  }catch(e){}
}
checkBuiltinIndex();

/* =====================================================================
   v54：照片管理（封面／展開大圖／新增／刪除）、住宿空白卡、天氣整齊、小驚喜分類、紅葉地圖主次
   ===================================================================== */
let detailCoverStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_detail_covers'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
let hiddenOrigStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_hidden_orig'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistDetailCovers(){safeSetItem('kyoto_detail_covers',detailCoverStore);}
function persistHiddenOrig(){safeSetItem('kyoto_hidden_orig',hiddenOrigStore);}

/* 一個景點可用的照片：原圖（可隱藏）＋你上傳的照片 */
function spotPhotoList(idx,spot){
  const list=[];
  if(spot&&spot.img&&!hiddenOrigStore[idx])list.push({url:spot.img,kind:'orig'});
  (photoStore[idx]||[]).forEach((u,i)=>list.push({url:u,kind:'user',i}));
  return list;
}
function pickPhotoBySel(sel,idx,spot){
  if(sel==null)return null;
  const list=spotPhotoList(idx,spot);
  if(sel==='original')return list.find(p=>p.kind==='orig')?spot.img:null;
  if(typeof sel==='number'){const p=list.find(x=>x.kind==='user'&&x.i===sel);return p?p.url:null;}
  if(typeof sel==='string'){const p=list.find(x=>x.url===sel);return p?p.url:null;}
  return null;
}
function coverUrlFor(idx,spot){
  const l=spotPhotoList(idx,spot);
  return pickPhotoBySel(coverStore[idx],idx,spot)||(l[0]&&l[0].url)||'';
}
function detailUrlFor(idx,spot){
  return pickPhotoBySel(detailCoverStore[idx],idx,spot)||coverUrlFor(idx,spot);
}
function spotCoverFor(key,spot){return coverUrlFor(key,spot)||'';}
function reopenCard(idx){setTimeout(()=>{const card=document.getElementById('spot-card-'+idx);if(card){card.classList.add('open');openSpotCardKeys.add(String(idx));}},50);}
function selValueFor(p){return p.kind==='orig'?'original':p.url;}
function setCoverPhoto(key,sel){coverStore[key]=sel;persistCover();renderDayContent();reopenCard(key);}
function setDetailPhoto(key,sel){detailCoverStore[key]=sel;persistDetailCovers();renderDayContent();reopenCard(key);}
function hideOrigPhoto(idx){
  const prev={hidden:hiddenOrigStore[idx],cover:coverStore[idx],big:detailCoverStore[idx]};
  hiddenOrigStore[idx]=1;
  if(coverStore[idx]==='original')delete coverStore[idx];
  if(detailCoverStore[idx]==='original')delete detailCoverStore[idx];
  persistHiddenOrig();persistCover();persistDetailCovers();renderDayContent();reopenCard(idx);
  offerUndo('已隱藏原圖',()=>{if(prev.hidden===undefined)delete hiddenOrigStore[idx];else hiddenOrigStore[idx]=prev.hidden;if(prev.cover!==undefined)coverStore[idx]=prev.cover;if(prev.big!==undefined)detailCoverStore[idx]=prev.big;persistHiddenOrig();persistCover();persistDetailCovers();renderDayContent();reopenCard(idx);});
}
function restoreOrigPhoto(e,idx){if(e)e.stopPropagation();delete hiddenOrigStore[idx];persistHiddenOrig();renderDayContent();reopenCard(idx);}
function pmAct(e,idx,i,act){
  if(e)e.stopPropagation();
  const spot=spotByKey(idx)||{};
  const p=spotPhotoList(idx,spot)[i];if(!p)return;
  if(act==='cover')return setCoverPhoto(idx,selValueFor(p));
  if(act==='big')return setDetailPhoto(idx,selValueFor(p));
  if(act==='pos')return openPhotoPosEditor(e,{dataset:{src:p.url}});
  if(act==='del')return p.kind==='orig'?hideOrigPhoto(idx):removePhoto(e,idx,p.i);
  if(act==='left')return movePhoto(e,idx,p.i,-1);
  if(act==='right')return movePhoto(e,idx,p.i,1);
}
function photoManagerHTML(idx,spot){
  const list=spotPhotoList(idx,spot);
  const hidden=!!(spot&&spot.img&&hiddenOrigStore[idx]);
  if(!list.length&&!hidden)return '';
  const cover=coverUrlFor(idx,spot),big=detailUrlFor(idx,spot),q=jsQuote(idx);
  const userCount=list.filter(p=>p.kind==='user').length;
  const tiles=list.map((p,i)=>{
    const isC=p.url===cover,isB=p.url===big;
    const mv=(p.kind==='user'&&userCount>1)?`<div class="pm-order edit-only">${p.i>0?`<button type="button" onclick="pmAct(event,'${q}',${i},'left')">◀ 往前</button>`:''}${p.i<userCount-1?`<button type="button" onclick="pmAct(event,'${q}',${i},'right')">往後 ▶</button>`:''}</div>`:'';
    return `<div class="pm-tile ${isC?'is-cover':''}"><div class="pm-img" data-src="${escAttr(p.url)}" onclick="event.stopPropagation();openAttachModal(this.dataset.src)"><img src="${escAttr(p.url)}"${photoPosAttr(p.url)} alt="" loading="lazy" onerror="imageErrorFallback(this)">${isC?'<span class="pm-b c">封面</span>':''}${isB?'<span class="pm-b b">大圖</span>':''}${p.kind==='orig'?'<span class="pm-b o">原圖</span>':''}</div>${mv}<div class="pm-btns edit-only"><button type="button" class="${isC?'on':''}" onclick="pmAct(event,'${q}',${i},'cover')">封面</button><button type="button" class="${isB?'on':''}" onclick="pmAct(event,'${q}',${i},'big')">大圖</button><button type="button" onclick="pmAct(event,'${q}',${i},'pos')">位置</button><button type="button" class="del" onclick="pmAct(event,'${q}',${i},'del')">${p.kind==='orig'?'隱藏':'刪除'}</button></div></div>`;
  }).join('');
  const add=`<button type="button" class="pm-add edit-only" onclick="event.stopPropagation();document.getElementById('file-${escAttr(idx)}').click()">＋ 新增照片</button>`;
  return `<div class="pm" onclick="event.stopPropagation()"><div class="pm-head"><b>照片（${list.length}）</b><span class="pm-hint edit-only">「封面」＝卡片縮圖，「大圖」＝展開後最上方的圖</span>${hidden?`<button type="button" class="pm-restore edit-only" onclick="restoreOrigPhoto(event,'${q}')">還原原圖</button>`:''}</div><div class="pm-grid">${tiles}${add}</div></div>`;
}
function removePhoto(e,idx,photoIdx){
  if(e)e.stopPropagation();
  const removed=photoStore[idx].splice(photoIdx,1)[0];
  const oldCover=coverStore[idx],oldBig=detailCoverStore[idx];
  const fix=(store,persist)=>{const sel=store[idx];if(typeof sel==='number'){if(sel===photoIdx)delete store[idx];else if(sel>photoIdx)store[idx]=sel-1;persist();}else if(sel===removed){delete store[idx];persist();}};
  fix(coverStore,persistCover);fix(detailCoverStore,persistDetailCovers);
  persistPhotos();renderDayContent();reopenCard(idx);
  offerUndo('已刪除照片',()=>{if(!photoStore[idx])photoStore[idx]=[];photoStore[idx].splice(photoIdx,0,removed);if(oldCover!==undefined){coverStore[idx]=oldCover;persistCover();}if(oldBig!==undefined){detailCoverStore[idx]=oldBig;persistDetailCovers();}persistPhotos();renderDayContent();reopenCard(idx);});
}
function coverImgHTML(cls,url){return `<img class="${cls}" src="${escAttr(url)}"${photoPosAttr(url)} alt="" loading="lazy" onerror="imageErrorFallback(this)">`;}

/* ---------- 今晚住宿：還沒新增時顯示空白卡，可直接新增，之後自動變成住宿卡 ---------- */
function addStayForDay(dayIdx){
  openFormModal({title:'新增住宿',fields:[{id:'name',label:'住宿名稱',value:'',placeholder:'例：Richmond Hotel 京都站'},{id:'nav',label:'導航位置（地址、Google Maps 網址或關鍵字；留空＝用名稱）',value:''}],saveText:'新增',
    onSave:v=>{
      if(!v.name){alert('請輸入住宿名稱');return false;}
      const g=generateAutoDesc(v.name,'hotel','',null);
      const spot=S(v.name,'hotel',g.short,{fullDesc:g.full,genSource:'offline'});
      if(!customSpotsStore[dayIdx])customSpotsStore[dayIdx]=[];
      customSpotsStore[dayIdx].push(spot);persistCustomSpots();
      if(v.nav){fieldOverrideStore[fieldOverrideKey(`d${dayIdx}-c${customSpotsStore[dayIdx].length-1}`,'mapQuery')]=v.nav;persistFieldOverrides();}
      renderDayContent();updateSpotCount();
    }});
}
function copyPrevStay(dayIdx){
  const prev=dayStays(dayIdx-1);if(!prev.length)return;
  if(!customSpotsStore[dayIdx])customSpotsStore[dayIdx]=[];
  prev.forEach(p=>{
    const src=spotByKey(p.key)||{};
    const spot=S(p.name,'hotel',src.desc||'',{fullDesc:src.fullDesc||'',genSource:'offline'});
    customSpotsStore[dayIdx].push(spot);
    const nk=`d${dayIdx}-c${customSpotsStore[dayIdx].length-1}`;
    if(p.nav&&p.nav!==p.name)fieldOverrideStore[fieldOverrideKey(nk,'mapQuery')]=p.nav;
    HOTEL_AMENITIES.forEach(a=>{const v=currentFieldValue(p.key,'amen_'+a.id,null);if(v)fieldOverrideStore[fieldOverrideKey(nk,'amen_'+a.id)]=v;});
  });
  persistCustomSpots();persistFieldOverrides();renderDayContent();updateSpotCount();
}
function emptyStayCardHTML(dayIdx){
  const last=dayIdx===days.length-1;
  const prev=dayIdx>0?dayStays(dayIdx-1):[];
  return `<div class="stay-quick-card empty"><div class="stay-quick-top"><div class="stay-quick-icon art"><img src="images/deer-sleep.webp" alt="" width="56" height="42"></div><div class="stay-quick-copy"><small>今晚住宿</small><strong>${last?'返程日（不需住宿）':'尚未新增住宿'}</strong></div></div><div class="stay-quick-amen edit-only"><button type="button" class="stay-add" onclick="addStayForDay(${dayIdx})">＋ 新增住宿</button>${prev.length?`<button type="button" class="stay-add ghost" onclick="copyPrevStay(${dayIdx})">沿用前一晚：${escHtml(prev.map(x=>x.name).join('、'))}</button>`:''}</div></div>`;
}

/* ---------- 天氣列：整齊的欄位 ---------- */
/* （樣式在 CSS：名稱 | 圖示 | 溫度＋天氣 | 箭頭） */

/* ---------- 小驚喜：分類權重與「溫柔提醒」 ---------- */
SURPRISE_LABEL.care='溫柔提醒';
const SURPRISE_CARE_SEED=[
  {id:'sd-c01',type:'care',text:'今天走了不少路，記得多喝水，也記得找個地方坐下來休息一下。'},
  {id:'sd-c02',type:'care',text:'行程只是參考，累了就放慢一點，留一點空白也是旅行的一部分。'},
  {id:'sd-c03',type:'care',text:'出門前摸摸口袋：護照、手機、ICOCA，都在嗎？'},
  {id:'sd-c04',type:'care',text:'天氣轉涼，記得圍上圍巾、貼好暖暖包，別讓自己著涼。'},
  {id:'sd-c05',type:'care',text:'在寺院裡放輕腳步、輕聲說話，把安靜留給每一個人。'},
  {id:'sd-c06',type:'care',text:'腳痠的時候，換一雙乾爽的襪子會舒服很多。'},
  {id:'sd-c07',type:'care',text:'拍照時留意身後的人和車，安全比一張好照片更重要。'},
  {id:'sd-c08',type:'care',text:'山路和海邊風大，天黑前先回到溫暖的地方。'},
  {id:'sd-c09',type:'care',text:'今天辛苦了，晚上泡個熱水澡，好好睡一覺。'}
];
SURPRISE_SEED.push(...SURPRISE_CARE_SEED);
function mergeNewSeeds(){
  let seen=[];try{seen=JSON.parse(localStorage.getItem('kyoto_seed_seen_v1'))||[];}catch(e){}
  const ids=new Set(surprisesData.map(x=>x.id));let added=0;
  SURPRISE_SEED.forEach(x=>{if(!seen.includes(x.id)){if(!ids.has(x.id)){surprisesData.push(structuredClone(x));added++;}seen.push(x.id);}});
  try{localStorage.setItem('kyoto_seed_seen_v1',JSON.stringify(seen));}catch(e){}
  if(added)persistSurprises();
}
function pickWeightedType(mode){
  const has=t=>surprisesData.some(x=>x.type===t);
  const w=mode==='more'?{tip:75,joke:25}:{tip:40,care:25,joke:20,photo:15};
  const opts=Object.entries(w).filter(([t])=>has(t));
  if(!opts.length){const any=surprisesData[0];return any?any.type:null;}
  const sum=opts.reduce((a,[,v])=>a+v,0);let r=Math.random()*sum;
  for(const [t,v] of opts){r-=v;if(r<=0)return t;}
  return opts[0][0];
}
function nextSurprise(mode){
  if(!surprisesData.length)return null;
  const acct=accountKey();
  const type=pickWeightedType(mode);
  const ofType=surprisesData.filter(x=>x.type===type);
  let seen=new Set(tipsSeen[acct]||[]);
  let pool=ofType.filter(x=>!seen.has(x.id));
  if(!pool.length){ofType.forEach(x=>seen.delete(x.id));pool=ofType.slice();}   /* 這一類看完一輪才重新開始 */
  const pick=pool[Math.floor(Math.random()*pool.length)];
  seen.add(pick.id);
  tipsSeen[acct]=[...seen];
  safeSetItem('kyoto_tips_seen',tipsSeen);
  return pick;
}
function showSurprise(mode){
  const m=(mode==='more')?'more':'first';
  const item=nextSurprise(m);
  if(!item){alert('還沒有小驚喜內容。請在編輯模式的指南頁新增。');return;}
  closeSurprise();
  const card=document.createElement('div');card.id='surpriseCard';card.className='surprise-card';
  const img=item.img?`<img class="sc-img" src="${escAttr(item.img)}" alt="" loading="lazy">`:'';
  card.innerHTML=`<div class="sc-head"><span class="sc-tag ${item.type}">${SURPRISE_LABEL[item.type]||'小驚喜'}</span><button type="button" class="sc-x" aria-label="關閉">✕</button></div>${(typeof SURPRISE_ART!=='undefined'&&SURPRISE_ART[item.type]&&!item.img)?`<img class="sc-art" src="${SURPRISE_ART[item.type]}" alt="">`:''}${img}${item.text?`<p>${escHtml(item.text)}</p>`:''}<div class="sc-actions"><button type="button" class="sc-more">再來一則</button></div>`;
  document.body.appendChild(card);
  card.querySelector('.sc-x').onclick=closeSurprise;
  card.querySelector('.sc-more').onclick=()=>showSurprise('more');
  requestAnimationFrame(()=>card.classList.add('in'));
  clearTimeout(window._surpriseTimer);window._surpriseTimer=setTimeout(closeSurprise,25000);
}
function surpriseFields(x){
  return [{id:'type',label:'類型',type:'select',value:x.type,options:[{value:'tip',label:'小知識'},{value:'joke',label:'笑話'},{value:'care',label:'溫柔提醒'},{value:'photo',label:'旅程照片'}]},{id:'text',label:'文字（照片可寫一句說明）',type:'textarea',rows:4,value:x.text||''},{id:'file',label:x.img?'更換照片（不選則保留原本的）':'旅程照片（選填）',type:'file'}];
}
function critterTick(){const ok=spawnPeek();critter.timer=setTimeout(critterTick,ok?(90000+Math.random()*60000):15000);}   /* 約每 1.5–2.5 分鐘一次；被擋住時 15 秒後再試 */
function startCritters(){
  if(critter.timer||reducedMotion())return;
  critter.timer=setTimeout(critterTick,25000+Math.random()*20000);                                        /* 開啟後約 25–45 秒第一次 */
}

/* ---------- 紅葉前線地圖：自己決定哪幾張明顯、哪幾張縮小 ---------- */
function foliageIsFeatured(m,i){
  const explicit=foliageMapStore.some(x=>x.featured!==undefined);
  return explicit?!!m.featured:i===0;
}
function toggleFoliageFeatured(i){
  const wasFeat=foliageIsFeatured(foliageMapStore[i],i);
  const states=foliageMapStore.map((m,k)=>foliageIsFeatured(m,k));   /* 先把目前的狀態全部固定下來 */
  foliageMapStore.forEach((m,k)=>{m.featured=states[k];});
  foliageMapStore[i].featured=!wasFeat;
  persistFoliageMaps();renderFoliageMaps();
}
function renderFoliageMaps(){
  const el=document.getElementById('foliageMapGallery');if(!el)return;
  if(!foliageMapStore.length){el.innerHTML='<div class="empty">尚未上傳紅葉前線地圖。</div>';return;}
  const feat=[],rest=[];
  foliageMapStore.forEach((m,i)=>(foliageIsFeatured(m,i)?feat:rest).push({m,i}));
  const actions=i=>`<div class="foliage-map-actions"><button onclick="editFoliageMap(${i})" aria-label="改名">✎</button><button onclick="document.getElementById('foliageReplace-${i}').click()" aria-label="更換">↻</button><button onclick="removeFoliageMap(${i})" aria-label="刪除">✕</button></div><input type="file" id="foliageReplace-${i}" accept="image/*" style="display:none" onchange="replaceFoliageMap(event,${i})">`;
  const big=feat.map(({m,i})=>`<div class="fm-feature"><img src="${escAttr(m.url)}" data-src="${escAttr(m.url)}" onclick="openAttachModal(this.dataset.src)" alt="${escAttr(m.title||'紅葉前線地圖')}"><div class="fm-row"><span class="fm-title">${escHtml(m.title||`紅葉地圖 ${i+1}`)}</span><button type="button" class="fm-feat on" onclick="toggleFoliageFeatured(${i})">改為縮圖</button></div>${actions(i)}</div>`).join('');
  const small=rest.length?`<h4 class="fm-sub">其他地圖（點一下放大）</h4><div class="fm-thumbs">${rest.map(({m,i})=>`<div class="fm-thumb"><img src="${escAttr(m.url)}" data-src="${escAttr(m.url)}" onclick="openAttachModal(this.dataset.src)" alt="${escAttr(m.title||'紅葉前線地圖')}" loading="lazy"><span class="fm-title">${escHtml(m.title||`紅葉地圖 ${i+1}`)}</span><button type="button" class="fm-feat" onclick="toggleFoliageFeatured(${i})">設為明顯</button>${actions(i)}</div>`).join('')}</div>`:'';
  el.innerHTML=big+small;
}
function openAttachModal(src){
  const m=document.getElementById('attachModal'),img=document.getElementById('attachModalImg');
  img.src=src;m.classList.remove('zoomed');img.classList.remove('zoomed');m.classList.add('active');
}
/* 圖片檢視：點圖片放大到細節、再點縮回（用捕獲階段，不受 img 上原有 onclick 影響） */
document.addEventListener('click',e=>{
  const t=e.target;
  if(t&&t.id==='attachModalImg'){const z=!t.classList.contains('zoomed');t.classList.toggle('zoomed',z);document.getElementById('attachModal').classList.toggle('zoomed',z);}
},true);
document.addEventListener('DOMContentLoaded',()=>{mergeNewSeeds();renderSurpriseAdmin();});

/* =====================================================================
   v55：MaMa 標題與可見的編輯／刪除、卡片收合、開啟畫面
   ===================================================================== */
function mamaEntryTitle(e){
  const t=(e.title||'').trim();
  if(t)return t;
  const first=String(e.text||'').split('\n').find(l=>l.trim())||'（無標題）';
  return first.trim().slice(0,48);
}
function openMama(key){
  closeMama(true);
  mamaUI.key=key;mamaUI.editing=null;mamaUI.open=new Set();
  const wrap=document.createElement('div');wrap.id='mamaModal';wrap.className='mama-page';
  const name=markLabel(key);
  wrap.innerHTML=`<div class="mama-top"><button type="button" class="mama-back" data-close>‹ 返回</button><div class="mama-title"><span>MaMa 的筆記</span><b>${escHtml(name)}</b></div></div>
    <div class="mama-body"><div class="mama-compose"><input id="mamaTitleInput" class="mama-title-input" type="text" maxlength="60" placeholder="標題（選填，例如：餐廳心得、交通提醒）"><textarea id="mamaText" rows="6" placeholder="在這裡貼上或輸入資訊（可以整篇部落格文章直接貼上）"></textarea><div class="mama-compose-row"><small id="mamaCount">0 字</small><button type="button" class="mama-cancel" id="mamaCancel" hidden>取消編輯</button><button type="button" class="mama-save" id="mamaSave">儲存</button></div></div><div id="mamaList"></div></div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('mama-open');
  const ta=wrap.querySelector('#mamaText');
  ta.addEventListener('input',()=>{wrap.querySelector('#mamaCount').textContent=ta.value.length.toLocaleString()+' 字';});
  wrap.querySelector('[data-close]').onclick=()=>closeMama();
  wrap.querySelector('#mamaSave').onclick=saveMama;
  wrap.querySelector('#mamaCancel').onclick=resetMamaCompose;
  renderMamaList();
}
function resetMamaCompose(){
  mamaUI.editing=null;
  const ta=document.getElementById('mamaText'),ti=document.getElementById('mamaTitleInput');
  if(ta){ta.value='';ta.dispatchEvent(new Event('input'));}
  if(ti)ti.value='';
  const c=document.getElementById('mamaCancel'),s=document.getElementById('mamaSave');
  if(c)c.hidden=true;if(s)s.textContent='儲存';
  document.querySelector('.mama-compose')?.classList.remove('editing');
}
function renderMamaList(){
  const list=document.getElementById('mamaList');if(!list||!mamaUI.key)return;
  const arr=mamaStore[mamaUI.key]||[];
  if(!arr.length){list.innerHTML=emptyArtHTML('還沒有內容。<br>把想記的資訊貼在上面，按「儲存」。');return;}
  list.innerHTML=arr.slice().reverse().map(e=>{
    const open=mamaUI.open.has(e.id);
    const when=e.at?new Date(e.at).toLocaleString('zh-TW',{hour12:false,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    const editing=mamaUI.editing===e.id;
    return `<article class="mama-entry ${open?'open':''} ${editing?'is-editing':''}"><div class="me-top"><button type="button" class="mama-entry-head" data-toggle="${e.id}"><span class="me-title">${escHtml(mamaEntryTitle(e))}</span><span class="me-meta">${when}${e.edited?'・已編輯':''}・${(e.text||'').length.toLocaleString()} 字</span></button><div class="me-acts"><button type="button" data-edit="${e.id}">編輯</button><button type="button" class="del" data-del="${e.id}">刪除</button></div></div>${open?`<div class="mama-entry-text">${linkifyText(e.text)}</div>`:''}</article>`;
  }).join('');
  list.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>{const id=b.dataset.toggle;mamaUI.open.has(id)?mamaUI.open.delete(id):mamaUI.open.add(id);renderMamaList();});
  list.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{
    const e=(mamaStore[mamaUI.key]||[]).find(x=>x.id===b.dataset.edit);if(!e)return;
    mamaUI.editing=e.id;
    const ta=document.getElementById('mamaText'),ti=document.getElementById('mamaTitleInput');
    ta.value=e.text||'';ta.dispatchEvent(new Event('input'));ti.value=e.title||'';
    document.getElementById('mamaCancel').hidden=false;document.getElementById('mamaSave').textContent='儲存修改';
    document.querySelector('.mama-compose')?.classList.add('editing');
    renderMamaList();
    ti.scrollIntoView({behavior:'smooth',block:'center'});ta.focus();
  });
  list.querySelectorAll('[data-del]').forEach(b=>b.onclick=()=>deleteMamaEntry(b.dataset.del));
}
function saveMama(){
  const ta=document.getElementById('mamaText'),ti=document.getElementById('mamaTitleInput');
  const text=ta.value.replace(/\r\n/g,'\n').trim(),title=(ti?ti.value:'').trim();
  if(!text){alert('請先輸入或貼上內容。');return;}
  const key=mamaUI.key;const arr=mamaStore[key]=mamaStore[key]||[];
  if(mamaUI.editing){const e=arr.find(x=>x.id===mamaUI.editing);if(e){e.text=text;e.title=title;e.edited=1;e.editedAt=new Date().toISOString();}}
  else{arr.push({id:newItemId('mm'),title,text,at:new Date().toISOString()});}
  const ok=persistMama();
  if(ok===false)return;
  resetMamaCompose();
  renderMamaList();refreshMamaButtons(key);
}

/* ---------- 卡片收合：展開後標題列會黏在畫面上方，另外卡片最下方也有「收合」鈕 ---------- */
function collapseBtnHTML(idx){return `<button type="button" class="collapse-btn" onclick="event.stopPropagation();toggleSpotDetails('${jsQuote(idx)}')">收合 ▲</button>`;}
function toggleSpotDetails(key){
  const card=document.getElementById('spot-card-'+key);
  if(!card)return;
  const willOpen=!card.classList.contains('open');
  card.classList.toggle('open',willOpen);
  if(willOpen)openSpotCardKeys.add(String(key));else openSpotCardKeys.delete(String(key));
  if(!willOpen){
    /* 收合後若卡片標題已經被捲到畫面上方，就把它帶回畫面，不必再往上找 */
    const top=card.getBoundingClientRect().top;
    if(top<0)window.scrollTo({top:Math.max(0,window.scrollY+top-8),behavior:'auto'});
  }
}

/* ---------- 開啟畫面：用標頭插圖與網站字體（安裝成 App 時才顯示） ---------- */
/* 開場動畫：只在符合 show-splash 條件（安裝成 App 後開啟，或 ?splash=1）時，
   且這個瀏覽階段（session）還沒播過，才播放；不會擋住頁面本身的資料請求。 */
(function(){
  if(!document.documentElement.classList.contains('show-splash'))return;
  const go=()=>{
    if(!window.KyotoSplash)return;
    if(sessionStorage.getItem('kyotoSplashSeen'))return;
    try{sessionStorage.setItem('kyotoSplashSeen','1');}catch(e){}
    KyotoSplash.play('random');
  };
  if(document.readyState==='complete')go();else window.addEventListener('load',go);
})();

/* =====================================================================
   v56：訂位連結、營業時間、照片縮圖＋大圖檢視、交通新增／刪除／圖片、修正導航視窗、新插圖
   ===================================================================== */
const ART={lying:'images/deer-lying.webp',suitcase:'images/deer-suitcase.webp',photo:'images/deer-photo.webp',heart:'images/deer-heart.webp',rain:'images/deer-rain.webp',search:'images/deer-search.webp',car:'images/deer-car.webp',sleep:'images/deer-sleep.webp'};
function emptyArtHTML(text,art){return `<div class="empty-art"><img src="${art||ART.lying}" alt="" loading="lazy"><p>${text}</p></div>`;}

/* ---------- 網址整理 ---------- */
function normalizeUrl(v){
  v=String(v||'').trim();if(!v)return '';
  if(/^https?:\/\//i.test(v))return v;
  if(/^[\w-]+(\.[\w-]+)+(\/|\?|#|$)/.test(v))return 'https://'+v;
  return '';
}

/* ---------- 修正導航：貼 Google 地圖網址、地址或座標 ---------- */
function openNavFixModal(idx){
  const orig=(window._spotFieldOriginals||{})[idx]||{};
  const sp=spotByKey(idx)||{};
  const name=currentFieldValue(idx,'name',orig.name||sp.name||'')||'';
  const cur=currentFieldValue(idx,'mapQuery',null)||'';
  const key=fieldOverrideKey(idx,'mapQuery');
  const finish=()=>{persistFieldOverrides();safeRenderDayContent();reopenCard(idx);};
  openFormModal({title:'修正導航'+(name?'：'+name:''),
    fields:[{id:'q',label:'貼上 Google 地圖網址（地圖 App：點店家 →「分享」→「複製連結」），也可以貼地址或座標；留空＝用名稱搜尋',type:'textarea',rows:3,value:cur,placeholder:'例：https://maps.app.goo.gl/xxxx　或　京都市東山區清水 1-294'}],
    saveText:'儲存',
    onSave:v=>{
      let q=v.q.replace(/\s+/g,' ').trim();
      if(q&&!/^https?:\/\//i.test(q)){const u=normalizeUrl(q);if(u&&/maps|goo\.gl|google/i.test(q))q=u;}
      fieldOverrideStore[key]=q||null;finish();
    },
    onDelete:cur?()=>{fieldOverrideStore[key]=null;finish();}:null});
  const wrap=document.getElementById('formModal');
  if(wrap){
    const link=document.createElement('a');link.className='nav-test';link.target='_blank';link.rel='noopener';link.textContent='用這個位置開啟 Google 地圖（測試）↗';
    const ta=wrap.querySelector('[data-f=q]');
    const upd=()=>{link.href=mapsLink(ta.value.trim()||name||cur);};upd();ta.addEventListener('input',upd);
    wrap.querySelector('.spot-edit-modal-body').appendChild(link);
  }
}

/* ---------- 訂位連結（吃） ---------- */
function resvUrl(key){return normalizeUrl(currentFieldValue(key,'resv',null)||'');}
function editResvLink(key){
  const sp=spotByKey(key)||{};
  const name=currentFieldValue(key,'name',sp.name||'')||'';
  const cur=currentFieldValue(key,'resv',null)||'';
  const k=fieldOverrideKey(key,'resv');
  const done=()=>{persistFieldOverrides();safeRenderDayContent();reopenCard(key);if(document.getElementById('spotDetailSheet'))renderSpotDetail(false);};
  openFormModal({title:'訂位連結'+(name?'：'+name:''),fields:[{id:'url',label:'訂位網址（Tabelog、Google 地圖、店家官網、預約系統…）',value:cur,placeholder:'https://…'}],saveText:'儲存',
    onSave:v=>{const u=normalizeUrl(v.url);if(v.url&&!u){alert('請貼上網址（以 https:// 開頭）');return false;}fieldOverrideStore[k]=u||null;done();},
    onDelete:cur?()=>{fieldOverrideStore[k]=null;done();}:null});
}
function resvButtonsHTML(idx,spot){
  if(!spot||spot.cat!=='food')return '';
  const u=resvUrl(idx);
  return (u?`<a class="btn btn-resv" href="${escAttr(u)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">訂位</a>`:'')+`<button type="button" class="btn btn-photo edit-only" onclick="event.stopPropagation();editResvLink('${jsQuote(idx)}')">${u?'改訂位連結':'＋ 訂位連結'}</button>`;
}

/* ---------- 吃·逛京都卡片：營業時間直接顯示、訂位連結 ---------- */
function gallCardHTML(o){
  const ph=o.kind==='shop'?NAV_IC.shopping:NAV_IC.food;
  const cover=o.img?`<img src="${escAttr(o.img)}"${photoPosAttr(o.img)} loading="lazy" alt="" onerror="this.onerror=null;this.src='${ph}';this.className='ph';this.removeAttribute('style')">`:`<img class="ph" src="${ph}" alt="">`;
  const p=planOf(o.key);
  const planTag=p!=null?`<span class="gall-day">排入 D${days[p].dayNum}</span>`:(o.editId?'<span class="gall-day mine">我的</span>':'');
  const q=jsQuote(o.key);
  const hrs=o.hours||currentFieldValue(o.key,'hours',null)||'';
  const hoursHTML=hrs?`<div class="gall-hours"><b>營業</b><span>${escHtml(hrs)}</span></div>`:`<button type="button" class="gall-hours-add edit-only" onclick="editSpotField(event,'${q}','hours','營業／開放時間')">＋ 營業時間</button>`;
  const rurl=o.kind==='eat'?resvUrl(o.key):'';
  const resv=o.kind==='eat'?(rurl?`<a class="resv" href="${escAttr(rurl)}" target="_blank" rel="noopener">訂位</a>`:'')+`<button type="button" class="edit-only wide" onclick="editResvLink('${q}')">${rurl?'改訂位連結':'＋ 訂位連結'}</button>`:'';
  const hasPos=!!placePos(o.key,o.name).pos;
  const placeBtns=(hasPos?`<button type="button" class="pmb" onclick="openPlaceOnMap('${q}')">地圖</button>`:'')+`<button type="button" class="pmb edit-only" onclick="openPlaceOnMap('${q}',true)">${hasPos?'改位置':'標位置'}</button>`;
  let planBtn='';
  if(o.planDay!=null)planBtn=(p===o.planDay)?`<button type="button" class="on" onclick="unplanItem('${q}')">移出今天</button>`:`<button type="button" class="pri" onclick="planTodayQuick('${q}',${o.planDay})">排入今天</button>`;
  else planBtn=`<button type="button" class="${p!=null?'on':'pri'}" onclick="openPlanModal('${q}')">${p!=null?'改日期':'排入日期'}</button>`;
  const edit=o.editId?`<button type="button" class="edit-only" onclick="editEatShop('${o.editId}')">修改</button><button type="button" class="edit-only" onclick="deleteEatShop('${o.editId}')">刪除</button>`:(o.areaKey?`<button type="button" class="edit-only" onclick="editEatArea('${o.areaKey}')">區域</button>`:'');
  return `<article class="gall-card"><div class="gall-img" onclick="openSpotDetail('${q}')">${cover}${favBtnHTML(o.key,'on-cover')}${planTag}</div><div class="gall-body"><strong>${escHtml(o.name)}${statusChipHTML(o.key)}</strong>${bookPeekHTML(o.key)}${hoursHTML}${o.desc?`<p>${escHtml(o.desc)}</p>`:''}<div class="gall-actions"><a href="${escAttr(mapsLink(o.nav))}" target="_blank" rel="noopener">導航</a><button type="button" onclick="openSpotDetail('${q}')">詳情</button>${placeBtns}${resv}${planBtn}${edit}</div></div></article>`;
}
/* ---------- 照片：大圖＋縮圖列（點縮圖換大圖，可左右切換），管理按鈕在編輯模式 ---------- */
function photoViewerHTML(idx,spot){
  const list=spotPhotoList(idx,spot);
  if(!list.length)return `<div class="pm-empty edit-only"><img src="${ART.photo}" alt=""><span>還沒有照片，按下方「上傳照片」新增</span></div>`;
  const big=detailUrlFor(idx,spot),many=list.length>1;
  const cur=Math.max(0,list.findIndex(p=>p.url===big));
  return `<div class="pv"><div class="pv-main"><img class="detail-cover" src="${escAttr(big)}"${photoPosAttr(big)} alt="" loading="lazy" onclick="openAttachModal(this.src)" onerror="imageErrorFallback(this)">${many?`<button type="button" class="pv-nav prev" onclick="pvStep(event,this,-1)" aria-label="上一張">‹</button><button type="button" class="pv-nav next" onclick="pvStep(event,this,1)" aria-label="下一張">›</button><span class="pv-count">${cur+1} / ${list.length}</span>`:''}</div>${many?`<div class="pv-strip">${list.map(p=>`<button type="button" class="pv-th ${p.url===big?'on':''}" data-src="${escAttr(p.url)}" onclick="pvShow(event,this)"><img src="${escAttr(p.url)}"${photoPosAttr(p.url)} alt="" loading="lazy"></button>`).join('')}</div>`:''}</div>`;
}
function pvShow(e,btn){
  if(e)e.stopPropagation();
  const pv=btn.closest('.pv');if(!pv)return;
  const img=pv.querySelector('.detail-cover'),ths=[...pv.querySelectorAll('.pv-th')];
  img.src=btn.dataset.src;
  const pos=photoPosStore[btn.dataset.src];
  img.style.cssText=pos?`object-fit:${pos.fit==='contain'?'contain':'cover'};object-position:${Number(pos.x)||50}% ${Number(pos.y)||50}%;`:'';
  ths.forEach(b=>b.classList.toggle('on',b===btn));
  const c=pv.querySelector('.pv-count');if(c)c.textContent=`${ths.indexOf(btn)+1} / ${ths.length}`;
  try{btn.scrollIntoView({block:'nearest',inline:'center'});}catch(_e){}
}
function pvStep(e,el,d){
  e.stopPropagation();
  const pv=el.closest('.pv'),ths=[...pv.querySelectorAll('.pv-th')];
  let k=ths.findIndex(b=>b.classList.contains('on'));k=(k+d+ths.length)%ths.length;pvShow(null,ths[k]);
}

/* ---------- 每日「交通」：不再有交通摘要；可新增步驟、刪除、加文字與圖片 ---------- */
let transportCustomStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_transport_custom'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistTransportCustom(){safeSetItem('kyoto_transport_custom',transportCustomStore);}
function customTransportHTML(dayIdx){
  const list=transportCustomStore[dayIdx]||[];
  if(!list.length)return '';
  return `<h4 class="tp-sub">我新增的交通</h4><div class="transport-steps">${list.map((r,i)=>`<div class="transport-step"><span class="transport-step-no">${i+1}</span><div class="transport-step-main"><div class="transport-points"><strong>${escHtml(r.from||'')}</strong><span>→</span><strong>${escHtml(r.to||'')}</strong></div><div class="transport-meta"><b>${escHtml(r.mode||'')}</b>${r.time?`<span>${escHtml(r.time)}</span>`:''}</div>${r.note?`<small>${escHtml(r.note)}</small>`:''}<div class="edit-only tp-step-actions"><button type="button" onclick="editCustomTransport(${dayIdx},'${r.id}')">修改</button><button type="button" onclick="deleteCustomTransport(${dayIdx},'${r.id}')">刪除</button></div>${transportSegmentExtrasHTML(dayIdx,'custom-'+r.id)}</div></div>`).join('')}</div>`;
}
function transportStepFields(r){return [{id:'from',label:'起點',value:r.from||''},{id:'to',label:'終點',value:r.to||''},{id:'mode',label:'交通方式／路線',value:r.mode||'',placeholder:'例：JR 奈良線、計程車、步行'},{id:'time',label:'預估時間',value:r.time||'',placeholder:'例：約 30 分鐘'},{id:'note',label:'備註',type:'textarea',rows:3,value:r.note||''}];}
function addTransportStep(dayIdx){
  const r={id:newItemId('ts'),from:'',to:'',mode:'',time:'',note:''};
  openFormModal({title:`新增交通（D${days[dayIdx].dayNum}）`,fields:transportStepFields(r),saveText:'新增',onSave:v=>{if(!v.from&&!v.to&&!v.mode){alert('請至少填寫起點、終點或交通方式');return false;}Object.assign(r,v);(transportCustomStore[dayIdx]=transportCustomStore[dayIdx]||[]).push(r);persistTransportCustom();renderDayContent();}});
}
function editCustomTransport(dayIdx,id){
  const r=(transportCustomStore[dayIdx]||[]).find(x=>x.id===id);if(!r)return;
  openFormModal({title:'修改交通',fields:transportStepFields(r),onSave:v=>{Object.assign(r,v);persistTransportCustom();renderDayContent();},onDelete:()=>deleteCustomTransport(dayIdx,id,true)});
}
function deleteCustomTransport(dayIdx,id,skip){
  if(!skip&&!confirm('確定刪除這個交通步驟？（5 秒內可復原）'))return;
  const arr=transportCustomStore[dayIdx]||[],i=arr.findIndex(x=>x.id===id);if(i<0)return;
  const removed=arr.splice(i,1)[0];if(!arr.length)delete transportCustomStore[dayIdx];
  persistTransportCustom();renderDayContent();
  offerUndo('已刪除交通步驟',()=>{(transportCustomStore[dayIdx]=transportCustomStore[dayIdx]||[]).splice(Math.min(i,(transportCustomStore[dayIdx]||[]).length),0,removed);persistTransportCustom();renderDayContent();});
}
/* v81：每段交通直接「導航到目的地」；搭計程車的段落多一個「給司機看」大字卡 */
function tpDestination(dayIdx,toText,isLast){
  const raw=String(toText||'').trim();
  const core=raw.replace(/[（(][^）)]*[）)]/g,'').trim();
  if(/飯店|住宿|旅館/.test(core)){
    /* 一天最後一段「回飯店」＝今晚住的；白天中途「回飯店」（例如回去拿行李）＝昨晚住的那間 */
    const tonight=dayStays(dayIdx)[0],lastNight=dayIdx>0?dayStays(dayIdx-1)[0]:null;
    const st=isLast?(tonight||lastNight):(lastNight||tonight);
    if(st)return {name:st.name,nav:st.nav};
  }
  if(!core||/還車點|取車點/.test(core))return null;
  const list=[...getNaturalList(dayIdx,'main'),...getNaturalList(dayIdx,'life')];
  const hit=list.find(o=>{const n=currentFieldValue(o.key,'name',o.spot.name)||o.spot.name;return n===core||n.startsWith(core)||core.startsWith(n);});
  if(hit){const n=currentFieldValue(hit.key,'name',hit.spot.name)||hit.spot.name;return {name:n,nav:currentFieldValue(hit.key,'mapQuery',null)||hit.spot.mapQuery||n};}
  return {name:core,nav:core};
}
function tpTravelMode(mode){
  const m=String(mode||'');
  if(/步行|🚶/.test(m))return 'walking';
  if(/計程車|自駕|開車|🚕|🚗|🚙/.test(m))return 'driving';
  return 'transit';
}
function tpDirLink(nav,travelmode){
  const v=String(nav||'').trim();
  if(/^https?:\/\//i.test(v))return v;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(/^[-+]?\d/.test(v)?v:v+' Japan')}&travelmode=${travelmode}`;
}
function tpGoButtonsHTML(dayIdx,r,isLast){
  if(/漂流|🚣|遊船/.test(String(r.mode||'')))return ''; /* 坐船本身就是交通，不需要導航 */
  const dest=r.nav?{name:String(r.to).replace(/[（(][^）)]*[）)]/g,'').trim(),nav:r.nav}:tpDestination(dayIdx,r.to,isLast);if(!dest)return '';
  const tm=tpTravelMode(r.mode);
  const taxi=/計程車|🚕/.test(String(r.mode||''));
  return `<div class="tp-go"><a href="${escAttr(tpDirLink(dest.nav,tm))}" target="_blank" rel="noopener">導航到 ${escHtml(dest.name)}</a>${taxi?`<button type="button" data-name="${escAttr(dest.name)}" data-nav="${escAttr(dest.nav)}" onclick="showDriverCard(this.dataset.name,this.dataset.nav)">給司機看</button>`:''}</div>`;
}
/* v83：給司機看的日文資料（日文名稱、地址、在哪裡下車）。可在編輯模式修改，修改會同步給家人。
   地址只放有確認過的；不確定的就不寫，避免讓司機開錯地方。 */
const DRIVER_INFO={
  '永觀堂':{ja:'永観堂会館（永観堂）',addr:'京都市左京区永観堂町48',drop:'永観堂会館の前で降ろしてください。',dropZh:'在永觀堂會館前下車，工作人員會在那裡等候（08:00 開始，最晚 08:30 入場）。'},
  '真如堂':{ja:'真如堂（真正極楽寺）',drop:'できるだけ真如堂の門の近くまでお願いします。',dropZh:'上坡路段，請司機盡量開到寺門口附近。'},
  '金戒光明寺':{ja:'金戒光明寺（くろ谷さん）'},
  '東福寺':{ja:'東福寺',addr:'京都市東山区本町15丁目778',drop:'夜間特別拝観の受付（門の前）で降ろしてください。',dropZh:'接待地點在東福寺「草坂門」前，工作人員會在那裡等候（17:30 開始，最晚 19:00 入場）。'},
  '三千院＋大原散步':{ja:'三千院（大原）',drop:'三千院の参道入口（大原バス停の近く）までお願いします。',dropZh:'到三千院參道入口（大原巴士站附近），之後步行上去。'},
  '出町柳':{ja:'出町柳駅（叡山電車）',drop:'叡山電車の出町柳駅の前で降ろしてください。',dropZh:'在叡山電車出町柳站前下車。'},
  '詩仙堂':{ja:'詩仙堂（一乗寺）',drop:'詩仙堂の入口の近くまでお願いします。道が狭ければ手前で大丈夫です。',dropZh:'到詩仙堂入口附近；巷子太窄的話在前面下車也可以。'},
  '京都站':{ja:'京都駅 八条口',drop:'京都駅の八条口（新幹線側）で降ろしてください。',dropZh:'在京都站八條口（新幹線那一側）下車，離 JR 奈良線月台較近。'},
  '西本願寺':{ja:'西本願寺',drop:'堀川通り沿いの御影堂門の前で降ろしてください。',dropZh:'在堀川通旁的御影堂門前下車。'},
  '京都御苑':{ja:'京都御苑 堺町御門',drop:'丸太町通り側の堺町御門の前でお願いします。',dropZh:'在丸太町通那一側的堺町御門前下車。'},
  '下鴨神社＋糺之森':{ja:'下鴨神社（賀茂御祖神社）',drop:'糺の森の南側、表参道の入口でお願いします。',dropZh:'在糺之森南側、表參道入口下車。'},
  'Daiwa Roynet Hotel 烏丸四條':{ja:'ダイワロイネットホテル京都四条烏丸',addr:'京都市下京区烏丸通仏光寺下る大政所町678',drop:'ホテルの正面入口までお願いします。',dropZh:'到飯店正門口。'},
  'Richmond Hotel 京都站':{ja:'リッチモンドホテル プレミア京都駅前',addr:'京都市下京区北不動堂町565-3',drop:'ホテルの正面入口までお願いします。',dropZh:'到飯店正門口。'},
  'Daiwa Roynet Hotel 奈良':{ja:'ダイワロイネットホテル奈良',drop:'JR奈良駅の近くです。ホテルの正面入口までお願いします。',dropZh:'在 JR 奈良站附近，到飯店正門口。'}
};
const DRIVER_FIELDS=['ja','addr','drop','dropZh'];
function driverInfo(name){
  const base=DRIVER_INFO[name]||{};const key='drv:'+name,out={};
  DRIVER_FIELDS.forEach(f=>{const v=currentFieldValue(key,f,base[f]||null);if(v)out[f]=v;});
  return out;
}
function showDriverCard(name,nav){
  document.getElementById('driverCard')?.remove();
  const info=driverInfo(name);
  const el=document.createElement('div');el.id='driverCard';el.className='driver-card';
  el.innerHTML=`<div class="driver-card-inner">
    <p class="driver-ja">ここまでお願いします</p><p class="driver-zh">（請載我到這裡）</p>
    <div class="driver-name${String(info.ja||name).length>8?' long':''}">${escHtml(info.ja||name)}</div>${info.ja&&info.ja!==name?`<div class="driver-name-zh">${escHtml(name)}</div>`:''}
    ${info.addr?`<div class="driver-addr"><small>住所</small>${escHtml(info.addr)}</div>`:''}
    ${info.drop?`<div class="driver-drop"><small>降りる場所</small><b>${escHtml(info.drop)}</b>${info.dropZh?`<span>${escHtml(info.dropZh)}</span>`:''}</div>`:''}
    <a class="driver-map" href="${escAttr(mapsLink(nav))}" target="_blank" rel="noopener">打開地圖給司機看</a>
    <button type="button" class="driver-edit edit-only">修改日文名稱／下車地點</button>
    <button type="button" class="driver-close">關閉</button></div>`;
  el.querySelector('.driver-close').onclick=()=>el.remove();
  el.querySelector('.driver-edit').onclick=()=>{el.remove();editDriverInfo(name,nav);};
  el.addEventListener('click',e=>{if(e.target===el)el.remove();});
  document.body.appendChild(el);
}
function editDriverInfo(name,nav){
  const info=driverInfo(name),key='drv:'+name;
  openFormModal({title:'給司機看：'+name,fields:[
    {id:'ja',label:'日文名稱（司機看的大字）',value:info.ja||'',placeholder:'例：永観堂（禅林寺）'},
    {id:'addr',label:'日文地址（選填）',value:info.addr||''},
    {id:'drop',label:'在哪裡下車（日文，給司機看）',type:'textarea',rows:2,value:info.drop||'',placeholder:'例：総門の前で降ろしてください。'},
    {id:'dropZh',label:'在哪裡下車（中文，給自己看）',type:'textarea',rows:2,value:info.dropZh||''}],saveText:'儲存',
    onSave:v=>{DRIVER_FIELDS.forEach(f=>{const fk=fieldOverrideKey(key,f);if(v[f])fieldOverrideStore[fk]=v[f];else fieldOverrideStore[fk]='';});persistFieldOverrides();showDriverCard(name,nav);}});
}
function transportAddBarHTML(dayIdx){
  return `<div class="tp-add edit-only"><button type="button" onclick="addTransportStep(${dayIdx})">＋ 新增交通步驟</button></div>${transportSegmentExtrasHTML(dayIdx,'panel')}`;
}

/* ---------- 新插圖用在合適的地方 ---------- */
const SURPRISE_ART={tip:ART.search,joke:ART.photo,care:ART.heart};
(function extendArt(){
  CRITTER_IMGS.push(ART.suitcase,ART.photo,ART.heart,ART.rain,ART.search,ART.car);
})();

/* 每日「天氣提示條」左側圖示：原本直接顯示系統 emoji（尤其船槳／茶杯等圖示很花俏、跟手繪插畫風格不搭），
   改成統一風格的線條小圖示，顏色跟其他圖示一致。 */
const DAY_ICON_PATHS={
  '\ud83c\udf41':'<path d="M12 2c.8 2 2 3.1 3.6 3.6-1 .9-1.6 1.9-1.8 3 1.7-.3 3-.1 4.2.7-1.4 1-2 2.2-2 3.7 1.7 0 3 .6 4 2-1.6.9-3.1.9-4.6.1.3 1.6 0 3-1 4.3-1-.9-1.6-1.9-1.8-3.1-.6 1.1-.5 2.3.1 3.7-1.7-.2-2.9-1-3.7-2.4-.4 1.4-1.3 2.3-2.8 2.8.2-1.6.9-2.8 2.1-3.7-1.6-.1-2.9.4-4 1.6-.4-1.7.1-3.1 1.4-4.3-1.6-.3-3.1.1-4.4 1.1.2-1.8 1.2-3 3-3.7-1-.9-2.3-1.2-3.9-.9 1-1.4 2.4-2.1 4.2-2C9.8 5.5 10.8 4 12 2z" fill="currentColor" stroke="none"/><path d="M12 11v9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  '\ud83c\udf42':'<path d="M12 2c.8 2 2 3.1 3.6 3.6-1 .9-1.6 1.9-1.8 3 1.7-.3 3-.1 4.2.7-1.4 1-2 2.2-2 3.7 1.7 0 3 .6 4 2-1.6.9-3.1.9-4.6.1.3 1.6 0 3-1 4.3-1-.9-1.6-1.9-1.8-3.1-.6 1.1-.5 2.3.1 3.7-1.7-.2-2.9-1-3.7-2.4-.4 1.4-1.3 2.3-2.8 2.8.2-1.6.9-2.8 2.1-3.7-1.6-.1-2.9.4-4 1.6-.4-1.7.1-3.1 1.4-4.3-1.6-.3-3.1.1-4.4 1.1.2-1.8 1.2-3 3-3.7-1-.9-2.3-1.2-3.9-.9 1-1.4 2.4-2.1 4.2-2C9.8 5.5 10.8 4 12 2z" fill="currentColor" stroke="none" opacity=".82"/><path d="M12 11v9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  '\ud83c\udf75':'<path d="M4 9h13v2a6.5 6.5 0 0 1-6.5 6.5H10A6 6 0 0 1 4 11.5V9z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M17 10h1.5a2.3 2.3 0 0 1 0 4.6H17" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 3.5c.6.8.6 1.4 0 2.2M11.3 3.5c.6.8.6 1.4 0 2.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M3.5 19.5h15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  '\ud83d\udea3':'<path d="M4.5 12.5h15l-2.3 4.3a2 2 0 0 1-1.8 1.1H8.6a2 2 0 0 1-1.8-1.1z" fill="currentColor" stroke="none"/><path d="M9.3 12.5V4M9.3 4l2.4 1.5M9.3 4 6.9 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M3 19.3c1.6 1 3.2 1 4.8 0 1.6-1 3.2-1 4.8 0 1.6 1 3.2 1 4.8 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" opacity=".55"/>',
  '\ud83c\udf0a':'<path d="M2 13.5c1.6 1.4 3.2 1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M2 17.8c1.6 1.4 3.2 1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0 1.6-1.4 3.2-1.4 4.8 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity=".5"/>',
  '\ud83d\ude97':'<path d="M4 16.5V13l1.6-4.2A2 2 0 0 1 7.5 7.5h9a2 2 0 0 1 1.9 1.3L20 13v3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 13h16" stroke="currentColor" stroke-width="1.6"/><circle cx="7.5" cy="16.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="16.5" cy="16.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  '\ud83c\udf09':'<path d="M3 17.5c4-9 14-9 18 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M3 17.5v-9M21 17.5v-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M6.5 17.5v-6M12 17.5v-7.6M17.5 17.5v-6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  '\u2693':'<circle cx="12" cy="5.2" r="1.7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M12 7v13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M7 9.5h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M5 14c0 3.5 3 6 7 6s7-2.5 7-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  '\u2708\ufe0f':'<path d="M12 2.5c.7 0 1.2.6 1.2 1.4v6l6.8 4v2l-6.8-2v3.8l2 1.6v1.5l-3.2-1-3.2 1v-1.5l2-1.6v-3.8l-6.8 2v-2l6.8-4v-6c0-.8.5-1.4 1.2-1.4z" fill="currentColor" stroke="none"/>'
};
function dayIconSVG(emoji){
  const d=DAY_ICON_PATHS[emoji];
  if(!d)return escHtml(emoji||'');
  return `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">${d}</svg>`;
}

/* 每日交通提示條的圖示：改用你提供的主題插畫（依當天路線挑選），沒有對應插畫的日子維持線條小圖示。 */
const DAY_ICON_IMG={
  0:'images/day3-higashiyama.webp',   /* 飛機＋京都塔：抵達日 */
  1:'images/day2-northern-maples.webp',
  2:'images/day1-arrival.webp',       /* 鳥居＋紅葉：東山 */
  3:'images/day4-uji-nara.webp',
  4:'images/day5-hozugawa.webp',
  5:'images/day6-ayabe.webp',
  6:'images/day7-coast.webp',
  7:'images/day8-amanohashidate.webp',
  8:'images/day9-maizuru.webp',
  9:'images/day10-departure.webp'
};
function dayIconHTML(dayIdx,emoji){
  const img=DAY_ICON_IMG[dayIdx];
  if(img)return `<img src="${img}" alt="" loading="lazy">`;
  return dayIconSVG(emoji);
}


/* =====================================================================
   v73：評論與資訊多行編輯、吃逛自訂區域、副景點、天氣分區＋降雨提醒
   ===================================================================== */
/* ---------- 評論與資訊：大的多行編輯視窗（原本是手機內建的單行輸入框，很難改） ---------- */
function editBuiltInInfo(key){
  const fallback=window._spotCustomInfoOriginals[key]||null;
  const current=currentBuiltInInfo(key,fallback);
  openFormModal({title:'修改評論與資訊',fields:[{id:'t',label:'內容（可以換行、貼上長文字）',type:'textarea',rows:12,value:String(current==null?'':current).replace(/<br\s*\/?>/gi,'\n')}],saveText:'儲存',
    onSave:v=>{infoOverrideStore[key]=v.t.trim()||null;persistInfoOverrides();renderDayContent();reopenCard(key);},
    onDelete:()=>{deleteBuiltInInfo(key);}});
}
function editNote(key,noteIdx){
  if(!notesStore[key]||typeof notesStore[key][noteIdx]==='undefined')return;
  openFormModal({title:'修改評論與資訊',fields:[{id:'t',label:'內容（可以換行、貼上長文字）',type:'textarea',rows:12,value:notesStore[key][noteIdx]}],saveText:'儲存',
    onSave:v=>{if(!v.t){alert('內容不能是空的；要刪掉請按「刪除」。');return false;}notesStore[key][noteIdx]=v.t;persistNotes();renderDayContent();reopenCard(key);},
    onDelete:()=>{deleteNote(key,noteIdx);}});
}

/* ---------- 吃·逛京都：自訂區域 ---------- */
function addEatArea(){
  openFormModal({title:'新增區域',fields:[{id:'name',label:'區域名稱（例如：嵐山、祇園、錦市場）',value:''}],saveText:'新增',
    onSave:v=>{
      if(!v.name){alert('請輸入區域名稱');return false;}
      if(allEatAreas().includes(v.name)){alert('已經有同名的區域了');return false;}
      eatAreaCustom.push(v.name);persistEatAreaCustom();
      if(v.origin){AREA_ORIGIN[v.name]=v.origin;const o=readAreaOrigins();o[v.name]=v.origin;try{localStorage.setItem('kyoto_area_origin',JSON.stringify(o));}catch(e){}}
      safeRenderDayContent();
    }});
}
function readAreaOrigins(){try{return JSON.parse(localStorage.getItem('kyoto_area_origin'))||{};}catch(e){return {};}}
Object.assign(AREA_ORIGIN,readAreaOrigins());
function renameEatArea(name){
  openFormModal({title:'區域改名',fields:[{id:'name',label:'新的區域名稱',value:name}],saveText:'儲存',
    onSave:v=>{
      if(!v.name){alert('請輸入名稱');return false;}
      if(v.name!==name&&allEatAreas().includes(v.name)){alert('已經有同名的區域了');return false;}
      eatAreaCustom=eatAreaCustom.map(x=>x===name?v.name:x);persistEatAreaCustom();
      if(eatAreaOrder.includes(name)){eatAreaOrder=eatAreaOrder.map(x=>x===name?v.name:x);persistEatAreaOrder();}
      Object.keys(eatAreaStore).forEach(k=>{if(eatAreaStore[k]===name)eatAreaStore[k]=v.name;});persistEatArea();
      eatShopStore.forEach(c=>{if(c.area===name)c.area=v.name;});persistEatShop();
      if(AREA_ORIGIN[name]){AREA_ORIGIN[v.name]=AREA_ORIGIN[name];delete AREA_ORIGIN[name];}
      safeRenderDayContent();
    }});
}
function deleteEatArea(name){
  if(!confirm(`刪除「${name}」這個區域？裡面的項目不會被刪掉，會移到「未分區」。`))return;
  eatAreaCustom=eatAreaCustom.filter(x=>x!==name);persistEatAreaCustom();
  safeRenderDayContent();
}

/* ---------- 天氣：依分區顯示 ---------- */
const CITY_GROUPS=[{label:'京都市區',keys:['Kyoto','Ohara','Kurama','Arashiyama','Uji']},{label:'奈良',keys:['Nara']},{label:'龜岡・丹後・舞鶴',keys:['Kameoka','Kyotango','Amanohashidate','Maizuru']}];
function weatherSkeletonHTML(){
  return CITY_GROUPS.map(g=>`<h4 class="wc-group">${g.label}</h4>`+g.keys.map(k=>`<div class="weather-day" id="live-${k}"><div class="date" style="width:auto; text-align:left;"><b style="font-size:12.5px;">${CITIES[k].label}</b></div><div class="mid"><div class="out">讀取中...</div></div></div>`).join('')).join('');
}

/* ---------- 降雨提醒（Open-Meteo 預報；未來 16 天內的行程日、以及接下來幾小時） ---------- */
const RAIN_CACHE_KEY='kyoto_rain_v1';
let rainCache=(()=>{try{return JSON.parse(localStorage.getItem(RAIN_CACHE_KEY))||{};}catch(e){return {};}})();
function tokyoNowHour(){return new Date(Date.now()+9*3600*1000).toISOString().slice(0,13);}   /* YYYY-MM-DDTHH（日本時間） */
async function fetchRainFor(k,force){
  if(!navigator.onLine)return false;
  const c=rainCache[k];if(!force&&c&&Date.now()-c.at<20*60*1000)return false;
  const {lat,lon}=CITIES[k];
  try{
    const r=await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=precipitation_probability,precipitation&daily=precipitation_probability_max,precipitation_sum&forecast_days=16&timezone=Asia%2FTokyo`);
    if(!r.ok)throw new Error('HTTP '+r.status);
    const d=await r.json();
    const now=tokyoNowHour();let i0=(d.hourly.time||[]).findIndex(t=>t.slice(0,13)>=now);if(i0<0)i0=0;
    rainCache[k]={at:Date.now(),hourly:{time:d.hourly.time.slice(i0,i0+48),prob:(d.hourly.precipitation_probability||[]).slice(i0,i0+48),mm:(d.hourly.precipitation||[]).slice(i0,i0+48)},daily:{time:d.daily.time,prob:d.daily.precipitation_probability_max||[],mm:d.daily.precipitation_sum||[]}};
    try{localStorage.setItem(RAIN_CACHE_KEY,JSON.stringify(rainCache));}catch(e){}
    return true;
  }catch(e){return false;}
}
async function prefetchRain(force){
  const keys=Object.keys(CITIES);
  const res=await Promise.all(keys.map(k=>fetchRainFor(k,force)));
  if(res.some(Boolean))onRainUpdated();
}
function onRainUpdated(){
  try{renderDayChips();}catch(e){}
  try{renderRainBanner();}catch(e){}
  try{const slot=document.getElementById('dayRainSlot');if(slot&&typeof activeDay==='number')slot.innerHTML=dayRainBannerHTML(activeDay);}catch(e){}
  try{Object.keys(CITIES).forEach(k=>{if(liveWeatherCache[k]&&liveWeatherCache[k].data&&document.getElementById('live-'+k))renderOneLiveCity(k);});}catch(e){}
}
function rainSoon(k,hours){
  const c=rainCache[k];if(!c||!c.hourly)return null;
  const now=tokyoNowHour();const h=c.hourly;let best=null;
  for(let i=0;i<h.time.length;i++){
    if(h.time[i].slice(0,13)<now)continue;
    const ahead=Math.round((Date.parse(h.time[i].slice(0,13)+':00:00Z')-Date.parse(now+':00:00Z'))/3600000);
    if(ahead>=hours)break;
    const p=Number(h.prob[i]||0),mm=Number(h.mm[i]||0);
    if(p>=50||mm>=0.3){if(!best||ahead<best.ahead)best={ahead,prob:p,mm};else{best.prob=Math.max(best.prob,p);best.mm+=mm;}}
  }
  return best;
}
function dailyRain(k,iso){
  const c=rainCache[k];if(!c||!c.daily)return null;
  const i=c.daily.time.indexOf(iso);if(i<0)return null;
  return {prob:Number(c.daily.prob[i]||0),mm:Number(c.daily.mm[i]||0)};
}
function dayISO(dayIdx){const d=days[dayIdx];const m=String(d.date).match(/(\d+)\/(\d+)/);return m?`2026-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}`:'';}
function dayRainInfo(dayIdx){
  const iso=dayISO(dayIdx);let best=null;
  (DAY_CITIES[dayIdx]||[]).forEach(k=>{const r=dailyRain(k,iso);if(r&&(!best||r.prob>best.prob))best={...r,city:CITIES[k].label};});
  return best;
}
function dayRainy(i){try{const r=dayRainInfo(i);return !!(r&&r.prob>=50);}catch(e){return false;}}
const RAIN_ICON='<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3C9 7.5 6.5 10.3 6.5 13.5a5.5 5.5 0 0 0 11 0C17.5 10.3 15 7.5 12 3z" fill="#4a90d9"/><path d="M9.6 14.2a2.4 2.4 0 0 0 2 2.2" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/></svg>';
/* v105：每日頁的降雨提醒改成精簡、醒目的一條（大大的機率＋一句話） */
function dayRainBannerHTML(dayIdx){
  const r=dayRainInfo(dayIdx);
  const soon=[];
  if(typeof tripTodayIndex==='function'&&tripTodayIndex()===dayIdx){
    (DAY_CITIES[dayIdx]||[]).forEach(k=>{const s=rainSoon(k,6);if(s)soon.push(`${escHtml(CITIES[k].label)} ${s.ahead<=0?'現在或馬上':s.ahead+' 小時後'}可能下雨（${Math.round(s.prob)}%）`);});
  }
  const hi=r&&r.prob>=50,mid=r&&r.prob>=30&&!hi;
  if(!hi&&!mid&&!soon.length)return '';
  const pct=r&&(hi||mid)?Math.round(r.prob):(soon.length?null:0);
  const title=hi?'這天會下雨':mid?'可能下雨':'等一下可能下雨';
  const tip=hi?'帶雨具、穿防滑鞋':mid?'包包放一把折疊傘':'';
  const where=r&&(hi||mid)?escHtml(r.city):'';
  return `<div class="rain-banner day ${hi||soon.length?'hi':'mid'}" role="note"><span class="rb-pct">☔${pct!=null?`<b>${pct}%</b>`:''}</span><div class="rb-text"><b>${title}</b>${where||tip?`<span>${[where,tip].filter(Boolean).join('・')}</span>`:''}${soon.length?`<small>${soon.join('；')}</small>`:''}</div></div>`;
}
function ensureRainForDay(dayIdx){
  const keys=DAY_CITIES[dayIdx]||[];
  Promise.all(keys.map(k=>fetchRainFor(k,false))).then(r=>{if(r.some(Boolean))onRainUpdated();}).catch(()=>{});
}
function rainLineHTML(k){
  const s=rainSoon(k,12);
  if(!rainCache[k])return '';
  if(s)return `<div class="wc-rain on">${RAIN_ICON}<span>${s.ahead<=0?'現在或馬上':s.ahead+' 小時後'}可能下雨（機率約 ${Math.round(s.prob)}%）</span></div>`;
  return `<div class="wc-rain">${RAIN_ICON}<span>未來 12 小時降雨機率低</span></div>`;
}
function renderRainBanner(){
  const box=document.getElementById('rainAlertBox');if(!box)return;
  const rows=[];
  const byTime={};
  Object.keys(CITIES).forEach(k=>{const s=rainSoon(k,12);if(s){const key=s.ahead+'|'+Math.round(s.prob/10);(byTime[key]=byTime[key]||{s,names:[]}).names.push(CITIES[k].label);}});
  Object.values(byTime).sort((a,b)=>a.s.ahead-b.s.ahead).forEach(g=>rows.push(`<li><b>${g.names.map(escHtml).join('、')}</b>：${g.s.ahead<=0?'現在或馬上':g.s.ahead+' 小時後'}可能下雨（約 ${Math.round(g.s.prob)}%）</li>`));
  const tripRain=days.map((d,i)=>({i,r:dayRainInfo(i)})).filter(x=>x.r&&x.r.prob>=50);
  let html='';
  if(rows.length)html+=`<div class="rain-banner">${RAIN_ICON}<div><b>接下來 12 小時有降雨</b><ul>${rows.join('')}</ul></div></div>`;
  if(tripRain.length)html+=`<div class="rain-banner trip">${RAIN_ICON}<div><b>行程日預報有雨</b><ul>${tripRain.map(x=>`<li>D${days[x.i].dayNum}（${days[x.i].date}）${escHtml(x.r.city)}：降雨機率約 ${Math.round(x.r.prob)}%</li>`).join('')}</ul></div></div>`;
  if(!html&&Object.keys(rainCache).length)html=`<div class="rain-banner ok">${RAIN_ICON}<div><b>降雨提醒</b><p>目前各地接下來 12 小時沒有明顯降雨。出發前 16 天內的行程日預報會自動顯示在這裡。</p></div></div>`;
  box.innerHTML=html;
}
setTimeout(()=>{prefetchRain(false);renderRainBanner();},2500);
window.addEventListener('online',()=>prefetchRain(true));


/* =====================================================================
   v74：副景點——在「三千院＋大原散步」「鞍馬＋貴船」這類景點卡片展開後，
        可再新增景點（例如在鞍馬＋貴船底下新增「貴船神社」）。
   ===================================================================== */
let subSpotStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_sub_spots'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistSubSpots(){safeSetItem('kyoto_sub_spots',subSpotStore);}
function subSpotsFor(key){return Array.isArray(subSpotStore[key])?subSpotStore[key]:[];}
function subSpotFields(r){return [
  {id:'name',label:'副景點名稱（必填）',value:r.name||'',placeholder:'例：貴船神社'},
  {id:'dur',label:'建議停留時間（選填）',value:r.dur||'',placeholder:'例：約 40 分鐘'},
  {id:'note',label:'介紹／備註（選填，可換行）',type:'textarea',rows:6,value:r.note||'',placeholder:'例：水占卜籤要在水裡才會浮出字；本宮到奧宮約 10 分鐘。'},
  {id:'nav',label:'導航位置（選填：Google 地圖網址、地址或座標；留空＝用名稱搜尋）',value:r.nav||''},
  {id:'files',label:(r.imgs&&r.imgs.length?`照片（目前 ${r.imgs.length} 張；選擇的照片會再加上去，可一次選多張）`:'照片（選填，可一次選多張）'),type:'files'}];}
async function uploadSubSpotFiles(files){
  const urls=[];
  for(const f of files||[]){try{urls.push(await uploadMediaFile(f,'sub-spots'));}catch(err){reportUploadError(err);break;}}
  return urls;
}
function subSpotImgsHTML(key,r){
  const imgs=Array.isArray(r.imgs)?r.imgs:[];
  const q=jsQuote(key);
  const th=imgs.map((u,i)=>`<div class="sub2-ph"><img src="${escAttr(u)}" data-src="${escAttr(u)}" alt="" loading="lazy" onclick="event.stopPropagation();openAttachModal(this.dataset.src)"><button type="button" class="edit-only" aria-label="移除這張照片" onclick="event.stopPropagation();removeSubSpotImg('${q}','${r.id}',${i})">✕</button></div>`).join('');
  const add=`<label class="sub2-ph-add edit-only" onclick="event.stopPropagation()">＋ 照片<input type="file" accept="image/*" multiple hidden onchange="addSubSpotImgs(event,'${q}','${r.id}')"></label>`;
  return `<div class="sub2-phs${imgs.length?'':' no-img'}">${th}${add}</div>`;
}
async function addSubSpotImgs(e,key,id){
  const files=[...(e.target.files||[])];e.target.value='';if(!files.length)return;
  updateSyncStatus(null,'saving');
  const urls=await uploadSubSpotFiles(files);if(!urls.length)return;
  const r=subSpotsFor(key).find(x=>x.id===id);if(!r)return;
  r.imgs=[...(Array.isArray(r.imgs)?r.imgs:[]),...urls];persistSubSpots();afterSubSpotChange(key);
}
function removeSubSpotImg(key,id,i){
  const r=subSpotsFor(key).find(x=>x.id===id);if(!r||!Array.isArray(r.imgs))return;
  if(!confirm('移除這張照片？（5 秒內可復原）'))return;
  const removed=r.imgs.splice(i,1)[0];persistSubSpots();afterSubSpotChange(key);
  offerUndo('已移除照片',()=>{const t=subSpotsFor(key).find(x=>x.id===id);if(!t)return;t.imgs=Array.isArray(t.imgs)?t.imgs:[];t.imgs.splice(Math.min(i,t.imgs.length),0,removed);persistSubSpots();afterSubSpotChange(key);});
}
function subSpotsHTML(idx){
  const list=subSpotsFor(idx);
  const q=jsQuote(idx);
  const items=list.map(r=>`<div class="sub2"><div class="sub2-main"><b>${escHtml(r.name)}</b>${r.dur?`<span class="sub2-dur">${escHtml(r.dur)}</span>`:''}${r.note?`<p>${escHtml(r.note)}</p>`:''}${subSpotImgsHTML(idx,r)}</div><div class="sub2-acts"><a class="sub2-nav" href="${escAttr(mapsLink(r.nav||r.name))}" target="_blank" rel="noopener" onclick="event.stopPropagation()">導航</a><span class="edit-only sub2-edit"><button type="button" onclick="event.stopPropagation();editSubSpot('${q}','${r.id}')">編輯</button><button type="button" class="del" onclick="event.stopPropagation();deleteSubSpot('${q}','${r.id}')">刪除</button></span></div></div>`).join('');
  if(!items)return `<div class="subspots edit-only" onclick="event.stopPropagation()"><button type="button" class="subspots-add" onclick="event.stopPropagation();addSubSpot('${q}')">＋ 新增副景點</button></div>`;
  return `<div class="subspots" onclick="event.stopPropagation()"><div class="subspots-head"><b>副景點</b><em>${list.length}</em></div>${items}<button type="button" class="subspots-add edit-only" onclick="event.stopPropagation();addSubSpot('${q}')">＋ 新增副景點</button></div>`;
}
function afterSubSpotChange(key){renderDayContent();reopenCard(key);if(document.getElementById('spotDetailSheet'))renderSpotDetail(false);}
function addSubSpot(key){
  const parent=(spotByKey(key)||{}).name||'';
  openFormModal({title:'新增副景點'+(parent?'：'+parent:''),fields:subSpotFields({}),saveText:'新增',
    onSave:v=>{
      if(!v.name){alert('請輸入副景點名稱');return false;}
      return (async()=>{
        const imgs=v.files&&v.files.length?await uploadSubSpotFiles(v.files):[];
        (subSpotStore[key]=subSpotStore[key]||[]).push({id:newItemId('ss'),name:v.name,dur:v.dur,note:v.note,nav:v.nav,imgs});
        persistSubSpots();afterSubSpotChange(key);
      })();
    }});
}
function editSubSpot(key,id){
  const r=subSpotsFor(key).find(x=>x.id===id);if(!r)return;
  openFormModal({title:'編輯副景點',fields:subSpotFields(r),saveText:'儲存',
    onSave:v=>{if(!v.name){alert('名稱不能是空的');return false;}
      return (async()=>{
        const add=v.files&&v.files.length?await uploadSubSpotFiles(v.files):[];
        const cur=subSpotsFor(key).find(x=>x.id===id)||r;
        Object.assign(cur,{name:v.name,dur:v.dur,note:v.note,nav:v.nav,imgs:[...(Array.isArray(cur.imgs)?cur.imgs:[]),...add]});persistSubSpots();afterSubSpotChange(key);
      })();},
    onDelete:()=>deleteSubSpot(key,id,true)});
}
function deleteSubSpot(key,id,skipConfirm){
  const arr=subSpotsFor(key),i=arr.findIndex(x=>x.id===id);if(i<0)return;
  if(!skipConfirm&&!confirm(`刪除副景點「${arr[i].name}」？（5 秒內可復原）`))return;
  const removed=arr.splice(i,1)[0];if(!arr.length)delete subSpotStore[key];
  persistSubSpots();afterSubSpotChange(key);
  offerUndo('已刪除副景點',()=>{(subSpotStore[key]=subSpotStore[key]||[]).splice(Math.min(i,(subSpotStore[key]||[]).length),0,removed);persistSubSpots();afterSubSpotChange(key);});
}

/* =====================================================================
   v75：吃·京都／逛·京都 地圖 —— 標出每個點的位置，看彼此距離、吃完順便逛哪
   ===================================================================== */
/* 約略位置（內建的知名店家／商場，位置是估的，請在編輯模式拖曳校正；你校正過就以你的為準） */
const PLACE_SEED={
  '京豆富不二乃':[34.98570,135.75890],
  '新風館＋LE LABO':[35.01190,135.75930],
  'BAL':[35.01025,135.76905],
  'Kyoto LOFT':[35.01010,135.76880],
  'KIDDY LAND':[35.00540,135.76850],
  'SOU・SOU 一条街':[35.00745,135.76815],
  '祇園辻利':[35.00455,135.77348],
  'イノダコーヒ本店':[35.00835,135.76200]
};
const AREA_POINTS={'京都站周邊':[34.98586,135.75877],'烏丸四條':[35.00355,135.75985],'三條河原町':[35.00935,135.76880]};
let placePosStore=(()=>{try{const v=JSON.parse(localStorage.getItem('kyoto_place_pos'));return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch(e){return {};}})();
function persistPlacePos(){safeSetItem('kyoto_place_pos',placePosStore);}
/* 家＝市區兩間飯店。位置依官方地址估算（約略），編輯模式可拖曳校正，校正結果同步給家人 */
const HOMES=[
  {key:'home:richmond',name:'Richmond Hotel 京都站',short:'Richmond 京都站',area:'京都站周邊',pos:[34.98820,135.75590]},
  {key:'home:daiwa',name:'Daiwa Roynet Hotel 烏丸四條',short:'Daiwa Roynet 烏丸四條',area:'烏丸四條',pos:[35.00070,135.75960]}
];
function homeItems(){
  return HOMES.map(h=>{const u=placePosStore[h.key];const ok=u&&isFinite(u.lat)&&isFinite(u.lng);
    return {key:h.key,name:h.name,short:h.short,kind:'home',home:true,area:h.area,nav:h.name,hours:'',pos:ok?{lat:u.lat,lng:u.lng}:{lat:h.pos[0],lng:h.pos[1]},approx:!ok};});
}
const mapUI={map:null,show:'all',sel:null,pick:null,view:null,unlocked:null,big:false,area:'',layer:null,fitNext:true};

function loadLeaflet(){
  if(window.L&&window.L.map)return Promise.resolve(window.L);
  if(window._leafletP)return window._leafletP;
  window._leafletP=new Promise((res,rej)=>{
    if(!document.getElementById('leafletCss')){const l=document.createElement('link');l.id='leafletCss';l.rel='stylesheet';l.href='leaflet.css?v=109';document.head.appendChild(l);}
    const sc=document.createElement('script');sc.src='leaflet.js?v=109';sc.onload=()=>res(window.L);sc.onerror=()=>{window._leafletP=null;rej(new Error('leaflet'));};document.head.appendChild(sc);
  });
  return window._leafletP;
}
/* ---- 座標解析：貼「35.01,135.76」或 Google 地圖網址（@緯度,經度／!3d..!4d..／q=／ll=）都可以 ---- */
function parseLatLng(text){
  const t=decodeURIComponent(String(text||'')).trim();if(!t)return null;
  const ok=(a,b)=>{a=Number(a);b=Number(b);return isFinite(a)&&isFinite(b)&&Math.abs(a)<=90&&Math.abs(b)<=180?{lat:a,lng:b}:null;};
  let m=t.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);if(m)return ok(m[1],m[2]);
  m=t.match(/@(-?\d+\.\d+),\s*(-?\d+\.\d+)/);if(m)return ok(m[1],m[2]);
  m=t.match(/[?&](?:q|ll|query|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/);if(m)return ok(m[1],m[2]);
  m=t.match(/^\s*(-?\d{1,2}\.\d+)\s*[,，\s]\s*(-?\d{1,3}\.\d+)\s*$/);if(m)return ok(m[1],m[2]);
  return null;
}
function distM(a,b){
  const R=6371000,rad=x=>x*Math.PI/180,dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng);
  const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.sqrt(h));
}
function fmtDist(m){return m<1000?`${Math.round(m/10)*10} 公尺`:`${(m/1000).toFixed(1)} 公里`;}
function walkMin(m){return Math.max(1,Math.round(m*1.3/80));}   /* 直線距離 ×1.3 ≈ 實際步行路徑，80 公尺／分 */

function placePos(key,name){
  const u=placePosStore[key];
  if(u&&isFinite(u.lat)&&isFinite(u.lng))return {pos:u,approx:false};
  const sd=PLACE_SEED[name];
  if(sd)return {pos:{lat:sd[0],lng:sd[1]},approx:true};
  return {pos:null,approx:false};
}
function placeItems(kind){
  const base=collectEatShop(kind).map(o=>({key:o.key,name:o.name,kind,area:o.area,hours:o.hours,desc:o.desc,nav:o.nav,custom:false}));
  const cus=eatShopStore.filter(c=>c.kind===kind).map(c=>({...esCardData(c),kind,area:c.area||'',hours:currentFieldValue('es:'+c.id,'hours',null)||'',custom:true,editId:c.id}));
  return [...base,...cus].map(o=>{const p=placePos(o.key,o.name);return {...o,pos:p.pos,approx:p.approx};});
}
function placeAll(){return [...placeItems('eat'),...placeItems('shop')];}
function placeByKey(key){return placeAll().find(o=>o.key===key)||homeItems().find(o=>o.key===key)||null;}
function setPlacePos(key,lat,lng){placePosStore[key]={lat:Math.round(lat*1e6)/1e6,lng:Math.round(lng*1e6)/1e6};persistPlacePos();}
function clearPlacePos(key){delete placePosStore[key];persistPlacePos();}

function destroyPlaceMap(){
  if(mapUI.map){try{const c=mapUI.map.getCenter();mapUI.view={lat:c.lat,lng:c.lng,z:mapUI.map.getZoom()};mapUI.map.remove();}catch(e){}}
  mapUI.map=null;mapUI.layer=null;
}
function kindsShown(){return mapUI.show==='eat'?['eat']:mapUI.show==='shop'?['shop']:['eat','shop'];}
function placeMapHTML(){
  const areas=['全部',...allEatAreas()];
  if(mapUI.unlocked==null)mapUI.unlocked=true; /* v82：手機也預設可以直接用手指拖曳、兩指縮放 */
  const shows=[['all','美食＋逛街'],['eat','只看美食'],['shop','只看逛街']];
  return `<section class="pm-card"><div class="pm-head"><b>吃逛地圖</b><small>點圖釘看距離；「家」是住的飯店</small></div>
  <div class="pm-seg" role="tablist">${shows.map(([k,l])=>`<button type="button" data-show="${k}" class="${mapUI.show===k?'on':''}" onclick="placeMapShow('${k}')">${l}</button>`).join('')}</div>
  <div class="pm-areas">${areas.map(a=>`<button type="button" data-area="${escAttr(a)}" class="${(mapUI.area||'全部')===a?'on':''}" onclick="placeMapArea('${jsQuote(a)}')">${escHtml(a)}</button>`).join('')}</div>
  <div class="pm-wrap${mapUI.big?' big':''}"><div id="placeMap"></div><button type="button" class="pm-reset" onclick="placeMapReset()">↺ 回到初始畫面</button><button type="button" class="pm-locked" id="pmLocked" onclick="placeMapAct('lock')"${mapUI.unlocked?' hidden':''}>🔒 地圖已鎖定<br><small>點這裡就可以移動地圖</small></button><div class="pm-peek" id="pmPeek" hidden></div><div class="pm-pickbar" id="placePickBar" hidden></div><div class="pm-loading" id="placeMapLoading">地圖載入中…</div></div>
  <div class="pm-opts"><button type="button" data-act="lock" class="${mapUI.unlocked?'on':''}" onclick="placeMapAct('lock')">${lockLabel()}</button><button type="button" data-act="big" onclick="placeMapAct('big')">${mapUI.big?'縮小地圖':'放大地圖'}</button><button type="button" class="edit-only" onclick="placeMapAct('new')">＋ 在地圖上新增地點</button></div>
  <div class="pm-legend"><span><i class="lg eat"></i>美食</span><span><i class="lg shop"></i>逛街</span><span><i class="lg home"></i>家（住的飯店）</span><span><i class="lg approx"></i>約略位置</span></div>
  <div id="placeInfo" class="pm-info"></div><div id="placeUnpinned" class="pm-unpinned edit-only"></div></section>`;
}
function lockLabel(){return mapUI.unlocked?'🔒 鎖定地圖（只想捲動頁面時）':'🔓 解除鎖定，可以移動地圖';}
function pinIcon(o,sel){
  const img=o.kind==='shop'?NAV_IC.shopping:NAV_IC.food;
  return L.divIcon({className:'pm-pin-wrap',iconSize:[40,40],iconAnchor:[20,20],html:`<div class="pin pin-${o.kind}${o.approx?' approx':''}${sel?' sel':''}"><img src="${img}" alt=""></div>`});
}
function homeIcon(h,sel){
  return L.divIcon({className:'pm-pin-wrap',iconSize:[44,44],iconAnchor:[22,22],html:`<div class="pin pin-home${sel?' sel':''}"><span>家</span></div>`});
}
async function initPlaceMap(){
  let L_;try{L_=await loadLeaflet();}catch(e){const el=document.getElementById('placeMapLoading');if(el)el.textContent='地圖元件載入失敗，請重新整理再試。';return;}
  const host=document.getElementById('placeMap');if(!host)return;
  if(mapUI.map){try{mapUI.map.remove();}catch(e){}mapUI.map=null;}
  const map=L.map(host,{zoomControl:true,attributionControl:true,dragging:!!mapUI.unlocked,touchZoom:!!mapUI.unlocked,scrollWheelZoom:false,doubleClickZoom:!!mapUI.unlocked,boxZoom:false,tap:true,zoomSnap:0.5});
  mapUI.map=map;
  try{L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,crossOrigin:true,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);}catch(e){}
  mapUI.layer=L.layerGroup().addTo(map);
  const fit=mapUI.fitNext||!mapUI.view;mapUI.fitNext=false;
  if(!fit)map.setView([mapUI.view.lat,mapUI.view.lng],mapUI.view.z);
  drawPlaceMap(fit);
  if(mapUI.focusSel&&mapUI.sel){mapUI.focusSel=false;const o=placeByKey(mapUI.sel);if(o&&o.pos)map.setView([o.pos.lat,o.pos.lng],16);}
  map.on('click',e=>{
    if(!mapUI.pick){if(mapUI.sel){placeMapDeselect();}return;}
    const p=mapUI.pick;mapUI.pick=null;
    if(p.type==='set'){setPlacePos(p.key,e.latlng.lat,e.latlng.lng);mapUI.sel=p.key;toast_('已標好位置');placeMapRefresh();}
    else if(p.type==='new'){addEatShopAt(p.kind||null,e.latlng.lat,e.latlng.lng);}
    updatePickBar();
  });
  const ld=document.getElementById('placeMapLoading');if(ld)ld.hidden=true;
  setTimeout(()=>{try{map.invalidateSize();}catch(e){}},120);
  updatePickBar();renderPlaceInfo();renderUnpinned();renderPlacePeek();
}
function toast_(msg){try{showToast(msg);}catch(e){}}
function drawPlaceMap(fit){
  const map=mapUI.map;if(!map||!window.L||!mapUI.layer)return;
  mapUI.layer.clearLayers();
  const edit=document.body.classList.contains('mode-edit');
  const pts=[],allPts=[];
  const inArea=o=>!mapUI.area||o.area===mapUI.area;
  homeItems().forEach(h=>{
    const sel=mapUI.sel===h.key;
    const mk=L.marker([h.pos.lat,h.pos.lng],{icon:homeIcon(h,sel),draggable:edit,zIndexOffset:sel?1100:600,keyboard:false}).addTo(mapUI.layer);
    mk.bindTooltip(mapUI.sel?h.name:h.short,{direction:'bottom',offset:[0,18],className:'pm-tip pm-tip-home',permanent:!mapUI.sel});
    mk.on('click',()=>selectPlace(h.key,true));
    mk.on('dragend',()=>{const ll=mk.getLatLng();setPlacePos(h.key,ll.lat,ll.lng);mapUI.sel=h.key;placeMapRefresh();});
    allPts.push([h.pos.lat,h.pos.lng]);
    if(mapUI.area&&inArea(h))pts.push([h.pos.lat,h.pos.lng]);
  });
  kindsShown().flatMap(k=>placeItems(k)).forEach(o=>{
    if(!o.pos)return;
    const sel=mapUI.sel===o.key;
    const mk=L.marker([o.pos.lat,o.pos.lng],{icon:pinIcon(o,sel),draggable:edit,zIndexOffset:sel?1000:200,riseOnHover:true}).addTo(mapUI.layer);
    mk.on('click',()=>selectPlace(o.key,true));
    mk.on('dragend',()=>{const ll=mk.getLatLng();setPlacePos(o.key,ll.lat,ll.lng);placeMapRefresh();});
    mk.bindTooltip(o.name,{direction:'top',offset:[0,-16],className:'pm-tip'});
    allPts.push([o.pos.lat,o.pos.lng]);
    if(mapUI.area&&inArea(o))pts.push([o.pos.lat,o.pos.lng]);
  });
  const sel=mapUI.sel?placeByKey(mapUI.sel):null;
  if(sel&&sel.pos){
    nearbyFor(sel).lines.forEach(n=>{
      L.polyline([[sel.pos.lat,sel.pos.lng],[n.o.pos.lat,n.o.pos.lng]],{color:n.o.kind==='shop'?'#d8602f':n.o.kind==='home'?'#7a4fb5':'#2f8a52',weight:3,dashArray:'6 6',opacity:.85}).addTo(mapUI.layer);
    });
  }
  if(fit){
    const use=mapUI.area?pts:allPts;
    if(mapUI.area&&!use.length&&AREA_POINTS[mapUI.area])map.setView(AREA_POINTS[mapUI.area],16);
    else if(use.length>1)map.fitBounds(use,{padding:[34,34],maxZoom:17});
    else if(use.length===1)map.setView(use[0],16);
    else map.setView(AREA_POINTS['京都站周邊'],14);
  }
}
/* 離選取點最近的地點；選「家」時列出飯店附近的美食與逛街 */
function nearbyFor(o){
  const dist=x=>x.pos&&o.pos?{o:x,m:distM(o.pos,x.pos)}:null;
  const near=list=>list.filter(x=>x.key!==o.key).map(dist).filter(Boolean).sort((a,b)=>a.m-b.m);
  const homes=o.home?[]:near(homeItems());
  if(o.home){
    const groups=kindsShown().map(k=>({title:k==='eat'?'飯店附近的美食':'飯店附近的逛街',list:near(placeItems(k)).slice(0,5)}));
    const lines=groups.flatMap(g=>g.list.slice(0,2)).sort((a,b)=>a.m-b.m).slice(0,4);
    return {groups,homes,lines};
  }
  const opp=o.kind==='eat'?'shop':'eat';
  const opps=near(placeItems(opp)),oppNear=opps.filter(x=>x.m<=1500).slice(0,5),oppList=oppNear.length?oppNear:opps.slice(0,3);
  const groups=[{title:o.kind==='eat'?'吃完可以逛（離這裡最近）':'逛完可以吃（離這裡最近）',list:oppList,empty:`還沒有其他${o.kind==='eat'?'逛街':'美食'}點標上位置。`},{title:`附近也有${o.kind==='eat'?'美食':'逛街'}`,list:near(placeItems(o.kind)).slice(0,3)}];
  return {groups,homes,lines:oppList.slice(0,3)};
}
function selectPlace(key,fromMap){
  mapUI.sel=key;
  const o=placeByKey(key);
  drawPlaceMap(false);renderPlaceInfo();renderPlacePeek();
  if(o&&o.pos&&mapUI.map){try{
    /* 把選到的點移到「小卡上方的可見區」中間，不被小卡蓋住 */
    const map=mapUI.map,host=document.getElementById('placeMap'),card=document.getElementById('pmPeek');
    let shift=0;
    if(host&&card&&!card.hidden){const hr=host.getBoundingClientRect(),cr=card.getBoundingClientRect();const scale=host.clientHeight/(hr.height||1);shift=Math.max(0,(hr.bottom-cr.top))*scale/2;}
    const pt=map.project([o.pos.lat,o.pos.lng],map.getZoom()).add([0,shift]);
    map.panTo(map.unproject(pt,map.getZoom()),{animate:true});
  }catch(e){}}
  if(!fromMap){const w=document.querySelector('.pm-card');if(w)w.scrollIntoView({behavior:'smooth',block:'start'});}
}
/* 不想看這個點了：回到一開始的全覽畫面 */
function placeMapReset(){
  mapUI.sel=null;mapUI.area='';mapUI.pick=null;
  placeMapSyncControls();updatePickBar();drawPlaceMap(true);renderPlaceInfo();renderPlacePeek();
}
function placeMapDeselect(){mapUI.sel=null;drawPlaceMap(false);renderPlaceInfo();renderPlacePeek();}
/* v82：點圖釘後，直接在地圖下緣跳出小卡（名稱、最近兩個點與步行時間、導航），不用往下捲才看得到 */
function renderPlacePeek(){
  const box=document.getElementById('pmPeek');if(!box)return;
  const o=mapUI.sel?placeByKey(mapUI.sel):null;
  if(!o){box.hidden=true;box.innerHTML='';return;}
  const nb=o.pos?nearbyFor(o):null;
  const near=nb?nb.groups.flatMap(g=>g.list).sort((a,b)=>a.m-b.m).slice(0,2):[];
  const q=jsQuote(o.key);
  box.innerHTML=`<div class="pk-top"><b>${o.home?'<i class="pm-home-tag">家</i>':''}${escHtml(o.name)}</b><button type="button" class="pk-x" onclick="placeMapDeselect()" aria-label="關閉">✕</button></div>
    ${near.length?`<div class="pk-near">${near.map(n=>`<button type="button" onclick="selectPlace('${jsQuote(n.o.key)}',true)"><span>${escHtml(n.o.name)}</span><em>步行 ${walkMin(n.m)} 分</em></button>`).join('')}</div>`:''}
    <div class="pk-btns"><a href="${escAttr(mapsLink(o.nav))}" target="_blank" rel="noopener">導航</a>${o.home?'':`<button type="button" onclick="openSpotDetail('${q}')">詳情</button>`}<button type="button" onclick="document.getElementById('placeInfo')?.scrollIntoView({behavior:'smooth',block:'start'})">更多距離 ↓</button></div>`;
  box.hidden=false;
}
function placeMapSyncControls(){
  document.querySelectorAll('.pm-areas button').forEach(b=>b.classList.toggle('on',b.dataset.area===(mapUI.area||'全部')));
  document.querySelectorAll('.pm-seg button').forEach(b=>b.classList.toggle('on',b.dataset.show===mapUI.show));
  const lk=document.querySelector('.pm-opts [data-act="lock"]');if(lk){lk.classList.toggle('on',!!mapUI.unlocked);lk.textContent=lockLabel();}
  const bg=document.querySelector('.pm-opts [data-act="big"]');if(bg)bg.textContent=mapUI.big?'縮小地圖':'放大地圖';
  document.querySelector('.pm-wrap')?.classList.toggle('big',!!mapUI.big);
}
function renderPlaceInfo(){
  const box=document.getElementById('placeInfo');if(!box)return;
  const o=mapUI.sel?placeByKey(mapUI.sel):null;
  if(!o){box.innerHTML=`<p class="pm-hint">點地圖上的圖釘，會列出離它最近的地點、直線距離與步行時間。也可以先從飯店看附近：</p><div class="pm-homebtns">${homeItems().map(h=>`<button type="button" onclick="selectPlace('${jsQuote(h.key)}')"><i>家</i>${escHtml(h.name)}</button>`).join('')}</div>`;return;}
  const q=jsQuote(o.key);
  const nb=o.pos?nearbyFor(o):null;
  const row=n=>`<button type="button" class="pm-row ${n.o.kind}" onclick="selectPlace('${jsQuote(n.o.key)}',true)"><span class="rn">${escHtml(n.o.name)}${n.o.approx&&!n.o.home?'<em>約略</em>':''}</span><span class="rd">${fmtDist(n.m)}・步行約 ${walkMin(n.m)} 分</span></button>`;
  const homeLine=nb&&nb.homes.length?`<div class="pm-sel-homes">${nb.homes.map(n=>`<span><i>家</i>${escHtml(n.o.short||n.o.name)}：${fmtDist(n.m)}・步行約 ${walkMin(n.m)} 分</span>`).join('')}</div>`:'';
  const posBtns=`<button type="button" class="edit-only" onclick="placePickFor('${q}')">${o.pos&&!o.approx?'重新點選位置':'在地圖上標位置'}</button><button type="button" class="edit-only" onclick="placeEditPos('${q}')">輸入座標</button>${placePosStore[o.key]?`<button type="button" class="edit-only del" onclick="placeClearPos('${q}')">${o.home?'還原預設位置':'清除位置'}</button>`:''}`;
  box.innerHTML=`<div class="pm-sel"><div class="pm-sel-top"><b>${o.home?'<i class="pm-home-tag">家</i>':''}${escHtml(o.name)}</b><button type="button" class="pm-close" onclick="placeMapReset()" aria-label="關閉，回到初始畫面">✕ 關閉</button></div>
    <div class="pm-sel-sub">${escHtml(o.area||'未分區')}</div>
    ${o.hours?`<div class="pm-sel-line"><b>營業</b>${escHtml(o.hours)}</div>`:''}
    ${o.approx?`<div class="pm-sel-line warn">這是約略位置；編輯模式可拖曳圖釘校正${o.home?'（校正後家人也會看到）':''}。</div>`:''}
    ${!o.pos?'<div class="pm-sel-line warn">還沒有位置。</div>':''}
    ${homeLine}
    <div class="pm-sel-btns"><a href="${escAttr(mapsLink(o.nav))}" target="_blank" rel="noopener">導航</a>${o.home?'':`<button type="button" onclick="openSpotDetail('${q}')">詳情</button>`}${posBtns}</div>
    ${nb?nb.groups.map(g=>g.list.length?`<h5>${escHtml(g.title)}</h5>${g.list.map(row).join('')}`:(g.empty?`<h5>${escHtml(g.title)}</h5><p class="pm-hint">${escHtml(g.empty)}</p>`:'')).join(''):''}</div>`;
}
function renderUnpinned(){
  const box=document.getElementById('placeUnpinned');if(!box)return;
  const miss=kindsShown().flatMap(k=>placeItems(k)).filter(o=>!o.pos);
  box.innerHTML=miss.length?`<h5>還沒標位置（${miss.length}）</h5><div class="pm-miss">${miss.map(o=>`<button type="button" onclick="placePickFor('${jsQuote(o.key)}')">${escHtml(o.name)}<small>標位置</small></button>`).join('')}</div>`:'';
}
function placeMapRefresh(){drawPlaceMap(false);renderPlaceInfo();renderUnpinned();renderPlacePeek();}
function updatePickBar(){
  const bar=document.getElementById('placePickBar');if(!bar)return;
  const wrap=bar.parentElement;
  if(mapUI.pick){
    const label=mapUI.pick.type==='new'?'點一下地圖，選擇新地點的位置':`點一下地圖，標出「${mapUI.pick.name||''}」的位置`;
    bar.hidden=false;bar.innerHTML=`<span>${escHtml(label)}</span><button type="button" onclick="placePickCancel()">取消</button>`;wrap.classList.add('picking');
    if(!mapUI.unlocked&&mapUI.map){/* 選位置時一律允許拖曳，才找得到地方 */try{mapUI.map.dragging.enable();mapUI.map.touchZoom.enable();}catch(e){}}
  }else{bar.hidden=true;wrap.classList.remove('picking');if(!mapUI.unlocked&&mapUI.map){try{mapUI.map.dragging.disable();mapUI.map.touchZoom.disable();}catch(e){}}}
}
function placePickFor(key){const o=placeByKey(key);mapUI.pick={type:'set',key,name:o?o.name:''};updatePickBar();const w=document.querySelector('.pm-card');if(w)w.scrollIntoView({behavior:'smooth',block:'start'});}
function placePickCancel(){mapUI.pick=null;updatePickBar();}
function placeClearPos(key){clearPlacePos(key);placeMapRefresh();}
function placeEditPos(key){
  const o=placeByKey(key);if(!o)return;
  const cur=placePosStore[key];
  openFormModal({title:'輸入位置：'+o.name,fields:[{id:'ll',label:'貼上經緯度（例 35.0116,135.7681）或 Google 地圖「完整網址」（網址裡要有座標；短網址 maps.app.goo.gl 看不出座標，請改用地圖上點選）',type:'textarea',rows:3,value:cur?`${cur.lat},${cur.lng}`:''}],saveText:'儲存',
    onSave:v=>{const p=parseLatLng(v.ll);if(!p){alert('看不出座標。請貼「緯度,經度」，或含座標的 Google 地圖完整網址。');return false;}setPlacePos(key,p.lat,p.lng);mapUI.sel=key;renderDayContent();}});
}
function placeMapArea(a){mapUI.area=a==='全部'?'':a;placeMapSyncControls();drawPlaceMap(true);}
function placeMapShow(k){mapUI.show=k;const o=mapUI.sel?placeByKey(mapUI.sel):null;if(o&&!o.home&&!kindsShown().includes(o.kind))mapUI.sel=null;placeMapSyncControls();drawPlaceMap(true);renderPlaceInfo();renderUnpinned();renderPlacePeek();}
function placeMapAct(act){
  const map=mapUI.map;
  if(act==='lock'){
    mapUI.unlocked=!mapUI.unlocked;
    if(map)['dragging','touchZoom','doubleClickZoom'].forEach(h=>{try{mapUI.unlocked?map[h].enable():map[h].disable();}catch(e){}});
    placeMapSyncControls();const ov=document.getElementById('pmLocked');if(ov)ov.hidden=!!mapUI.unlocked;
  }else if(act==='big'){
    mapUI.big=!mapUI.big;placeMapSyncControls();
    setTimeout(()=>{try{map&&map.invalidateSize();}catch(e){}},260);
  }else if(act==='new'){mapUI.pick={type:'new',kind:mapUI.show==='all'?null:mapUI.show};updatePickBar();}
}
/* 新增地點時順便標位置 */
function addEatShopAt(kind,lat,lng){
  const c={id:newItemId('es'),kind:kind||'eat',name:'',area:'',note:'',mapQuery:''};
  const fields=eatShopFields(c,stayGroups());
  if(!kind)fields.unshift({id:'kind',label:'類型',type:'select',value:'eat',options:[{value:'eat',label:'美食（吃·京都）'},{value:'shop',label:'逛街（逛·京都）'}]});
  openFormModal({title:'＋ 新增地點',fields,saveText:'新增',
    onSave:v=>{if(!v.name){alert('請輸入名稱');return false;}Object.assign(c,{kind:v.kind||c.kind,name:v.name,area:v.area,note:v.note,mapQuery:v.mapQuery});delete c.pos;eatShopStore.push(c);persistEatShop();setPlacePos('es:'+c.id,lat,lng);mapUI.sel='es:'+c.id;renderDayContent();}});
}
function addEatShop(kind){
  const c={id:newItemId('es'),kind,name:'',area:'',note:'',mapQuery:''};
  const fields=[...eatShopFields(c,stayGroups()),{id:'pos',label:'位置（選填）：貼經緯度或 Google 地圖完整網址；留空＝存好後在地圖上點一下標位置',value:''}];
  openFormModal({title:'＋ 新增',fields,saveText:'新增',onSave:v=>{
    if(!v.name){alert('請輸入名稱');return false;}
    const p=parseLatLng(v.pos)||parseLatLng(v.mapQuery);
    Object.assign(c,{name:v.name,area:v.area,note:v.note,mapQuery:v.mapQuery});
    eatShopStore.push(c);persistEatShop();
    if(p){setPlacePos('es:'+c.id,p.lat,p.lng);mapUI.sel='es:'+c.id;}
    renderDayContent();
    if(!p&&confirm('要現在到「吃逛地圖」點一下標出位置嗎？（之後再標也可以）'))openPlaceOnMap('es:'+c.id,true);
  }});
}

/* ---- 初次渲染 ---- */
renderDayChips();
renderDayContent();
renderPackList();
renderShopList();

/* ============ 頁面初始化 ============ */
renderRulesList();
renderTodos();
renderDocsList();
updateNetStatus();
simplifyMetServiceButton();
removeUnneededUtilityUI();
renderWeatherFromCache();
loadLiveWeather();
initRainRadar();


/* 紅葉前線地圖：可新增、改名、替換與刪除。 */
let foliageMapStore = JSON.parse(localStorage.getItem('kyoto_foliage_maps')) || [];
foliageMapStore = foliageMapStore.map((item,i)=> typeof item==='string' ? {url:item,title:`紅葉地圖 ${i+1}`} : item);
function persistFoliageMaps(){ safeSetItem('kyoto_foliage_maps',foliageMapStore); }
/* (v54 已改寫) */
async function handleFoliageMapUpload(e){
  const files=[...(e.target.files||[])];
  for(const f of files){ try{foliageMapStore.push({url:await uploadMediaFile(f,'foliage-maps'),title:f.name.replace(/\.[^.]+$/,'')});}catch(err){reportUploadError(err);} }
  try{persistFoliageMaps();}catch(err){alert('圖片容量過大，請先刪除舊地圖或改用較小截圖。');}
  e.target.value=''; renderFoliageMaps();
}
function editFoliageMap(i){ const next=prompt('修改地圖名稱',foliageMapStore[i].title||''); if(next===null)return; foliageMapStore[i].title=next.trim()||`紅葉地圖 ${i+1}`; persistFoliageMaps(); renderFoliageMaps(); }
async function replaceFoliageMap(e,i){ const f=e.target.files&&e.target.files[0]; e.target.value=''; if(!f)return; try{foliageMapStore[i].url=await uploadMediaFile(f,'foliage-maps');persistFoliageMaps();renderFoliageMaps();}catch(err){reportUploadError(err);} }
function removeFoliageMap(i){ if(!confirm('刪除這張紅葉地圖？'))return;const removed=foliageMapStore.splice(i,1)[0];persistFoliageMaps();renderFoliageMaps();offerUndo('已刪除紅葉地圖',()=>{foliageMapStore.splice(i,0,removed);persistFoliageMaps();renderFoliageMaps();});}
document.addEventListener('DOMContentLoaded',renderFoliageMaps);

/* ============ 景點封面一句話簡介重寫（2026-08） ============ */
(function rewriteAttractionCardSummaries(){
  const summaries = {
    '京都站周邊':'以巨型車站建築、空中步道、百貨與地下街組成的京都交通與購物樞紐。',
    '東福寺':'以通天橋俯瞰洗玉澗楓林聞名，是京都最具規模感的紅葉名所之一。',
    '三千院＋大原散步':'在苔庭、杉林與山里小徑之間感受大原安靜而柔和的秋日景色。',
    '高雄：神護寺＋西明寺':'沿清瀧川串起山寺、朱橋與密集楓林，是京都近郊紅葉最濃烈的區域之一。',
    '鞍馬＋貴船':'從鞍馬山的杉林古寺一路延伸至貴船水岸，兼具山林健行與神社聚落風景。',
    '真如堂':'三重塔、本堂與大片楓林構成層次豐富、古意濃厚的東山紅葉景觀。',
    '永觀堂':'以放生池、多寶塔與滿山楓色聞名，被視為京都最具代表性的紅葉寺院。',
    '南禪寺':'宏偉三門、禪寺伽藍與磚造水路閣交織出京都少見的歷史建築景觀。',
    '天授庵':'一座同時擁有枯山水與池泉庭園的南禪寺塔頭，秋色精緻而集中。',
    '無鄰菴':'以東山為借景、疏水為溪流的明治名園，呈現開闊自然的近代庭園美學。',
    '詩仙堂':'白砂、杜鵑丘與山居書院共同形成小巧而雅致的洛北庭園。',
    '圓光寺':'以十牛之庭、苔地與額緣紅葉聞名，是洛北最具畫框感的秋景寺院。',
    '曼殊院':'白砂庭園、門跡寺院建築與沉靜楓色展現典雅內斂的洛北秋意。',
    '平等院':'鳳凰堂倒映阿字池的經典景色，是宇治最具象徵性的世界遺產。',
    '宇治川＋宇治上神社':'沿宇治川散步可串接古橋、水岸與日本最古老神社建築之一。',
    '宇治上神社':'藏在宇治川東岸林蔭中的古社，以樸實而珍貴的平安時代建築聞名。',
    '興聖寺':'通往山門的琴坂在秋季被楓葉包圍，是宇治最有幽谷氣氛的紅葉步道。',
    '奈良公園・浮見堂・飛火野':'鹿群、草地、池畔亭閣與古都山景共同構成奈良最經典的清晨風景。',
    '保津川漂流':'搭乘傳統木船穿越保津峽溪谷，在近距離感受岩壁、山林與水勢變化。',
    '天龍寺':'以曹源池庭園借景嵐山，是嵯峨野最具代表性的禪寺與世界遺產。',
    '常寂光寺':'沿小倉山石階穿行楓林，可一路眺望多寶塔與嵯峨野秋景。',
    '寶筐院':'密集楓樹包圍細緻苔庭，形成近距離而沉浸感十足的秋色空間。',
    '玉寶山 龍穩寺':'山門、石階與滿地落葉交織出南丹山寺深沉靜謐的晚秋景象。',
    '大本本部 梅松苑':'廣大園區集結神苑、殿堂與近代宗教建築，是綾部最具代表性的文化景觀。',
    '立岩＋後ヶ濱海岸':'巨大玄武岩岩柱矗立日本海邊，展現京丹後粗獷而開闊的海岸地貌。',
    '琴引濱＋網野咖啡':'以會鳴響的細砂海灘結合悠閒海邊聚落，呈現京丹後柔和的海岸日常。',
    '金剛院':'三重塔、山門與山間楓林相映，是舞鶴近郊古樸而清幽的紅葉寺院。',
    '府中側：籠神社＋傘松公園':'從丹後一宮古社登上傘松公園，可俯瞰天橋立經典的「昇龍觀」。',
    '文珠側：View Land＋智恩寺':'從飛龍觀展望台俯瞰沙洲，再走訪以智慧信仰聞名的智恩寺。',
    '五老天空塔':'位於舞鶴灣中央制高點，可一次俯瞰港灣、島嶼與曲折海岸線。',
    '舞鶴紅磚公園':'保存近代海軍紅磚倉庫群，展現舞鶴獨特的港町工業歷史風貌。',
    '舞鶴港とれとれセンター':'結合鮮魚市場、現吃海鮮與地方物產，是認識舞鶴港飲食文化的最佳入口。',
    '西本願寺':'以巨大木造伽藍、華麗唐門與百年銀杏聞名，是京都站旁的重要世界遺產。',
    '京都御苑':'廣闊林蔭、御所建築與四季樹木構成京都市中心最從容的自然空間。',
    '下鴨神社＋糺之森':'穿過原生古森林走向朱紅神社，可同時感受晚楓、古道與世界遺產氛圍。'
  };
  const all = days.flatMap(d => [...(d.spots || []), ...(d.moreSpots || [])]);
  all.forEach(s => {
    const normalized = String(s.name || '')
      .replace(/\s*[（(](機動|二選一|三選二|天氣好版|晴天版|雨風版)[）)]/g, '')
      .trim();
    if (summaries[s.name]) s.desc = summaries[s.name];
    else if (summaries[normalized]) s.desc = summaries[normalized];
  });
})();

/* v106：上方工具列（★／編輯／字放大／⚙️）捲動後固定在畫面最上面；
   下方導覽列依瀏覽器實際可見範圍往上抬（Samsung 瀏覽器有時會被手機導覽列蓋住） */
(function pinToolsAndNav(){
  function init(){
    const top=document.querySelector('#main-header .header-top');if(!top||!('IntersectionObserver' in window))return;
    const sentinel=document.createElement('div');sentinel.className='tools-sentinel';top.parentNode.insertBefore(sentinel,top);
    const holder=document.createElement('div');holder.className='tools-holder';top.parentNode.insertBefore(holder,top.nextSibling);
    let pinned=false;
    const place=()=>{if(!pinned)return;const app=document.querySelector('.app')||document.body;const r=app.getBoundingClientRect();
      const bar=document.querySelector('.edit-mode-bar');const bh=(bar&&getComputedStyle(bar).display!=='none')?bar.getBoundingClientRect().height:0;
      top.style.left=r.left+'px';top.style.width=r.width+'px';const st=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sys-top'))||0;top.style.top=(bh+st)+'px';document.documentElement.style.setProperty('--pin-top',Math.round(bh+st+top.offsetHeight)+'px');};
    const setPinned=on=>{if(on===pinned)return;pinned=on;
      if(on){holder.style.height=top.offsetHeight+'px';document.body.classList.add('tools-pinned');place();}
      else{document.body.classList.remove('tools-pinned');holder.style.height='0';top.style.left=top.style.width=top.style.top='';document.documentElement.style.removeProperty('--pin-top');}};
    new IntersectionObserver(es=>es.forEach(e=>setPinned(!e.isIntersecting&&e.boundingClientRect.top<0)),{threshold:0}).observe(sentinel);
    let raf=0;const later=()=>{if(raf)return;raf=requestAnimationFrame(()=>{raf=0;place();});};
    window.addEventListener('resize',later);window.addEventListener('scroll',later,{passive:true});document.addEventListener('click',()=>setTimeout(place,50),true);
  }
  function navGap(){
    const vv=window.visualViewport;if(!vv)return;
    const gap=window.innerHeight-(vv.height+vv.offsetTop);
    /* 太大的差距通常是鍵盤打開，不跟著抬 */
    document.documentElement.style.setProperty('--vv-gap',(gap>0&&gap<140?Math.round(gap):0)+'px');
  }
  if(window.visualViewport){visualViewport.addEventListener('resize',navGap);visualViewport.addEventListener('scroll',navGap);}
  window.addEventListener('resize',navGap);
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{init();navGap();});else{init();navGap();}
})();

/* v108：有些手機（例如 Samsung）把安裝的 App 畫到狀態列和底部按鈕下面，卻不告訴網頁要留多少空間。
   偵測到「App 高度＝整個螢幕高度」且瀏覽器回報 0 時，自己留出上下空間；⚙️ 裡也可以手動開關。 */
function sysPadMode(){try{return localStorage.getItem('kyoto_sys_pad')||'auto';}catch(e){return 'auto';}}
function applySysInsets(){
  const root=document.documentElement;
  const probe=document.createElement('div');probe.style.cssText='position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);';
  document.body.appendChild(probe);const cs=getComputedStyle(probe);const envT=parseFloat(cs.paddingTop)||0,envB=parseFloat(cs.paddingBottom)||0;probe.remove();
  const portrait=window.innerHeight>window.innerWidth;
  const fullScreen=portrait&&screen.height&&Math.abs(window.innerHeight-screen.height)<=6;
  const mode=sysPadMode();
  const on=mode==='on'||(mode==='auto'&&fullScreen&&envT<1&&envB<1);
  root.style.setProperty('--sys-top',on?'32px':'0px');
  root.style.setProperty('--sys-bottom',on?'48px':'0px');
  document.body.classList.toggle('sys-pad',on);
}
function cycleSysPad(){
  const order={auto:'on',on:'off',off:'auto'};const next=order[sysPadMode()]||'auto';
  try{localStorage.setItem('kyoto_sys_pad',next);}catch(e){}
  applySysInsets();
  const lbl={auto:'自動',on:'開（一定留空間）',off:'關'};showToast('上下留空間：'+lbl[next]);
  const b=document.querySelector('#toolsSheet [data-act="syspad"]');if(b)b.textContent='上下留空間：'+lbl[next];
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',applySysInsets);else applySysInsets();
window.addEventListener('resize',()=>setTimeout(applySysInsets,100));

/* ============ v109：日本氣象廳（JMA）官方預報 ============
   京都府 260000（南部 260010／北部 260020，氣溫點：京都、舞鶴）、奈良縣 290000（北部 290010，氣溫點：奈良）。
   短期預報＝今天～後天（天氣文字、每 6 小時降雨機率、最高最低）；週間預報＝之後到第 7 天。
   抓不到（離線、被擋）時改用 Open-Meteo 每日預報，不會整塊空白。 */
const JMA_REGION={Kyoto:'ks',Ohara:'ks',Kurama:'ks',Arashiyama:'ks',Uji:'ks',Kameoka:'ks',Kyotango:'kn',Amanohashidate:'kn',Maizuru:'kn',Nara:'nn'};
const JMA_REG_INFO={ks:{pref:'260000',area:'260010',temp:'京都',label:'京都府南部'},kn:{pref:'260000',area:'260020',temp:'舞鶴',label:'京都府北部'},nn:{pref:'290000',area:'290010',temp:'奈良',label:'奈良縣北部'}};
var jmaCache=(()=>{try{return JSON.parse(localStorage.getItem('kyoto_jma_cache'))||{};}catch(e){return {};}})();
let jmaLoading=null;
function jmaDate(t){return String(t||'').slice(0,10);}
async function fetchJMA(force){
  const fresh=Object.keys(JMA_REG_INFO).every(r=>jmaCache[r]&&Date.now()-jmaCache[r].at<60*60*1000);
  if(!force&&fresh)return false;
  if(!navigator.onLine)return false;
  if(jmaLoading)return jmaLoading;
  jmaLoading=(async()=>{
    let changed=false;
    for(const pref of ['260000','290000']){
      try{
        const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),9000);
        const r=await fetch(`https://www.jma.go.jp/bosai/forecast/data/forecast/${pref}.json`,{signal:ctl.signal,cache:'no-store'});clearTimeout(to);
        if(!r.ok)continue;const j=await r.json();
        Object.entries(JMA_REG_INFO).filter(([,v])=>v.pref===pref).forEach(([reg,info])=>{const d=parseJMA(j,info);if(d&&Object.keys(d).length){jmaCache[reg]={at:Date.now(),days:d};changed=true;}});
      }catch(e){}
    }
    if(changed){try{localStorage.setItem('kyoto_jma_cache',JSON.stringify(jmaCache));}catch(e){}}
    jmaLoading=null;return changed;
  })();
  return jmaLoading;
}
/* 解析成 {'2026-11-27':{code,text,max,min,pops:[..4],pop}} */
function parseJMA(j,info){
  const out={};const day=d=>(out[d]=out[d]||{});
  const pickArea=(areas,code,name)=>(areas||[]).find(a=>a.area&&(a.area.code===code||a.area.name===name))||null;
  try{
    const st=j[0]&&j[0].timeSeries||[];
    const w=st[0];if(w){const a=pickArea(w.areas,info.area)||(w.areas||[])[0];if(a)w.timeDefines.forEach((t,k)=>{const o=day(jmaDate(t));o.code=a.weatherCodes&&a.weatherCodes[k];o.text=a.weathers&&a.weathers[k]?String(a.weathers[k]).replace(/　/g,' '):'';});}
    const p=st[1];if(p){const a=pickArea(p.areas,info.area)||(p.areas||[])[0];if(a)p.timeDefines.forEach((t,k)=>{const v=a.pops&&a.pops[k];if(v===''||v==null)return;const o=day(jmaDate(t));const h=Number(String(t).slice(11,13));o.pops=o.pops||[null,null,null,null];o.pops[Math.min(3,Math.floor(h/6))]=Number(v);});}
    const tt=st[2];if(tt){const a=pickArea(tt.areas,null,info.temp);if(a)tt.timeDefines.forEach((t,k)=>{const v=a.temps&&a.temps[k];if(v===''||v==null)return;const o=day(jmaDate(t));const h=Number(String(t).slice(11,13));if(h<6)o.min=Number(v);else o.max=Number(v);o.tp=a.area.name;});
      /* 早上發布時，今天的「最低」與「最高」可能相同（代表已過），只保留最高 */
      Object.values(out).forEach(o=>{if(o.min!=null&&o.max!=null&&o.min===o.max)delete o.min;});}
    const wk=j[1]&&j[1].timeSeries||[];
    const w2=wk[0];if(w2){const a=(w2.areas||[])[0];if(a)w2.timeDefines.forEach((t,k)=>{const o=day(jmaDate(t));if(o.code==null&&a.weatherCodes)o.code=a.weatherCodes[k];const pv=a.pops&&a.pops[k];if(!o.pops&&pv!==''&&pv!=null)o.pop=Number(pv);if(a.reliabilities&&a.reliabilities[k])o.rel=a.reliabilities[k];o.weekly=o.weekly||!o.text;});}
    const t2=wk[1];if(t2){const a=pickArea(t2.areas,null,info.temp)||(t2.areas||[])[0];if(a)t2.timeDefines.forEach((t,k)=>{const o=day(jmaDate(t));const mx=a.tempsMax&&a.tempsMax[k],mn=a.tempsMin&&a.tempsMin[k];let used=false;if(o.max==null&&mx!==''&&mx!=null){o.max=Number(mx);used=true;}if(o.min==null&&mn!==''&&mn!=null){o.min=Number(mn);used=true;}if(used&&!o.tp)o.tp=a.area.name;});}
  }catch(e){}
  return out;
}
function jmaIcon(code){
  const c=Number(code);if(!c)return '🌡️';
  const g=Math.floor(c/100);
  if(g===1)return c===100?'☀️':[101,110,111].includes(c)?'🌤️':'🌦️';
  if(g===2)return c===200?'☁️':[201,210,211].includes(c)?'⛅':(String(c).match(/^2(0[4-6]|1[5-7]|2[0-9]|3[0-9]|50|60|70)$/)?'🌨️':'🌧️');
  if(g===3)return [303,304,309,314,322,329,340,350,361,371].includes(c)?'🌨️':'🌧️';
  if(g===4)return '❄️';
  return '🌡️';
}
function jmaText(code){
  const c=Number(code),g=Math.floor(c/100);
  if(g===1)return c===100?'晴':[101,110,111].includes(c)?'晴時多雲':'晴偶雨';
  if(g===2)return c===200?'多雲':[201,210,211].includes(c)?'多雲時晴':'多雲偶雨';
  if(g===3)return '雨';if(g===4)return '雪';return '';
}
/* 簡單把常見日文天氣詞換成中文 */
function jmaTextZh(t){
  if(!t)return '';
  return t.replace(/晴れ/g,'晴').replace(/くもり/g,'多雲').replace(/曇り/g,'多雲').replace(/時々/g,'時').replace(/一時/g,'短暫').replace(/のち/g,'→').replace(/所により/g,'局部').replace(/雷を伴う/g,'伴隨雷').replace(/激しく降る/g,'大').replace(/夜/g,'晚上').replace(/朝/g,'早上').replace(/昼前/g,'中午前').replace(/昼過ぎ/g,'中午後').replace(/夕方/g,'傍晚').replace(/から/g,'起').replace(/では/g,'').replace(/ +/g,' ').trim();
}
function omDaily(k,iso){
  const e=weatherEntryFor(k),d=e&&e.data&&e.data.daily;if(!d||!d.time)return null;const x=d.time.indexOf(iso);if(x<0)return null;
  const v=f=>d[f]&&d[f][x]!=null?d[f][x]:null;
  if(v('temperature_2m_max')==null)return null;
  return {max:v('temperature_2m_max'),min:v('temperature_2m_min'),code:v('weather_code'),pop:v('precipitation_probability_max')};
}
function dayForecastHTML(i){
  const iso=dayISO(i),d=days[i],cities=DAY_CITIES[i]||['Kyoto'];
  const regs=[...new Set(cities.map(k=>JMA_REGION[k]).filter(Boolean))];
  const rows=[];const seen={};
  regs.forEach(reg=>{
    const f=jmaCache[reg]&&jmaCache[reg].days&&jmaCache[reg].days[iso];
    if(!f||(f.code==null&&f.max==null))return;
    /* 週間預報是整個府縣一起的：同一府縣內容一樣就合成一行 */
    const dk=[JMA_REG_INFO[reg].pref,f.code,f.text||'',f.max,f.min,f.pop,(f.pops||[]).join(',')].join('|');
    if(seen[dk]!=null){rows[seen[dk]]=rows[seen[dk]].replace(/<div class="fc-place">([^<]*)/,(m,x)=>`<div class="fc-place">${x.replace(/(南部|北部)$/,'')}`);return;}
    seen[dk]=rows.length;
    const temp=`${f.max!=null?`<b class="hi">${Math.round(f.max)}°</b>`:''}${f.min!=null?`<b class="lo">${Math.round(f.min)}°</b>`:''}`;
    const pops=f.pops&&f.pops.some(v=>v!=null)?`<div class="fc-pops">${['0–6','6–12','12–18','18–24'].map((l,k)=>`<span class="${f.pops[k]>=50?'wet':''}"><small>${l}時</small>${f.pops[k]==null?'—':f.pops[k]+'%'}</span>`).join('')}</div>`:(f.pop!=null?`<div class="fc-pops one"><span class="${f.pop>=50?'wet':''}"><small>降雨機率</small>${f.pop}%</span>${f.rel?`<em>可信度 ${escHtml(f.rel)}</em>`:''}</div>`:'');
    rows.push(`<div class="fc-row"><div class="fc-ic">${jmaIcon(f.code)}</div><div class="fc-main"><div class="fc-place">${JMA_REG_INFO[reg].label}<small>（氣溫：${escHtml(f.tp||JMA_REG_INFO[reg].temp)}）</small></div><div class="fc-text">${escHtml(f.text?jmaTextZh(f.text):jmaText(f.code))}</div>${pops}</div><div class="fc-temp">${temp}</div></div>`);
  });
  let src='日本氣象廳';
  if(!rows.length){
    cities.forEach(k=>{const f=omDaily(k,iso);if(!f)return;const [ic,ds]=wmoInfo(f.code);
      rows.push(`<div class="fc-row"><div class="fc-ic">${ic}</div><div class="fc-main"><div class="fc-place">${escHtml(CITIES[k].label)}</div><div class="fc-text">${escHtml(ds)}</div>${f.pop!=null?`<div class="fc-pops one"><span class="${f.pop>=50?'wet':''}"><small>降雨機率</small>${Math.round(f.pop)}%</span></div>`:''}</div><div class="fc-temp"><b class="hi">${Math.round(f.max)}°</b><b class="lo">${Math.round(f.min)}°</b></div></div>`);});
    src='Open-Meteo（日本氣象廳模型）';
  }
  const t0=new Date(iso+'T00:00:00+09:00').getTime(),past=t0+86400000<Date.now();
  const body=rows.length?rows.join(''):`<div class="fc-empty">${past?'這天已經過了。':'還太遠，大約前 7 天會出現氣象廳預報。'}</div>`;
  return `<div class="fc-card"><div class="fc-title">📅 ${d.date}（${d.weekday}）的預報<small>${rows.length?src:''}</small></div>${body}</div>`;
}
function refreshJMAAndRender(force){fetchJMA(force).then(ch=>{if(ch&&typeof activeDay==='number'&&(activeSubTabStore[activeDay]==='weather'))safeRenderDayContent();}).catch(()=>{});}
setTimeout(()=>refreshJMAAndRender(false),3000);
window.addEventListener('online',()=>refreshJMAAndRender(true));
