import {isoWeekKey} from './generate.mjs';
import {isFridayOrPreHoliday} from './calendar.mjs';

// 轮换和受限人员在普通贪心之前一起规划。仅复制内存锁，不改变飞书锁定标记。
export function reserve(policy,settings,cal,dates,locks,boundary,warnings){
  const {people,state}=policy;
  const order=settings.fridayRotation;
  const cells=new Map([...locks].map(([d,c])=>[d,{...c}]));
  const shifts=[];
  const weeks=new Map();
  const week=d=>{if(!weeks.has(d))weeks.set(d,isoWeekKey(d));return weeks.get(d);};
  for(const r of boundary)for(const id of [r.firstEditor,r.secondEditor])if(id)
    shifts.push({id,date:r.dutyDate,external:true});
  for(const [date,c] of cells)for(const role of ['first','second'])if(c[role])shifts.push({date,role,id:c[role]});
  const away=new Set(settings.exclusions.flatMap(e=>e.dates.map(d=>d+'|'+e.name)));
  const index=new Map(dates.map((d,i)=>[d,i]));
  const gap=(a,b)=>index.has(a)&&index.has(b)?Math.abs(index.get(a)-index.get(b))-1:cal.dutyGap(a,b);
  function allowed(id,date,role){
    const p=people.get(id);
    if(!p||![role+'_only','both'].includes(p.role)||cells.get(date)?.[role]||away.has(date+'|'+id))return false;
    let total=0,weekly=0;
    for(const s of shifts){
      if(week(date)===week(s.date)&&p.group&&p.group===people.get(s.id)?.group)return false;
      if(s.id!==id)continue;
      if(s.date===date)return false;
      if(!s.external)total++;
      if(week(date)===week(s.date))weekly++;
    }
    return total<(p.max??Infinity)&&weekly<(p.weekly??Infinity);
  }
  function put(id,date,role){
    if(!cells.has(date))cells.set(date,{});
    cells.get(date)[role]=id;
    shifts.push({id,date,role});
  }
  const close=(id,d)=>shifts.some(s=>s.id===id&&gap(s.date,d)<settings.minGapDays);
  const rotationDates=dates.filter(d=>isFridayOrPreHoliday(d,cal));
  const waiting=order.filter(id=>state.waiting.includes(id));
  const actual=[];
  // 对每一轮尝试前后换位。若有未来人工锁，优先给它保留名额。
  let budget=3500,best=null;
  function search(i,left,path,repeats,short,offset){
    if(--budget<0)return;
    const score=repeats*10000+short*100+offset;
    if(best&&score>=best.score)return;
    if(i===rotationDates.length){best={score,path};return;}
    if(!left.length)left=order;
    const date=rotationDates[i],fixed=cells.get(date)?.first;
    const future=new Set(rotationDates.slice(i+1,i+left.length).map(d=>cells.get(d)?.first).filter(Boolean));
    let choices=fixed?[fixed]:left.filter(id=>allowed(id,date,'first'));
    if(!choices.length)choices=order.filter(id=>allowed(id,date,'first'));
    if(!choices.length)choices=[null];
    if(!fixed)choices.sort((a,b)=>Number(future.has(a))-Number(future.has(b))||Number(close(a,date))-Number(close(b,date)));
    for(const id of choices){
      const pos=left.indexOf(id);
      const near=!fixed&&id&&close(id,date);
      if(id&&!fixed)put(id,date,'first');
      search(i+1,left.filter(n=>n!==id),[...path,id],repeats+Number(pos<0),short+Number(near),offset+Math.max(pos,0));
      if(id&&!fixed){shifts.pop();delete cells.get(date).first;}
      if(budget<0)break;
    }
  }
  search(0,waiting,[],0,0,0);
  let left=waiting;
  for(const [i,date] of rotationDates.entries()){
    if(!left.length)left=order;
    const id=best?.path[i];
    if(!left.includes(id))warnings.add(date+' 轮换未按本轮名单执行，请核对锁定、休假和轮换资格');
    if(id&&!cells.get(date)?.first)put(id,date,'first');
    left=left.filter(n=>n!==id);
    actual.push(id);
  }

  // 联合比较互斥组的可用周。先保证尽量排满，再比较间隔、偏好及版面比例。
  // 大于正常人均版数的上限只是安全边界，不得当作要填满的配额。
  const active=[...people.values()].filter(p=>p.role!=='inactive');
  const average=Math.ceil(2*dates.length/active.length);
  const capped=active.filter(p=>p.max!=null&&p.max<=average);
  settings.capped=new Set(capped.map(p=>p.id));
  const counts=p=>shifts.filter(s=>s.id===p.id&&!s.external).length;
  function options(p){
    const own=shifts.filter(s=>s.id===p.id);
    const choices=[];
    for(const [i,date] of dates.entries())for(const role of ['first','second']){
      if(!allowed(p.id,date,role))continue;
      const distance=Math.min(dates.length,...own.map(s=>gap(s.date,date)));
      const skew=own.reduce((n,s)=>n+(s.role===role?1:-1),0);
      const score=(distance<settings.minGapDays?10000:0)+(p.prefer&&p.prefer!==role?1000:0)
        +skew*40+(own.length?-distance:Math.abs(i-dates.length/3));
      choices.push({date,role,score});
    }
    return choices.sort((a,b)=>a.score-b.score);
  }
  const groups=new Map();
  for(const p of capped){
    const key=p.group||p.id;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(p);
  }
  for(const group of groups.values()){
    let remaining=320,best;
    const queue=[];
    for(const p of group){
      for(let n=counts(p);n<Math.min(p.max,dates.length);n++)queue.push({p,n});
    }
    queue.sort((a,b)=>a.n-b.n);
    const path=[];
    function allocate(i,cost){
      if(--remaining<0)return;
      if(best&&path.length+queue.length-i<best.path.length)return;
      if(i===queue.length){
        if(!best||path.length>best.path.length||path.length===best.path.length&&cost<best.cost)
          best={path:[...path],cost};
        return;
      }
      const {p}=queue[i],used=new Set();
      for(const slot of options(p)){
        const key=week(slot.date);
        if(used.has(key))continue;
        used.add(key);
        put(p.id,slot.date,slot.role);
        path.push({...slot,id:p.id});
        allocate(i+1,cost+slot.score);
        path.pop();shifts.pop();delete cells.get(slot.date)[slot.role];
        if(remaining<0)break;
      }
      if(!best||best.path.length<queue.length)allocate(i+1,cost+100*(queue.length-i));
    }
    allocate(0,0);
    for(const s of best?.path??[])put(s.id,s.date,s.role);
  }
  return {cells,first:actual[0],waiting:left};
}
