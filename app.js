'use strict';
document.documentElement.dir='rtl';document.documentElement.lang='ar';
const CFG=window.APP_CONFIG||{};
const ACC_STATUS=['جاهز','محجوز','مباع','قيد التجهيز','غير متوفر'];
const PLUS=['مشحون','غير مشحون','منتهي'];
const JOBS=['مدير','موظف مبيعات','مجهّز حسابات','مشاهد'];   // مسمّى وظيفي نصي فقط، لا علاقة له بصلاحيات الدخول
const COPIES=[['PS4',1],['PS4',2],['PS5',1],['PS5',2]];
const SHARED=['email','login','plus','chargeDate','expiryDate','addedBy','addedAt','notes'];
const FIELD_LABEL={email:'البريد',login:'اسم الدخول',plus:'حالة Plus',chargeDate:'تاريخ الشحن',expiryDate:'تاريخ الانتهاء',addedBy:'أضيف بواسطة',addedAt:'تاريخ الإضافة',notes:'ملاحظات'};
const CSV_COLS=[['id','رقم النسخة'],['grp','رقم الحساب'],['device','الجهاز'],['status','حالة المخزون'],['email','البريد الإلكتروني'],['login','معرّف/اسم الدخول'],['password','كلمة المرور'],['plus','حالة Plus'],['chargeDate','تاريخ الشحن'],['expiryDate','تاريخ انتهاء الاشتراك'],['addedBy','أضيف بواسطة'],['addedAt','تاريخ الإضافة'],['notes','ملاحظات']];
const TABLES=['account_groups','account_copies','people','activity_log','profiles'];

const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const todayStr=()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const daysUntil=s=>s?Math.round((new Date(s+'T00:00:00')-new Date(todayStr()+'T00:00:00'))/864e5):null;
const fmtDate=s=>s?`<span class="ltr">${esc(s)}</span>`:'—';
const num=n=>new Intl.NumberFormat('en-US').format(n);
const lbl=id=>'ACC-'+String(id).padStart(4,'0');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

let me=null;                       // {id,name,role,canPw}
const state={accounts:[],trash:[],people:[],logs:[],users:[]};
const loaded={accounts:false,people:false,logs:false,users:false};
let tab='dashboard';
const F={aq:'',as:'',pq:'',lq:'',tq:''};
const revealed=new Map();          // رقم الحساب -> {pw,timer}: كلمات مرور أُظهرت مؤقتاً (تُمسح تلقائياً)

function accPill(s){const c={'جاهز':'ok','محجوز':'warn','مباع':'sold','قيد التجهيز':'prep','غير متوفر':'bad'}[s]||'new';return `<span class="pill p-${c}">${esc(s||'—')}</span>`}
function plusPill(s){const c={'مشحون':'ok','غير مشحون':'prep','منتهي':'bad'}[s]||'new';return `<span class="pill p-${c}">${esc(s||'—')}</span>`}
const byId=(arr,id)=>arr.find(x=>x.id===id);
function groupify(rows){
  const m=new Map();
  for(const a of rows){if(!m.has(a.grp))m.set(a.grp,[]);m.get(a.grp).push(a)}
  return [...m.entries()].map(([grp,copies])=>{copies.sort((x,y)=>x.cid-y.cid);return {grp,copies,f:copies[0]}}).sort((x,y)=>y.grp-x.grp);
}
const groups=()=>groupify(state.accounts);

/* ---------- الجلسة والاتصال ---------- */
class ApiErr extends Error{constructor(status,message){super(message);this.status=status}}
const S={access:null,refresh:null,exp:0,uid:null};
function storeRefresh(){try{if(S.refresh)localStorage.setItem('inv_rt',S.refresh);else localStorage.removeItem('inv_rt')}catch(e){}}
function setSession(d){
  S.access=d.access_token;S.refresh=d.refresh_token||S.refresh;
  S.exp=d.expires_at?d.expires_at*1000:Date.now()+(d.expires_in||3600)*1000;
  if(d.user&&d.user.id)S.uid=d.user.id;
  storeRefresh();rtAuth();
}
let refreshing=null;
function refreshSession(){
  if(!S.refresh)return Promise.reject(new Error('auth'));
  if(!refreshing)refreshing=(async()=>{
    let r;try{r=await fetch(CFG.supabaseUrl+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{apikey:CFG.anonKey,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:S.refresh})})}catch(e){throw new Error('net')}
    if(r.status===400||r.status===401||r.status===403)throw new Error('auth');
    if(!r.ok)throw new Error('net');
    setSession(await r.json());
  })().finally(()=>{refreshing=null});
  return refreshing;
}
async function token(){if(!S.access||Date.now()>S.exp-60000)await refreshSession();return S.access}
function authLost(){
  S.access=S.refresh=null;S.exp=0;S.uid=null;storeRefresh();me=null;
  state.accounts=[];state.trash=[];state.people=[];state.logs=[];state.users=[];revealed.forEach(v=>clearTimeout(v.timer));revealed.clear();
  closeModal();stopSync();updateChrome();showLogin();
}
async function http(url,opts={},retry=true){
  let t;
  try{t=await token()}catch(e){if(e.message==='auth'){authLost();throw new ApiErr(401,'انتهت الجلسة، سجّل الدخول من جديد')}throw new ApiErr(0,'net')}
  let r;
  try{r=await fetch(url,{...opts,cache:'no-store',headers:{'Content-Type':'application/json',apikey:CFG.anonKey,...(opts.headers||{}),Authorization:'Bearer '+t}})}catch(e){throw new ApiErr(0,'net')}
  if(r.status===401&&retry){S.exp=0;return http(url,opts,false)}
  if(r.status===401){authLost();throw new ApiErr(401,'انتهت الجلسة، سجّل الدخول من جديد')}
  return r;
}
async function fn(method,path,body){
  const r=await http('/api'+path,{method,body:body===undefined?undefined:JSON.stringify(body)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new ApiErr(r.status,d.error||'خطأ غير متوقع');
  return d;
}
async function rest(method,path,body,extra){
  const r=await http(CFG.supabaseUrl+'/rest/v1/'+path,{method,body:body===undefined?undefined:JSON.stringify(body),headers:extra});
  const d=await r.json().catch(()=>null);
  if(!r.ok)throw new ApiErr(r.status,(d&&d.message)||'خطأ في قاعدة البيانات');
  return d;
}
async function fetchAll(path){
  const out=[];
  for(let from=0;;from+=1000){
    const page=await rest('GET',path,undefined,{'Range-Unit':'items',Range:from+'-'+(from+999)});
    out.push(...page);if(page.length<1000)break;
  }
  return out;
}
function errText(e){
  if(e&&e.message==='net')return 'تعذّر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى';
  if(e instanceof ApiErr&&e.status===429)return e.message;
  return (e&&e.message)||'حدث خطأ';
}

/* ---------- تحميل البيانات ---------- */
let pending=0,needRefresh=false,refreshBusy=false,again=false,gen=0,lastOk=0,lastErr=false;
function opStart(){pending++;gen++}
function opEnd(){pending--;gen++;if(pending===0&&needRefresh){needRefresh=false;refresh()}}
async function refresh(){
  if(!S.access)return;
  if(pending>0){needRefresh=true;return}
  if(refreshBusy){again=true;return}
  refreshBusy=true;const g0=gen;
  try{
    const [gs,cs,ps,ls,us]=await Promise.all([
      fetchAll('account_groups?select=*&order=id.desc'),fetchAll('account_copies?select=*&order=id.asc'),
      fetchAll('people?select=*&order=name.asc'),rest('GET','activity_log?select=*&order=ts.desc&limit=500'),
      rest('GET','profiles?select=*&order=created_at.asc')]);
    if(pending>0){needRefresh=true;return}
    if(gen!==g0){again=true;return}
    const gm=new Map(gs.map(g=>[g.id,g]));const live=[],dead=[];
    for(const c of cs){
      const g=gm.get(c.group_id);if(!g)continue;
      const row={id:lbl(c.id),cid:c.id,grp:g.id,copyNo:c.copy_no,device:c.device,status:c.status,ver:c.version,gver:g.version,
        email:g.email,login:g.login,hasPw:g.has_password,plus:g.plus,chargeDate:g.charge_date||'',expiryDate:g.expiry_date||'',
        addedBy:g.added_by,addedAt:g.added_at||'',notes:g.notes,deletedAt:g.deleted_at};
      (g.deleted_at?dead:live).push(row);
    }
    state.accounts=live;state.trash=groupify(dead);
    state.people=ps.map(p=>({id:p.id,name:p.name,job:p.job_title,phone:p.phone,notes:p.notes,ver:p.version}));
    state.logs=ls.map(l=>({id:l.id,ts:l.ts,user:l.user_name,type:l.type,accountId:l.ref,details:l.details}));
    state.users=us;const mine=us.find(u=>u.id===S.uid);
    if(mine){me={id:mine.id,name:mine.full_name,role:mine.role,canPw:mine.role==='admin'||!!mine.can_view_passwords,active:mine.active};}
    if(!mine||!mine.active){blockedAccount();return}
    for(const k in loaded)loaded[k]=true;
    lastOk=Date.now();lastErr=false;updateChrome();render();
  }catch(e){if(!(e instanceof ApiErr&&e.status===401)){lastErr=true;updateChrome()}}
  finally{refreshBusy=false;if(again){again=false;scheduleRefresh(0)}}
}
let rfTimer=null;
function scheduleRefresh(ms=300){clearTimeout(rfTimer);rfTimer=setTimeout(refresh,ms)}

/* ---------- المزامنة: Realtime مع مزامنة دورية احتياطية ---------- */
let sb=null,ch=null,rtOk=false,tick=null;
function rtAuth(){try{if(sb)sb.realtime.setAuth(S.access)}catch(e){}}
function startSync(){
  if(window.supabase&&CFG.supabaseUrl&&!sb){
    try{
      sb=window.supabase.createClient(CFG.supabaseUrl,CFG.anonKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
      rtAuth();
      ch=sb.channel('inv-sync');
      for(const table of TABLES)ch.on('postgres_changes',{event:'*',schema:'public',table},()=>scheduleRefresh());
      ch.subscribe(st=>{const was=rtOk;rtOk=(st==='SUBSCRIBED');updateChrome();if(rtOk&&!was)scheduleRefresh(0)});
    }catch(e){rtOk=false;sb=null}
  }
  if(!tick)tick=setInterval(()=>{
    if(!me)return;
    if(S.exp&&Date.now()>S.exp-120000)refreshSession().catch(()=>{});
    if(document.hidden)return;
    // مع Realtime: تحقق احتياطي كل 45 ثانية. بدونه: كل 5 ثوانٍ
    if(Date.now()-lastOk>(rtOk?45000:5000))refresh();
  },2500);
}
function stopSync(){
  clearInterval(tick);tick=null;rtOk=false;
  try{if(sb&&ch)sb.removeChannel(ch)}catch(e){}
  ch=null;sb=null;
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&me)refresh()});
window.addEventListener('online',()=>{if(me)refresh()});
function setSync(cls,txt){const s=$('#sync');s.className='sync '+cls;s.querySelector('span').textContent=txt}
function updateChrome(){
  if(!me){setSync('','غير مسجّل');$('#who').textContent='';}
  else{
    $('#who').textContent=me.name+(me.role==='admin'?' · مدير':'');
    if(lastErr)setSync('err','انقطع الاتصال، نعيد المحاولة…');
    else if(rtOk)setSync('on','متصل · مباشر');
    else if(lastOk)setSync('on','متصل · مزامنة دورية');
    else setSync('','جارٍ الاتصال…');
  }
  const isAdmin=!!me&&me.role==='admin';
  document.querySelectorAll('[data-tab="users"]').forEach(a=>a.hidden=!isAdmin);
  if(!isAdmin&&tab==='users'){location.hash='#dashboard'}
}

/* ---------- العروض ---------- */
function render(){
  document.querySelectorAll('#nav a').forEach(a=>{if(a.dataset.tab===tab)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  const v=$('#view');
  if(tab==='dashboard')v.innerHTML=viewDashboard();
  else if(tab==='accounts'){if(!$('#accList'))v.innerHTML=viewAccounts();updateAccList()}
  else if(tab==='trash'){if(!$('#trashList'))v.innerHTML=viewTrash();updateTrash()}
  else if(tab==='people'){if(!$('#pplList'))v.innerHTML=viewPeople();updatePeople()}
  else if(tab==='users'){if(!$('#usrList'))v.innerHTML=viewUsers();updateUsers()}
  else if(tab==='log'){if(!$('#logList'))v.innerHTML=viewLog();updateLogList()}
  const t=$('#trashCount');if(t)t.textContent=state.trash.length?' ('+state.trash.length+')':'';
}
function switchTab(t){tab=t;$('#view').innerHTML='';render()}
function timeOf(ts){try{return new Date(ts).toLocaleString('ar-SA-u-nu-latn',{dateStyle:'short',timeStyle:'short'})}catch(e){return ts}}

function viewDashboard(){
  const a=state.accounts,gs=groups();
  const cnt=s=>a.filter(x=>x.status===s).length;
  const kp=(n,l,c='')=>`<div class="kpi ${c}"><b>${num(n)}</b><span>${l}</span></div>`;
  const total=a.length||1;
  const seg=(s,col)=>`<i style="width:${cnt(s)/total*100}%;background:var(${col})" title="${s}"></i>`;
  const ready=a.filter(x=>x.status==='جاهز');
  const soon=gs.filter(g=>g.f.expiryDate&&g.copies.some(c=>c.status!=='مباع'&&c.status!=='غير متوفر')&&daysUntil(g.f.expiryDate)<=30).sort((x,y)=>x.f.expiryDate.localeCompare(y.f.expiryDate)).slice(0,6);
  return `
  <div class="kpis">
    ${kp(gs.length,'عدد الحسابات','k-acc')}${kp(a.length,'إجمالي النسخ')}${kp(cnt('جاهز'),'نسخ جاهزة','k-ok')}${kp(cnt('محجوز'),'نسخ محجوزة','k-warn')}${kp(cnt('مباع'),'نسخ مباعة','k-sold')}${kp(cnt('قيد التجهيز'),'نسخ تحتاج تجهيز','k-prep')}${kp(cnt('غير متوفر'),'نسخ غير متوفرة')}
  </div>
  <div class="grid2">
    <section class="panel">
      <h2>توزيع المخزون</h2>
      <div class="bar" role="img" aria-label="توزيع حالات النسخ">${a.length?seg('جاهز','--ok')+seg('محجوز','--warn')+seg('مباع','--sold')+seg('قيد التجهيز','--prep')+seg('غير متوفر','--bad'):''}</div>
      <div class="legend"><em style="--c:var(--ok)">جاهز ${cnt('جاهز')}</em><em style="--c:var(--warn)">محجوز ${cnt('محجوز')}</em><em style="--c:var(--sold)">مباع ${cnt('مباع')}</em><em style="--c:var(--prep)">قيد التجهيز ${cnt('قيد التجهيز')}</em><em style="--c:var(--bad)">غير متوفر ${cnt('غير متوفر')}</em></div>
      <p class="section-label" style="margin-top:18px">الجاهز للبيع حسب الجهاز</p>
      <ul class="rows">${['PS4','PS5'].map(d=>`<li><span>${d}</span><b>${num(ready.filter(x=>x.device===d).length)}</b></li>`).join('')}</ul>
    </section>
    <section class="panel">
      <h2>اشتراكات تنتهي خلال 30 يوماً</h2>
      ${soon.length?`<ul class="rows">${soon.map(g=>{const d=daysUntil(g.f.expiryDate);return `<li><span><b>حساب ${g.grp}</b> <span class="m ltr">${esc(g.f.email||'')}</span></span><span class="${d<=7?'expiry-soon':''}">${d<0?'منتهٍ منذ '+(-d)+' يوم':d===0?'ينتهي اليوم':'بعد '+d+' يوم'}</span></li>`}).join('')}</ul>`:'<p class="empty">لا توجد اشتراكات قريبة الانتهاء.</p>'}
    </section>
    <section class="panel" style="grid-column:1/-1">
      <h2>آخر العمليات</h2>
      ${state.logs.length?`<ul class="rows">${state.logs.slice(0,6).map(l=>`<li><span>${esc(l.type)} <span class="m">${esc(l.accountId||'')} ${esc(l.details||'')}</span></span><span class="m">${esc(l.user||'')} · ${esc(timeOf(l.ts))}</span></li>`).join('')}</ul>`:'<p class="empty">لم تُسجَّل أي عملية بعد. اذهب إلى «الحسابات» وأضف أول حساب.</p>'}
    </section>
  </div>`;
}

function viewAccounts(){
  return `<div class="toolbar">
    <input class="grow" id="aq" type="search" placeholder="بحث بالبريد أو الرقم أو الملاحظات…" value="${esc(F.aq)}" aria-label="بحث">
    <select id="as" aria-label="حالة المخزون"><option value="">كل الحالات</option>${ACC_STATUS.map(s=>`<option ${F.as===s?'selected':''}>${s}</option>`).join('')}</select>
    <button class="btn" data-act="export-acc">تصدير CSV</button>
    <button class="btn primary" data-act="new-acc">+ إضافة حساب</button>
  </div><div id="accList"></div>`;
}
function updateAccList(){
  const el=$('#accList');if(!el)return;
  if(!loaded.accounts&&!state.accounts.length){el.innerHTML='<p class="empty">جارٍ تحميل الحسابات…</p>';return}
  const q=F.aq.trim().toLowerCase();
  const gs=groups().filter(g=>(!F.as||g.copies.some(c=>c.status===F.as))&&(!q||(g.copies.map(c=>c.id).join(' ')+' '+['email','login','notes','addedBy'].map(k=>g.f[k]||'').join(' ')+' حساب '+g.grp).toLowerCase().includes(q)));
  if(!gs.length){el.innerHTML=`<div class="panel"><p class="empty">${state.accounts.length?'لا توجد حسابات تطابق البحث.':'لا توجد حسابات بعد. اضغط «إضافة حساب» وأدخل بياناته مرة واحدة، وسيُنشئ الموقع 4 نسخ تلقائياً (2 PS4 و2 PS5).'}</p></div>`;return}
  el.innerHTML=`<div class="cards">${gs.map(cardHtml).join('')}</div>`;
}
function pwRow(g){
  const f=g.f;if(!f.hasPw)return `<div class="kv"><span>كلمة المرور</span><span class="val">—</span></div>`;
  if(!me||!me.canPw)return `<div class="kv"><span>كلمة المرور</span><span class="val ltr">••••••••</span><span class="m">لا تملك صلاحية كلمات المرور</span></div>`;
  const r=revealed.get(g.grp);
  return `<div class="kv"><span>كلمة المرور</span><span class="val ltr">${r?esc(r.pw):'••••••••'}</span><button class="link" data-act="toggle-pw" data-grp="${g.grp}">${r?'إخفاء':'إظهار'}</button><button class="link" data-act="copy-pw" data-grp="${g.grp}">نسخ</button></div>`;
}
function cardHtml(g){
  const f=g.f,d=daysUntil(f.expiryDate),warn=d!==null&&d<=14&&g.copies.some(c=>c.status!=='مباع'&&c.status!=='غير متوفر');
  return `<article class="card">
    <div class="card-h"><div><b>حساب ${g.grp}</b><div class="m">${g.copies.length} نسخ · ${esc(f.addedBy?'أضافه '+f.addedBy:'')}</div></div>${plusPill(f.plus)}</div>
    <div class="card-info">
      <div class="kv"><span>البريد</span><span class="val ltr">${esc(f.email||'—')}</span>${f.email?`<button class="link" data-act="copy" data-grp="${g.grp}" data-f="email">نسخ</button>`:''}</div>
      <div class="kv"><span>اسم الدخول</span><span class="val ltr">${esc(f.login||'—')}</span></div>
      ${pwRow(g)}
      <div class="kv"><span>الشحن / الانتهاء</span><span class="val">${fmtDate(f.chargeDate)} ← ${fmtDate(f.expiryDate)}${warn?` <span class="expiry-soon">${d<0?'منتهٍ':'بعد '+d+' يوم'}</span>`:''}</span></div>
      ${f.notes?`<div class="kv"><span>ملاحظات</span><span class="val">${esc(f.notes)}</span></div>`:''}
    </div>
    <ul class="copies">${g.copies.map(c=>`<li><span class="dev">${esc(c.device)}</span><span class="cid">${esc(c.id)}</span>${c.status==='جاهز'?`<button class="btn sm primary" data-act="sell" data-cid="${c.cid}">تم البيع</button>`:''}<select class="stsel" data-cid="${c.cid}" aria-label="حالة ${esc(c.id)}">${ACC_STATUS.map(s=>`<option ${c.status===s?'selected':''}>${s}</option>`).join('')}</select></li>`).join('')}</ul>
    <div class="card-f"><button class="btn sm" data-act="edit-acc" data-grp="${g.grp}">تعديل</button><button class="btn sm danger" data-act="del-acc" data-grp="${g.grp}">حذف الحساب ونسخه</button></div>
  </article>`;
}

function viewTrash(){
  return `<div class="note">الحسابات المحذوفة تبقى محفوظة بكاملها (النسخ وكلمة المرور المشفّرة) ويمكن استعادتها في أي وقت. كل حذف واستعادة يُسجَّل باسم من نفّذه.</div>
  <div class="toolbar"><input class="grow" id="tq" type="search" placeholder="بحث في المحذوفات…" value="${esc(F.tq)}" aria-label="بحث"></div><div id="trashList"></div>`;
}
function deleterOf(grp){const l=state.logs.find(x=>x.type==='حذف حساب'&&x.accountId==='حساب '+grp);return l?l.user:'—'}
function updateTrash(){
  const el=$('#trashList');if(!el)return;
  const q=F.tq.trim().toLowerCase();
  const rows=state.trash.filter(g=>!q||(g.f.email+' '+g.f.login+' حساب '+g.grp).toLowerCase().includes(q));
  if(!rows.length){el.innerHTML=`<div class="panel"><p class="empty">${state.trash.length?'لا توجد نتائج.':'لا توجد حسابات محذوفة.'}</p></div>`;return}
  el.innerHTML=`<div class="tablebox"><table><thead><tr><th>الحساب</th><th>البريد</th><th>النسخ</th><th>حُذف في</th><th>حذفه</th><th></th></tr></thead><tbody>${rows.map(g=>`<tr><td><b>حساب ${g.grp}</b></td><td><span class="ltr">${esc(g.f.email||'—')}</span></td><td>${g.copies.length}</td><td>${esc(timeOf(g.f.deletedAt))}</td><td>${esc(deleterOf(g.grp))}</td><td class="act"><button class="btn sm primary" data-act="restore" data-grp="${g.grp}">استعادة</button></td></tr>`).join('')}</tbody></table></div>`;
}

function viewPeople(){
  return `<div class="note">هنا تسجّل أسماء فريقك لتظهر في خانة «أضيف بواسطة». هذه القائمة للمرجع فقط ولا تمنح أحداً صلاحية الدخول. حسابات الدخول يديرها المدير من تبويب «المستخدمون».</div>
  <div class="toolbar"><input class="grow" id="pq" type="search" placeholder="بحث بالاسم أو المسمى…" value="${esc(F.pq)}" aria-label="بحث"><button class="btn primary" data-act="new-ppl">+ إضافة شخص</button></div><div id="pplList"></div>`;
}
function updatePeople(){
  const el=$('#pplList');if(!el)return;
  const q=F.pq.trim().toLowerCase();
  const rows=state.people.filter(p=>!q||[p.name,p.job,p.phone,p.notes].join(' ').toLowerCase().includes(q)).sort((x,y)=>x.name.localeCompare(y.name,'ar'));
  if(!rows.length){el.innerHTML=`<div class="panel"><p class="empty">${state.people.length?'لا توجد نتائج.':'لم تُضف أي أسماء بعد. اضغط «إضافة شخص».'}</p></div>`;return}
  el.innerHTML=`<div class="tablebox"><table><thead><tr><th>الاسم</th><th>المسمى</th><th>الجوال</th><th>ملاحظات</th><th></th></tr></thead><tbody>${rows.map(p=>`<tr><td><b>${esc(p.name)}</b></td><td>${esc(p.job||'—')}</td><td>${p.phone?`<span class="ltr">${esc(p.phone)}</span>`:'—'}</td><td>${esc(p.notes||'')}</td><td class="act"><button class="btn sm" data-act="edit-ppl" data-id="${esc(p.id)}">تعديل</button><button class="btn sm danger" data-act="del-ppl" data-id="${esc(p.id)}">حذف</button></td></tr>`).join('')}</tbody></table></div>`;
}

function viewUsers(){
  return `<div class="note">المستخدمون هم من يستطيعون تسجيل الدخول. المدير وحده يضيفهم ويوقفهم ويغيّر أدوارهم. «صلاحية كلمات المرور» تتيح إظهار ونسخ وتصدير كلمات مرور PlayStation، وكل استخدام لها يُسجَّل باسم المستخدم.</div>
  <div class="toolbar"><span class="grow"></span><button class="btn primary" data-act="new-usr">+ إضافة مستخدم</button></div><div id="usrList"></div>`;
}
function updateUsers(){
  const el=$('#usrList');if(!el)return;
  if(!me||me.role!=='admin'){el.innerHTML='';return}
  el.innerHTML=`<div class="tablebox"><table><thead><tr><th>الاسم</th><th>البريد</th><th>الدور</th><th>الحالة</th><th>كلمات المرور</th><th></th></tr></thead><tbody>${state.users.map(u=>`<tr><td><b>${esc(u.full_name)}</b>${u.id===me.id?' <span class="m">(أنت)</span>':''}</td><td><span class="ltr">${esc(u.email)}</span></td><td>${u.role==='admin'?'<span class="pill p-new">مدير</span>':'موظف'}</td><td>${u.active?'<span class="pill p-ok">مفعّل</span>':'<span class="pill p-bad">موقوف</span>'}</td><td>${u.role==='admin'?'<span class="m">دائماً</span>':u.can_view_passwords?'<span class="pill p-ok">مسموح</span>':'<span class="pill p-prep">غير مسموح</span>'}</td><td class="act"><button class="btn sm" data-act="edit-usr" data-id="${esc(u.id)}">تعديل</button></td></tr>`).join('')}</tbody></table></div>`;
}

function viewLog(){return `<div class="toolbar"><input class="grow" id="lq" type="search" placeholder="بحث في السجل…" value="${esc(F.lq)}" aria-label="بحث"></div><div id="logList"></div>`}
function updateLogList(){
  const el=$('#logList');if(!el)return;
  const q=F.lq.trim().toLowerCase();
  const rows=state.logs.filter(l=>!q||[l.type,l.user,l.accountId,l.details].join(' ').toLowerCase().includes(q)).slice(0,200);
  if(!rows.length){el.innerHTML='<div class="panel"><p class="empty">السجل فارغ. تُسجَّل هنا تلقائياً كل إضافة وتعديل وحذف.</p></div>';return}
  el.innerHTML=`<div class="tablebox"><table><thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>نوع العملية</th><th>الحساب</th><th>التفاصيل</th></tr></thead><tbody>${rows.map(l=>`<tr><td>${esc(timeOf(l.ts))}</td><td>${esc(l.user||'—')}</td><td>${esc(l.type)}</td><td>${esc(l.accountId||'—')}</td><td>${esc(l.details||'')}</td></tr>`).join('')}</tbody></table></div>`;
}

/* ---------- النماذج ---------- */
let modal=null;
const sel=(name,opts,v)=>`<select id="f_${name}" name="${name}">${opts.map(o=>`<option ${v===o?'selected':''}>${esc(o)}</option>`).join('')}</select>`;
const inp=(name,label,v,o={})=>`<div class="${o.full?'full':''}"><label for="f_${name}">${label}</label><input id="f_${name}" name="${name}" type="${o.t||'text'}" value="${esc(v)}" ${o.ltr?'dir="ltr" style="text-align:right"':''} ${o.list?`list="${o.list}"`:''} ${o.ph?`placeholder="${esc(o.ph)}"`:''} autocomplete="${o.ac||'off'}">${o.hint?`<div class="hint">${o.hint}</div>`:''}</div>`;
const chk=(name,label,v,dis)=>`<div class="full"><label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" name="${name}" ${v?'checked':''} ${dis?'disabled':''} style="width:auto"> ${label}</label></div>`;
function accountForm(g,draft,notice){
  const isNew=!g;const f=draft||(g?g.f:{plus:'مشحون',addedBy:me?me.name:'',addedAt:todayStr()});
  const title=isNew?'إضافة حساب':'تعديل حساب '+g.grp;
  modal={kind:'acc',g,gver:g?g.f.gver:null,vers:g?Object.fromEntries(g.copies.map(c=>[c.cid,{ver:c.ver,status:c.status}])):null};
  const statuses=isNew?COPIES.map(([d,n],i)=>({key:'n'+i,device:d,n,status:(draft&&draft['st_n'+i])||'جاهز'})):g.copies.map(c=>({key:c.cid,device:c.device,n:c.copyNo,status:(draft&&draft['st_'+c.cid])||c.status}));
  const hasPw=!isNew&&g.f.hasPw;
  $('#modalRoot').innerHTML=`<div class="scrim" id="scrim"><form class="modal" id="mform" role="dialog" aria-modal="true" aria-label="${title}">
    <h2>${title}</h2><p class="lead">${isNew?'أدخل بيانات الحساب مرة واحدة، وسيُنشأ منه 4 نسخ تلقائياً: نسختان PS4 ونسختان PS5، بنفس البريد وكلمة المرور والمعلومات.':'التعديل على البيانات يُطبَّق على كل نسخ هذا الحساب.'}</p>
    ${notice||''}
    <div class="fields">
      ${inp('email','البريد الإلكتروني',f.email||'',{t:'email',ltr:1,full:1})}
      ${inp('login','معرّف/اسم الدخول',f.login||'',{ltr:1})}
      ${inp('password','كلمة المرور','',{ltr:1,ac:'new-password',ph:hasPw?'اتركها فارغة للإبقاء على الحالية':'',hint:hasPw?'كلمة المرور الحالية محفوظة مشفّرة ولا تُعرض هنا.':''})}
      <div><label for="f_plus">حالة Plus</label>${sel('plus',PLUS,f.plus||'مشحون')}</div>
      ${inp('chargeDate','تاريخ الشحن',f.chargeDate||'',{t:'date'})}
      ${inp('expiryDate','تاريخ انتهاء الاشتراك',f.expiryDate||'',{t:'date'})}
      ${inp('addedBy','أضيف بواسطة',f.addedBy||'',{list:'peopleList'})}
      ${inp('addedAt','تاريخ الإضافة',f.addedAt||'',{t:'date'})}
      <div class="full"><label for="f_notes">ملاحظات</label><textarea id="f_notes" name="notes">${esc(f.notes||'')}</textarea></div>
      <div class="full sect">حالة كل نسخة</div>
      ${statuses.map(c=>`<div><label for="f_st_${c.key}">${c.device} · نسخة ${c.n}</label>${sel('st_'+c.key,ACC_STATUS,c.status)}</div>`).join('')}
    </div>
    <datalist id="peopleList">${state.people.map(p=>`<option value="${esc(p.name)}">`).join('')}</datalist>
    <p id="ferr" class="hint" style="color:var(--bad)" role="alert"></p>
    <div class="modal-actions"><button class="btn primary" type="submit" id="fsave">${isNew?'إضافة الحساب':'حفظ'}</button><button class="btn" type="button" data-act="close">إلغاء</button></div></form></div>`;
  const fi=$('#f_email');fi&&fi.focus();
}
function personForm(p){
  const isNew=!p;const r=p||{job:JOBS[1]};modal={kind:'ppl',p};
  $('#modalRoot').innerHTML=`<div class="scrim" id="scrim"><form class="modal" id="mform" role="dialog" aria-modal="true" aria-label="شخص">
    <h2>${isNew?'إضافة شخص':'تعديل بيانات '+esc(r.name)}</h2><p class="lead">&nbsp;</p>
    <div class="fields">${inp('name','الاسم',r.name||'',{full:1})}<div><label for="f_job">المسمى الوظيفي</label>${sel('job',JOBS,r.job||JOBS[1])}</div>${inp('phone','الجوال',r.phone||'',{t:'tel',ltr:1})}
    <div class="full"><label for="f_notes">ملاحظات</label><textarea id="f_notes" name="notes">${esc(r.notes||'')}</textarea></div></div>
    <p id="ferr" class="hint" style="color:var(--bad)" role="alert"></p>
    <div class="modal-actions"><button class="btn primary" type="submit" id="fsave">${isNew?'إضافة':'حفظ'}</button><button class="btn" type="button" data-act="close">إلغاء</button></div></form></div>`;
  $('#f_name').focus();
}
function userForm(u){
  const isNew=!u;const self=u&&me&&u.id===me.id;modal={kind:'usr',u};
  $('#modalRoot').innerHTML=`<div class="scrim" id="scrim"><form class="modal" id="mform" role="dialog" aria-modal="true" aria-label="مستخدم">
    <h2>${isNew?'إضافة مستخدم':'تعديل المستخدم '+esc(u.full_name)}</h2><p class="lead">${isNew?'سيدخل المستخدم بالبريد وكلمة المرور التي تحددها هنا. سلّمه إياها بطريقة آمنة.':(self?'لا يمكنك تغيير دورك أو إيقاف حسابك بنفسك.':'&nbsp;')}</p>
    <div class="fields">
      ${inp('fullName','الاسم',isNew?'':u.full_name,{full:1})}
      ${isNew?inp('email','البريد الإلكتروني','',{t:'email',ltr:1,full:1,ac:'off'}):''}
      <div><label for="f_role">الدور</label><select id="f_role" name="role" ${self?'disabled':''}><option value="staff" ${!isNew&&u.role==='staff'||isNew?'selected':''}>موظف</option><option value="admin" ${!isNew&&u.role==='admin'?'selected':''}>مدير</option></select></div>
      ${inp('password',isNew?'كلمة المرور (10 أحرف على الأقل)':'كلمة مرور جديدة (اختياري)','',{ltr:1,ac:'new-password'})}
      ${chk('canViewPasswords','صلاحية كلمات مرور PlayStation (إظهار / نسخ / تصدير، وتُسجَّل)',isNew?false:u.can_view_passwords||u.role==='admin',false)}
      ${isNew?'':chk('active','الحساب مفعّل (إلغاء التحديد يوقف الدخول)',u.active,self)}
    </div>
    <p id="ferr" class="hint" style="color:var(--bad)" role="alert"></p>
    <div class="modal-actions"><button class="btn primary" type="submit" id="fsave">${isNew?'إضافة المستخدم':'حفظ'}</button><button class="btn" type="button" data-act="close">إلغاء</button></div></form></div>`;
  $('#f_fullName').focus();
}
const readForm=()=>{const o={};new FormData($('#mform')).forEach((v,k)=>o[k]=String(v).trim());return o};
function closeModal(){modal=null;$('#modalRoot').innerHTML=''}
let tt;
function toast(m,undo){const t=$('#toast');t.innerHTML=`<span>${esc(m)}${undo?'<button id="undoBtn">تراجع</button>':''}</span>`;clearTimeout(tt);tt=setTimeout(()=>t.innerHTML='',undo?7000:3200);if(undo)$('#undoBtn').onclick=()=>{t.innerHTML='';undo()}}
function formErr(m){const e=$('#ferr');if(e)e.textContent=m}
function busy(on){const b=$('#fsave');if(b)b.disabled=on}

/* ---------- العمليات ---------- */
function acctBody(data){const b={};SHARED.forEach(k=>b[k]=data[k]||'');b.password=data.password||'';return b}
async function saveAccountForm(data){
  const m=modal;busy(true);formErr('');opStart();
  try{
    if(!m.g){
      const body={...acctBody(data),statuses:COPIES.map((_,i)=>data['st_n'+i]||'جاهز')};
      const r=await fn('POST','/accounts',body);
      closeModal();toast('تمت إضافة الحساب'+(r&&r.copies?' مع '+r.copies.length+' نسخ':''));
    }else{
      await putAccount(m,data,m.gver,m.vers);
      closeModal();toast('تم حفظ التعديل');
    }
    scheduleRefresh(0);
  }catch(e){
    if(e instanceof ApiErr&&e.status===409&&m.g){conflictDialog(m,data)}
    else if(e instanceof ApiErr&&e.status===404&&m.g){closeModal();toast('هذا الحساب حُذف بواسطة موظف آخر. تحقق من تبويب «المحذوفات»');scheduleRefresh(0)}
    else{formErr(errText(e));busy(false)}
  }finally{opEnd()}
}
function putAccount(m,data,gver,vers){
  const changes=[];
  for(const c of m.g.copies){const st=data['st_'+c.cid];const base=vers[c.cid];if(st&&base&&st!==base.status)changes.push({id:c.cid,status:st,version:base.ver})}
  return fn('PUT','/accounts/'+m.g.grp,{...acctBody(data),expectedVersion:gver,copyChanges:changes});
}
async function conflictDialog(m,draft){
  closeModal();
  $('#modalRoot').innerHTML=`<div class="scrim" id="scrim"><div class="modal" role="alertdialog" aria-modal="true" style="width:min(520px,100%)">
    <h2>تعارض في التعديل</h2>
    <p class="lead">قام موظف آخر بتعديل «حساب ${m.g.grp}» بعد أن فتحتَ نموذج التعديل، ولذلك <b>لم يُحفظ تعديلك</b> حتى لا نكتب فوق عمله.</p>
    <div class="modal-actions" style="flex-wrap:wrap">
      <button class="btn primary" id="cfReload">عرض آخر بيانات وإعادة المحاولة</button>
      <button class="btn danger" id="cfForce">حفظ تعديلي فوق تعديله</button>
      <button class="btn" id="cfCancel">إلغاء</button></div></div></div>`;
  $('#cfCancel').onclick=()=>{closeModal();scheduleRefresh(0)};
  $('#cfReload').onclick=async()=>{
    await refresh();
    const g=groups().find(x=>x.grp===m.g.grp);
    if(!g){closeModal();toast('هذا الحساب لم يعد موجوداً');return}
    const diffs=SHARED.filter(k=>(draft[k]||'')!==(g.f[k]||'')).map(k=>`<li>${FIELD_LABEL[k]}: كانت قيمتك «${esc(draft[k]||'—')}» والحالية «${esc(g.f[k]||'—')}»</li>`).join('');
    accountForm(g,null,`<div class="note" style="margin-bottom:12px"><b>هذه آخر بيانات الحساب.</b> ${diffs?`الفروقات بينها وبين ما كتبتَه:<ul style="margin:6px 0 0;padding-inline-start:18px">${diffs}</ul>`:''}${draft.password?'<br>أعد إدخال كلمة المرور الجديدة إن كنت تريد تغييرها.':''}</div>`);
  };
  $('#cfForce').onclick=async()=>{
    await refresh();
    const g=groups().find(x=>x.grp===m.g.grp);
    if(!g){closeModal();toast('هذا الحساب لم يعد موجوداً');return}
    const vers=Object.fromEntries(g.copies.map(c=>[c.cid,{ver:c.ver,status:c.status}]));
    const mm={g,gver:g.f.gver,vers};
    try{await putAccount(mm,draft,g.f.gver,vers);closeModal();toast('تم حفظ تعديلك فوق التعديل السابق');scheduleRefresh(0)}
    catch(e){closeModal();toast(e instanceof ApiErr&&e.status===409?'تغيّر الحساب مرة أخرى أثناء الحفظ، لم يُحفظ تعديلك. أعد المحاولة':errText(e))}
  };
}
async function deleteGroup(grp){
  const g=groups().find(x=>x.grp===grp);if(!g)return;
  opStart();
  try{
    await rest('POST','rpc/delete_account_group',{p_id:grp});
    state.accounts=state.accounts.filter(a=>a.grp!==grp);render();
    toast('تم حذف الحساب ونسخه (يمكن استعادته)',()=>restoreGroup(grp));
  }catch(e){toast(e instanceof ApiErr&&e.status===404?'هذا الحساب محذوف مسبقاً':errText(e))}
  finally{opEnd();scheduleRefresh(0)}
}
async function restoreGroup(grp){
  opStart();
  try{await rest('POST','rpc/restore_account_group',{p_id:grp});toast('تمت استعادة حساب '+grp)}
  catch(e){toast(e instanceof ApiErr&&e.status===404?'هذا الحساب مستعاد أو غير موجود':errText(e))}
  finally{opEnd();scheduleRefresh(0)}
}
async function setStatus(cid,status,quiet){
  const c=state.accounts.find(x=>x.cid===cid);if(!c||c.status===status)return;
  const old={status:c.status,ver:c.ver};
  c.status=status;render();opStart();
  try{
    const r=await rest('POST','rpc/set_copy_status',{p_copy_id:cid,p_status:status,p_expected_version:old.ver});
    c.ver=r.version;
    if(!quiet)toast(status==='غير متوفر'?'تم بيع '+c.id+' وأصبحت غير متوفرة':'تم تحديث '+c.id,()=>setStatus(cid,old.status,true));
  }catch(e){
    c.status=old.status;c.ver=old.ver;render();
    if(e instanceof ApiErr&&e.status===409)toast('غيّر موظف آخر حالة '+c.id+' قبل لحظات. لم يُطبَّق تغييرك، وتم تحديث العرض');
    else if(e instanceof ApiErr&&e.status===404)toast('هذه النسخة حُذفت بواسطة موظف آخر');
    else toast('تعذّر حفظ التغيير: '+errText(e));
    scheduleRefresh(0);
  }finally{opEnd()}
}
async function savePerson(data){
  const p=modal.p;if(!data.name){formErr('اكتب اسم الشخص');return}
  const row={name:data.name,job_title:data.job||'',phone:data.phone||'',notes:data.notes||''};
  busy(true);formErr('');opStart();
  try{
    if(!p){await rest('POST','people',row,{Prefer:'return=representation'});toast('تمت إضافة '+data.name)}
    else{
      const r=await rest('PATCH','people?id=eq.'+encodeURIComponent(p.id)+'&version=eq.'+p.ver,row,{Prefer:'return=representation'});
      if(!r||!r.length){closeModal();toast('تم تعديل بيانات '+p.name+' أو حذفها بواسطة موظف آخر قبل حفظك، لم يُطبَّق تعديلك. راجع آخر بياناتها وأعد المحاولة');scheduleRefresh(0);return}
      toast('تم الحفظ');
    }
    closeModal();
  }catch(e){formErr(errText(e));busy(false)}
  finally{opEnd();scheduleRefresh(0)}
}
async function deletePerson(id){
  const p=byId(state.people,id);if(!p)return;
  opStart();
  try{
    const r=await rest('DELETE','people?id=eq.'+encodeURIComponent(id)+'&version=eq.'+p.ver,undefined,{Prefer:'return=representation'});
    if(!r||!r.length){toast('تم تعديل بيانات '+p.name+' بواسطة موظف آخر، لم يُحذف. راجعها ثم أعد المحاولة');return}
    state.people=state.people.filter(x=>x.id!==id);render();
    toast('تم حذف '+p.name,async()=>{try{await rest('POST','people',{name:p.name,job_title:p.job||'',phone:p.phone||'',notes:p.notes||''});toast('تمت استعادة '+p.name)}catch(e){toast(errText(e))}finally{scheduleRefresh(0)}});
  }catch(e){toast(errText(e))}
  finally{opEnd();scheduleRefresh(0)}
}
async function saveUser(data){
  const u=modal.u;busy(true);formErr('');opStart();
  try{
    if(!u){
      await fn('POST','/admin/users',{fullName:data.fullName,email:data.email,password:data.password,role:data.role||'staff',canViewPasswords:data.canViewPasswords==='on'});
      toast('تمت إضافة المستخدم');
    }else{
      const self=u.id===me.id,body={};
      if(data.fullName&&data.fullName!==u.full_name)body.fullName=data.fullName;
      if(!self){
        if(data.role&&data.role!==u.role)body.role=data.role;
        if((data.active==='on')!==u.active)body.active=data.active==='on';
      }
      if(u.role!=='admin'&&(data.canViewPasswords==='on')!==!!u.can_view_passwords)body.canViewPasswords=data.canViewPasswords==='on';
      if(data.password)body.password=data.password;
      if(!Object.keys(body).length){closeModal();return}
      await fn('PATCH','/admin/users/'+u.id,body);
      toast('تم حفظ التعديلات');
    }
    closeModal();
  }catch(e){formErr(errText(e));busy(false)}
  finally{opEnd();scheduleRefresh(0)}
}

/* كلمات المرور: كشف / نسخ / تصدير تتم عبر الخادم (يفك التشفير)، وتُسجَّل باسمك وتوقيتها */
function pwErr(e){
  if(e instanceof ApiErr&&e.status===403)toast(e.message);
  else if(e instanceof ApiErr&&e.status===429)toast(e.message);
  else toast(errText(e));
}
async function togglePw(grp){
  if(revealed.has(grp)){clearTimeout(revealed.get(grp).timer);revealed.delete(grp);updateAccList();return}
  try{
    const r=await fn('POST','/accounts/'+grp+'/reveal');
    const timer=setTimeout(()=>{revealed.delete(grp);updateAccList()},30000);
    revealed.set(grp,{pw:r.password||'',timer});updateAccList();
    scheduleRefresh(800);
  }catch(e){pwErr(e)}
}
async function copyPw(grp){
  let pw;
  try{
    pw=revealed.has(grp)?revealed.get(grp).pw:(await fn('POST','/accounts/'+grp+'/reveal')).password;
  }catch(e){pwErr(e);return}
  try{await navigator.clipboard.writeText(pw||'')}catch(e){toast('تعذّر النسخ تلقائياً. اضغط «إظهار» وانسخها يدوياً');scheduleRefresh(800);return}
  try{await fn('POST','/accounts/'+grp+'/copied');toast('تم نسخ كلمة المرور')}
  catch(e){toast('تم النسخ لكن تعذّر تسجيل العملية في السجل')}
  scheduleRefresh(800);
}
async function copyText(t){try{await navigator.clipboard.writeText(t);toast('تم النسخ')}catch(e){toast('تعذّر النسخ تلقائياً، حدّد النص وانسخه يدوياً')}}
async function exportCsv(){
  let pws=null;
  if(me&&me.canPw){
    if(!confirm('سيتم تصدير كلمات مرور الحسابات وتسجيل العملية باسمك. متابعة؟'))return;
    try{pws=(await fn('GET','/accounts/passwords')).passwords}catch(e){pwErr(e);return}
  }
  const cols=CSV_COLS.filter(c=>c[0]!=='password'||pws);
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows=[...state.accounts].sort((x,y)=>x.cid-y.cid).map(r=>({...r,password:pws?(pws[r.grp]||''):''}));
  const csv='﻿'+[cols.map(c=>q(c[1])).join(','),...rows.map(r=>cols.map(c=>q(r[c[0]])).join(','))].join('\r\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.download='الحسابات-'+todayStr()+'.csv';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  toast(pws?'تم التصدير مع كلمات المرور وسُجّلت العملية':'تم التصدير (بدون كلمات المرور)');
  if(pws)scheduleRefresh(800);
}

/* ---------- الأحداث ---------- */
document.addEventListener('click',e=>{
  if(e.target.id==='scrim'&&modal){closeModal();return}
  const b=e.target.closest('[data-act]');if(!b)return;
  const act=b.dataset.act,grp=Number(b.dataset.grp),id=b.dataset.id,cid=Number(b.dataset.cid);
  if(act==='logout')logout();
  else if(act==='close')closeModal();
  else if(act==='new-acc')accountForm(null);
  else if(act==='edit-acc'){const g=groups().find(g=>g.grp===grp);g&&accountForm(g)}
  else if(act==='del-acc')deleteGroup(grp);
  else if(act==='restore')restoreGroup(grp);
  else if(act==='new-ppl')personForm(null);
  else if(act==='edit-ppl')personForm(byId(state.people,id));
  else if(act==='del-ppl')deletePerson(id);
  else if(act==='new-usr')userForm(null);
  else if(act==='edit-usr')userForm(state.users.find(u=>u.id===id));
  else if(act==='toggle-pw')togglePw(grp);
  else if(act==='copy-pw')copyPw(grp);
  else if(act==='copy'){const g=groups().find(x=>x.grp===grp);g&&copyText(g.f[b.dataset.f]||'')}
  else if(act==='sell')setStatus(cid,'غير متوفر');
  else if(act==='export-acc')exportCsv();
});
document.addEventListener('submit',e=>{
  if(e.target.id!=='mform')return;e.preventDefault();
  const data=readForm();
  if(modal.kind==='acc')saveAccountForm(data);else if(modal.kind==='ppl')savePerson(data);else saveUser(data);
});
document.addEventListener('change',e=>{if(e.target.classList.contains('stsel'))setStatus(Number(e.target.dataset.cid),e.target.value)});
document.addEventListener('input',e=>{
  const id=e.target.id;
  if(id==='aq'||id==='as'){F[id]=e.target.value;updateAccList()}
  else if(id==='pq'){F.pq=e.target.value;updatePeople()}
  else if(id==='lq'){F.lq=e.target.value;updateLogList()}
  else if(id==='tq'){F.tq=e.target.value;updateTrash()}
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#modalRoot').innerHTML)closeModal()});
function route(){const h=location.hash.slice(1);const ok=['dashboard','accounts','trash','people','users','log'];let t=ok.includes(h)?h:'dashboard';if(t==='users'&&!(me&&me.role==='admin'))t='dashboard';switchTab(t)}
window.addEventListener('hashchange',route);

/* ---------- الدخول والإقلاع ---------- */
function showLogin(){$('#login').hidden=false;$('#app').hidden=true;try{$('#le').value=localStorage.getItem('inv_email')||''}catch(e){}($('#le').value?$('#lp'):$('#le')).focus()}
function hideLogin(){$('#login').hidden=true;$('#app').hidden=false}
function blockedAccount(){
  const msg=me&&!me.active?'حسابك موقوف. تواصل مع المدير.':'هذا الحساب غير مفعّل في النظام. تواصل مع المدير.';
  authLost();$('#lerr').textContent=msg;
}
async function logout(){
  try{if(S.access)await fetch(CFG.supabaseUrl+'/auth/v1/logout',{method:'POST',headers:{apikey:CFG.anonKey,Authorization:'Bearer '+S.access}})}catch(e){}
  authLost();
}
async function enter(){
  await refresh();
  if(!me)return false;
  hideLogin();startSync();route();updateChrome();return true;
}
$('#loginForm').addEventListener('submit',async e=>{
  e.preventDefault();const btn=$('#lbtn'),err=$('#lerr');err.textContent='';btn.disabled=true;
  const email=$('#le').value.trim();
  try{
    const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:$('#lp').value})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok){err.textContent=j.error||'تعذّر الدخول';return}
    setSession(j);$('#lp').value='';
    try{localStorage.setItem('inv_email',email)}catch(x){}
    if(!(await enter())&&!$('#lerr').textContent)err.textContent='تعذّر تحميل البيانات. حاول مرة أخرى';
  }catch(x){err.textContent='تعذّر الاتصال بالخادم'}finally{btn.disabled=false}
});
(async function boot(){
  setSync('','جارٍ الاتصال…');
  if(!CFG.supabaseUrl||!CFG.anonKey){$('#lerr').textContent='إعدادات الاتصال ناقصة (config.js).';showLogin();return}
  let rt=null;try{rt=localStorage.getItem('inv_rt')}catch(e){}
  if(!rt){showLogin();return}
  S.refresh=rt;
  try{await refreshSession();const ok=await enter();if(!ok)showLogin()}
  catch(e){if(e.message==='net'){$('#lerr').textContent='تعذّر الاتصال بالخادم. تحقق من الإنترنت ثم أعد تحميل الصفحة.'}showLogin()}
})();
