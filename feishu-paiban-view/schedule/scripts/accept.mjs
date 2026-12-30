import assert from 'node:assert/strict';
import {fixture,replay} from './replay.mjs';
import {previewSchedule} from '../preview.mjs';

const {settings,entries}=fixture;
const active=settings.members.filter(m=>m.role!=='inactive').map(m=>m.name);
const ordinary=active.filter(n=>n!=='刘钊');
const roles=['first','second'];
const day=d=>Date.parse(d)/86400000;
const weekday=d=>new Date(d).getUTCDay();
const range=values=>Math.max(...values)-Math.min(...values);
const members=settings.members.map((p,i)=>({...p,id:`mock${i}`}));
const person=name=>members.find(p=>p.name===name);
const config={members,fridayRotation:settings.fridayRotation.map(n=>person(n).id)};
const calendars=[2025,2026,2027].map(year=>{
  const dates=type=>entries.filter(e=>e.date.startsWith(String(year)) && e.type===type).map(e=>e.date);
  return {year,holidays:dates('holiday'),publish:dates('publish')};
});
// 远于 30 天的模拟周五只接续轮换，不额外改变边界约束。
function checkPreview(c,old,expected) {
  const locks=new Map(c.lockedCells);
  const rows=old.rows.map(r=>({值班日期:Date.parse(r.dutyDate),一版编辑:[person(r.firstEditor)],二版编辑:[person(r.secondEditor)],
    一版锁定:!!locks.get(r.dutyDate)?.first,二版锁定:!!locks.get(r.dutyDate)?.second}));
  rows.unshift({值班日期:Date.parse('2025-11-07'),一版编辑:[person(settings.fridayRotation.at(c.fridayRotationStart-1))]});
  const input={anchorDate:c.anchorDate,rows,calendars,config};
  const copy=structuredClone(input);
  const result=previewSchedule(input);
  assert.deepEqual(result,previewSchedule(input));
  assert.deepEqual(input,copy);
  assert.equal(result.fridayRotationStart,c.fridayRotationStart);
  assert.ok(result.ok);
  assert.deepEqual(result.rows.map(r=>[r.dutyDate,r.firstEditor.name,r.secondEditor.name]),expected.rows.map(r=>[r.dutyDate,r.firstEditor,r.secondEditor]));
  assert.deepEqual(members.map(m=>result.stats.perPerson[m.id]?.total??0),expected.slots);
  assert.ok(!result.violations.some(v=>['gap_too_small','too_many_per_week','friday_rotation'].includes(v.rule)));
  const changes=[];
  for (const [i,r] of expected.rows.entries()) for (const role of roles) {
    const field=role+'Editor',before=person(old.rows[i][field]).id,after=person(r[field]).id;
    if (before!==after) changes.push([r.dutyDate,role==='first'?'一版':'二版',before,after]);
  }
  assert.deepEqual(result.changes.map(v=>[v.dutyDate,v.edition,v.before,v.after]),changes);
  return changes.length;
}
// 完整值班序列已与原版逐日对齐。独立用行号差、UTC 日期和周一日期复算。
function inspect(c,rows) {
  const v={slots:0,locked:0,empty:0,drift:0,double:0,illegal:0,weekly:0,limit:0,rotation:0,short:0,consecutive:0,repeat:0,skew:0};
  const gaps={},weeks=new Map(),shifts=new Map(active.map(n=>[n,[]]));
  let rotation=c.fridayRotationStart;
  for (const [date,lock] of c.lockedCells) for (const [role,name] of Object.entries(lock)) {
    v.locked++;
    if (rows.find(r=>r.dutyDate===date)?.[role+'Editor']!==name) v.drift++;
  }
  for (const [i,r] of rows.entries()) {
    const d=r.dutyDate,wd=weekday(d),monday=day(d)-(wd+6)%7;
    if (i) assert.equal(rows[i-1].publishDate,d);
    if (wd===5 || day(r.publishDate)-day(d)>=3) {
      if (settings.fridayRotation[rotation++%settings.fridayRotation.length]!==r.firstEditor) v.rotation++;
    }
    if (r.firstEditor && r.firstEditor===r.secondEditor) v.double++;
    for (const role of roles) {
      const n=r[role+'Editor'];
      if (!n) {v.empty++;continue;}
      v.slots++;
      if (!['both',role+'_only'].includes(person(n)?.role) || settings.exclusions.some(e=>e.name===n && e.dates.includes(d))) v.illegal++;
      const key=n+monday;
      weeks.set(key,(weeks.get(key)??0)+1);
      if (weeks.get(key)>(n==='刘钊'?1:2)) v.weekly++;
      const list=shifts.get(n),prev=list.at(-1);
      if (prev && prev.d!==d) {
        const gap=i-prev.i-1;
        gaps[gap]=(gaps[gap]??0)+1;
        if (gap<2) v.short++;
        if (day(d)-day(prev.d)===1) v.consecutive++;
        if (weekday(prev.d)===wd) v.repeat++;
      }
      list.push({i,d,role});
    }
  }
  for (const n of active) if (person(n).role==='both' && Math.abs(shifts.get(n).reduce((a,s)=>a+(s.role==='first'?1:-1),0))>1) v.skew++;
  v.limit=Math.max(0,shifts.get('刘钊').length-2);
  const spread=names=>range(names.map(n=>shifts.get(n).length));
  return {v,gaps,ordinary:spread(ordinary),all:spread(active),shifts};
}
function add(target,source) {
  for (const [k,v] of Object.entries(source)) target[k]=(target[k]??0)+v;
}
function dates(c,before,after) {
  const locks=new Map(c.lockedCells);
  const list=(m,n)=>m.shifts.get(n).map(({d,role})=>d.slice(5)+(role==='first'?'一':'二')+(locks.get(d)?.[role]?'锁':'')).join(' ');
  console.log(`\n### ${c.anchorDate} / ${c.fridayRotationStart} / ${c.mode}\n\n|人员|原锁后|优化后|\n|---|---|---|`);
  for (const n of active) console.log(`|${n}|${list(before,n)}|${list(after,n)}|`);
}
export function accept(details=false) {
  const groups={};
  for (const c of fixture.cases) {
    const group=groups[c.mode]??={cases:0,worse:{},vsStrict:{}};
    group.cases++;
    const old=replay(c),strict=replay(c,null,true,false),final=replay(c,null,true);
    assert.deepEqual(final,replay(c,null,true));
    add(group,{changes:checkPreview(c,old,final)});
    const [a,b,z]=[old,strict,final].map((m,i)=>{
      const x=inspect(c,m.rows),s=group[['old','strict','final'][i]]??={totals:{},gaps:{},ordinary:{},all:{}};
      assert.equal(x.v.short,m.pairs.length);
      assert.equal(x.v.consecutive,m.consecutive);
      add(s.totals,x.v);add(s.gaps,x.gaps);add(s.ordinary,{[x.ordinary]:1});add(s.all,{[x.all]:1});
      return x;
    });
    for (const [ref,key] of [[a,'worse'],[b,'vsStrict']]) {
      for (const k of [...Object.keys(z.v),'ordinary','all']) {
        const delta=(z.v[k]??z[k])-(ref.v[k]??ref[k]);
        if (delta>0) add(group[key],{[k]:1});
        if (delta>0 && details) console.log('退化',key,c.anchorDate,c.fridayRotationStart,c.mode,k,delta);
        if (delta>0) {
          assert.equal(ref,a);
          assert.ok(a.v.limit>0 && ['all','skew'].includes(k));
          // 全员极差下界由普通人员平均版数向上取整和特殊上限决定。
          const max=Math.ceil((z.v.slots-2)/ordinary.length);
          assert.equal(z.all,max-2);
          if (k==='skew') {
            assert.ok(ordinary.every(n=>z.shifts.get(n).length===4));
            assert.equal(z.v.skew,1);
          }
        }
      }
    }
    assert.ok(z.ordinary<=1);
    for (const k of ['short','consecutive','weekly','limit','rotation','double','illegal','empty','drift']) assert.equal(z.v[k],0);
    const focus=['2026-03-20/4/both','2026-06-20/1/first'].includes(`${c.anchorDate}/${c.fridayRotationStart}/${c.mode}`);
    if (details && focus) dates(c,a,z);
  }
  assert.equal(Object.keys(groups).length,4);
  for (const group of Object.values(groups)) assert.equal(group.cases,120);
  return groups;
}
if (import.meta.main) for (const [mode,g] of Object.entries(accept(process.argv.includes('--details')))) console.log(mode,JSON.stringify(g));
