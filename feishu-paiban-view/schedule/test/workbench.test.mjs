import test from 'node:test';
import assert from 'node:assert/strict';
import {planningInput} from '../workbench.mjs';
import {derive,iso,periodOfIssue,dayOf} from '../model.mjs';
import {CalendarIndex,computeCycle} from '../engine/index.mjs';

test('按见报日而非自然月或手填周期归组，允许周末补刊和跨年',()=>{
  const row=(day,pub,status='见报')=>({值班日期:Date.parse(day+'T00:00:00+08:00'),周期:'旧值',
    见报日期:pub?Date.parse(pub+'T00:00:00+08:00'):null,当日出版:{text:status}});
  const data=[row('2026-11-13'),row('2026-02-13','2026-02-24'),row('2027-02-04','2027-02-15'),
    row('2026-12-31'),row('2027-01-01',null,'预计休刊'),row('2026-08-14'),row('2026-08-15','2026-08-17')];
  const s=derive(data,[]).schedule;
  assert.deepEqual(s.map(r=>r.raw.周期),['2026-11','2026-02','2027-01','2026-12','2026-12','2026-07','2026-08']);
  assert.equal(iso(s[3].raw.issueDay),'2027-01-04');
  assert.equal(data[0].周期,'旧值');
  assert.equal(periodOfIssue(dayOf(Date.parse('2027-01-15'))),'2026-12');
  assert.equal(computeCycle('2026-07-20',new CalendarIndex([{date:'2026-08-15',type:'publish'}])).end,'2026-08-15');
});
test('明确见报日期覆盖按工作日推算的日期，生成也保留日期对应关系',()=>{
  const input=rows.map(r=>({...r,周期:'错误的旧标签'}));
  input[0].见报日期=Date.parse('2026-12-17');
  input[1].当日出版={text:'休刊'};
  const draft=planningInput(input,[],'2026-12');
  const result=draft.run(draft.order);
  assert.equal(result.rows[0].dutyDate,'2026-12-15');
  assert.equal(result.rows[0].publishDate,'2026-12-17');
  assert.ok(!result.rows.some(r=>r.dutyDate==='2026-12-16'));
});

import {readFileSync} from 'node:fs';

test('2027 正式计划逐期连续，元旦及周六增刊对应前一个值班日',()=>{
  const plan=JSON.parse(readFileSync(new URL('../../reference/calendar-2027.json',import.meta.url)));
  const cal=new CalendarIndex([...plan.holidays.map(h=>({...h,type:'holiday'})),...plan.publish.map(p=>({...p,type:'publish'}))]);
  const dates=cal.publishDatesBetween('2027-01-01','2027-12-31');
  assert.equal(dates.length,245);
  assert.deepEqual(dates,Object.keys(plan.issues));
  dates.forEach((d,i)=>assert.equal(plan.issues[d],6489+i));
  const data=Array.from({length:382},(_,i)=>{
    const ms=Date.UTC(2026,11,15+i),d=new Date(ms).toISOString().slice(0,10);
    const on=cal.isPublish(d);
    const next=on&&d<'2027-12-31'&&cal.publishDatesBetween(iso(dayOf(ms)+1),iso(dayOf(ms)+15))[0];
    return {id:d,值班日期:ms,当日出版:{text:on?'见报':'休刊'},见报日期:next?Date.parse(next):null,统计对象:members.slice(i%20,i%20+1)};
  });
  for(const [key,expected] of [['2026-12',[['2026-12-31','2027-01-01'],['2027-01-01','2027-01-04']]],['2027-07',[['2027-07-30','2027-07-31'],['2027-07-31','2027-08-02']]]]){
    const draft=planningInput(data,[],key);
    assert.equal(draft.estimated,false);
    const plan=draft.run(draft.order);
    for(const [d,pub] of expected)assert.equal(plan.rows.find(r=>r.dutyDate===d)?.publishDate,pub);
  }
});

const members=Array.from('甲乙丙丁戊己庚辛壬癸',(name,i)=>({name,id:'u'+i}));
const rows=Array.from({length:31},(_,i)=>({id:'d'+i,周期:'2026-12',值班日期:Date.UTC(2026,11,15+i),统计对象:members.slice(i,i+1)}));
const prev={id:'prev',周期:'2026-11',值班日期:Date.UTC(2026,11,14),二版编辑:members.slice(0,2)};
test('跨年预览按统计对象日期顺序处理同分，合班边界检查涵盖两位编辑',()=>{
  const input=[prev,...rows];
  const run=data=>{const p=planningInput(data,[],'2026-12');assert.ok(p.estimated);return p.run(p.order);};
  const a=run(input);
  assert.deepEqual(a.rows,run(input.toReversed()).rows);
  assert.equal(a.intervals.length,a.stats.totalSlots-members.length+2);
  assert.equal(a.intervals.filter(p=>!p.from.inside).length,2);
  assert.ok(a.intervals.every(p=>p.gap>=2));
  for(const pair of a.intervals){
    assert.equal(pair.gap,new CalendarIndex([]).dutyGap(pair.from.date,pair.to.date));
  }
  for(const p of members.slice(0,2)){
    const locked={...rows[0],一版编辑:[p],一版锁定:true};
    assert.ok(run([prev,locked,...rows.slice(1)]).violations.some(v=>v.rule==='boundary_gap'&&v.person===p.id));
  }
  assert.throws(()=>run([{...rows[0],二版编辑:prev.二版编辑},...rows.slice(1)]),/多人合班/);
});

test('历史同名人员不阻拦本期排班，轮换使用本期人员 ID',()=>{
  const editor={id:'current',name:'刘钊'};
  const previous={id:'previous',name:editor.name};
  const historical={...prev,一版编辑:[previous]};
  const input=[historical,{...rows[0],统计对象:[members[0],editor]},...rows.slice(1)];
  const draft=planningInput(input,[],'2026-12');
  const result=draft.run(draft.order);
  assert.equal(result.ok,true);
  assert.ok(result.stats.perPerson[editor.id].total<=2);
  assert.equal(result.stats.perPerson[editor.id].second,0);
  assert.equal(result.stats.perPerson[previous.id],undefined);
  const duplicate=planningInput([historical,{...input[1],统计对象:[...input[1].统计对象,previous]},...input.slice(2)],[],'2026-12');
  assert.throws(()=>duplicate.run(duplicate.order),/本期参与名单重名/);
});

test('用飞书 SDK 单选值识别春节休刊，2 月 4 日后不多排值班',()=>{
  const rows=Array.from({length:32},(_,i)=>{
    const ms=Date.UTC(2027,0,15+i);
    const dow=new Date(ms).getUTCDay();
    const off=ms>=Date.UTC(2027,1,5)&&ms<Date.UTC(2027,1,15)||dow===0||dow===6;
    return {id:'jan'+i,值班日期:ms,周期:i===31?'2027-02':'2027-01',统计对象:members.slice(i,i+1),
      当日出版:off?{id:'off',text:'预计休刊'}:{id:'on',text:'预计见报'}};
  });
  const draft=planningInput(rows,[],'2027-01');
  const result=draft.run(draft.order);
  assert.ok(result.ok);
  assert.equal(result.rows.length,15);
  assert.equal(result.stats.totalSlots,30);
  assert.equal(result.rows.at(-1).dutyDate,'2027-02-04');
  assert.equal(result.rows.at(-1).publishDate,'2027-02-15');
  const missing=planningInput(rows.filter(r=>r.id!=='jan18'),[],'2027-01');
  assert.throws(()=>missing.run(missing.order),/本周期缺少 2027-02-02 的日期记录/);
});
