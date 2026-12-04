"use strict";
const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const KEY='gruppen-duo-iphone';let settings=JSON.parse(localStorage.getItem(KEY)||'{}'),members=[],reports=[],order=[],group='',person='',myRole='';
let reorderMode=false,requesting=false,refreshing=false,pendingTimer=null,reminderTimer=null;const OUTBOX_KEY='gruppen-iphone-report-outbox-v20';let outbox=[];try{outbox=JSON.parse(localStorage.getItem(OUTBOX_KEY)||'[]');if(!Array.isArray(outbox))outbox=[]}catch{outbox=[]}let sendingOutbox=false, activeReportId=null, hiddenSince=0;const REPORT_ERRORS_KEY='gruppen-iphone-report-errors-v34';let reportErrors={};try{reportErrors=JSON.parse(localStorage.getItem(REPORT_ERRORS_KEY)||'{}')||{}}catch{reportErrors={}};const SNAPSHOT_KEY='gruppen-iphone-bootstrap-cache-v31';let lastSendErrorAt=0;
// Contact edits are optimistic and stored separately from the existing report outbox.
// Multiple members may be edited while an earlier change is awaiting a server response.
const CONTACT_OUTBOX_KEY='gruppen-iphone-contacts-outbox-v33';
let contactOutbox=[];try{contactOutbox=JSON.parse(localStorage.getItem(CONTACT_OUTBOX_KEY)||'[]');if(!Array.isArray(contactOutbox))contactOutbox=[]}catch{contactOutbox=[]}
let sendingContacts=false,contactSendFailedAt=0;const contactSuccess=new Map(),contactErrors=new Map();
function saveContacts(){localStorage.setItem(CONTACT_OUTBOX_KEY,JSON.stringify(contactOutbox))}
function contactPending(id){return contactOutbox.some(x=>x.memberId===id)}
function showContactStatus(id){
 const safe=esc(id),pending=contactPending(id);
 if(pending)return `<span class="contact-sync is-sending" role="status" aria-label="Изменения отправляются" title="Изменения ожидают отправки"><span class="contact-spinner"></span></span>`;
 if(contactErrors.has(id))return `<button type="button" class="contact-sync is-error" data-retry-contact="${safe}" title="Ошибка сохранения. Нажмите для повтора" aria-label="Ошибка отправки. Повторить">!</button>`;
 if(contactSuccess.has(id))return `<span class="contact-sync is-success" aria-label="Данные сохранены" title="Сохранено">✓</span>`;
 return '';
}
function applyPendingContacts(){
 for(const entry of contactOutbox){
  let member=members.find(m=>m.id===entry.memberId);
  if(!member&&entry.action==='phoneAddMember'){member={id:entry.memberId,groupId:group||'',role:'',category:entry.data.category||'V'};members.push(member)}
  if(member)Object.assign(member,entry.data,{id:entry.memberId});
 }
}
const MONTH_CACHE_KEY='gruppen-iphone-month-cache-v46';
function readMonthCache(){try{const d=JSON.parse(localStorage.getItem(MONTH_CACHE_KEY)||'null');if(d&&d.token===settings.token&&d.months&&typeof d.months==='object')return d;}catch{}return {token:settings.token,months:{},latest:null};}
function writeMonthCache(d){try{localStorage.setItem(MONTH_CACHE_KEY,JSON.stringify(d));}catch(e){console.warn('Monthly cache unavailable',e);}}
function cacheSnapshot(){if(!settings.token||loadedMonth!==$('month').value)return;const d={token:settings.token,members,reports,order,group,person,myRole,month:loadedMonth,availableMonths,loadedMonth};try{localStorage.setItem(SNAPSHOT_KEY,JSON.stringify(d))}catch{}const c=readMonthCache();if(c.latest&&c.latest.group!==group)c.months={};c.months[loadedMonth]=d;c.latest=d;writeMonthCache(c);}
function clearMonthCache(){localStorage.removeItem(MONTH_CACHE_KEY);localStorage.removeItem(SNAPSHOT_KEY);}
const confirmedWrites=new Map();
function cacheConfirmedReport(data){const c=readMonthCache(),d=c.months[data.month];if(!d)return;d.reports=d.reports.filter(r=>r.memberId!==data.memberId).concat({...data,updatedAt:new Date().toISOString()});if(c.latest?.month===data.month)c.latest=d;writeMonthCache(c);}
function permanentContactError(err){return /недействител|отозван|не найден|не подтвержден|нет прав|доступ запрещ|некоррект|укажи фамилию|нужны имя|превышен предел|invalid|permission|registration|auth/i.test(String(err?.message||''))}
async function flushContactOutbox(){
 if(sendingContacts||!settings.token||!contactOutbox.length||!navigator.onLine)return;
 sendingContacts=true;
 try{
  while(contactOutbox.length){
   const entry=contactOutbox[0];
   try{
    const result=await phoneCall(entry.action,entry.data);
    contactOutbox.shift();saveContacts();contactSendFailedAt=0;
    if(entry.action==='phoneAddMember'&&result?.memberId){
     const member=members.find(m=>m.id===entry.memberId);if(member)member.id=result.memberId;
     // Another edit could have been queued for the newly added participant.
     for(const pending of contactOutbox){if(pending.memberId===entry.memberId){pending.memberId=result.memberId;pending.data.memberId=result.memberId}}
     saveContacts();
    }
    const id=entry.action==='phoneAddMember'?(result?.memberId||entry.memberId):entry.memberId;
    if(!contactPending(id)){
     contactErrors.delete(id);contactSuccess.set(id,Date.now());
     setTimeout(()=>{if(contactSuccess.get(id)&&Date.now()-contactSuccess.get(id)>=4800){contactSuccess.delete(id);render()}},5100);
    }
    cacheSnapshot();render();
    // Fetch server data only after queue drains to avoid replacing unsent local edits.
   }catch(err){
    if(permanentContactError(err)){
     contactOutbox.shift();saveContacts();
     contactErrors.set(entry.memberId,err.message||'Сервер отклонил изменение');
     if(entry.action==='phoneAddMember')members=members.filter(x=>x.id!==entry.memberId);
     else if(entry.before){const member=members.find(x=>x.id===entry.memberId);if(member&&!contactPending(entry.memberId))Object.assign(member,entry.before)}
     applyPendingContacts();cacheSnapshot();render();
     notice('Изменения не приняты сервером: '+(err.message||'Ошибка')+'. Проверьте данные.');
     continue;
    }
    contactSendFailedAt=Date.now();render();
    notice('Нет связи с сервером. Изменения сохранены на телефоне и будут отправлены повторно.');
    break;
   }
  }
 }finally{sendingContacts=false}
}
const serviceTypes=['APV','HPV','HPV-30','HPV-60','HPV-90','V','UV'];
const months=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
function prevMonth(){const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-1);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`}
$('month').value=prevMonth();
let availableMonths=null,loadedMonth='',calendarPeriod=prevMonth(),refreshAgain=false,monthLoadError='';
const show=id=>{for(const x of ['login','pending','active'])$(x).hidden=x!==id;const el=document.querySelector('.screen');el.classList.remove('login-mode','pending-mode','active-mode');el.classList.add(id+'-mode');const progress=$('reportProgress');if(id==='active')$('members').before(progress);else $('notice').before(progress);};
let noticeTimer=null;
function notice(s){$('notice').textContent=s;$('notice').hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>$('notice').hidden=true,4500)}
function save(){localStorage.setItem(KEY,JSON.stringify(settings))}
let bridgeInitialized=false;
function connectBridge(){if(!bridgeInitialized){GoogleBridge.connect(APP_SCRIPT_URL);bridgeInitialized=true}}
function phoneCall(action,payload={}){connectBridge();return GoogleBridge.call(action,payload,settings.token||'')}
const monthNamesAcc=['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
function reportMonthLabel(m){return (monthNamesAcc[Number(m.slice(5))-1]||'выбранный месяц')+' '+m.slice(0,4)}
let loadingClock=null,loadingStarted=0,revealNext=false,interactiveMonth=null,progressHide=null, resolvedIds=new Set(), loadGeneration=0, activeRefreshGeneration=-1, refreshSequence=0;
function clockMarkup(){return '<span class="progress-watch" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M20 3h8M24 3v6M37 9l4 4"/><circle cx="24" cy="27" r="17"/><path class="watch-hand" d="M24 27V15"/><circle cx="24" cy="27" r="1.5"/></svg></span>'}
function startProgress(m){resolvedIds=new Set();loadGeneration++;const el=$('reportProgress');loadingStarted=Date.now();clearTimeout(progressHide);el.classList.remove('closing');el.hidden=false;el.innerHTML=clockMarkup()+'<div><strong>Загружаем отчёты за '+esc(reportMonthLabel(m))+'</strong><small>Пожалуйста, подождите · <span id="reportElapsed">0:00</span><span id="reportCount"></span></small></div>';clearInterval(loadingClock);loadingClock=setInterval(()=>{const t=$('reportElapsed');if(t){const n=Math.floor((Date.now()-loadingStarted)/1000);t.textContent=Math.floor(n/60)+':'+String(n%60).padStart(2,'0')}},250);}
function stopProgress(){clearInterval(loadingClock);loadingClock=null;const el=$('reportProgress');if(el.hidden)return;el.classList.add('closing');clearTimeout(progressHide);progressHide=setTimeout(()=>{el.hidden=true;el.classList.remove('closing')},280);}
function updateFeedback(el,message,busy){if(!el)return;el.replaceChildren();if(busy){const span=document.createElement('span');span.className='update-wheel';span.setAttribute('aria-hidden','true');el.append(span)}el.append(document.createTextNode(message));}
const maxMonth=()=>prevMonth();
function monthAvailable(m){return /^\d{4}-(0[1-9]|1[0-2])$/.test(m)&&m>='2026-01'&&m<=prevMonth()&&(m===prevMonth()||(availableMonths||[]).includes(m)||outbox.some(x=>x.data.month===m))}
function activateMonth(m){loadGeneration++;resolvedIds=new Set();interactiveMonth=null;stopProgress();$('month').value=m;reports=[];loadedMonth='';monthLoadError='';reorderMode=false;const cached=loadOfflineSnapshot();if(!cached&&navigator.onLine){interactiveMonth=m;startProgress(m);}render();if(navigator.onLine)refresh();}
function selectMonth(m){if(!monthAvailable(m)||m===$('month').value)return;activateMonth(m);}
function checkMonthRollover(){const now=prevMonth();if(now!==calendarPeriod){calendarPeriod=now;closeSheet();activateMonth(now)}}
const monthText=m=>{const a=/^(\d{4})-(\d{2})$/.exec(m||'');return a?`${a[1]} · ${months[Number(a[2])-1]}`:'—'};
function statusFor(m){const queued=outbox.find(x=>x.data.memberId===m.id&&x.data.month===$('month').value);if(queued)return {cls:'pending',glyph:'',label:reportErrors[reportKey(queued.data)]?'Ошибка отправки отчёта: '+reportErrors[reportKey(queued.data)]:'Отчёт на телефоне, ожидает подтверждения сервера'};const report=reports.find(x=>x.memberId===m.id);if(report)return {cls:'done',glyph:'✓',label:'Отчёт сохранён'};const now=new Date();const day=now.getDate();const isLatest=$('month').value===prevMonth();if(isLatest&&day>15)return {cls:'late',glyph:'−',label:'Отчёт просрочен'};if(isLatest&&day>10)return {cls:'warn',glyph:'−',label:'Отчёт ожидается'};return {cls:'empty',glyph:'',label:'Нет отчёта'}}
function updateCalendarIcon(){const now=new Date(),abbr=['ЯНВ','ФЕВ','МАР','АПР','МАЙ','ИЮН','ИЮЛ','АВГ','СЕН','ОКТ','НОЯ','ДЕК'];$('todayMonth').textContent=abbr[now.getMonth()];$('todayDay').textContent=String(now.getDate())}
function updatePeriod(){const m=$('month').value;$('periodLabel').innerHTML='<span class="period-year">'+esc(m.slice(0,4))+'</span><span class="period-month">'+esc(months[Number(m.slice(5))-1]||'')+'</span>';updateCalendarIcon();renderMonthChoices()}
function renderMonthChoices(){const active=prevMonth(),lastYear=Math.max(2026,Number(active.slice(0,4)));let html='';for(let year=2026;year<=lastYear;year++){html+=`<div class="month-year">${year}</div><div class="month-grid">`;for(let i=0;i<12;i++){const key=`${year}-${String(i+1).padStart(2,'0')}`,available=monthAvailable(key);html+=`<button type="button" data-period="${key}" ${available?'':'disabled'} class="${key===$('month').value?'current':''}" aria-label="${months[i]} ${year}${available?'':' — недоступно'}">${months[i]}</button>`}html+='</div>'} $('monthChoices').innerHTML=html}
function render(){
 updatePeriod();$('groupName').textContent=group;
 const waiting=loadedMonth!==$('month').value;
 $('addMember').disabled=waiting;
 const blue=waiting||interactiveMonth===$('month').value;
 $('members').setAttribute('aria-busy',String(blue&&!monthLoadError));
 $('addMember').disabled=blue;
 const previousRows=new Map(Array.from($('members').querySelectorAll('[data-member]')).map((row,i)=>[row.dataset.member,{index:i,blue:row.classList.contains('loading-tone')}])) ;
 const warning=monthLoadError?'<div class="empty" role="status">'+esc(monthLoadError)+' <button type="button" data-retry-month>Повторить</button></div>':waiting&&!navigator.onLine?'<div class="empty">Нет соединения. Отчёты пока недоступны.</div>':'';
 const collator=new Intl.Collator(['ru','de','en'],{sensitivity:'base'});
 // The secretary's manual order remains the tie-breaker. Unsubmitted reports are always first.
 const stateById=new Map(members.map(m=>[m.id,statusFor(m)]));
 const all=members.slice().sort((a,b)=>{
  if(blue&&previousRows.has(a.id)&&previousRows.has(b.id))return previousRows.get(a.id).index-previousRows.get(b.id).index;
  const aDone=stateById.get(a.id).cls==='done',bDone=stateById.get(b.id).cls==='done';
  if(aDone!==bDone)return aDone?1:-1;
  const ai=order.indexOf(a.id),bi=order.indexOf(b.id);
  if(ai>=0&&bi>=0)return ai-bi;
  if(ai>=0)return -1;if(bi>=0)return 1;
  return collator.compare(a.lastName||'',b.lastName||'')||collator.compare(a.firstName||'',b.firstName||'');
 });
 const day=new Date().getDate();
 $('members').innerHTML=warning+all.map((m,i)=>{
  const state=stateById.get(m.id),role=m.role==='leader'?'leader':m.role==='assistant'?'assistant':'';
  const rowBlue=blue&&!resolvedIds.has(m.id);
  const rowTone=rowBlue?'loading-tone':(state.cls==='done'||state.cls==='pending')?'reported':$('month').value!==prevMonth()||day<=10?'waiting':'overdue';
  const suffix='';
  return `<div class="member-row ${rowTone}" data-member="${esc(m.id)}" title="${esc(rowBlue?'Отчёт ещё не загружен':state.label+suffix)}"><div class="member-details"><span class="member-names"><span class="member-name ${role}">${esc(m.lastName)} ${esc(m.firstName)}</span></span>${showContactStatus(m.id)}${rowBlue?'':reportSyncIndicator(m)}<button type="button" class="member-action" ${blue?'disabled':''} data-edit="${esc(m.id)}" aria-label="Внести отчёт: ${esc(m.lastName)} ${esc(m.firstName)}"><span aria-hidden="true">•••</span></button></div>${reorderMode?`<div class="order-buttons"><button data-up="${esc(m.id)}" ${i===0?'disabled':''} aria-label="Выше">↑</button><button data-down="${esc(m.id)}" ${i===all.length-1?'disabled':''} aria-label="Ниже">↓</button></div>`:''}</div>`;
 }).join('')||(!waiting?'<div class="empty">В группе пока нет участников.</div>':'');
 const rows=Array.from($('members').querySelectorAll('.member-row'));
 rows.forEach(row=>{if(!row.classList.contains('loading-tone')&&previousRows.get(row.dataset.member)?.blue)row.classList.add('tone-reveal')});
 revealNext=false;
}

async function refresh(){
 if(!settings.token){show('login');return}
 if(refreshing&&activeRefreshGeneration===loadGeneration)return;
 refreshing=true;activeRefreshGeneration=loadGeneration;const seq=++refreshSequence;monthLoadError='';const requestedMonth=$('month').value,gen=loadGeneration,token=settings.token;
 const incremental=interactiveMonth===requestedMonth&&loadedMonth!==requestedMonth;
 const requestStarted=Date.now();
 const current=()=>seq===refreshSequence&&requestedMonth===$('month').value&&gen===loadGeneration&&token===settings.token;
 try{
 const d=await phoneCall('phoneBootstrap',{month:requestedMonth,incremental:false});
 if(!current())return;
 if(d.status==='pending'){clearMonthCache();interactiveMonth=null;stopProgress();show('pending');$('pendingText').textContent='Ваш код отправлен. В ближайшее время заявка будет рассмотрена.';return}
 if(d.status==='rejected'){interactiveMonth=null;stopProgress();clearMonthCache();settings.token='';save();show('login');notice('Регистрация отклонена. Обратитесь к секретарю.');return}
 if(d.status!=='approved')throw Error('Нет подтверждения регистрации');
 members=Array.isArray(d.members)?d.members:[];applyPendingContacts();
 availableMonths=Array.isArray(d.availableMonths)?d.availableMonths.filter(m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m)):null;
 order=Array.isArray(d.order)?d.order:[];group=d.group||'';person=d.person||'';myRole=d.role||'';
 if(incremental&&d.batchTicket){
  reports=[];loadedMonth='';resolvedIds=new Set();show('active');render();
  const ids=(d.members||[]).map(m=>m.id),chunks=[];for(let i=0;i<ids.length;i+=3)chunks.push(ids.slice(i,i+3));
  let next=0,firstError=null;
  async function worker(){while(current()&&!firstError&&next<chunks.length){const batch=chunks[next++];try{
   const r=await phoneCall('phoneReportBatch',{ticket:d.batchTicket,month:requestedMonth,ids:batch});
   if(!current())return;
   if(r.month!==requestedMonth||!Array.isArray(r.ids)||r.ids.length!==batch.length||batch.some(id=>!r.ids.includes(id))||!Array.isArray(r.reports)||r.reports.some(x=>x.month!==requestedMonth||!batch.includes(x.memberId)))throw Error('Неверный ответ сервера');
   // Preserve locally confirmed writes that completed while this request was in flight.
   const fresh=r.reports.filter(x=>!reportSuccess.has(reportKey(x))||!reports.some(y=>y.memberId===x.memberId));
   const keep=reports.filter(x=>!batch.includes(x.memberId)||reportSuccess.has(reportKey(x)));
   reports=keep.concat(fresh.filter(x=>!keep.some(y=>y.memberId===x.memberId)));
   batch.forEach(id=>resolvedIds.add(id));const count=$('reportCount');if(count)count.textContent=' · '+resolvedIds.size+' / '+ids.length;render();
  }catch(e){if(!firstError)firstError=e;}}}
  await Promise.all(Array.from({length:Math.min(3,chunks.length)},worker));
  if(!current())return;if(firstError)throw firstError;
 }else{const fresh=Array.isArray(d.reports)?d.reports.filter(r=>r.month===requestedMonth):[];const keep=reports.filter(r=>r.month===requestedMonth&&(confirmedWrites.get(reportKey(r))||0)>=requestStarted&&members.some(m=>m.id===r.memberId));reports=fresh.filter(r=>!keep.some(k=>k.memberId===r.memberId)).concat(keep);}
 loadedMonth=requestedMonth;cacheSnapshot();show('active');if(interactiveMonth===requestedMonth){interactiveMonth=null;stopProgress()}render();showMonthlyReminder();flushContactOutbox();flushOutbox();flushReminderAcks();decemberReminder();
 }catch(e){if(!current())return;if(/Регистрация не найдена|Регистрация удалена|доступ отозван|регистрация отклонена/i.test(e.message)){interactiveMonth=null;stopProgress();clearMonthCache();settings.token='';save();show('login');notice(e.message)}else {if(loadedMonth===requestedMonth&&!incremental&&interactiveMonth!==requestedMonth){console.warn('Background sync failed',e);return;}if(members.length||!$('active').hidden){monthLoadError='Не удалось загрузить отчёты: '+e.message;show('active');render();notice(monthLoadError)}else notice('Нет связи с сервером QNAP: '+e.message)}}
 finally{if(current()&&interactiveMonth===requestedMonth){interactiveMonth=null;stopProgress();if(!$('active').hidden)render()}if(seq===refreshSequence){refreshing=false;if(requestedMonth!==$('month').value&&settings.token)refresh()}}
}
function showMonthlyReminder(){const now=new Date(),monthKey=`${now.getFullYear()}-${now.getMonth()+1}`;if(now.getDate()!==1||now.getHours()<10)return;
 if(localStorage.getItem('gruppen-month-reminder')===monthKey)return;
 localStorage.setItem('gruppen-month-reminder',monthKey);$('monthReminder').hidden=false;
 setTimeout(()=>$('monthReminder').hidden=true,15000);
 // Notification only while the PWA is executing. Closed-app push requires a push service.
 if('Notification'in window&&Notification.permission==='granted'&&document.visibilityState==='visible')try{new Notification('Группы',{body:'Наступило время собирать отчёты',icon:'icon-192.png'})}catch{} }
const options=(from,to,value)=>Array.from({length:to-from+1},(_,i)=>`<option value="${i+from}" ${Number(value)===i+from?'selected':''}>${i+from}</option>`).join('');
function openSheet(title,html){$('overlay').classList.remove('group-report-overlay');$('formTitle').textContent=title;$('formBody').innerHTML=html;$('overlay').hidden=false}
function closeSheet(){$('overlay').hidden=true;$('overlay').classList.remove('group-report-overlay');$('formBody').innerHTML=''}
function saveOutbox(){localStorage.setItem(OUTBOX_KEY,JSON.stringify(outbox))}
function saveReportErrors(){localStorage.setItem(REPORT_ERRORS_KEY,JSON.stringify(reportErrors))}
function reportKey(data){return String(data.memberId)+'|'+String(data.month)}
function reportSyncIndicator(m){
 const entry=outbox.find(x=>x.data.memberId===m.id&&x.data.month===$('month').value);
 if(entry){const error=reportErrors[reportKey(entry.data)],busy=activeReportId===entry.id;return `<span class="report-sync ${error?'is-error':busy?'is-sending':'is-waiting'}" role="status" title="${esc(error||(busy?'Отправляется':'Сохранено на телефоне, ожидает отправки'))}">${error?'!':busy?'<span class="report-spinner"></span>':'◷'}</span>`}
 const stamp=reportSuccess.get(reportKey({memberId:m.id,month:$('month').value}));
 if(stamp&&Date.now()-stamp<5000)return '<span class="report-sync is-success" role="status" title="Отчёт подтверждён сервером">✓</span>';
 return '';
}
const reportSuccess=new Map();

function rejectedReportError(err){
 return /недействительн|отозван|не найден участник|участник удалён|неверн|недопустим|нет прав|доступ запрещ|выбери|регистрация|изучения|часы|validation|invalid|неизвестная операция/i.test(String(err?.message||''));
}
async function flushOutbox(){
 if(sendingOutbox||!settings.token||!outbox.length||!navigator.onLine)return;
 sendingOutbox=true;
 try{
  for(const entry of [...outbox]){
   if(!outbox.some(x=>x.id===entry.id))continue;
   const key=reportKey(entry.data);
   // A server validation error is not a network issue. Keep data until corrected.
   if(reportErrors[key])continue;
   try{
    activeReportId=entry.id;render();
    const result=await phoneCall('phoneReport',entry.data);
    activeReportId=null;
    if(!result||result.ok!==true)throw Error('Сервер не подтвердил сохранение отчёта');
    outbox=outbox.filter(x=>x.id!==entry.id);
    saveOutbox();confirmedWrites.set(key,Date.now());cacheConfirmedReport(entry.data);delete reportErrors[key];saveReportErrors();lastSendErrorAt=0;
    if(entry.data.month===$('month').value&&!outbox.some(x=>x.data.memberId===entry.data.memberId&&x.data.month===entry.data.month)){
     reports=reports.filter(r=>r.memberId!==entry.data.memberId);
     reports.push({...entry.data,updatedAt:new Date().toISOString()});
     cacheSnapshot();
    }
    reportSuccess.set(key,Date.now());render();
    setTimeout(()=>{if(Date.now()-(reportSuccess.get(key)||0)>=4900){reportSuccess.delete(key);render()}},5100);
   }catch(err){
    activeReportId=null;const msg=String(err?.message||'Неизвестная ошибка');
    if(rejectedReportError(err)){
     reportErrors[key]=msg;saveReportErrors();entry.failed=true;saveOutbox();render();
     notice('Отчёт не принят сервером: '+msg+'. Откройте отчёт участника и исправьте данные.');
     continue;
    }
    entry.failed=true;saveOutbox();lastSendErrorAt=Date.now();render();
    notice('Не удалось отправить отчёт: '+msg+'. Отчёт остался на телефоне, повторим отправку позже.');
    break;
   }
  }
 }finally{sendingOutbox=false;activeReportId=null;render()}
}
function loadOfflineSnapshot(){
 if(!settings.token)return false;
 try{
  const c=readMonthCache();const legacy=JSON.parse(localStorage.getItem(SNAPSHOT_KEY)||'null');
  if(legacy&&legacy.token===settings.token&&Array.isArray(legacy.members)&&Array.isArray(legacy.reports)&&legacy.month&&(legacy.loadedMonth??legacy.month)===legacy.month&&!c.months[legacy.month]){c.months[legacy.month]=legacy;if(!c.latest)c.latest=legacy;writeMonthCache(c);}
  const target=$('month').value,d=c.months[target]||c.latest;
  if(!d||d.token!==settings.token||!Array.isArray(d.members))return false;
  members=d.members;availableMonths=Array.from(new Set([...(c.latest?.availableMonths||[]),...(d.availableMonths||[]),...Object.keys(c.months)]));loadedMonth=c.months[target]&&Array.isArray(d.reports)?target:'';reports=loadedMonth?d.reports.filter(r=>r.month===loadedMonth):[];
  order=Array.isArray(d.order)?d.order:[];group=d.group||'';person=d.person||'';myRole=d.myRole||'';
  applyPendingContacts();show('active');render();decemberReminder();return loadedMonth===target;
 }catch{return false}
}

function editReport(m){const selectedMonth=$('month').value;if(loadedMonth!==selectedMonth&&!outbox.some(x=>x.data.memberId===m.id&&x.data.month===selectedMonth)){notice('Отчёты за выбранный месяц ещё не загружены');return}const r=outbox.find(x=>x.data.memberId===m.id&&x.data.month===$('month').value)?.data||reports.find(x=>x.memberId===m.id&&x.month===selectedMonth)||{},category=r.category||m.effectiveCategory||m.category||'APV';openSheet(m.lastName+' '+m.firstName,`<form id="reportForm"><div class="report-period">${esc(monthText($('month').value))}</div><div class="report-inline-fields"><label class="report-service-field">Вид служения<select name="category">${serviceTypes.map(x=>`<option ${x===category?'selected':''}>${x}</option>`).join('')}</select></label><div class="report-value-field"><label id="hoursField">Часы<select name="hours">${options(0,999,r.hours??0)}</select></label><label id="answerField" hidden>Ответ<select name="answer" class="answer-select"><option value="" ${!r.answer?'selected':''} disabled>Выбрать</option><option value="yes" ${r.answer==='yes'?'selected':''}>Да</option><option value="no" ${r.answer==='no'?'selected':''}>Нет</option></select></label></div><label class="report-studies-field">Изучения<select name="studies">${options(0,10,r.studies??0)}</select></label></div><label>Примечание<textarea name="note" maxlength="3000" placeholder="Заметка">${esc(r.note||'')}</textarea></label><div id="error" class="error" hidden></div><button class="primary" type="submit">Сохранить</button></form>`);
 const form=$('reportForm');const historical=selectedMonth!==prevMonth();function mode(){const hours=['APV','HPV','HPV-30','HPV-60','HPV-90'].includes(form.elements.category.value);$('hoursField').hidden=!hours;$('answerField').hidden=hours}form.elements.category.onchange=mode;mode();
 const answerSelect=form.elements.answer;
 function updateAnswerPlaceholder(){answerSelect.classList.toggle('answer-placeholder',!answerSelect.value)}
 answerSelect.addEventListener('change',updateAnswerPlaceholder);updateAnswerPlaceholder();
 if(historical){if(!r.memberId){openSheet(m.lastName+' '+m.firstName,`<div class="report-period">${esc(monthText(selectedMonth))}</div><p>За этот месяц отчёт отсутствует.</p>`);return}for(const el of form.querySelectorAll('select,textarea'))el.disabled=true;form.querySelector('button[type=submit]').hidden=true;form.onsubmit=e=>e.preventDefault();return;}
 form.onsubmit=e=>{e.preventDefault();if(selectedMonth!==prevMonth()||selectedMonth!==$('month').value){closeSheet();notice('Отчётный период изменился');return}const f=e.currentTarget,submit=f.querySelector('button[type=submit]');if(submit.disabled)return;submit.disabled=true;const data={memberId:m.id,month:selectedMonth,category:f.elements.category.value,hours:Number(f.elements.hours.value),answer:f.elements.answer.value,studies:Number(f.elements.studies.value),note:f.elements.note.value};if(['V','UV'].includes(data.category)&&!['yes','no'].includes(data.answer)){submit.disabled=false;$('error').textContent='Для V и UV необходимо выбрать «Да» или «Нет»';$('error').hidden=false;return}delete reportErrors[reportKey(data)];saveReportErrors();outbox=outbox.filter(x=>!(x.data.memberId===data.memberId&&x.data.month===data.month));outbox.push({id:String(Date.now())+'-'+Math.random().toString(36).slice(2),data,failed:false});saveOutbox();closeSheet();render();notice(navigator.onLine?'Сохранено на телефоне. Отправляем на сервер QNAP…':'Сохранено на телефоне. Отправим при появлении интернета.');if(navigator.onLine)flushOutbox()}}
const contactFields=['firstName','lastName'];
function memberFormHtml(m){
 const val=k=>esc(m?.[k]||'');
 return `<form id="contactForm" class="contact-form"><div class="contact-name-row"><label>Имя<input required name="firstName" maxlength="120" value="${val('firstName')}"></label><label>Фамилия<input required name="lastName" maxlength="120" value="${val('lastName')}"></label></div>${!m?`<label>Вид служения<select name="category"><option value="">Выбрать</option>${serviceTypes.map(x=>`<option value="${x}">${x}</option>`).join('')}</select></label>`:''}<p class="hint">Группа ${esc(group)}. Назначения изменяет секретарь.</p><div id="error" class="error" hidden></div><button class="primary" type="submit">Сохранить</button></form>`;
}
function editMemberContact(m=null){closeSettings();openSheet(m?'Редактировать участника':'Новый участник',memberFormHtml(m));
 $('contactForm').onsubmit=e=>{e.preventDefault();const f=e.currentTarget,btn=f.querySelector('[type=submit]');if(btn.disabled)return;const data={};for(const k of contactFields)data[k]=f.elements[k].value.trim();if(!m)data.category=f.elements.category.value;
 if(!data.firstName||!data.lastName){$('error').hidden=false;$('error').textContent='Укажи фамилию и имя';return}
 if(!m&&!serviceTypes.includes(data.category)){$('error').hidden=false;$('error').textContent='Выбери вид служения';return}
 const id=m?.id||'local-'+Date.now()+'-'+Math.random().toString(36).slice(2),before=m?Object.fromEntries(contactFields.map(k=>[k,m[k]||''])):null;
 if(m)data.memberId=id;
 const entry={id:'edit-'+Date.now()+'-'+Math.random().toString(36).slice(2),memberId:id,action:m?'phoneUpdateMember':'phoneAddMember',data,before};
 // When a new member is still local, update its queued creation instead of sending an invalid temporary member ID.
 const create=contactOutbox.find(x=>x.memberId===id&&x.action==='phoneAddMember');
 if(create){Object.assign(create.data,data);delete create.data.memberId}else contactOutbox.push(entry);
 try{saveContacts()}catch(err){$('error').hidden=false;$('error').textContent='Не удалось сохранить на телефоне. Освободи место и повтори.';return}
 if(m)Object.assign(m,data);else members.push({...data,id,groupId:group,role:''});
 contactErrors.delete(id);contactSuccess.delete(id);cacheSnapshot();closeSheet();render();
 notice(navigator.onLine?'Изменения сохранены на телефоне. Отправляются…':'Изменения сохранены на телефоне. Отправим при появлении интернета.');
 if(navigator.onLine)flushContactOutbox();
 }
}
function addMember(){editMemberContact()}
function viewMember(m){const fields=[['Имя',m.firstName],['Фамилия',m.lastName],['Вид служения',m.category]];
 openSheet('Информация об участнике',`<div class="contact-view">${fields.map(([label,value])=>`<div><span>${esc(label)}</span><strong>${esc(value||'—')}</strong></div>`).join('')}</div><div class="contact-actions"><button type="button" id="contactClose">Закрыть</button><button type="button" id="contactEdit" class="primary">Изменить</button></div>`);
 $('contactClose').onclick=closeSheet;$('contactEdit').onclick=()=>editMemberContact(m);
}
function chooseMember(mode){closeSettings();openSheet(mode==='view'?'Информация об участниках':'Редактировать',`<div class="contact-choices">${members.slice().sort((a,b)=>String(a.lastName||'').localeCompare(String(b.lastName||''),'ru')).map(m=>`<button type="button" data-contact-id="${esc(m.id)}">${esc(m.lastName)} ${esc(m.firstName)}</button>`).join('')}</div>`);
 $('formBody').onclick=e=>{const b=e.target.closest('[data-contact-id]');if(!b)return;const m=members.find(x=>x.id===b.dataset.contactId);if(m)(mode==='view'?viewMember(m):editMemberContact(m))};
}

async function removeMember(m){if(m.role){notice('Удалять ответственного и помощника может только секретарь');return}if(!confirm('Удалить участника '+m.lastName+' '+m.firstName+' из списка? Его JSON останется на Google Drive.'))return;try{await phoneCall('phoneRemoveMember',{memberId:m.id});await refresh();notice('Участник скрыт из группы')}catch(e){notice(e.message)}}

const DECEMBER_ACK_KEY='gruppen-december-ack-v32';let reminderAcks=[];try{reminderAcks=JSON.parse(localStorage.getItem(DECEMBER_ACK_KEY)||'[]')}catch{reminderAcks=[]}
function saveReminderAcks(){localStorage.setItem(DECEMBER_ACK_KEY,JSON.stringify(reminderAcks))}
let decemberShownKey='';
function decemberDate(){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date());return Object.fromEntries(parts.map(p=>[p.type,p.value]))}
function decemberReminder(){if(!settings.token||myRole!=='leader'||$('active').hidden||!$('overlay').hidden)return;const d=decemberDate(),year=Number(d.year),day=Number(d.day);
 if(Number(d.month)!==12||![15,22].includes(day)||Number(d.hour)<10)return;
 const id=`${year}-${day}-${settings.token}`;if(reminderAcks.some(x=>x.id===id)||decemberShownKey===id)return;
 decemberShownKey=id;const msg=day===15?'Наступило время проверить верность контактных данных возвещателей вашей группы! Пожалуйста, сделайте проверку в течение 14 дней.':'Время проверить верность контактных данных возвещателей вашей группы подходит к концу! У вас осталась ещё неделя. Пожалуйста, сделайте проверку в течение 7 дней.';
 openSheet('Напоминание',`<div class="reminder-brand"><img src="icon-192.png" alt=""> <strong>Группы</strong></div><p>${esc(msg)}</p><p class="hint">${day} декабря ${year}</p><button id="reminderRead" class="primary">Прочитано</button>`);
 $('reminderRead').onclick=()=>{reminderAcks.push({id,year,day,confirmed:false});saveReminderAcks();closeSheet();flushReminderAcks()};
}
async function flushReminderAcks(){if(!settings.token||!navigator.onLine)return;for(const r of [...reminderAcks]){if(r.confirmed)continue;try{await phoneCall('phoneReminderAck',{year:r.year,day:r.day});r.confirmed=true;saveReminderAcks()}catch(e){console.warn('Подтверждение прочтения ожидает сервера',e);break}}}

const digits=Array.from(document.querySelectorAll('.code-digit')),joinedCode=$('joinedCode');
function setDigits(text,start=0){const numbers=String(text||'').replace(/\D/g,'');if(!numbers)return;for(let i=0;i<numbers.length&&start+i<4;i++)digits[start+i].value=numbers[i];joinedCode.value=digits.map(x=>x.value).join('');digits[Math.min(start+numbers.length,3)].focus()}
digits.forEach((field,i)=>{field.addEventListener('input',()=>{const v=field.value.replace(/\D/g,'');field.value='';setDigits(v,i);if(!v)joinedCode.value=digits.map(x=>x.value).join('')});field.addEventListener('paste',e=>{const v=e.clipboardData?.getData('text')||'';if(/\d/.test(v)){e.preventDefault();setDigits(v,i)}});field.addEventListener('keydown',e=>{if(e.key==='Backspace'){if(field.value)field.value='';else if(i>0){digits[i-1].value='';digits[i-1].focus()}joinedCode.value=digits.map(x=>x.value).join('');e.preventDefault()}else if(e.key==='ArrowLeft'&&i>0){e.preventDefault();digits[i-1].focus()}else if(e.key==='ArrowRight'&&i<3){e.preventDefault();digits[i+1].focus()}});field.addEventListener('focus',()=>field.select())});
$('loginForm').onsubmit=async e=>{e.preventDefault();if(requesting)return;const code=digits.map(x=>x.value).join('');if(!/^\d{4}$/.test(code)){notice('Введите все четыре цифры кода');digits.find(x=>!x.value)?.focus();return}requesting=true;const btn=$('loginForm').querySelector('button');btn.disabled=true;show('pending');$('pendingText').textContent='Отправляем ваш код…';try{const a=await phoneCall('phoneRegister',{code});settings.token=a.token;save();$('pendingText').textContent='Ваш код отправлен. В ближайшее время заявка будет рассмотрена.';refresh()}catch(ex){show('login');notice(ex.message)}finally{requesting=false;btn.disabled=false}};
$('refreshReports').onclick=()=>{closeSettings();interactiveMonth=$('month').value;startProgress(interactiveMonth);render();refresh()};$('check').onclick=refresh;$('calendarToggle').onclick=()=>{$('monthPanel').hidden=!$('monthPanel').hidden;closeSettings();if(!$('monthPanel').hidden&&availableMonths===null){notice('Получаем список отчётных месяцев…');refresh()}};
$('monthChoices').onclick=e=>{const b=e.target.closest('[data-period]');if(!b||b.disabled||!monthAvailable(b.dataset.period))return;$('monthPanel').hidden=true;selectMonth(b.dataset.period)};
function closeSettings(){$('settingsLayer').hidden=true;$('gear').setAttribute('aria-expanded','false')}
$('gear').onclick=()=>{$('monthPanel').hidden=true;$('settingsLayer').hidden=!$('settingsLayer').hidden;$('gear').setAttribute('aria-expanded',String(!$('settingsLayer').hidden))};
$('settingsLayer').onclick=e=>{if(e.target===$('settingsLayer'))closeSettings()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('settingsLayer').hidden)closeSettings()});
$('addMember').onclick=addMember;
$('editContacts').onclick=()=>chooseMember('edit');$('viewContacts').onclick=()=>chooseMember('view');$('reorderToggle').onclick=()=>{reorderMode=!reorderMode;$('reorderToggle').textContent=reorderMode?'Завершить изменение порядка':'Изменить порядок участников';closeSettings();render()};
$('aboutApp').onclick=()=>{closeSettings();openSheet('О программе',`<div class="about-app"><p id="updateStatus">Версия ${esc(APP_VERSION)}</p><button class="primary" id="installUpdate" type="button" hidden>Обновить программу</button></div>`);$('installUpdate').onclick=installAppUpdate;checkAppUpdate(false)};
let newAvailableVersion='';
async function checkAppUpdate(interactive=false){
 const status=$('updateStatus'),button=$('installUpdate');
 if(interactive)updateFeedback(status,'Проверяем наличие обновлений…',true);
 try{
  const url=new URL('version.json',location.href);url.searchParams.set('t',String(Date.now()));
  const res=await fetch(url.href,{cache:'no-store'});if(!res.ok)throw Error('HTTP '+res.status);
  const manifest=await res.json();const next=String(manifest.version||'');if(!/^\d+(?:\.\d+)*$/.test(next))throw Error('Некорректный номер версии');
  newAvailableVersion=next.split('.').map(Number).reduce((v,n)=>v*1000+n,0)>APP_VERSION.split('.').map(Number).reduce((v,n)=>v*1000+n,0)?next:'';
  if(status)status.textContent=newAvailableVersion?'Доступна новая версия: '+newAvailableVersion:'Актуальная версия '+APP_VERSION;
  if(button)button.hidden=!newAvailableVersion;
 }catch(err){if(status)status.textContent='Версия '+APP_VERSION+' — проверка недоступна';else if(interactive)notice('Не удалось проверить обновление: '+err.message)}
}
async function installAppUpdate(){
 const status=$('updateStatus');updateFeedback(status,'Загружаем обновление…',true);
 try{
  if('serviceWorker'in navigator){const reg=await navigator.serviceWorker.getRegistration();if(reg){await reg.update();await navigator.serviceWorker.ready}}
  // Delete only this application's asset cache. Never clear localStorage, tokens or report queues.
  if('caches'in window){const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('gruppen-iphone-')).map(k=>caches.delete(k)))}
  location.replace(location.pathname+"?updated="+Date.now());
 }catch(e){if(status)status.textContent='Не получилось применить обновление: '+e.message}
}


function openGroupReport(){
 closeSettings();
 const month=$('month').value;
 if(loadedMonth!==month||interactiveMonth){notice('Отчёты за выбранный месяц ещё не загружены');return;}
 const ids=Array.from($('members').querySelectorAll('[data-member]'),x=>x.dataset.member);
 const byId=new Map(members.map(m=>[m.id,m]));
 const reportFor=m=>outbox.find(x=>x.data.memberId===m.id&&x.data.month===month)?.data||reports.find(x=>x.memberId===m.id&&x.month===month);
 const categoryFor=m=>reportFor(m)?.category||m.effectiveCategory||m.category||'';
 const rank=c=>c==='APV'?0:/^HPV(?:-(30|60|90))?$/.test(c)?1:c==='V'?2:c==='UV'?3:4;
 const collator=new Intl.Collator('ru',{sensitivity:'base'});
 const people=ids.map(id=>byId.get(id)).filter(Boolean).sort((a,b)=>rank(categoryFor(a))-rank(categoryFor(b))||collator.compare(a.lastName||'',b.lastName||'')||collator.compare(a.firstName||'',b.firstName||''));
 const notes=[];
 const rows=people.map(m=>{
  const queued=outbox.find(x=>x.data.memberId===m.id&&x.data.month===month);
  const r=queued?.data||reports.find(x=>x.memberId===m.id&&x.month===month);
  const cat=r?.category||m.effectiveCategory||m.category||'';
  const answer=String(r?.answer||'').toLowerCase();
  const value=!r?'':/^(APV|HPV(?:-(30|60|90))?)$/.test(cat)?(r.hours??''):['yes','ja','да'].includes(answer)?'Да':['no','nein','нет'].includes(answer)?'Нет':'';
  const note=String(r?.note||'').trim();
  let info='';if(note){const i=notes.push({name:[m.lastName,m.firstName].filter(Boolean).join(' '),note})-1;info=`<button type="button" class="group-note-icon" data-note-index="${i}" aria-label="Примечание: ${esc(m.lastName)}">ⓘ</button>`;}
  return `<tr><td>${esc([m.lastName,m.firstName].filter(Boolean).join(' '))}</td><td>${esc(cat)}</td><td>${esc(String(value))}${queued?'<span class="group-queued" title="Ожидает отправки">*</span>':''}</td><td>${Number(r?.studies)>0?esc(String(r.studies)):''}</td><td>${info}</td></tr>`;
 }).join('');
 openSheet('Группа '+group,`<div class="group-report-period">${esc(monthText(month))}</div><table class="group-report-table"><colgroup><col style="width:51%"><col style="width:17%"><col style="width:15%"><col style="width:10%"><col style="width:7%"></colgroup><thead><tr><th>Фамилия</th><th>Вид</th><th>Часы / Да</th><th>Изуч.</th><th aria-label="Примечание"></th></tr></thead><tbody>${rows}</tbody></table>${people.length?'':'<p class="group-report-period">В группе пока нет участников.</p>'}${outbox.some(x=>x.data.month===month&&byId.has(x.data.memberId))?'<p class="group-report-period">* Ожидает отправки на сервер</p>':''}<div id="groupNoteLayer" class="group-note-layer" hidden><section role="dialog" aria-modal="true" aria-label="Примечание" class="group-note-dialog"><div class="group-note-head"><span id="groupNoteName"></span><button type="button" id="groupNoteClose" aria-label="Закрыть примечание">×</button></div><div id="groupNoteText"></div></section></div>`);
 $('overlay').classList.add('group-report-overlay');
 $('formBody').querySelectorAll('[data-note-index]').forEach(b=>b.onclick=()=>{const n=notes[Number(b.dataset.noteIndex)];if(!n)return;$('groupNoteName').textContent=n.name;$('groupNoteText').textContent=n.note;$('groupNoteLayer').hidden=false;$('groupNoteClose').focus();});
 $('groupNoteClose').onclick=()=>{$('groupNoteLayer').hidden=true};
 $('groupNoteLayer').onclick=e=>{if(e.target===$('groupNoteLayer'))$('groupNoteLayer').hidden=true};
}
$('groupReport').onclick=openGroupReport;

$('groupInfo').onclick=()=>{closeSettings();openSheet('Информация о группе',`<div class="about-app"><p><strong>Группа ${esc(group||'—')}</strong></p><p>Количество участников: <strong>${members.length}</strong></p></div>`)};
$('notifyToggle').onclick=()=>{if(!('Notification'in window)){notice('Уведомления не поддерживаются в этом браузере');return}Notification.requestPermission().then(p=>notice(p==='granted'?'Уведомления разрешены':'Уведомления не разрешены'))};
let touchStart=null;
$('members').addEventListener('touchstart',e=>{const row=e.target.closest('[data-member]');if(row&&e.touches.length===1)touchStart={id:row.dataset.member,x:e.touches[0].clientX,y:e.touches[0].clientY}},{passive:true});
$('members').addEventListener('touchend',e=>{if(loadedMonth!==$('month').value||interactiveMonth||!touchStart||!e.changedTouches.length){touchStart=null;return;}const end=e.changedTouches[0],dx=end.clientX-touchStart.x,dy=end.clientY-touchStart.y,id=touchStart.id;touchStart=null;if(dx<-85&&Math.abs(dy)<50){const m=members.find(x=>x.id===id);if(m)removeMember(m)}},{passive:true});
$('members').onclick=async e=>{if(e.target.closest('[data-retry-month]')){monthLoadError='';interactiveMonth=$('month').value;startProgress(interactiveMonth);render();refresh();return;}const retry=e.target.closest('[data-retry-contact]');if(retry){const id=retry.dataset.retryContact;contactErrors.delete(id);render();notice('Откройте участника и повторите сохранение');return}const edit=e.target.closest('[data-edit]'),up=e.target.closest('[data-up]'),down=e.target.closest('[data-down]');if(edit&&!reorderMode){const m=members.find(x=>x.id===edit.dataset.edit);if(m)editReport(m);return}if(up||down){const id=up?.dataset.up||down.dataset.down;const sorted=members.slice().sort((a,b)=>{const ai=order.indexOf(a.id),bi=order.indexOf(b.id);return (ai<0?9999:ai)-(bi<0?9999:bi)});const index=sorted.findIndex(m=>m.id===id),next=index+(up?-1:1);if(next<0||next>=sorted.length)return;[sorted[index],sorted[next]]=[sorted[next],sorted[index]];const ids=sorted.map(m=>m.id);try{await phoneCall('phoneReorder',{ids});order=ids;render()}catch(ex){notice(ex.message)}}};
$('close').onclick=closeSheet;$('overlay').onclick=e=>{if(e.target===$('overlay'))closeSheet()};
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js?v=48',{updateViaCache:'none'}).catch(()=>{});
connectBridge();checkAppUpdate(false);if(settings.token){const cached=loadOfflineSnapshot();if(navigator.onLine){if(!cached){interactiveMonth=$('month').value;startProgress(interactiveMonth);render();}flushOutbox();flushContactOutbox();refresh()}else notice('Работа без интернета: новые отчёты сохраняются на телефоне.')}else show('login');
let phoneNetworkRecovery=false;
function recoverPhoneConnection(){
 if(phoneNetworkRecovery||!navigator.onLine)return;
 phoneNetworkRecovery=true;
 try{GoogleBridge.reconnect();bridgeInitialized=true}catch(e){console.warn('Подключение ожидает сеть',e)}
 setTimeout(()=>{phoneNetworkRecovery=false;if(settings.token){refresh();flushOutbox();flushContactOutbox();flushReminderAcks()}},1800);
}
window.addEventListener('online',()=>{notice('Соединение восстановлено. Синхронизируем данные…');recoverPhoneConnection()});
setInterval(()=>{if(settings.token&&!document.hidden&&$('overlay').hidden&&navigator.onLine){if(contactOutbox.length&&(!contactSendFailedAt||Date.now()-contactSendFailedAt>60000))flushContactOutbox();if(outbox.length){if(!lastSendErrorAt||Date.now()-lastSendErrorAt>60000)flushOutbox()}else if(!contactOutbox.length&&$('month').value===prevMonth())refresh()}},120000);
setInterval(()=>{if(settings.token&&!document.hidden&&!$('active').hidden){checkMonthRollover();showMonthlyReminder();decemberReminder();flushReminderAcks()}},60000);
document.addEventListener('visibilitychange',()=>{if(document.hidden){hiddenSince=Date.now();return;}checkMonthRollover();decemberReminder();checkAppUpdate(false);if(settings.token&&navigator.onLine){if(hiddenSince&&Date.now()-hiddenSince>5000&&sendingOutbox){recoverPhoneConnection();}else{flushOutbox();flushContactOutbox();refresh();flushReminderAcks();}}hiddenSince=0;});
window.addEventListener('pageshow',()=>{if(settings.token&&navigator.onLine)flushOutbox()});
setInterval(()=>{if(settings.token&&!document.hidden&&navigator.onLine&&outbox.length&&!sendingOutbox&&Date.now()-lastSendErrorAt>10000)flushOutbox()},10000);

function haptic(){if(settings.haptic!==false&&typeof navigator.vibrate==='function'){try{navigator.vibrate(12)}catch{}}}
document.addEventListener('click',e=>{const b=e.target.closest('button');if(b&&!b.disabled)haptic()},true);
document.addEventListener('change',e=>{if(e.target.matches('select,input:not([type=hidden])'))haptic()},true);
$('hapticToggle').onclick=()=>{settings.haptic=settings.haptic===false;save();updateHapticLabel()};
function updateHapticLabel(){$('hapticToggle').textContent='Тактильный отклик: '+(settings.haptic===false?'выключен':'включён');$('hapticToggle').setAttribute('aria-pressed',String(settings.haptic!==false))}updateHapticLabel();
