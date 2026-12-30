import test from 'node:test';
import assert from 'node:assert/strict';
import {planningInput} from '../workbench.mjs';
import {derive} from '../model.mjs';
import {canonicalData,rolling,roundState,rulesFor,checkAssignment} from '../rules.mjs';
import {isoWeekKey} from '../engine/index.mjs';
import {weekdayCounts,weekdayHistory,weekdayCost,weeklyRepeats} from '../engine/weekdays.mjs';

test('星期分布按北京时间值班日合计两版，支持合班、跨年、周末和个人历史偏差',()=>{
  const duty=(date,a,b)=>({day:Date.parse(date)/86400000,roles:[a,b]});
  const data=[duty('2026-12-28',[li],[wen,guo]),duty('2027-01-04',[wen],[li]),duty('2027-01-05',[guo],[shi]),duty('2027-07-31',[guo],[shi])];
  const counts=weekdayCounts(data),history=weekdayHistory(data);
  assert.equal(counts.get(li.id)[1],2);
  assert.equal(counts.get(guo.id)[6],1);
  assert.equal(counts.get(guo.id)[1],1);
  assert.ok(history.get(li.id)[1]>0&&history.get(shi.id)[1]<0);
  assert.equal(history.has(wang.id),false);
  const monday=[0,1,0,0,0,0,0,0];
  assert.ok(weekdayCost(monday,history.get(li.id))>weekdayCost(monday,history.get(shi.id)));
  assert.ok(weekdayCost([0,3,0,0,0,0,0,0])>weekdayCost([0,1,1,1,0,0,0,0]));
  assert.ok(weeklyRepeats([1,5,8,15],d=>d>=15)>weeklyRepeats([8,15],d=>d>=15));
  assert.equal(weeklyRepeats([1,8,15],d=>d>15),0);
});
const people=['王亮','黄彬','叶奕宏','文科','李悦','张宏伟','赵宁','王畅','刘钊','郭笑羽','史光浩'].map((name,i)=>({id:'p'+i,name}));
const [wang,huang,ye,wen,li,zhang,zhao,chang,liu,guo,shi]=people;
const rules=people.map((p,i)=>({id:'rule'+i,人员:[p],参与值班:true,一版资格:p!==shi,二版资格:true,
  参与周五轮换:p!==shi,参与本轮轮换:true,轮换顺序:i+1,优先版面:p===liu?{text:'一版'}:null,
  ...([liu,wang].includes(p)?{互斥组:[{text:'审二版'}],周期上限:2,每周上限:1}:{})}));
const jan=()=>Array.from({length:32},(_,i)=>{const d=new Date(Date.UTC(2027,0,15+i));return {
  id:'d'+i,值班日期:d.getTime(),周期:i===31?'2027-02':'2027-01',统计对象:people.slice(i,i+1),
  当日出版:{text:[0,6].includes(d.getUTCDay())||i>=21&&i<=30?'预计休刊':'预计见报'}}});
const hist=(d,p,period='2026-12')=>({id:d,值班日期:Date.parse(d),周期:period,一版编辑:[p]});
function generate(rows,leaves=[],config=rules){
  const q=planningInput(rows,leaves,'2027-01',config);
  return q.run(q.order);
}
test('首次生成不依赖规则行顺序，满表每个版位单独锁定均保留，新增休假触发重排',()=>{
  const data=jan(),first=generate(data);
  assert.ok(first.ok);
  assert.deepEqual(generate(data,[],[...rules].reverse()).rows,first.rows);
  for(const row of first.rows){
    const r=data.find(x=>x.id===row.recordId);
    Object.assign(r,{一版编辑:[row.firstEditor],二版编辑:[row.secondEditor]});
  }
  for(const row of first.rows)for(const k of ['一版锁定','二版锁定']){
    const r=data.find(x=>x.id===row.recordId);
    r[k]=true;
    const again=generate(data);
    assert.ok(again.retained);
    assert.equal(again.changes.length,0);
    r[k]=false;
  }
  const away=first.rows[1].secondEditor;
  const next=generate(data,[{休假人:[away],开始日期:Date.parse(first.rows[1].dutyDate)}]);
  assert.ok(!next.retained);
  assert.notEqual(next.rows[1].secondEditor.id,away.id);
});
test('两位审二版组成员按周互斥，刘钊优先一版且允许锁定二版，史光浩仅二版',()=>{
  const data=jan();
  const p=generate(data);
  assert.ok(p.ok);
  assert.equal(p.stats.perPerson[liu.id].first,2);
  assert.equal(p.stats.perPerson[wang.id].total,2);
  assert.equal(p.stats.perPerson[shi.id].first,0);
  const weeks=new Set();
  for(const row of p.rows)for(const n of [row.firstEditor,row.secondEditor]){
    if([liu.id,wang.id].includes(n.id)){
      const w=isoWeekKey(row.dutyDate);assert.ok(!weeks.has(w));weeks.add(w);
    }
  }
  Object.assign(data[4],{二版编辑:[liu],二版锁定:true});
  const locked=generate(data);
  assert.ok(locked.ok);
  assert.equal(locked.rows.find(r=>r.recordId==='d4').secondEditor.id,liu.id);
  Object.assign(data[5],{一版编辑:[wang],一版锁定:true});
  const conflict=generate(data);
  assert.ok(!conflict.ok&&conflict.violations.some(v=>v.rule==='group_week'));
});
test('间隔统计合并一二版，跨期连班保留锁定并提示，休刊日不计',()=>{
  const data=[...jan(),hist('2027-01-14',shi)];
  Object.assign(data[0],{二版编辑:[shi],二版锁定:true});
  Object.assign(data[3],{二版编辑:[shi],二版锁定:true});
  const result=generate(data);
  const pairs=result.intervals.filter(p=>p.person===shi.id);
  assert.equal(pairs[0].from.inside,false);
  assert.equal(pairs[0].to.edition,'二版');
  assert.equal(pairs[0].gap,0);
  assert.equal(pairs[1].gap,0);
  assert.ok(result.violations.some(v=>v.rule==='boundary_gap'&&v.person===shi.id));
  assert.equal(result.rows[0].secondEditor.id,shi.id);
  assert.equal(result.rows[1].secondEditor.id,shi.id);
});
test('预留下一轮唯一可排人员的间隔，预测不占本期版数',()=>{
  const data=Array.from({length:32},(_,i)=>{
    const d=new Date(Date.UTC(2027,3,15+i));
    return {id:'apr'+i,值班日期:d.getTime(),统计对象:people.slice(i,i+1),
      当日出版:{text:[0,6].includes(d.getUTCDay())?'预计休刊':'预计见报'}};
  });
  const history=['2027-03-19','2027-03-26','2027-04-02','2027-04-09'].map((d,i)=>hist(d,people[i]));
  Object.assign(data[28],{一版编辑:[wang],一版锁定:true});
  const q=planningInput([...history,...data],[],'2027-04',rules);
  const plan=q.run(q.order);
  assert.ok(plan.ok);
  assert.equal(plan.rows.at(-1).dutyDate,'2027-05-13');
  assert.equal(plan.rows.at(-1).firstEditor.id,wang.id);
  assert.equal(plan.stats.totalSlots,plan.rows.length*2);
  assert.ok(plan.rows.slice(-3).every(r=>![r.firstEditor.id,r.secondEditor.id].includes(guo.id)));
  assert.ok(plan.intervals.every(p=>p.to.date<'2027-05-14'));
});
test('手工调班复核同周互斥和一版资格，换掉原班次不重复计数',()=>{
  const data=jan();
  data[0].一版编辑=[wang];
  const model=derive([...data,hist('2027-01-14',wang)],[]);
  const list=model.periods.get('2027-01');
  assert.throws(()=>checkAssignment(model,'2027-01',rules,list[0],0,liu.id),/同周/);
  assert.throws(()=>checkAssignment(model,'2027-01',rules,list[3],0,shi.id),/资格/);
  assert.doesNotThrow(()=>checkAssignment(model,'2027-01',rules,list[0],0,wen.id));
});
test('跨周期同周和历史冲突，历史本身不阻止生成',()=>{
  const data=[...jan(),hist('2027-01-14',liu),hist('2026-12-21',wang),hist('2026-12-22',liu)];
  const result=generate(data);
  assert.ok(result.ok);
  assert.ok(![result.rows[0].firstEditor.id,result.rows[0].secondEditor.id].includes(wang.id));
  Object.assign(data[0],{一版编辑:[wang],一版锁定:true});
  assert.ok(!generate(data).ok);
});
test('节前、跨年、前后调班、人员休假和未来锁都参与轮次',()=>{
  const data=[...jan(),hist('2026-12-31',wang),hist('2027-01-08',huang),{id:'h',周期:'2026-12',值班日期:Date.parse('2027-01-01'),当日出版:{text:'预计休刊'}}];
  Object.assign(data[14],{一版编辑:[wen],一版锁定:true});
  const result=generate(data,[{休假人:[wen],开始日期:data[7].值班日期}]);
  const fri=result.rows.filter(r=>r.weekday==='周五'||r.publishDate==='2027-02-15');
  assert.deepEqual(fri.map(r=>r.firstEditor.id),[ye.id,li.id,wen.id,zhang.id]);
  const ids=people.slice(0,-1).map(p=>p.id);
  const actual=[wang,huang,ye,li,wen,zhang,zhao,chang,liu,guo,huang].map((p,i)=>[String(i),p.id]);
  assert.deepEqual(roundState(ids,new Set(ids),actual.slice(0,4)).waiting[0],wen.id);
  assert.deepEqual(roundState(ids,new Set(ids),actual).waiting,ids.filter(id=>id!==huang.id));
});
test('文科两账号按明确关联归并，历史统计、休假和轮换共用一个 ID',()=>{
  const old={id:'old',name:'文科'};
  const config=rules.map(r=>r.人员[0]===wen?{...r,历史账号:[old]}:r);
  const a=hist('2026-12-18',old);
  a.统计对象=[old,wen];
  const [rows,leaves]=canonicalData([a],[{休假人:[old]}],config);
  assert.deepEqual(rows[0].统计对象,[wen]);
  assert.equal(rows[0].一版编辑[0].id,wen.id);
  assert.equal(leaves[0].休假人[0].id,wen.id);
  assert.equal(a.一版编辑[0].id,old.id);
});
test('三周期均衡只根据前两期实际工作量分余数，跨年与调班重算',()=>{
  const prev=[hist('2026-11-17',huang,'2026-11'),hist('2026-12-17',huang),hist('2026-10-20',li,'2026-10')];
  for(const r of prev)r.统计对象=[huang,li];
  const balance=()=>rolling(derive(prev,[]),'2027-01',rules);
  assert.deepEqual(balance().months,['2026-11','2026-12']);
  assert.equal(balance().debt.get(huang.id),1);
  assert.equal(balance().debt.get(li.id),-1);
  assert.equal(balance().debt.has(ye.id),false);
  const first=generate([...jan(),...prev]);
  assert.ok(first.stats.perPerson[li.id].total>first.stats.perPerson[huang.id].total);
  prev[0].一版编辑=prev[1].一版编辑=[li];
  assert.equal(balance().debt.get(li.id),1);
  const next=generate([...jan(),...prev]);
  assert.ok(next.stats.perPerson[li.id].total<next.stats.perPerson[huang.id].total);
});
test('规则按周期起点生效，冲突配置阻止生成，临时退出可手工配置',()=>{
  const day=Date.parse('2027-01-15')/86400000;
  assert.equal(rulesFor([{...rules[0],结束日期:Date.parse('2027-01-14')}],day).size,0);
  assert.throws(()=>rulesFor([...rules,rules[1]],day),/重叠/);
  const amended=rules.map((r,i)=>i? r:{...r,参与本轮轮换:false});
  assert.notEqual(generate(jan(),[],amended).rows[0].firstEditor.id,wang.id);
});
