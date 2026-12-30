import {dayOf,iso,label,persons,summarize} from './model.mjs';
import {CalendarIndex,isFridayOrPreHoliday,isoWeekKey} from './engine/index.mjs';

export const ruleFields='人员 历史账号 轮次起算日 参与值班 一版资格 二版资格 优先版面 周期上限 每周上限 互斥组 参与周五轮换 参与本轮轮换 轮换顺序 生效日期 结束日期'.split(' ');

// 只用明确登记的账号关系，不按姓名猜测。原始单元格留给写前检查。
export function canonicalData(rows,leaves,rules){
  const aliases=new Map();
  for(const rule of rules){
    const p=rule.人员?.[0];
    if(!p)continue;
    for(const old of [p,...persons(rule.历史账号)]){
      if(aliases.has(old.id)&&aliases.get(old.id).id!==p.id)throw Error('历史账号重复关联 · '+old.name);
      aliases.set(old.id,p);
    }
  }
  const resolve=list=>Array.isArray(list)?[...new Map(list.map(p=>{
    const person=aliases.get(p.id)??p;
    return [person.id,person];
  })).values()]:list;
  const map=(r,keys)=>{
    const out={...r};
    for(const k of keys)if(r[k])out[k]=resolve(r[k]);
    return out;
  };
  return [rows.map(r=>map(r,['统计对象','一版编辑','二版编辑','休假人员'])),leaves.map(r=>map(r,['休假人'])),rules];
}

export function rulesFor(rules,day){
  const map=new Map();
  for(const r of rules){
    if(!r.人员?.length&&!r.参与值班)continue;
    if(r.人员?.length!==1)throw Error('每条排班规则需指定一人');
    const {id,name}=r.人员[0];
    const from=r.生效日期==null?-Infinity:dayOf(r.生效日期),to=r.结束日期==null?Infinity:dayOf(r.结束日期);
    if(!(from<=to))throw Error(name+' 的规则日期无效');
    if(day<from||day>to)continue;
    if(map.has(id))throw Error(name+' 有重叠的排班规则');
    const role=!r.参与值班?'inactive':r.一版资格?(r.二版资格?'both':'first_only'):r.二版资格?'second_only':null;
    if(!role)throw Error(name+' 缺少版面资格');
    const max=r.周期上限??undefined,weekly=r.每周上限??undefined;
    for(const n of [max,weekly])if(n!=null&&(!Number.isInteger(n)||n<0))throw Error(name+' 的版数上限无效');
    const rotate=role!=='inactive'&&!!r.参与周五轮换;
    if(rotate&&(!r.一版资格||!Number.isInteger(r.轮换顺序)||r.轮换顺序<1))throw Error(name+' 请核对一版资格和轮换顺序');
    const preference=label(r.优先版面);
    map.set(id,{id,name,role,max,weekly,group:label(r.互斥组).trim(),rotate,rank:r.轮换顺序,
      current:!!r.参与本轮轮换,prefer:preference==='一版'?'first':preference==='二版'?'second':null});
  }
  return map;
}

// 手工调班只检查将要新增的这个班次，不追溯阻止历史例外和清空操作。
export function checkAssignment(model,period,rules,row,index,id){
  const list=model.periods.get(period);
  const config=rulesFor(rules,list[0].day);
  const p=config.get(id);
  const role=index===0?'first':'second';
  if(!p||!['both',role+'_only'].includes(p.role))throw Error('该人员不具备本周期该版资格');
  const week=isoWeekKey(iso(row.day));
  let total=0,weekly=0;
  for(const r of model.schedule){
    const sameWeek=isoWeekKey(iso(r.day))===week;
    for(const [i,people] of r.roles.entries()){
      if(r.raw.id===row.raw.id&&i===index)continue;
      for(const other of people){
        if(other.id===id){
          if(r.day===row.day)throw Error('该编辑当天已有值班');
          if(sameWeek)weekly++;
          if(label(r.raw.周期)===period)total++;
        }
        if(sameWeek&&p.group&&config.get(other.id)?.group===p.group)
          throw Error(p.group+'组同周只能值一版，'+iso(r.day)+' 已排'+other.name);
      }
    }
  }
  if(total>=(p.max??Infinity))throw Error(p.name+' 已达到周期上限');
  if(weekly>=(p.weekly??Infinity))throw Error(p.name+' 已达到每周上限');
}

export function rolling(model,period,rules){
  const [y,m]=period.split('-').map(Number);
  const months=[2,1].map(i=>new Date(Date.UTC(y,m-i-1,1)).toISOString().slice(0,7));
  const debt=new Map(),recent=new Map();
  const counts=months.map(key=>{
    const list=model.periods.get(key)??[];
    const totals=new Map([...summarize(list,[]).stats].map(([id,[a,b]])=>[id,a+b]));
    if(!list.length)return totals;
    const historical=rulesFor(rules,list[0].day);
    const ordinary=[...totals.keys()].filter(id=>historical.get(id)?.max==null);
    const mean=ordinary.reduce((n,id)=>n+totals.get(id),0)/(ordinary.length||1);
    for(const id of ordinary){
      const change=totals.get(id)-mean;
      debt.set(id,(debt.get(id)??0)+change);
      if(key===months[1])recent.set(id,change);
    }
    return totals;
  });
  return {months,counts,debt,recent};
}

export function policyFor(model,period,rules){
  const list=model.periods.get(period);
  const config=rulesFor(rules,list[0].day);
  const members=[...config.values()];
  const known=new Set(config.keys());
  for(const {id,name} of model.people.values())if(!known.has(id))members.push({id,name,role:'inactive'});
  const order=members.filter(p=>p.rotate).sort((a,b)=>a.rank-b.rank);
  if(new Set(order.map(p=>p.rank)).size!==order.length)throw Error('周五轮换顺序有重复，请检查排班规则');
  if(!order.length)throw Error('排班规则中没有周五一版人员');
  const active=members.filter(p=>p.role!=='inactive');
  const prior=rolling(model,period,rules);
  return {members,order,active,prior};
}

// 从最近一次可确认的完整轮次边界开始，按实际一版人选消耗名额。
export function roundState(order,current,events){
  if(!order.length)return {done:new Map(),waiting:[]};
  let done=new Map();
  const eligible=new Set(order);
  for(const [date,id] of events){
    if(!eligible.has(id))continue;
    if(done.size===order.length)done=new Map();
    if(!done.has(id))done.set(id,date);
  }
  if(done.size===order.length)done=new Map();
  let waiting=order.filter(id=>current.has(id)&&!done.has(id));
  // 本轮调整只影响待排名额。已实际值过的人不能因修改勾选而再值一次。
  if(!waiting.length){done=new Map();waiting=[...order];}
  return {done,waiting};
}

export function roundEvents(model,through,rules=[]){
  const anchors=rules.filter(r=>r.轮次起算日!=null).map(r=>dayOf(r.轮次起算日)).filter(day=>day<=through);
  const start=Math.max(-Infinity,...anchors);
  const entries=[];
  for(const {day,raw} of model.schedule){
    const status=label(raw.当日出版);
    if(status)entries.push({date:iso(day),type:status.includes('休刊')?'holiday':'publish'});
  }
  const cal=new CalendarIndex(entries);
  return model.schedule.filter(r=>r.day>=start&&r.day<=through&&r.roles[0].length===1)
    .sort((a,b)=>a.day-b.day).flatMap(r=>{
      const d=iso(r.day);
      return cal.isPublish(d)&&isFridayOrPreHoliday(d,cal)?[[d,r.roles[0][0].id]]:[];
    });
}
