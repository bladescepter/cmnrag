import {derive,iso,date,editions,label,summarize} from './model.mjs';
import {weekdayHistory} from './engine/weekdays.mjs';
import {previewSchedule} from './preview.mjs';
import {CalendarIndex} from './engine/index.mjs';

// 汇总实际班次及预览，合班逐人统计，周期外的两班不计。
export function scheduleIntervals(model,visible){
  const start=visible[0].day,end=visible.at(-1).day;
  const rows=model.schedule.filter(r=>r.day>=start-30&&r.day<=end+30&&(r.day<start||r.day>end))
    .concat(visible).sort((a,b)=>a.day-b.day);
  const cal=new CalendarIndex(rows.filter(r=>label(r.raw.当日出版)).map(r=>({
    date:iso(r.day),type:label(r.raw.当日出版).includes('休刊')?'holiday':'publish'
  })));
  const last=new Map(),pairs=[];
  for(const {day,roles,raw} of rows){
    const date=iso(day),inside=day>=start&&day<=end;
    for(const [i,list] of roles.entries())for(const p of list){
      const edition=editions[i],from=last.get(p.id);
      const tag=date+' '+edition+(!inside?'（周期外）':raw[edition+'锁定']?'（锁定）':'');
      const to={date,inside,edition,tag};
      if(from&&from.date!==date&&(inside||from.inside))
        pairs.push({name:p.name,from,to,gap:cal.dutyGap(from.date,date)});
      last.set(p.id,to);
    }
  }
  return pairs;
}

import {policyFor,roundEvents,roundState} from './rules.mjs';
export function planningInput(rows,leaves,period,rules){
  const model=derive(rows,leaves), list=model.periods.get(period);
  if(!list?.length)throw Error('当前周期已变更，请刷新');
  const hasRules=!!rules;
  // 离线调用没有规则时仅用传入的本期名单构造等价规则。
  if(!rules){
    const roster=[...new Set(list.flatMap(r=>r.roster.map(p=>p.id)))];
    rules=roster.map((id,i)=>{
      const p=model.people.get(id),special=['刘钊','王亮'].includes(p.name);
      return {人员:[p],参与值班:true,一版资格:p.name!=='史光浩',二版资格:true,
        参与周五轮换:p.name!=='史光浩',参与本轮轮换:true,轮换顺序:i+1,
        周期上限:special?2:null,每周上限:special?1:null,互斥组:special?'审二版':'',优先版面:p.name==='刘钊'?'一版':''};
    });
  }
  const setup=policyFor(model,period,rules);
  const {members,prior}=setup;
  if(hasRules)members.sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity)||a.id.localeCompare(b.id));
  const firstEditors=new Map(setup.order.map(p=>[p.name,p.id]));
  const order=[...firstEditors.keys()];
  const people=new Map(members.map(p=>[p.id,p]));
  const current=new Set(setup.order.filter(p=>p.current).map(p=>p.id));
  const events=roundEvents(model,list[0].day-1,rules);
  const calendars=[...new Set(model.schedule.map(r=>Number(iso(r.day).slice(0,4))))].map(year=>({year,holidays:[]}));
  const start=iso(list[0].day), end=iso(list.at(-1).day);
  const estimated=list.some(({raw})=>!label(raw.当日出版)||label(raw.当日出版).includes('预计')||iso(raw.issueDay)>='2028-01-01');
  const before=summarize(list,model.active).stats;
  const weekdays=weekdayHistory(prior.months.flatMap(k=>model.periods.get(k)??[]));
  function run(names,{rebuild=false}={}){
    const fridayRotation=names.map(n=>{
      if(!firstEditors.has(n))throw Error(n+' 不在本期轮换名单中');
      return firstEditors.get(n);
    });
    if(names.length!==order.length || new Set(names).size!==order.length)throw Error('请按顺序列出所有一版人员，每人一次');
    for(const r of list)for(const [i,people] of r.roles.entries())if(people.length>1)
      throw Error(iso(r.day)+' '+editions[i]+'为多人合班，暂不支持自动重排');
    for(const [i,r] of list.entries()){
      const expected=list[0].day+i;
      if(r.day>expected)throw Error('本周期缺少 '+iso(expected)+' 的日期记录');
      if(r.day<expected)throw Error('本周期有重复日期 '+iso(r.day));
    }
    const policy={people,weekdays,state:roundState(fridayRotation,current,events),debt:prior.debt,recent:prior.recent};
    // 有明确见报日期的表按实际对应关系排班。休刊日手填班次仍交给锁定逻辑保留。
    let issuePairs;
    if(list.some(r=>r.raw.见报日期!=null)){
      issuePairs=list.filter(({raw,day})=>{
        const status=label(raw.当日出版);
        return !status.includes('休刊')&&(raw.见报日期!=null||!!status||![0,6].includes(date(day).getUTCDay()));
      }).map(({raw,day})=>({dutyDate:iso(day),publishDate:iso(raw.issueDay)}));
      if(!issuePairs.length)throw Error('本周期没有可排的见报日期');
      const [y,m]=period.split('-').map(Number);
      const endDay=Date.UTC(y,m,15)/86400000;
      const next=model.schedule.find(r=>r.day===list.at(-1).day+1);
      const prev=model.schedule.find(r=>r.day===list[0].day-1);
      if((!next&&list.at(-1).day<endDay-1)||(!prev&&list[0].day>Date.UTC(y,m-1,15)/86400000))
        throw Error('值班日期未覆盖完整见报周期，请补齐出版日历');
      for(let i=1;i<issuePairs.length;i++)if(issuePairs[i].publishDate<=issuePairs[i-1].publishDate)
        throw Error(issuePairs[i].dutyDate+' 的见报日期重复或顺序异常，请核对');
    }
    const options={rows,leaves,issuePairs,dutyStart:issuePairs?.[0].dutyDate??start,calendars};
    const config={members,fridayRotation,policy,minGapDays:2,preferredGapDays:3};
    const dutyRows=issuePairs?new Set(issuePairs.map(p=>p.dutyDate)):null;
    const full=list.every(({day,raw,roles})=>{
      const status=label(raw.当日出版);
      const on=dutyRows?dutyRows.has(iso(day)):status?!status.includes('休刊'):![0,6].includes(date(day).getUTCDay());
      return !on||roles.every(a=>a.length===1);
    });
    let result;
    if(full&&!rebuild&&names.every((n,i)=>n===order[i])){
      const check=previewSchedule({...options,config:{...config,keepExisting:true}});
      if(check.ok&&!check.changes.length&&!check.warnings.some(w=>w.includes('轮换'))){
        result={...check,retained:true};
      }
    }
    result??=previewSchedule({...options,config:{...config,compare:true}});
    const dates=new Set(list.map(r=>iso(r.day)));
    const outside=result.rows.find(r=>!dates.has(r.dutyDate)||!r.recordId);
    if(outside)throw Error('按出版日历应在 '+outside.dutyDate+' 值班，但本周期缺少该日期的可用记录');
    const last=result.rows.at(-1)?.dutyDate;
    const tailConflict=list.find(({day,raw,roles})=>iso(day)>last&&
      (!label(raw.当日出版).includes('休刊')||roles.some(a=>a.length)||raw.一版锁定||raw.二版锁定));
    if(tailConflict)throw Error(iso(tailConflict.day)+' 在推算的最后值班日 '+last+' 之后，请核对当天出版状态、已排班次和锁定');
    return {...result,first:people.get(result.rotationFirst)?.name??'待确定',fridayRotation};
  }
  return {members,order,run,start,end,estimated,before};
}
