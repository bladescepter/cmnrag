import {weekdayCost,weeklyRepeats} from './weekdays.mjs';
import {diffDays, dayOfWeek} from './calendar.mjs';

// 轮换与间隔先做同版调换，再均分总版数。最后仅为修复次级偏差允许跨版互换。
export function repairSchedule({rows, boundary, lockedCells, fridayFirst, cal, minGap,
  special, excludeSet, settings, weekOf, trace}) {
  const roles = ['first','second'];
  const capable = new Map(settings.members.map(m => [m.name,m.role]));
  const dates = new Set(rows.map(r=>r.dutyDate));
  const fixed = [...boundary];
  for (const [dutyDate,cell] of lockedCells) {
    if (!dates.has(dutyDate)) fixed.push({dutyDate,firstEditor:cell.first,secondEditor:cell.second});
  }
  const shifts = new Map(), slots = [];
  for (const row of [...fixed,...rows]) for (const role of roles) {
    const field = role+'Editor', name = row[field], date = row.dutyDate;
    if (!name) continue;
    const slot = {row,field,role,date,day:Date.parse(date)/86400000,week:weekOf(date),weekday:dayOfWeek(date),
      expected:role==='first' ? fridayFirst.get(date) : null};
    if (!shifts.has(name)) shifts.set(name,[]);
    shifts.get(name).push(slot);
    if (dates.has(date) && !lockedCells.get(date)?.[role]) slots.push(slot);
  }
  const cache = new Map();
  function distance(a,b) {
    if (a>b) return distance(b,a);
    const key = a+'|'+b;
    if (!cache.has(key)) cache.set(key,{
      gap:cal.dutyGap(a,b),
      days:diffDays(a,b),
    });
    return cache.get(key);
  }
  const owner = s => s.row[s.field];
  const movable = s => (!s.expected || owner(s)!==s.expected) && !settings.policy?.people.get(owner(s))?.group;
  // 移动后与所有留在原地的班次核对，含另一版、手填、前后周期。
  // 不允许新短间隔，即使能换掉更多旧短间隔也不接受。
  const canMove = (from,to) => canTake(owner(from),to,from);
  function canTake(name,to,from) {
    if (![to.role+'_only','both'].includes(capable.get(name)) ||
        excludeSet.has(`${to.date}|${name}`)) return false;
    let inWeek = 0;
    for (const other of shifts.get(name) ?? []) {
      if (other===from) continue;
      if (other.date===to.date || distance(other.date,to.date).gap<minGap) return false;
      if (other.week===to.week) inWeek++;
    }
    const rule=settings.policy?.people.get(name);
    if(rule?.group)return false;
    return inWeek < (rule?.weekly??(name===special ? 1 : 2));
  }
  function commit(path,reason) {
    const names = path.map(owner);
    const moves = path.map((from,i)=>{
      const to = path[(i+1)%path.length], name = names[i];
      const list = shifts.get(name);
      list[list.indexOf(from)] = to;
      to.row[to.field] = name;
      return {name,from:from.date,to:to.date,role:to.role,...(from.role===to.role?{}:{fromRole:from.role})};
    });
    trace?.({source:'调换',reason,moves});
  }
  // 在可行调换中优先减少连续同星期几，其次减少同周两班，最后按人数和日期顺序。
  function penalties(list) {
    const ordered = [...list].sort((a,b)=>a.date.localeCompare(b.date));
    let repeats=0, doubles=0;
    for (let i=1;i<ordered.length;i++) {
      if (ordered[i-1].weekday===ordered[i].weekday) repeats++;
      if (ordered[i-1].week===ordered[i].week) doubles++;
    }
    return {repeats,doubles};
  }
  function exchange(target,expected) {
    const candidates = slots.filter(s=>s.role===target.role && movable(s) && owner(s)!==owner(target));
    const incoming = candidates.filter(s=>(!expected || owner(s)===expected) && canMove(s,target));
    let best;
    function consider(path) {
      let repeats=0, doubles=0;
      for (const [i,from] of path.entries()) {
        const list=shifts.get(owner(from)), to=path[(i+1)%path.length];
        const before=penalties(list), after=penalties(list.map(s=>s===from ? to : s));
        repeats+=after.repeats-before.repeats;
        doubles+=after.doubles-before.doubles;
      }
      if (!best || repeats<best.repeats || (repeats===best.repeats && doubles<best.doubles)) {
        best={path,repeats,doubles};
      }
    }
    for (const a of incoming) if (canMove(target,a)) consider([target,a]);
    if (best && best.repeats<=0) return best.path;
    for (const a of incoming) for (const b of candidates) {
      if (owner(b)!==owner(a) && canMove(target,b) && canMove(b,a)) consider([target,b,a]);
    }
    return best?.path;
  }
  const repeatsOf=list=>penalties(list).repeats;
  const skewOf=(list,name)=>capable.get(name)==='both' ? Math.abs(list.reduce((n,s)=>
    n+(dates.has(s.date) || lockedCells.has(s.date) ? (s.role==='first'?1:-1) : 0),0)) : 0;
  function scores() {
    let repeats=0, skew=0;
    for (const [name,list] of shifts) {
      repeats+=repeatsOf(list);
      if (skewOf(list,name)>1) skew++;
    }
    return {repeats,skew};
  }
  const initial=scores();
  let rotationRestored=false;
  // 先恢复被早期贪心或预约挤掉的轮换。已经落实的轮换不再移动。
  function restoreRotation() {
    for (const s of slots) {
      if (!s.expected || !movable(s)) continue;
      const path = exchange(s,s.expected);
      if (path) {commit(path,'轮换');rotationRestored=true;}
    }
  }
  restoreRotation();
  // 每次至少去除一对相邻短间隔。先处理自然日连续，成功后重算双方邻居。
  for (let step=0;step<slots.length;step++) {
    const short = new Map();
    for (const list of shifts.values()) {
      list.sort((a,b)=>a.date.localeCompare(b.date));
      for (let i=1;i<list.length;i++) {
        const a=list[i-1], b=list[i], {gap,days}=distance(a.date,b.date);
        if (gap>=minGap) continue;
        for (const s of [a,b]) short.set(s,Math.min(days,short.get(s) ?? Infinity));
      }
    }
    const targets = slots.filter(s=>short.has(s) && movable(s)).sort((a,b)=>short.get(a)-short.get(b));
    let path;
    for (const s of targets) {
      path=exchange(s);
      if (path) break;
    }
    if (!path) break;
    commit(path,'间隔');
  }

  // 间隔调换可能释放了轮换人同周的名额，重新检查之前没能恢复的位置。
  restoreRotation();

  // 严格初排也可能出现普通人员 5:3。仅在版数差至少为 2、不会新增短间隔时移交一格。
  // 边界班次不占本期配额，休刊日手填占配额。特例人员不参加均分。
  const totals = new Map();
  for (const [name,role] of capable) {
    if (name===special || role==='inactive'||settings.capped?.has(name)) continue;
    const inside=(shifts.get(name) ?? []).filter(s=>dates.has(s.date) || lockedCells.has(s.date));
    totals.set(name,{total:inside.length,delta:inside.reduce((n,s)=>n+(s.role==='first'?1:-1),0)});
  }
  for (let step=0;step<slots.length;step++) {
    let best;
    for (const [name,low] of totals) {
      if (low.total >= (settings.limits?.get(name) ?? Infinity)) continue;
      for (const s of slots) {
        const high=totals.get(owner(s));
        if(!high||!movable(s))continue;
        const rebalance=settings.targets&&high.total>settings.targets.get(owner(s))&&low.total<settings.targets.get(name);
        if(high.total-low.total<(rebalance?1:2)||!canTake(name,s))continue;
        const diff=high.total-low.total, sign=s.role==='first'?1:-1;
        const skew=Math.abs(low.delta+sign)+Math.abs(high.delta-sign)-Math.abs(low.delta)-Math.abs(high.delta);
        if (!best || diff>best.diff || (diff===best.diff && skew<best.skew)) {
          best={name,s,high,low,diff,sign,skew};
        }
      }
    }
    if (!best) break;
    const {name,s,high,low,sign}=best;
    const previous=owner(s), list=shifts.get(previous);
    list.splice(list.indexOf(s),1);
    if (!shifts.has(name)) shifts.set(name,[]);
    shifts.get(name).push(s);
    s.row[s.field]=name;
    high.total--; low.total++;
    high.delta-=sign; low.delta+=sign;
    trace?.({source:'均分',duty:s.date,role:s.role,previous,chosen:name});
  }

  // 均分或恢复轮换可能增加个人两版偏差、连续同星期几。只接受两项均不变差的互换。
  // 恢复轮换时原始初排已偏离轮换，额外检查软偏好，不用违规的原表作为目标。
  for (let step=0;step<slots.length;step++) {
    const now=scores();
    const fixSkew=now.skew>(rotationRestored?0:initial.skew);
    const fixRepeat=now.repeats>(rotationRestored?0:initial.repeats);
    if (!fixSkew && !fixRepeat) break;
    let best;
    for (const [i,a] of slots.entries()) for (let j=i+1;j<slots.length;j++) {
      const b=slots[j];
      if (!movable(a) || !movable(b) || owner(a)===owner(b) || (!fixSkew && a.role!==b.role)) continue;
      if (!canMove(a,b) || !canMove(b,a)) continue;
      let skew=0,repeats=0,deviation=0;
      for (const [from,to] of [[a,b],[b,a]]) {
        const name=owner(from),list=shifts.get(name),next=list.map(s=>s===from?to:s);
        const before=skewOf(list,name),after=skewOf(next,name);
        skew+=Number(before>1)-Number(after>1);
        deviation+=before-after;
        repeats+=repeatsOf(list)-repeatsOf(next);
      }
      if (skew<0 || repeats<0 || deviation<0 || !(fixSkew && skew>0 || fixRepeat && repeats>0)) continue;
      if (!best || skew>best.skew || (skew===best.skew && repeats>best.repeats)) best={a,b,skew,repeats};
    }
    if (!best) break;
    commit([best.a,best.b],'次级偏差');
  }

  // 不改变每人的两版配额。先消除不足两天的间隔，再减少恰好两天的间隔。
  // 同版互换或循环调换，每条边都要通过原有的双向间隔和资格检查。
  const preferred=settings.preferredGapDays;
  if (!(preferred>minGap)) return;
  function gapCost(list,name) {
    const sorted=[...list].sort((a,b)=>a.date.localeCompare(b.date));
    let cost=0;
    for(let i=1;i<sorted.length;i++){
      const a=sorted[i-1],b=sorted[i];
      if(!dates.has(a.date)&&!dates.has(b.date))continue;
      const gap=distance(a.date,b.date).gap;
      if(gap<minGap)cost+=slots.length+2;
      else if(gap<preferred)cost++;
    }
    const next=settings.nextRotation;
    if(next?.id===name){
      const last=sorted.findLast(s=>dates.has(s.date));
      if(last){
        const gap=distance(last.date,next.date).gap;
        if(gap<minGap)cost+=slots.length+1;
        else if(gap<preferred)cost++;
      }
    }
    return cost;
  }
  const free=slots.filter(s=>!s.expected&&movable(s));
  const insideDays=new Set(rows.map(r=>Date.parse(r.dutyDate)/86400000));
  function distribution(list,name){
    const counts=Array(8).fill(0);
    for(const s of list)if(dates.has(s.date)||lockedCells.has(s.date))counts[s.weekday]++;
    return weekdayCost(counts,settings.policy.weekdays.get(name))+4*repeatsOf(list)
      +weeklyRepeats(list.map(s=>s.day).sort((a,b)=>a-b),day=>insideDays.has(day));
  }
  // 先完成原有间隔优化，再在每个人间隔代价均不增加的范围内分散星期。
  function improve(weekday){
    const moves=new Map();
    for(const a of free){
      const name=owner(a),list=shifts.get(name),before=gapCost(list,name);
      const edges=new Map();
      const cost=weekday?distribution(list,name):before;
      for(const b of free){
        if(a.role!==b.role||owner(a)===owner(b)||!canMove(a,b))continue;
        const next=list.map(s=>s===a?b:s);
        const gap=gapCost(next,name);
        if(weekday&&gap>before)continue;
        edges.set(b,cost-(weekday?distribution(next,name):gap));
      }
      moves.set(a,edges);
    }
    let gain=1e-8,path;
    for(const [a,edges] of moves)for(const [b,ab] of edges){
      if(ab<=0)continue;
      const back=moves.get(b);
      const swap=ab+(back.get(a)??-Infinity);
      if(swap>gain){gain=swap;path=[a,b];}
      for(const [c,bc] of back){
        const improvement=ab+bc+(moves.get(c).get(a)??-Infinity);
        if(improvement>gain){gain=improvement;path=[a,b,c];}
        if(!weekday||owner(a)===owner(c))continue;
        for(const [d,cd] of moves.get(c)){
          if(owner(b)===owner(d))continue;
          const four=ab+bc+cd+(moves.get(d).get(a)??-Infinity);
          if(four>gain){gain=four;path=[a,b,c,d];}
        }
      }
    }
    if(!path)return false;
    commit(path,weekday?'星期分布':'优先间隔');
    return true;
  }
  for(let step=0;step<free.length;step++)if(!improve(false))break;
  if(settings.policy?.weekdays){
    for(let step=0;step<free.length;step++)if(!improve(true))break;
  }
}
