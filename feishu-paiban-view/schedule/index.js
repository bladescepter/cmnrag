import {policyFor,roundEvents,roundState,checkAssignment} from './rules.mjs';
import {weekdayCounts} from './engine/weekdays.mjs';
import {planningInput,scheduleIntervals} from './workbench.mjs';
import {connect} from './feishu.js';
import {DAY,dayOf,timestamp,date,iso,short,range,label,interval,runs,editions,derive,summarize,overlaps} from './model.mjs';

const $=id=>document.getElementById(id);
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today=dayOf(Date.now());
const startMonth=d=>d-date(d).getUTCDate()+1;
const changeMonth=(d,n)=>Date.UTC(date(d).getUTCFullYear(),date(d).getUTCMonth()+n,1)/DAY;
const option=(id,name)=>`<option value="${escape(id)}">${escape(name)}</option>`;
let api,model,period='',periods=[],visible=[],counts,busy=false,pending=false,timer,noticeTimer;
let picked=[],month,anchor=null,multi=false,editing=null,noteRow,confirmCancel=false;
let revision=0, syncing=false;
const sheet=document.querySelector('.sheet');
const modal=()=>document.querySelector('dialog[open]');
const baseline='试验区 · 飞书同步';
function notice(message){
  clearTimeout(noticeTimer);
  $('notice').textContent=message;
  if(message!==baseline)noticeTimer=setTimeout(()=>$('notice').textContent=baseline,3500);
}
function error(message){
  const dialog=modal();
  if(dialog)dialog.querySelector('.failure').textContent=message;
  else { $('error').hidden=!message; $('error').textContent=message; }
}
function lockUI(value){
  busy=value;
  $('busy').hidden=!value;
  $('app').inert=value;
  if(modal())modal().inert=value;
}
function scheduleRefresh(){
  if(draft){
    $('savePlan').disabled=true;
    if(!busy&&!draft.failed)error('飞书记录有变动，请刷新后重新生成。');
  }
  pending=true;
  clearTimeout(timer);
  timer=setTimeout(syncChanges,850);
}
// Keep the editor usable while Feishu delivers a burst of record changes.
// Never replace an active draft or apply a snapshot older than a local write.
async function syncChanges(){
  const editingNow=()=>busy||draft||modal()||document.activeElement?.matches('select');
  if(!pending||syncing||editingNow())return;
  syncing=true; pending=false;
  const version=revision;
  try{
    const [rows,leaves,rules]=await api.read();
    if(version!==revision||editingNow())pending=true;
    else if(!pending)setData(rows,leaves,rules);
  }catch(e){if(!editingNow())error('自动同步失败，请刷新 · '+e.message);}
  finally{syncing=false;if(pending&&!editingNow())scheduleRefresh();}
}
document.addEventListener('focusout',()=>{if(pending&&!busy)scheduleRefresh();});
async function refresh(){
  if(busy||modal())return;
  clearPlan();
  revision++;lockUI(true);pending=false;error('');
  try{
    if(!api){api=await connect(); api.watch(scheduleRefresh);}
    const [rows,leaves,rules]=await api.read();
    setData(rows,leaves,rules);
    notice(baseline);
  }catch(e){error('同步失败 · '+e.message);notice('尚未同步');}
  finally{lockUI(false);if(pending)scheduleRefresh();}
}
let ruleRows=[],showRolling=false,showWeekdays=false;
function setData(rows,leaves,rules){
  ruleRows=rules;
  const next=derive(rows,leaves);
  if(!next.periods.size)throw Error('没有可读的排班周期');
  model=next;
  for(const rule of rules){
    const p=rule.人员?.[0];
    if(p)model.people.set(p.id,p);
  }
  periods=[...model.periods.keys()].sort();
  if(!model.periods.has(period)){
    const current=model.schedule.find(v=>v.day===today);
    period=label(current?.raw.周期)||periods.find(k=>k>=iso(today).slice(0,7))||periods.at(-1);
  }
  $('period').innerHTML=periods.map(key=>{
    const list=model.periods.get(key);
    const days=list.filter(r=>r.raw.见报日期!=null||!label(r.raw.当日出版).includes('休刊'));
    const first=days[0]??list[0],last=days.at(-1)??list.at(-1);
    return option(key,key+' · 见报 '+range(first.raw.issueDay,last.raw.issueDay));
  }).join('');
  render();
}
async function write(action,message){
  if(busy)return;
  revision++;lockUI(true);error('');notice('正在保存…');
  try{
    await action();
    if(modal()){modal().inert=false;modal().close();}
    render();notice(message);
  }catch(e){
    render();error(e.message||'写入未确认，请刷新核对');notice('请核对保存结果');
    pending=true;
  }finally{lockUI(false);if(pending)scheduleRefresh();}
}
function edit(row,key,value){
  return write(async()=>{
    if(value&&key.endsWith('编辑'))checkAssignment(model,period,ruleRows,row,key==='一版编辑'?0:1,value.id);
    const saved=await api.edit(row.raw,key,value);
    row.raw=saved;
    row.roles=editions.map(k=>saved[k+'编辑']||[]);
  },'已保存到飞书');
}
function shift(delta){
  if(!model)return;
  const next=periods[periods.indexOf(period)+delta];
  if(next){clearPlan();period=next;render();sheet.scrollTop=0;}
}
$('period').onchange=e=>{clearPlan();period=e.target.value;render();sheet.scrollTop=0;};
$('prev').onclick=()=>shift(-1);$('next').onclick=()=>shift(1);$('refresh').onclick=refresh;
function names(){
  return [...model.people.values()].sort((a,b)=>Number(counts.stats.has(b.id))-Number(counts.stats.has(a.id))||String(a.name).localeCompare(b.name,'zh'));
}
function personOptions(day){
  return names().map(p=>{
    const away=day!=null&&model.active.some(l=>l.person.id===p.id&&l.start<=day&&day<=l.end);
    return option(p.id,(p.name||'未命名')+(away?' · 休假':''));
  }).join('');
}
function render(){
  visible=model.periods.get(period);
  if(draft)visible=visible.map(row=>{
    const proposed=draft.byDate.get(iso(row.day));
    if(!proposed)return row;
    const roles=[proposed.firstEditor,proposed.secondEditor].map(person=>person?[person]:[]);
    return {...row,roles};
  });
  $('planBar').hidden=!draft;
  $('clearPeriod').hidden=!!draft;
  updateClearButton();
  showIntervals(scheduleIntervals(model,visible));
  $('app').classList.toggle('planning',!!draft);
  $('autoPlan').textContent=draft?'撤销预览':'自动排班';
  $('notice').hidden=!!draft;
  counts=summarize(visible,model.active);
  let setup;
  try{
    setup=policyFor(model,period,ruleRows);
    for(const p of setup.active)if(!counts.stats.has(p.id))counts.stats.set(p.id,[0,0]);
  }catch(e){$('rotationProgress').textContent=e.message;$('roundList').replaceChildren();}
  $('period').value=period;
  $('prev').disabled=period===periods[0];$('next').disabled=period===periods.at(-1);
  $('summary').textContent='值班 '+range(visible[0].day,visible.at(-1).day)+'　'+counts.stats.size+' 人　'+counts.total+' 版';
  $('jump').hidden=!counts.hits.size;
  $('jump').textContent=`${counts.hits.size} 处休假冲突 · 定位`;
  const offset=sheet.scrollTop;
  $('rows').replaceChildren();
  for(const row of visible){
    const {day,raw,roles}=row;
    const tr=$('rows').insertRow();
    const publication=label(raw.当日出版);
    const off=publication.includes('休刊')||(!publication&&[0,6].includes(date(day).getUTCDay()));
    tr.classList.toggle('off',off);tr.classList.toggle('today',day===today);
    const dutyCell=tr.insertCell();
    dutyCell.textContent=short(day);
    dutyCell.title=off&&!raw.见报日期?'休刊日':(raw.见报日期?'见报 ':'推算见报 ')+iso(raw.issueDay);
    tr.insertCell().textContent=label(raw.星期)||'周'+'日一二三四五六'[date(day).getUTCDay()];
    const options=personOptions(day);
    roles.forEach((assigned,i)=>{
      const k=editions[i],locked=!!raw[k+'锁定'];
      const conflict=counts.hits.get(raw.id+':'+i);
      const cell=tr.insertCell();
      const name=`${short(day)} ${k}`;
      cell.innerHTML=`<div class="pair${conflict?' conflict':''}"><select aria-label="${name}编辑"><option value="">—</option>${options}</select><button class="lock" aria-pressed="${locked}" aria-label="${name}${locked?'解锁':'锁定'}"><svg width="14" height="14" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.65" aria-hidden="true"><rect x="4" y="8" width="12" height="10" rx="2"/><path d="M6 8V5a4 4 0 0 1 8 0${locked?'v3':''}M10 12v2"/></svg></button></div>`;
      const select=cell.querySelector('select'),lock=cell.querySelector('button');
      const multiple=assigned.length>1;
      if(multiple)select.add(new Option(assigned.map(p=>p.name).join('、'),'many'));
      select.value=multiple?'many':assigned[0]?.id||'';
      select.disabled=!!draft||locked||multiple;
      select.title=conflict||(multiple?'多人班次请在传统值班表修改':locked?'已锁定，先点锁图标解锁':'选择编辑');
      lock.title=locked?'解除锁定':'锁定该版';lock.disabled=!assigned.length&&!locked;
      cell.dataset.shift=iso(day)+k;
      if(draft){
        lock.disabled=true;
        const change=draft.changes.get(iso(day)+k);
        if(change){
          cell.classList.add('changed');
          cell.title=select.title=[change.message,conflict].filter(Boolean).join(' · ');
        }
      }
      lock.onclick=()=>edit(row,k+'锁定',!locked);
      select.onchange=()=>{
        const target=model.people.get(select.value);
        if(target?.id===assigned[0]?.id)return;
        if(target&&roles[1-i].some(p=>p.id===target.id)){
          select.value=assigned[0]?.id||'';error('该编辑已在当天另一版值班，请先调整另一版。');return;
        }
        edit(row,k+'编辑',target);
      };
    });
    const button=document.createElement('button');button.className='memo';
    button.textContent=label(raw.备注);button.title=button.textContent||'填写备注';
    button.disabled=!!draft;
    button.setAttribute('aria-label',short(day)+' 备注');button.onclick=()=>openNote(row);
    tr.insertCell().append(button);
  }
  sheet.scrollTop=offset;
  const max=Math.max(1,...[...counts.stats.values()].map(([a,b])=>a+b));
  $('stats').replaceChildren();
  for(const [id,[a,b]] of counts.stats){
    const person=model.people.get(id),button=document.createElement('button');
    button.className='person';button.title='给'+person.name+'登记休假';
    button.innerHTML=`<span>${escape(person.name)}</span><i><span class="first" style="width:${100*a/max}%"></span><span class="second" style="width:${100*b/max}%"></span></i><small>${a} + ${b}</small><b>${a+b}</b>`;
    if(draft){
      const [oldA,oldB]=draft.input.before.get(id)??[0,0];
      button.disabled=true;
      button.title='原版数 → 新版数';
      button.querySelector('b').textContent=(oldA+oldB)+' → '+(a+b);
    }
    button.onclick=()=>openLeave(id);$('stats').append(button);
  }
  renderHistory(setup);
  renderLeave();
}
$('toggleStats').onclick=()=>{showRolling=!showRolling;render();};
$('weekdayStats').onclick=()=>{showWeekdays=!showWeekdays;render();};
function renderWeekdays(months){
  const grid=$('weekGrid');
  grid.replaceChildren();
  const rows=showRolling?months.flatMap(k=>model.periods.get(k)??[]).concat(visible):visible;
  const totals=weekdayCounts(rows);
  const ids=new Set([...counts.stats.keys(),...totals.keys()]);
  function line(cells,threshold){
    const el=document.createElement('div');
    el.className='weekRow';
    cells.forEach((v,i)=>{
      const span=document.createElement('span');
      span.textContent=v;
      if(i>=1&&i<=7&&v>=threshold)span.className='frequent';
      el.append(span);
    });
    grid.append(el);
  }
  line(['编辑','一','二','三','四','五','六','日','合计'],Infinity);
  for(const id of ids){
    const values=totals.get(id)?.slice(1)??Array(7).fill(0);
    const sum=values.reduce((a,b)=>a+b,0);
    line([model.people.get(id)?.name??'未命名',...values,sum],Math.max(2,Math.ceil(sum/5)+1));
  }
  const note=document.createElement('small');
  note.textContent='按值班日合计两版。橙色表示该星期超过个人总版数的五分之一（向上取整），仅作提醒。';
  grid.append(note);
}
function renderHistory(setup){
  $('stats').hidden=showRolling||showWeekdays;
  $('threeMonths').hidden=!showRolling||showWeekdays;
  $('statsHelp').hidden=showRolling||showWeekdays;
  $('weekGrid').hidden=!showWeekdays;
  $('weekdayStats').textContent=showWeekdays?'版数统计':'星期分布';
  $('weekdayStats').setAttribute('aria-pressed',String(showWeekdays));
  $('toggleStats').textContent=showRolling?'本周期':'近三周期';
  $('statTitle').textContent=showRolling?'近三周期版数':'本周期版数';
  if(showWeekdays){
    $('statTitle').textContent=showRolling?'三期星期分布':'本期星期分布';
    renderWeekdays(setup?.prior.months??[]);
  }
  $('legend').hidden=showRolling||showWeekdays;
  $('threeMonths').replaceChildren();
  if(!setup)return;
  const {months,counts:prior}=setup.prior;
  if(showRolling&&!showWeekdays){
    function line(cells){
      const el=document.createElement('div');el.className='historyRow';
      for(const c of cells){const b=document.createElement('span');b.textContent=c;el.append(b);}
      $('threeMonths').append(el);
    }
    line(['编辑',...months.map(m=>Number(m.slice(5))+'月'),'本期','合计']);
    for(const [id,[a,b]] of counts.stats){
      const prev=prior.map(t=>t.get(id));
      line([model.people.get(id).name,...prev.map(n=>n??'—'),a+b,(prev[0]??0)+(prev[1]??0)+a+b]);
    }
  }
  const order=draft?.plan.fridayRotation??setup.order.map(p=>p.id);
  const current=new Set(setup.order.filter(p=>p.current).map(p=>p.id));
  const calendar=draft?{...model,schedule:model.schedule.filter(r=>label(r.raw.周期)!==period).concat(visible)}:model;
  const events=roundEvents(calendar,visible.at(-1).day,ruleRows);
  const state=roundState(order,current,events);
  $('rotationProgress').textContent='周五及节前一版 · 本轮 '+state.done.size+' / '+(state.done.size+state.waiting.length);
  const name=id=>model.people.get(id)?.name||'未命名';
  const done=[...state.done].map(([id,d])=>d.slice(5)+' '+name(id)).join('、');
  $('roundList').textContent=(done?'已排　'+done+'\n':'')+'待排　'+(state.waiting.map(name).join('、')||'无');
}
let jumpIndex=0;
$('jump').onclick=()=>{
  const hits=document.querySelectorAll('.conflict');if(!hits.length)return;
  const cell=hits[jumpIndex++%hits.length];cell.scrollIntoView({block:'center'});
  cell.animate([{outline:'3px solid #dc682f'},{outline:'3px solid transparent'}],1300);
  notice(cell.querySelector('select').title);
};
function openNote(row){
  if((row.raw.备注||[]).some(x=>x.type!=='text')){error('备注含链接或提及，请在传统值班表中编辑以保留格式。');return;}
  noteRow=row;$('noteTitle').textContent=iso(row.day)+' 备注';$('note').value=label(row.raw.备注);
  $('noteBox').showModal();error('');$('note').focus();
}
$('saveNote').onclick=()=>{
  if($('note').value===label(noteRow.raw.备注))return $('noteBox').close();
  edit(noteRow,'备注',$('note').value);
};
function renderLeave(){
  const list=$('leaves');list.replaceChildren();
  const first=visible[0].day,last=visible.at(-1).day;
  for(const entry of model.active){
    if(entry.end<first||entry.start>last)continue;
    const div=document.createElement('div');div.className='entry';
    const hits=conflicts(entry.person.id,entry.start,entry.end,visible);
    div.innerHTML=`<div><b>${escape(entry.person.name)}</b>　${range(entry.start,entry.end)}${hits.length?`<p class="warn">需调班 · ${hits.join('、')}</p>`:''}</div>`;
    if(entry.id){
      const modify=document.createElement('button');modify.className='link';modify.textContent='修改';
      modify.onclick=()=>openLeave(entry.person.id,entry);div.append(modify);
    }else div.insertAdjacentHTML('beforeend','<small>主数据登记</small>');
    list.append(div);
  }
  if(!list.childElementCount)list.innerHTML='<p class="empty">本周期暂无休假登记</p>';
}
function conflicts(id,a,b,list=model.schedule){
  const result=[];
  for(const r of list)if(r.day>=a&&r.day<=b)r.roles.forEach((ps,i)=>{
    if(ps.some(p=>p.id===id))result.push(short(r.day)+' '+editions[i]);
  });
  return result;
}
function openLeave(id='',entry=null){
  if(!model)return;
  editing=entry;confirmCancel=false;multi=false;anchor=null;
  picked=entry?interval(entry.start,entry.end):[];
  month=startMonth(entry?.start??visible[0].day);
  $('leaveTitle').textContent=entry?'修改休假':'登记休假';
  $('cancelLeave').hidden=!entry;$('cancelLeave').textContent='撤销休假';$('mode').hidden=!!entry;
  $('who').innerHTML=option('','选择编辑')+personOptions();$('who').value=id;
  $('leaveBox').showModal();error('');calendar();
}
$('add').onclick=()=>openLeave();
function choose(day){
  if(multi){picked=picked.includes(day)?picked.filter(d=>d!==day):[...picked,day];}
  else if(anchor===null){anchor=day;picked=[day];}
  else {picked=interval(anchor,day);anchor=null;}
  calendar();
}
function calendar(){
  error('');confirmCancel=false;$('cancelLeave').textContent='撤销休假';
  const person=$('who').value;
  const segments=runs(picked);
  const first=model.schedule.reduce((v,r)=>Math.min(v,r.day),Infinity);
  const last=model.schedule.reduce((v,r)=>Math.max(v,r.day),-Infinity);
  $('earlier').disabled=month<=startMonth(first);$('later').disabled=month>=startMonth(last);
  $('month').textContent=`${date(month).getUTCFullYear()} 年 ${date(month).getUTCMonth()+1} 月`;
  $('mode').textContent=multi?'切换连续选日':'切换分散多选';
  $('dates').hidden=multi;
  $('hint').textContent=(multi?'点选任意多天，再点取消。连续日期合并保存。':'点一天休一天。点首尾两天选整段，可跨月。')+'橙线表示当天有班。';
  for(const el of [$('from'),$('to')]){el.min=iso(first);el.max=iso(last);}
  $('from').value=segments.length?iso(segments[0][0]):'';
  $('to').value=segments.length?iso(segments.at(-1)[1]):'';
  const grid=$('days');
  grid.innerHTML=[...'一二三四五六日'].map(d=>`<small>${d}</small>`).join('')+'<span></span>'.repeat((date(month).getUTCDay()+6)%7);
  const dutyDays=new Set(model.schedule.filter(r=>r.roles.some(ps=>ps.some(p=>p.id===person))).map(r=>r.day));
  for(let d=month;d<changeMonth(month,1);d++){
    const button=document.createElement('button');button.textContent=date(d).getUTCDate();
    button.disabled=d<first||d>last;button.classList.toggle('marked',dutyDays.has(d));
    button.setAttribute('aria-label',iso(d));button.setAttribute('aria-pressed',picked.includes(d));
    button.onclick=()=>choose(d);grid.append(button);
  }
  const overlapping=overlaps(person,segments,model.active,editing?.id);
  const hits=segments.flatMap(([a,b])=>conflicts(person,a,b));
  $('preview').innerHTML=overlapping?'<span class="warn">与已登记休假重叠，请修改原登记或重选日期。</span>':
    !segments.length?'请选择日期':segments.map(([a,b])=>range(a,b)).join('、')+` · ${picked.length} 天<br>`+
    (!person?'请选择编辑':hits.length?`<span class="warn">需调班 · ${hits.join('、')}</span>`:'无排班冲突');
  $('saveLeave').disabled=!person||!picked.length||overlapping;
}
$('who').onchange=calendar;
$('earlier').onclick=()=>{month=changeMonth(month,-1);calendar();};
$('later').onclick=()=>{month=changeMonth(month,1);calendar();};
$('reset').onclick=()=>{anchor=null;picked=[];calendar();};
$('mode').onclick=()=>{multi=!multi;anchor=null;if(!multi&&runs(picked).length>1)picked=[];calendar();};
for(const input of [$('from'),$('to')])input.onchange=()=>{
  const a=$('from').valueAsNumber/DAY,b=$('to').valueAsNumber/DAY;
  if(!Number.isFinite(a)||!$('from').validity.valid||!$('to').validity.valid||(b<a&&input===$('to'))){
    error('请检查起止日期及可用日历范围。');$('saveLeave').disabled=true;return;
  }
  picked=interval(a,Number.isFinite(b)&&b>=a?b:a);anchor=null;month=startMonth(picked[0]);calendar();
};
async function reloadLeaves(action){
  await action();
  const leaves=await api.readLeaves();
  setData(model.schedule.map(r=>r.raw),leaves,ruleRows);
}
$('saveLeave').onclick=()=>{
  const person=model.people.get($('who').value),segments=runs(picked);
  if(!person||!segments.length||$('saveLeave').disabled)return;
  write(()=>reloadLeaves(()=>api.saveLeave(person,segments,editing?.raw,model.active.filter(l=>!l.id))),'休假已保存');
};
$('cancelLeave').onclick=()=>{
  if(!editing)return;
  if(!confirmCancel){confirmCancel=true;$('cancelLeave').textContent='确认撤销';return;}
  write(()=>reloadLeaves(()=>api.cancel(editing.raw)),'休假已撤销');
};
let clearPreview,clearTimer;
function updateClearButton(){
  clearTimeout(clearTimer);
  const start=visible[0]?.day;
  const started=!(start>dayOf(Date.now()));
  const button=$('clearPeriod');
  button.disabled=started||!visible.some(r=>r.roles.some((ps,i)=>ps.length&&!r.raw[editions[i]+'锁定']));
  button.title=started?'本周期已开始，不能清空':button.disabled?'没有可清空的版位':'清空本周期未锁定的排班';
  if(!started)clearTimer=setTimeout(updateClearButton,Math.min(DAY,timestamp(start)-Date.now()+1));
}
$('clearPeriod').onclick=async()=>{
  if(!api||busy||draft||modal())return;
  revision++;lockUI(true);error('');pending=false;
  try{
    clearPreview=await api.inspectClear(period);
    const {entries,locked}=clearPreview;
    if(!entries.length)throw Error('没有未锁定的排班可清空，请刷新核对。');
    $('clearSummary').textContent=period+' 周期 · 将清空 '+entries.length+' 个版位，保留 '+locked+' 个锁定版位。';
    $('clearList').textContent=entries.map(x=>x.date+' '+x.edition+'　'+x.editors.map(p=>p.name).join('、')).join('\n');
    $('confirmClear').disabled=false;
    $('clearBox').showModal();error('');
  }catch(e){error(e.message);}
  finally{lockUI(false);if(pending)scheduleRefresh();}
};
$('confirmClear').onclick=async()=>{
  if(!clearPreview||busy||draft||!$('clearBox').open)return;
  const {entries,period:key}=clearPreview;
  if(pending||key!==period)return error('飞书数据有变化，请取消并刷新后重试。');

  $('confirmClear').disabled=true;
  await write(async()=>{
    const latest=await api.clearPeriod(clearPreview,()=>pending);
    setData(...latest);
    clearPreview=null;
  },'已清空 '+entries.length+' 个版位');
};
let draft=null;
function clearPlan(){
  if(!draft)return;
  draft=null;
  error('');
  render();
  if(pending)scheduleRefresh();
}
$('autoPlan').onclick=async()=>{
  if(busy||modal())return;
  if(draft)return clearPlan();
  revision++; lockUI(true); error('');pending=false;
  try{
    if(!api)throw Error('请先刷新飞书数据');
    const selected=period;
    const [rows,leaves,rules]=await api.read();
    setData(rows,leaves,rules);
    const input=planningInput(rows,leaves,selected,rules);
    $('rotation').value=input.order.join('、');
    $('settings').open=false;
    renderPlan(input,api.planVersion(rows,leaves,rules));
  }catch(e){error(e.message);}
  finally{lockUI(false);if(pending)scheduleRefresh();}
};
$('rotation').oninput=()=>{
  $('savePlan').disabled=true;
  if(!pending)error('轮换顺序已编辑，请重新生成后保存。');
};
$('savePlan').onclick=async()=>{
  if(!draft||busy||pending||$('savePlan').disabled)return;
  const total=draft.changes.size;
  revision++;lockUI(true);error('');
  $('savePlan').disabled=true;
  $('savePlan').textContent='保存并核对中…';
  try{
    const [rows,leaves,rules]=await api.savePlan(draft,()=>pending);
    draft=null;
    setData(rows,leaves,rules);
    notice('已保存到飞书试验表 · '+total+' 个版位');
  }catch(e){
    if(draft)draft.failed=true;
    $('savePlan').textContent='请刷新核对';
    pending=true;
    error(e.message);
  }finally{
    lockUI(false);
    if(pending)scheduleRefresh();
  }
};
$('rerun').onclick=()=>renderPlan(draft.input,draft.version,true);
function renderPlan(input,version,rebuild=false){
  if(pending)return error('飞书记录有变动，请刷新后重新生成。');
  error('');
  try{
    const plan=input.run($('rotation').value.split(/[、，,\s]+/).filter(Boolean),{rebuild});
    const people=new Map(input.members.map(p=>[p.id,p.name]));
    const changes=new Map(plan.changes.map(c=>[c.dutyDate+c.edition,c]));
    const hard=plan.violations.filter(v=>v.level==='hard');
    const messages=[...hard,...plan.violations.filter(v=>v.level!=='hard')].map(v=>{
      let msg=v.message;
      if(people.has(v.person)&&!msg.includes(people.get(v.person)))msg=msg.replaceAll(v.person,people.get(v.person));
      return (v.level==='hard'?'冲突 · ':'提示 · ')+msg;
    }).concat(plan.warnings);
    $('planSummary').textContent=plan.retained?'本期已排满，保留原班次 · 0 处变动':'未写入飞书 · '+changes.size+' 处变动 · 轮换从'+plan.first+'开始';
    $('planHint').textContent=(plan.retained?'如需重排，请展开下方的「重新优化」。':'绿色为变动，悬停看原人选。刷新或切换周期会退出预览。')+(input.estimated?'部分日期按推算日历排班。':'');
    $('checkSummary').textContent=hard.length+' 项冲突，'+(messages.length-hard.length)+' 项提示';
    $('issues').textContent=messages.join('\n');
    const urgent=!plan.ok||plan.violations.some(v=>['gap_too_small','boundary_gap','boundary_week','too_many_per_week'].includes(v.rule));
    $('alerts').open=urgent;
    $('issues').className=urgent?'warn':'subtle';
    $('onlyChanges').textContent='只看变动';
    $('onlyChanges').disabled=!changes.size;
    $('savePlan').disabled=!plan.ok||!changes.size;
    $('savePlan').textContent=!plan.ok?'有冲突，暂不可保存':!changes.size?'没有变动':'保存到飞书试验表（'+changes.size+' 处）';
    draft={input,period,plan,version,changes,byDate:new Map(plan.rows.map(r=>[r.dutyDate,r])),filtered:false};
    render();
  }catch(e){error(e.message);if(draft)$('settings').open=true;}
}
function showIntervals(intervals){
  $('gapStats').replaceChildren();
  $('gapDetail').replaceChildren();
  const groups=[['≥3 天',g=>g>=3],['2 天',g=>g===2],['不足 2 天',g=>g<2]];
  for(const [title,match] of groups){
    const pairs=intervals.filter(p=>match(p.gap));
    const button=document.createElement('button');
    button.textContent=title+' · '+pairs.length+' 次';
    button.disabled=!pairs.length;
    button.title='点击依次定位相邻班次，含跨周期记录';
    button.setAttribute('aria-pressed','false');
    let index=0;
    button.onclick=()=>{
      if(draft?.filtered)$('onlyChanges').click();
      const pair=pairs[index];
      for(const b of $('gapStats').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===button));
      $('gapDetail').textContent=(index+1)+'/'+pairs.length+'　'+pair.name+'　'+pair.from.tag+' → '+pair.to.tag+'　间隔 '+pair.gap+' 天'+(pairs.length>1?' · 再点查看下一对':'');
      index=(index+1)%pairs.length;
      const keys=[pair.from,pair.to].map(s=>s.date+s.edition);
      for(const cell of $('rows').querySelectorAll('[data-shift]'))cell.classList.toggle('gapHit',keys.includes(cell.dataset.shift));
      $('rows').querySelector('.gapHit')?.scrollIntoView({block:'center'});
    };
    $('gapStats').append(button);
  }
}
$('onlyChanges').onclick=()=>{
  draft.filtered=!draft.filtered;
  for(const row of $('rows').rows)row.hidden=draft.filtered&&!row.querySelector('.changed');
  $('onlyChanges').textContent=draft.filtered?'显示全部':'只看变动';
  sheet.scrollTop=0;
};
for(const dialog of document.querySelectorAll('dialog')){
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=()=>{if(pending)scheduleRefresh();};
  for(const button of dialog.querySelectorAll('[data-close]'))button.onclick=()=>dialog.close();
}
refresh();
