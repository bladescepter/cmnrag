import {weekdayCost,weeklyRepeats} from './engine/weekdays.mjs';
import {reserve} from './engine/rotation.mjs';
import {dayOf, iso, label, editions} from './model.mjs';
import {CalendarIndex, addDays, computeCycle, computeStats, cyclePublishDates, generateSchedule,
  isFridayOrPreHoliday, isoWeekKey, validateSchedule} from './engine/index.mjs';

function check(ok, message) { if (!ok) throw Error(message); }
function dateOf(ms) {
  check(Number.isFinite(ms), '缺少或无效的飞书日期');
  return iso(dayOf(ms));
}
function validDate(d) {
  check(/^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && addDays(d,0) === d, `日期无效 ${d}`);
}
function one(list, field) {
  if (list == null) return null;
  check(Array.isArray(list) && list.length <= 1 && (!list.length || list[0]?.id), `${field} 应为单个带 ID 的人员`);
  return list[0]?.id ?? null;
}
function roster(config) {
  check(Array.isArray(config?.members) && config.members.length, '缺少参与名单及职责配置');
  const people = new Map(), names = new Set(), limits = new Map();
  let specialFirst = '';
  for (const p of config.members) {
    check(typeof p?.id === 'string' && p.id.trim() && typeof p.name==='string' && p.name.trim(), '名单缺少人员 ID 或姓名');
    check(!people.has(p.id), `人员 ID 重复 ${p.id}`);
    check(['both','first_only','second_only','inactive'].includes(p.role), `缺少或无效的职责 ${p.name}`);
    if (p.role !== 'inactive') {
      const name = p.name.trim();
      check(!names.has(name), `本期参与名单重名 ${p.name}，请核对飞书统计对象`);
      names.add(name);
      if (!config.policy && name === '刘钊') {
        check(p.role === 'first_only', '刘钊仅可参与一版');
        specialFirst = p.id;
      }
    }
    if (p.max != null) {
      check(Number.isInteger(p.max) && p.max >= 0, `上限无效 ${p.name}`);
      limits.set(p.id,p.max);
    }
    people.set(p.id,p);
  }
  const fridayRotation = config.fridayRotation;
  check(Array.isArray(fridayRotation) && fridayRotation.length, '缺少周五/节前轮换 ID 名单');
  check(new Set(fridayRotation).size === fridayRotation.length, '轮换名单重复');
  for (const id of fridayRotation) check(['both','first_only'].includes(people.get(id)?.role), `轮换缺少一版资格或人员配置 ${id}`);
  check(config.members.some(p=>['both','second_only'].includes(p.role)), '缺少二版人员');
  const liuZhaoMax = config.liuZhaoMax ?? 2;
  check(Number.isInteger(liuZhaoMax) && liuZhaoMax>=0 && liuZhaoMax<=2,'刘钊上限应为 0 至 2');
  if (specialFirst) limits.set(specialFirst, Math.min(limits.get(specialFirst) ?? 2,liuZhaoMax));
  const minGapDays = config.minGapDays ?? 2;
  check(Number.isInteger(minGapDays) && minGapDays>=0,'间隔应为非负整数');
  return {people, settings:{members:config.members.map(p=>({name:p.id,role:p.role})),
    policy:config.policy, preferredGapDays:config.preferredGapDays, fridayRotation, specialFirst, limits, liuZhaoMax, minGapDays, exclusions:[]}};
}

export function rotationStart(history, start, rotation, cal) {
  const recent = history.filter(r=>r.dutyDate<start && r.firstEditor)
    .sort((a,b)=>b.dutyDate.localeCompare(a.dutyDate)).slice(0,120);
  for (const r of recent) {
    if (!isFridayOrPreHoliday(r.dutyDate,cal)) continue;
    const i = rotation.indexOf(r.firstEditor);
    if (i>=0) return (i+1)%rotation.length;
  }
  return 0;
}

// 纯函数。输入飞书解码记录和显式本地配置，返回候选及诊断，不依赖 SDK。
export function previewSchedule({anchorDate, dutyStart, issuePairs, rows=[], leaves=[], config, calendars, trace}) {
  const {people,settings} = roster(config);
  const byDate = new Map(), warnings = new Set(), violations = [];
  const display = id=>people.get(id)?.name ?? id;
  function conflict(rule,person,dutyDate,edition,reason) {
    violations.push({level:'hard',rule,person,dutyDate,edition,
      message:`${dutyDate} ${edition} ${display(person)} ${reason}，保留锁定或手填，请人工核对`});
  }
  const exceptions = new Map();
  check(Array.isArray(calendars) && calendars.length,'缺少年度日历');
  const years = new Set();
  for (const {year,holidays,publish=[]} of calendars) {
    check(Number.isInteger(year) && !years.has(year) && Array.isArray(holidays), `年度日历缺失或重复 ${year}`);
    years.add(year);
    for (const [type,list] of [['holiday',holidays],['publish',publish]]) for (const e of list) {
      const date = e.date ?? e;
      validDate(date);
      check(date.startsWith(`${year}-`), `年度日历日期不符 ${date}`);
      exceptions.set(date,type);
    }
  }
  for (const raw of rows) {
    const d = dateOf(raw.值班日期);
    check(!byDate.has(d), `重复值班日期 ${d}`);
    byDate.set(d,raw);
    const status = label(raw.当日出版);
    if (status.includes('休刊')) exceptions.set(d,'holiday');
    else if (['出版','见报','正常出版','预计见报'].includes(status)) exceptions.set(d,'publish');
  }
  const entries = Array.from(exceptions, ([date,type])=>({date,type}));
  const cal = new CalendarIndex(entries);
  if (dutyStart) {
    validDate(dutyStart);
    anchorDate = issuePairs?.[0]?.publishDate??cal.publishDatesBetween(addDays(dutyStart,1),addDays(dutyStart,30))[0];
  }
  validDate(anchorDate);
  const cycle = computeCycle(anchorDate,cal);
  const duties = issuePairs?.map(r=>r.dutyDate)??cyclePublishDates(cycle,cal).map(d=>cal.dutyDateOf(d));
  const start = duties[0], end = duties.at(-1);
  check(start && (issuePairs||duties.every(d=>cal.isPublish(d))) && (!dutyStart || dutyStart===start),'值班周期起点或日历不符');
  function requireYear(d) {
    check(years.has(Number(d.slice(0,4))), `缺少 ${d.slice(0,4)} 年日历`);
  }
  requireYear(start);
  requireYear(cycle.end);
  const lockedCells = new Map(), history = [], boundary = [], preserved = [];
  const rawDates = [...byDate.keys()].sort();
  for (const d of rawDates) {
    const raw = byDate.get(d);
    const inside = start<=d && d<=end;
    if (inside) for (const p of raw.统计对象 ?? []) check(people.has(p.id), `统计对象缺少职责配置 ${p.name ?? p.id}`);
    if (!inside) {
      const lists = editions.map(k=>raw[k+'编辑'] ?? []);
      if (d < start && lists[0].length===1) history.push({dutyDate:d,firstEditor:lists[0][0].id});
      if (d>=addDays(start,-30) && d<=addDays(end,30)) {
        // 周期外的合班保留所有人员，轮换只接续可唯一识别的一版。
        for (const [i,list] of lists.entries()) for (const p of list) {
          requireYear(d);
          check(p?.id, d+' 周期外人员缺少 ID');
          boundary.push({dutyDate:d,[i?'secondEditor':'firstEditor']:p.id});
        }
      }
      continue;
    }
    const [first,second] = editions.map(k=>one(raw[k+'编辑'],`${d} ${k}`));
    for (const id of [first,second]) check(!id || people.has(id),d+' 编辑 ID 未配置 '+id);
    const manual = !duties.includes(d);
    if (manual) preserved.push(raw);
    const cell = {};
    for (const [key,k,id] of [['first','一版',first],['second','二版',second]]) {
      if (!raw[k+'锁定'] && !(manual && id) && !(config.keepExisting && !manual)) continue;
      check(id && people.has(id),`${d} ${k}锁定或手填人员为空或未配置`);
      if (!['both',key+'_only'].includes(people.get(id).role)) conflict('locked_role',id,d,k,'锁定或手填职责冲突');
      cell[key]=id;
    }
    if (cell.first && cell.first===cell.second) conflict('locked_double',cell.first,d,'一版、二版','同人双排');
    if (cell.first || cell.second) lockedCells.set(d,cell);
  }
  const exclude = (id,a,b) => {
    check(id && a<=b,'休假人或日期区间无效');
    if (b<start || a>end) return;
    check(people.has(id),`休假人员未配置 ${id}`);
    const dates = duties.filter(d=>a<=d && d<=b);
    for (const [d,c] of lockedCells) if (a<=d && d<=b) {
      for (const [role,p] of Object.entries(c)) if (p===id) {
        conflict('locked_leave',id,d,role==='first'?'一版':'二版','休假与锁定或手填冲突');
      }
    }
    settings.exclusions.push({name:id,dates});
  };
  for (const raw of leaves) if (!raw.已取消) exclude(one(raw.休假人,'休假人'),dateOf(raw.开始日期),dateOf(raw.结束日期 ?? raw.开始日期));
  for (const [d,raw] of byDate) for (const p of raw.休假人员 ?? []) exclude(p.id,d,raw.休假至 ? dateOf(raw.休假至) : d);
  for (const r of history.slice(-120)) requireYear(r.dutyDate);
  const fridayRotationStart = rotationStart(history,start,settings.fridayRotation,cal);
  if (!boundary.some(r=>r.dutyDate<start)) warnings.add('缺少上周期边界记录');
  if (!boundary.some(r=>r.dutyDate>end)) warnings.add('缺少下周期边界记录');
  const policy=settings.policy;
  const reserved=policy?reserve(policy,settings,cal,duties,lockedCells,boundary,warnings):null;
  // 轮次只剩一人时，为下一次临近的周五/节前班留出间隔。预测不进入锁定、统计或写回。
  if(reserved?.waiting.length && settings.preferredGapDays){
    const next=rawDates.find(d=>d>end&&cal.isPublish(d)&&isFridayOrPreHoliday(d,cal));
    if(next && cal.dutyGap(end,next)<settings.preferredGapDays && !byDate.get(next).一版编辑?.length){
      const week=isoWeekKey(next);
      const booked=[...reserved.cells].filter(([d])=>isoWeekKey(d)===week)
        .flatMap(([,c])=>[c.first,c.second]).filter(Boolean);
      const available=reserved.waiting.filter(id=>{
        const p=policy.people.get(id);
        if(p.group&&booked.some(n=>policy.people.get(n)?.group===p.group))return false;
        if(p.weekly!=null&&booked.filter(n=>n===id).length>=p.weekly)return false;
        if(byDate.get(next).二版编辑?.some(p=>p.id===id))return false;
        return !leaves.some(l=>!l.已取消&&l.休假人?.some(p=>p.id===id)&&dateOf(l.开始日期)<=next&&next<=dateOf(l.结束日期??l.开始日期));
      });
      if(available.length)settings.nextRotation={id:available.length===1?available[0]:null,available,date:next};
    }
  }
  const options={anchorDate,issuePairs,entries,calendar:cal,settings,lockedCells:reserved?.cells??lockedCells,fridayRotationStart,boundary,strict:true,trace};
  let generated=generateSchedule(options);
  if(policy && !config.keepExisting && config.compare && !trace){
    const ordinary=settings.members.filter(p=>p.role!=='inactive'&&!settings.capped.has(p.name));
    const manual=preserved.map(raw=>{
      const d=dateOf(raw.值班日期),c=lockedCells.get(d);
      return {dutyDate:d,firstEditor:c?.first,secondEditor:c?.second};
    });
    // 各方案共用同一套预留班次。先比较可行性、版数及滚动配额，再比较间隔和软偏好。
    const score=proposed=>{
      const counts=computeStats([...proposed,...manual]).perPerson;
      const totals=ordinary.map(p=>counts[p.name]?.total??0);
      const spread=totals.length?Math.max(...totals)-Math.min(...totals):0;
      const debt=ordinary.reduce((n,p,i)=>n+Math.abs(totals[i]-settings.targets.get(p.name)),0);
      let empty=0,short=0,two=0,repeats=0,changed=0,skew=0;
      const last=new Map(),weekdays=new Map(),days=new Map();
      for(const r of [...proposed,...manual]){
        const w=new Date(r.dutyDate).getUTCDay()||7;
        for(const id of [r.firstEditor,r.secondEditor])if(id){
          if(!weekdays.has(id))weekdays.set(id,Array(8).fill(0));
          weekdays.get(id)[w]++;
        }
      }
      for(const r of proposed){
        const raw=byDate.get(r.dutyDate);
        for(const [k,id] of [['一版',r.firstEditor],['二版',r.secondEditor]]){
          if(!id)empty++;
          if(id!==raw?.[k+'编辑']?.[0]?.id)changed++;
        }
      }
      for(const r of [...boundary,...manual,...proposed].sort((a,b)=>a.dutyDate.localeCompare(b.dutyDate))){
        for(const id of [r.firstEditor,r.secondEditor]){
          if(!id)continue;
          const d=r.dutyDate,prev=last.get(id);
          if(!days.has(id))days.set(id,[]);
          days.get(id).push(Date.parse(d)/86400000);
          if(prev && prev!==d && d>=start && prev<=end){
            const gap=cal.dutyGap(prev,d);
            if(gap<2)short++;
            if(gap===2)two++;
            if(new Date(prev).getUTCDay()===new Date(d).getUTCDay())repeats++;
          }
          last.set(id,d);
        }
      }
      const next=settings.nextRotation;
      if(next){
        const bestGap=Math.max(...next.available.map(id=>{
          const r=proposed.findLast(r=>[r.firstEditor,r.secondEditor].includes(id));
          return r?cal.dutyGap(r.dutyDate,next.date):Infinity;
        }));
        if(bestGap<2)short++;
        if(bestGap===2)two++;
      }
      for(const p of ordinary)if(p.role==='both'){
        const c=counts[p.name];
        if(c)skew+=Math.abs(c.first-c.second);
      }
      let distribution=4*repeats;
      const lo=Date.parse(start)/86400000,hi=Date.parse(end)/86400000;
      for(const series of days.values())distribution+=weeklyRepeats(series,d=>d>=lo&&d<=hi);
      for(const [id,counts] of weekdays)distribution+=weekdayCost(counts,policy.weekdays?.get(id));
      return [empty,spread,debt,short,two,Math.round(distribution*1000),skew,repeats,changed];
    };
    let best=score(generated);
    const variants=Math.min(8,ordinary.length);
    for(let offset=1;offset<2*variants;offset++){
      const other=generateSchedule({...options,offset,balanceWeekdays:offset>=variants});
      const rank=score(other);
      const i=rank.findIndex((n,i)=>n!==best[i]);
      if(i>=0&&rank[i]<best[i]){generated=other;best=rank;}
    }
  }
  const all = generated.concat(preserved.map(raw=>{
    const dutyDate = dateOf(raw.值班日期), c = lockedCells.get(dutyDate);
    return {dutyDate,firstEditor:c?.first,secondEditor:c?.second};
  })).sort((a,b)=>a.dutyDate.localeCompare(b.dutyDate));
  const stats = computeStats(all);
  for (const [id,max] of settings.limits) if ((stats.perPerson[id]?.total ?? 0)>max) {
    for (const [d,c] of lockedCells) for (const [role,p] of Object.entries(c)) if (p===id) {
      conflict('locked_limit',id,d,role==='first'?'一版':'二版',`锁定或手填超过周期上限 ${max}`);
    }
  }
  const rotation = settings.fridayRotation;
  const validation = validateSchedule(generated,{...settings,fridayRotation:rotation.slice(fridayRotationStart).concat(rotation.slice(0,fridayRotationStart))},entries);
  // 按最终人选复核间隔和周上限，统一包含手填、历史和下周期记录。
  for (const v of validation.violations) {
    if (['gap_too_small','too_many_per_week'].includes(v.rule)||(policy&&v.rule==='friday_rotation')) continue;
    if (v.rule!=='friday_rotation') {
      if (!violations.some(existing=>existing.level==='hard' && existing.person===v.person &&
        (existing.dutyDate===v.dutyDate || v.rule==='liuzhao_max'))) violations.push(v);
    } else {
      const reason=blocked(v.expected,v.dutyDate,'first');
      violations.push({...v,edition:'一版',message:`${v.dutyDate} 一版放宽轮换，应为${display(v.expected)}，实际${display(v.person)}（${reason}）`});
    }
  }
  function blocked(id,date,role) {
    const reasons=[];
    const row=generated.find(r=>r.dutyDate===date);
    if (lockedCells.get(date)?.[role]) reasons.push('人工锁定');
    if (settings.exclusions.some(e=>e.name===id && e.dates.includes(date))) reasons.push('休假');
    if (row[role==='first'?'secondEditor':'firstEditor']===id) reasons.push('同日另一版已排');
    if ((stats.perPerson[id]?.total ?? 0)>=(settings.limits.get(id) ?? Infinity)) reasons.push('周期上限');
    if (id===settings.specialFirst && [...boundary,...all].some(r=>isoWeekKey(r.dutyDate)===isoWeekKey(date) && [r.firstEditor,r.secondEditor].includes(id))) reasons.push('特殊周上限');
    return reasons.join('、') || '有限调换未找到合适位置';
  }
  const edges = [...boundary,...all].sort((a,b)=>a.dutyDate.localeCompare(b.dutyDate));
  const weekly = new Map(),groups=new Map();
  const last = new Map(), intervals=[];
  const ideal=Math.ceil(generated.length*2/settings.members.filter(m=>m.role!=='inactive').length);
  const used=new Map();
  for (const r of edges) for (const [role,id] of [['first',r.firstEditor],['second',r.secondEditor]]) {
    if (!id) continue;
    const date=r.dutyDate, inside=date>=start && date<=end;
    const edition=role==='first'?'一版':'二版';
    const fixed=!inside || !!byDate.get(date)?.[edition+'锁定'] || !duties.includes(date);
    const tag=`${date} ${edition}${!inside?'（周期外）':fixed?'（锁定或手填）':''}`;
    const item={date,edition,inside,tag,fixed};
    const group=policy?.people.get(id)?.group;
    if(group){
      const key=isoWeekKey(date)+'|'+group;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({...item,id,group});
    }
    const key = `${isoWeekKey(date)}|${id}`;
    if (!weekly.has(key)) weekly.set(key,[]);
    weekly.get(key).push(item);
    if (inside) {
      used.set(id,(used.get(id) ?? 0)+1);
      if (used.get(id)>(settings.targets?.get(id)??ideal) && !settings.limits.has(id)) violations.push({level:'soft',rule:'quota',person:id,dutyDate:date,edition,
        message:`${display(id)} ${tag} 计入后超过均分目标 ${settings.targets?.get(id)??ideal} 版，放宽软配额`});
    }
    const prev=last.get(id);
    if (prev && prev.date!==date && (inside || prev.inside)) {
      const gap=cal.dutyGap(prev.date,date);
      intervals.push({person:id,name:display(id),from:prev,to:item,gap});
      if (gap<settings.minGapDays) {
        const why=prev.fixed && fixed ? '两端均已固定' : '保留配额和轮换，有限调换未消除';
        violations.push({level:'soft',rule:inside && prev.inside?'gap_too_small':'boundary_gap',person:id,dutyDate:date,edition,
          message:`${display(id)} ${prev.tag} → ${tag}，中间 ${gap} 个有效值班日，放宽间隔目标 ${settings.minGapDays}（${why}）`});
      }
    }
    last.set(id,item);
  }
  for(const items of groups.values()){
    const current=items.find(t=>t.inside);
    if(current&&items.length>1)violations.push({level:'hard',rule:'group_week',dutyDate:current.date,
      message:current.group+' 组同周只能值一版 · '+items.map(t=>display(t.id)+' '+t.tag).join('、')});
  }
  for (const [key,items] of weekly) {
    const id = key.slice(key.indexOf('|')+1), special=id===settings.specialFirst;
    const inner=items.filter(t=>t.inside);
    const hardMax=policy?.people.get(id)?.weekly;
    if(inner.length&&hardMax!=null&&items.length>hardMax){
      violations.push({level:'hard',rule:'member_week',person:id,dutyDate:inner[0].date,
        message:display(id)+' 同周超过 '+hardMax+' 版 · '+items.map(t=>t.tag).join('、')});
      continue;
    }
    if (!inner.length || items.length<=(special?1:2)) continue;
    violations.push({level:special?'hard':'soft',rule:special?'special_week':inner.length<items.length?'boundary_week':'too_many_per_week',
      person:id,dutyDate:inner.at(-1).date,edition:inner.at(-1).edition,
      message:`${display(id)} ${special?'同周超过一版，固定班次冲突':'放宽同周两版上限'} ${items.map(t=>t.tag).join('、')}`});
  }
  const changes=[];
  const result = generated.map(r=>{
    const raw = byDate.get(r.dutyDate);
    const editors = [r.firstEditor,r.secondEditor].map((id,i)=>{
      if (!id) {
        const role=i===0?'first':'second';
        const reasons=settings.members.filter(m=>['both',role+'_only'].includes(m.role))
          .map(m=>`${display(m.name)}（${blocked(m.name,r.dutyDate,role)}）`);
        violations.push({level:'hard',rule:'empty',dutyDate:r.dutyDate,edition:editions[i],
          message:`${r.dutyDate} ${editions[i]} 本次未排入，未放宽硬限制。${reasons.join('、')}`});
      }
      const edition=editions[i];
      const before=raw?.[edition+'编辑']?.[0]?.id ?? null;
      if (before!==id) changes.push({dutyDate:r.dutyDate,edition,before,after:id,
        message:`${edition} ${before?display(before):'空缺'} → ${id?display(id):'空缺'}`});
      return id ? {id,name:people.get(id).name} : null;
    });
    return {...r,firstEditor:editors[0],secondEditor:editors[1],recordId:raw?.id,
      lockedFirst:!!raw?.一版锁定,lockedSecond:!!raw?.二版锁定,remark:raw?.备注 ?? null};
  });
  return {intervals,rotationFirst:reserved?.first,rows:result,changes,preserved,stats,cycle,fridayRotationStart,warnings:[...warnings],violations,ok:!violations.some(v=>v.level==='hard')};
}
