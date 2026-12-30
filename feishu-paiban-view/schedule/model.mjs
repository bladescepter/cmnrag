// 飞书日期按北京时间的自然日处理，避免客户端时区改变值班日期。
export const DAY = 86400000;
export const dayOf = ms => Math.floor((Number(ms) + 8 * 3600000) / DAY);
export const timestamp = day => day * DAY - 8 * 3600000;
export const date = day => new Date(day * DAY);
export const short = d => `${date(d).getUTCMonth()+1}/${date(d).getUTCDate()}`;
export const iso = d => date(d).toISOString().slice(0,10);
export const range = (a,b) => a===b ? short(a) : `${short(a)}–${short(b)}`;
export function label(value){
  if(Array.isArray(value))return value.map(label).join('');
  if(value&&typeof value==='object')return String(value.text??value.name??'');
  return String(value??'');
}
export const persons = v => (Array.isArray(v)?v:[]).filter(p=>p?.id);
export const editions = ['一版','二版'];
export function runs(days){
  const result=[];
  for (const d of [...new Set(days)].sort((a,b)=>a-b)) {
    const last=result.at(-1);
    if(last && last[1]===d-1) last[1]=d;
    else result.push([d,d]);
  }
  return result;
}
export function interval(a,b){
  return Array.from({length:Math.abs(b-a)+1},(_,i)=>Math.min(a,b)+i);
}
export function leaveOf(r){
  const person=persons(r.休假人)[0];
  if(!person || !r.开始日期 || r.已取消) return null;
  const start=dayOf(r.开始日期),end=dayOf(r.结束日期||r.开始日期);
  if(end<start) return null;
  return {id:r.id,person,start,end,raw:r};
}
// 周期按北京时间的见报日切分。16 日至次月 15 日为同一期。
export function periodOfIssue(day){
  const d=date(day);
  if(d.getUTCDate()<=15)d.setUTCDate(0);
  return d.toISOString().slice(0,7);
}
export function datedRows(rows){
  const overrides=new Map();
  for(const r of rows){
    const s=label(r.当日出版);
    if(s.includes('休刊'))overrides.set(dayOf(r.值班日期),false);
    else if(/见报|出版/.test(s))overrides.set(dayOf(r.值班日期),true);
  }
  return rows.map(r=>{
    if(!r.值班日期)return r;
    const day=dayOf(r.值班日期);
    let issue;
    if(r.见报日期!=null){
      issue=dayOf(r.见报日期);
      if(!Number.isFinite(issue)||issue<=day)throw Error(iso(day)+' 的见报日期必须晚于值班日期');
    }else{
      issue=day+1;
      while(!(overrides.get(issue)??![0,6].includes(date(issue).getUTCDay())))issue++;
    }
    return {...r,周期:periodOfIssue(issue),issueDay:issue};
  });
}
export function derive(rows,leaves){
  const people=new Map(), periods=new Map(), active=[], schedule=[];
  function remember(p){if(p.name || !people.has(p.id)) people.set(p.id,p);}
  for(const raw of leaves){
    const entry=leaveOf(raw);
    if(entry){active.push(entry);remember(entry.person);}
  }
  for(const raw of datedRows(rows)){
    if(!raw.值班日期)continue;
    const day=dayOf(raw.值班日期),period=label(raw.周期);
    const roles=editions.map(k=>persons(raw[k+'编辑']));
    const roster=persons(raw.统计对象);
    for(const p of [...roles.flat(),...roster]) remember(p);
    for(const person of persons(raw.休假人员)){
      remember(person);
      active.push({person,start:day,end:dayOf(raw.休假至||raw.值班日期)});
    }
    if(!period)continue;
    const item={raw,day,roles,roster};
    if(!periods.has(period))periods.set(period,[]);
    periods.get(period).push(item);
    schedule.push(item);
  }
  active.sort((a,b)=>a.start-b.start);
  for(const list of periods.values())list.sort((a,b)=>a.day-b.day);
  return {periods,people,active,schedule};
}
export function summarize(rows,active){
  const stats=new Map(),hits=new Map();
  for(const r of rows){
    for(const p of r.roster)stats.set(p.id,[0,0]);
  }
  for(const {day,roles,raw} of rows){
    roles.forEach((list,i)=>{
      for(const p of list){
        if(!stats.has(p.id))stats.set(p.id,[0,0]);
        stats.get(p.id)[i]++;
        if(active.some(l=>l.person.id===p.id && l.start<=day && day<=l.end)){
          hits.set(raw.id+':'+i,`${short(day)} ${editions[i]} · ${p.name}休假`);
        }
      }
    });
  }
  return {stats,hits,total:[...stats.values()].reduce((sum,[a,b])=>sum+a+b,0)};
}
export function overlaps(person,segments,active,except){
  return active.some(l=>l.person.id===person && (!except||l.id!==except) && segments.some(([a,b])=>a<=l.end&&b>=l.start));
}
