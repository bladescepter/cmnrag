import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {previewSchedule} from '../preview.mjs';
import {CalendarIndex} from '../engine/index.mjs';
import {rotationStart} from '../preview.mjs';
import {fixture, replay} from '../scripts/replay.mjs';

const calendar = JSON.parse(readFileSync(new URL('../../reference/calendar-2026.json',import.meta.url)));
const members = fixture.settings.members.map((p,i)=>({...p,id:`mock${i}`}));
const person = name=>members.find(p=>p.name===name);
const config = {members,fridayRotation:fixture.settings.fridayRotation.map(n=>person(n).id)};
const ms = d=>Date.parse(d+'T00:00:00+08:00');
const row = (d,fields={})=>({id:'row'+d,值班日期:ms(d),...fields});
const run = input=>previewSchedule({anchorDate:'2026-09-20',config,calendars:[calendar],...input});
const find = (result,d)=>result.rows.find(r=>r.dutyDate===d);

test('历史接续不取普通工作日、非名单人或本期行，九月节前按原测试轮换',()=>{
  const rows = [row('2026-09-14',{一版编辑:[person('刘钊')]}),row('2026-09-11',{一版编辑:[person('李悦')]}),
    row('2026-09-18',{一版编辑:[person('文科')]})];
  const result = run({rows});
  assert.equal(result.fridayRotationStart,5);
  assert.equal(result.ok,true);
  for (const [d,n] of [['09-18','张宏伟'],['09-24','赵宁'],['09-30','王畅'],['10-09','刘钊']]) {
    assert.equal(find(result,'2026-'+d).firstEditor.id,person(n).id);
  }
  assert.equal(find(result,'2026-09-25'),undefined);
  assert.equal(find(result,'2026-10-02'),undefined);
  assert.ok(!result.violations.some(v=>v.rule==='friday_rotation'));
  assert.equal(result.stats.totalSlots,32);
  for (const m of members.filter(m=>m.role==='both')) assert.equal(result.stats.perPerson[m.id].total,3);
  assert.equal(result.stats.perPerson[person('刘钊').id].total,2);
  assert.equal(result.stats.perPerson[person('史光浩').id].second,3);
  assert.equal(run({}).fridayRotationStart,0);
  const history = [{dutyDate:'2026-09-30',firstEditor:'b'},{dutyDate:'2026-10-09',firstEditor:'other'}];
  assert.equal(rotationStart(history,'2026-10-12',['a','b','c'],new CalendarIndex(fixture.entries)),2);
});

test('两组关键例经飞书模拟 ID、历史和锁定适配逐格对照，输入保持不变',()=>{
  for (const [anchorDate,start,mode,prior] of [['2026-03-20',4,'both','2026-03-06'],['2026-06-20',1,'first','2026-06-05']]) {
    const c = fixture.cases.find(c=>c.anchorDate===anchorDate && c.fridayRotationStart===start && c.mode===mode);
    const rows = c.lockedCells.map(([d,cell])=>row(d,{一版锁定:true,一版编辑:[person(cell.first)],
      二版锁定:!!cell.second,二版编辑:cell.second?[person(cell.second)]:[]}));
    rows.push(row(prior,{一版编辑:[person(fixture.settings.fridayRotation[start-1])]}));
    const input = {rows,anchorDate};
    const copy = structuredClone(input);
    const result = run(input);
    assert.deepEqual(input,copy);
    assert.equal(result.fridayRotationStart,start);
    assert.equal(result.ok,true);
    if (anchorDate==='2026-06-20') {
      const trace=[];
      const adjacent = run({anchorDate,rows:[...rows,row('2026-06-12',{一版编辑:[person('黄彬')]})],trace:t=>trace.push(t)});
      assert.equal(adjacent.fridayRotationStart,start);
      assert.equal(trace.find(t=>t.duty==='2026-06-15' && t.role==='first').chosen,person('赵宁').id);
      assert.equal(adjacent.rows[0].firstEditor.name,'吴彤');
      assert.ok(!adjacent.violations.some(v=>['gap_too_small','boundary_gap'].includes(v.rule)));
      assert.equal(result.rows[0].firstEditor.name,'黄彬');
    }
    assert.deepEqual(result.rows.map(r=>[r.dutyDate,r.firstEditor.name,r.secondEditor.name]),
      replay(c,null,true).rows.map(r=>[r.dutyDate,r.firstEditor,r.secondEditor]));
    assert.ok(!result.violations.some(v=>v.rule==='gap_too_small'));
  }
});

test('单版锁定排除另一版同人，保留富文本与休刊日手填，两种休假及取消',()=>{
  const memo = [{type:'text',text:'<备注>'},{type:'url',text:'手填'}];
  const rows = [row('2026-09-18',{二版锁定:true,二版编辑:[person('黄彬')],备注:memo,统计对象:members}),
    row('2026-09-19',{一版编辑:[person('文科')],备注:memo}),
    row('2026-09-24',{休假人员:[person('吴彤')],休假至:ms('2026-09-30')})];
  const leaves = [{休假人:[person('叶奕宏')],开始日期:ms('2026-09-18'),结束日期:ms('2026-10-14')},
    {休假人:[person('黄彬')],开始日期:ms('2026-09-18'),已取消:true}];
  const r = run({rows,leaves});
  assert.equal(r.ok,true);
  const fri = find(r,'2026-09-18');
  assert.equal(fri.lockedSecond,true);
  assert.equal(fri.lockedFirst,false);
  assert.equal(fri.secondEditor.name,'黄彬');
  assert.notEqual(fri.firstEditor.name,'黄彬');
  assert.deepEqual(fri.remark,memo);
  assert.deepEqual(r.preserved,[rows[1]]);
  assert.equal(r.stats.totalSlots,33);
  for (const day of r.rows) for (const p of [day.firstEditor,day.secondEditor]) {
    if (day.dutyDate>='2026-09-18') assert.notEqual(p.name,'叶奕宏');
    if (day.dutyDate>='2026-09-24' && day.dutyDate<='2026-09-30') assert.notEqual(p.name,'吴彤');
  }
  const conflict=run({rows,leaves:[{...leaves[1],已取消:false}]});
  assert.equal(conflict.ok,false);
  assert.equal(find(conflict,'2026-09-18').secondEditor.name,'黄彬');
  assert.match(conflict.violations.find(v=>v.rule==='locked_leave').message,/2026-09-18 二版 黄彬 休假与锁定/);
});

test('跨年合并年度例外、当日出版状态，跨周末由值班起点定位',()=>{
  assert.throws(()=>run({anchorDate:'2026-12-20'}),/缺少 2027/);
  const r = run({anchorDate:'2026-12-20',calendars:[calendar,{year:2027,holidays:['2027-01-01']}],
    rows:[row('2026-12-30',{当日出版:{name:'休刊'}})]});
  assert.equal(find(r,'2026-12-31').publishDate,'2027-01-04');
  assert.equal(find(r,'2026-12-30'),undefined);
  assert.equal(run({dutyStart:'2026-03-13'}).cycle.start,'2026-03-16');
});

test('边界双向影响候选间隔和周计数，不占用本期总版数，锁定冲突可见',()=>{
  const base = run({});
  const start = base.rows[0].dutyDate, end = base.rows.at(-1).dutyDate;
  const p = base.rows[0].firstEditor, q = base.rows.at(-1).secondEditor;
  const rows = [row('2026-09-14',{二版编辑:[p]}),row('2026-10-15',{二版编辑:[q]})];
  const trace = [];
  const r = run({rows,trace:t=>trace.push(t)});
  assert.deepEqual(r.warnings,[]);
  assert.equal(r.stats.totalSlots,base.stats.totalSlots);
  assert.notEqual(r.rows[0].firstEditor.id,p.id);
  assert.equal(trace.find(t=>t.duty===end && t.role==='second').info.find(f=>f.n===q.id)?.dutyOk,false);
  const locked = run({rows:[...rows,row(start,{一版锁定:true,一版编辑:[p]}),row(end,{二版锁定:true,二版编辑:[q]})]});
  assert.equal(locked.violations.filter(v=>v.rule==='boundary_gap').length,2);
});

test('跨周期同周的刘钊锁定冲突可见，其他人周次数保留软提示',()=>{
  const rows = ['2026-09-14','2026-09-15'].map(d=>row(d,{一版锁定:true,一版编辑:[person('刘钊')],
    二版锁定:true,二版编辑:[person('史光浩')]}));
  rows.push(row('2026-09-16',{二版锁定:true,二版编辑:[person('史光浩')]}));
  const r = run({rows});
  assert.equal(r.ok,false);
  assert.ok(r.violations.some(v=>v.rule==='special_week'));
  assert.ok(r.violations.some(v=>v.rule==='boundary_week'));
  assert.equal(r.rows[0].firstEditor.id,person('刘钊').id);
});

test('名单与职责缺失、重名、未知 ID、空锁、超限和无候选均明确提示',()=>{
  assert.throws(()=>run({config:null}),/名单/);
  assert.throws(()=>run({config:{...config,members:[...members,{...members[0],id:'x'}]}}),/重名/);
  assert.throws(()=>run({config:{...config,members:[{id:'x',name:'某'}]}}),/职责/);
  assert.throws(()=>run({config:{...config,fridayRotation:['x']}}),/轮换/);
  assert.throws(()=>run({rows:[row('2026-09-18',{统计对象:[{id:'x'}]})]}),/统计对象/);
  assert.throws(()=>run({rows:[row('2026-09-18',{一版锁定:true})]}),/为空/);
  const limited = {...config,liuZhaoMax:0,members:members.map(p=>({...p,max:p.name==='黄彬'?1:undefined}))};
  const result = run({config:limited});
  assert.ok(result.stats.perPerson[person('黄彬').id].total<=1);
  assert.ok(!result.stats.perPerson[person('刘钊').id]);
  const over=run({config:limited,rows:[row('2026-09-18',{一版锁定:true,一版编辑:[person('刘钊')]})]});
  assert.equal(over.ok,false);
  assert.equal(find(over,'2026-09-18').firstEditor.name,'刘钊');
  assert.match(over.violations.find(v=>v.rule==='locked_limit').message,/一版 刘钊 .*超过周期上限/);
  const none = run({config:{...config,members:members.map(p=>({...p,max:0}))}});
  assert.equal(none.ok,false);
  assert.equal(none.violations.filter(v=>v.rule==='empty').length,none.rows.length*2);
});
