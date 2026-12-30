import assert from 'node:assert/strict';
import {fixture,replay,measure} from './replay.mjs';
import {CalendarIndex,addDays,diffDays,isFridayOrPreHoliday,isoWeekKey,computeStats} from '../engine/index.mjs';

const {settings,entries}=fixture;
const cal=new CalendarIndex(entries), roles=['first','second'];
const members=settings.members.filter(m=>m.role!=='inactive' && m.name!=='刘钊');
function inspect(c,m) {
  const counts=computeStats(m.rows), weeks=new Map(), last=new Map();
  let repeats=0, consecutive=0, wrong=0, rotation=c.fridayRotationStart;
  const spread=members.map(p=>counts.perPerson[p.name]?.total ?? 0);
  const excess=[];
  for (const r of m.rows) {
    const d=r.dutyDate;
    if (isFridayOrPreHoliday(d,cal) && r.firstEditor!==settings.fridayRotation[rotation++%settings.fridayRotation.length]) wrong++;
    for (const role of roles) {
      const name=r[role+'Editor'], key=isoWeekKey(d)+'|'+name;
      assert.ok(settings.members.some(p=>p.name===name && ['both',role+'_only'].includes(p.role)));
      assert.ok(!settings.exclusions.some(e=>e.name===name && e.dates.includes(d)));
      weeks.set(key,(weeks.get(key)??0)+1);
      if (weeks.get(key)>(name==='刘钊'?1:2)) excess.push(key);
      const prior=last.get(name);
      if (prior?.weekday===r.weekday) repeats++;
      if (prior && diffDays(prior.dutyDate,d)===1) consecutive++;
      last.set(name,r);
    }
  }
  assert.equal(counts.totalSlots,m.rows.length*2);
  assert.deepEqual(m.slots,settings.members.map(p=>counts.perPerson[p.name]?.total ?? 0));
  assert.deepEqual(m.slots,m.oldCounts);
  assert.equal(m.double+m.empty,0);
  assert.equal(m.consecutive,consecutive);
  assert.equal(excess.length,0);
  assert.ok(counts.perPerson['刘钊'].total<=2);
  return {repeats,wrong,spread:Math.max(...spread)-Math.min(...spread)};
}
function paths(m,trace,hist) {
  return m.pairs.map(([name,a,b])=>{
    const steps=trace.filter(t=>t.chosen===name && (t.duty===a || t.duty===b));
    assert.equal(steps.length,2);
    const branch=steps.map(t=>t.source+(t.level??'')).join('→');
    hist[branch]=(hist[branch]??0)+1;
    return {name,days:diffDays(a,b),middle:cal.publishDatesBetween(addDays(a,1),addDays(b,-1)),steps};
  });
}
export function diagnose(detail) {
  const result={modes:{},oldPaths:{},strictPaths:{},moves:{},sameCounts:0,improved:0,filled:0,locked:0};
  const base=new Map();
  for (const c of [...fixture.cases].sort((a,b)=>Number(b.mode==='none')-Number(a.mode==='none'))) {
    const {anchorDate,fridayRotationStart,mode}=c;
    const key=anchorDate+'/'+fridayRotationStart;
    const oldTrace=[],trace=[],events=[];
    const old=replay(c,t=>oldTrace.push(t));
    const before=replay(c,t=>trace.push(t),true,false);
    const after=replay(c,t=>events.push(t),true);
    const x=inspect(c,before), y=inspect(c,after);
    assert.deepEqual(events.slice(0,trace.length),trace);
    const moves=events.slice(trace.length);
    const rows=structuredClone(before.rows);
    // 逐次重放。修复过程中不得引入任何新问题对，均分前每人每版数必须相同。
    for (const event of moves) {
      const kind=event.reason??event.source;
      result.moves[kind]=(result.moves[kind]??0)+1;
      const prev=measure(rows);
      if (event.moves) {
        const stats=computeStats(rows);
        for (const move of event.moves) assert.equal(rows.find(r=>r.dutyDate===move.from)[(move.fromRole??move.role)+'Editor'],move.name);
        for (const move of event.moves) rows.find(r=>r.dutyDate===move.to)[move.role+'Editor']=move.name;
        const next=computeStats(rows);
        if (event.reason==='次级偏差') {
          for (const [n,p] of Object.entries(stats.perPerson)) assert.equal(next.perPerson[n].total,p.total);
        } else assert.deepEqual(next,stats);
      } else {
        assert.equal(event.source,'均分');
        assert.deepEqual(prev.pairs,[], '本组固定输入应先在原配额内消除短间隔');
        const row=rows.find(r=>r.dutyDate===event.duty), field=event.role+'Editor';
        assert.equal(row[field],event.previous);
        const {perPerson}=computeStats(rows);
        assert.ok(perPerson[event.previous].total-perPerson[event.chosen].total>=2);
        row[field]=event.chosen;
      }
      const curr=measure(rows);
      assert.equal(curr.double+curr.empty,0);
      for (const pair of curr.pairs) assert.ok(prev.pairs.some(p=>p.join()===pair.join()));
    }
    assert.deepEqual(rows,after.rows);
    assert.equal(y.wrong,0);
    assert.ok(y.spread<=x.spread);
    if (before.slots.join()===after.slots.join()) result.sameCounts++;
    else { assert.ok(y.spread<x.spread); result.improved++; }
    result.filled+=after.filled;
    result.locked+=c.lockedCells.reduce((n,[,cell])=>n+Object.keys(cell).length,0);
    const s=result.modes[mode]??={cases:0,old:0,oldDays:0,less:0,same:0,more:0,before:0,beforeDays:0,after:0,afterDays:0,
      wrong:0,repeatBefore:0,repeatAfter:0,wideBefore:0,wideAfter:0};
    if (mode==='none') base.set(key,old.pairs.length);
    const delta=old.pairs.length-base.get(key);
    s[delta>0?'more':delta<0?'less':'same']++;
    s.cases++; s.old+=old.pairs.length; s.oldDays+=old.consecutive;
    s.before+=before.pairs.length; s.beforeDays+=before.consecutive;
    s.after+=after.pairs.length; s.afterDays+=after.consecutive;
    s.wrong+=x.wrong; s.repeatBefore+=x.repeats; s.repeatAfter+=y.repeats;
    s.wideBefore+=Number(x.spread>1); s.wideAfter+=Number(y.spread>1);
    const oldPaths=paths(old,oldTrace,result.oldPaths), strictPaths=paths(before,trace,result.strictPaths);
    detail?.({anchorDate,fridayRotationStart,mode,oldPaths,strictPaths,moves,before:before.slots,after:after.slots,pairs:after.pairs});
  }
  return result;
}
export function relock() {
  const summary={cases:0,filled:0,pairs:0,consecutive:0,wrong:0};
  for (const c of fixture.cases.filter(c=>c.mode==='none')) {
    const unlocked=replay(c,null,true);
    for (const mode of [...roles,'both']) {
      const lockedCells=unlocked.rows.filter(r=>r.weekday==='周五').map(r=>[r.dutyDate,
        Object.fromEntries(roles.filter(k=>mode==='both' || mode===k).map(k=>[k,r[k+'Editor']]))]);
      const result=replay({...c,mode,lockedCells},null,true);
      summary.wrong+=inspect(c,result).wrong;
      summary.cases++; summary.filled+=result.filled;
      summary.pairs+=result.pairs.length; summary.consecutive+=result.consecutive;
    }
  }
  return summary;
}
if (import.meta.main && process.argv.includes('--relock')) console.log(relock());
else if (import.meta.main) {
  const details=process.argv.includes('--details');
  const result=diagnose(details ? record=>console.log(JSON.stringify(record,(_,v)=>v===Infinity?'∞':v)) : null);
  if (!details) console.log(JSON.stringify(result,null,2));
}
