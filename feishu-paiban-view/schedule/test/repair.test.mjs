import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,replay} from '../scripts/replay.mjs';
import {diagnose,relock} from '../scripts/diagnose.mjs';
import {CalendarIndex,diffDays,isFridayOrPreHoliday} from '../engine/index.mjs';
import {previewSchedule} from '../preview.mjs';

test('480 例逐步验证同版调换、均分、两版完整性、锁、轮换、周限制及所有相邻班次',()=>{
  const result=diagnose();
  assert.equal(result.filled,20080);
  assert.equal(result.locked,1920);
  assert.equal(result.sameCounts+result.improved,480);
  const modes=Object.values(result.modes);
  assert.equal(modes.length,4);
  for (const s of modes) {
    assert.equal(s.cases,120);
    assert.equal(s.after+s.afterDays+s.wideAfter,0);
  }
  const sum=k=>modes.reduce((n,s)=>n+s[k],0);
  assert.deepEqual(['old','oldDays','before','beforeDays','wrong'].map(sum),[541,259,528,245,26]);
  assert.ok(sum('repeatAfter')<=sum('repeatBefore'));
});

test('对优化后的未锁表重新取周五一版、二版和双版锁，再重排 360 例',()=>{
  assert.deepEqual(relock(),{cases:360,filled:15060,pairs:0,consecutive:0,wrong:0});
});

test('二版固定后，间隔调换释放周名额，可再次恢复一版轮换',()=>{
  const c=fixture.cases.find(c=>c.anchorDate==='2026-05-20' && c.fridayRotationStart===4 && c.mode==='none');
  const lockedCells=[['05-15','史光浩'],['05-22','文科'],['05-29','叶奕宏'],['06-05','郭笑羽'],['06-12','吴彤']]
    .map(([d,second])=>['2026-'+d,{second}]);
  const input={...c,mode:'second',lockedCells};
  const result=replay(input,null,true);
  const before=replay(input,null,true,false);
  assert.deepEqual(before.slots,[4,2,4,0,5,4,4,0,4,4,4,4,3]);
  assert.deepEqual(result.slots,[4,2,4,0,4,4,4,0,4,4,4,4,4]);
  assert.equal(result.rows.find(r=>r.dutyDate==='2026-06-12').firstEditor,'刘钊');
  assert.equal(result.empty+result.double+result.pairs.length,0);
});

test('有效值班日按开区间计算，周五前后、清明、端午、周末补刊均双向一致',()=>{
  const cal=new CalendarIndex(fixture.entries);
  for (const [x,y,days,gap] of [
    ['04-09','04-10',1,0],['04-10','04-13',3,0],['04-10','04-14',4,1],
    ['04-03','04-07',4,0],['04-03','04-08',5,1],['04-03','04-09',6,2],['06-18','06-22',4,0],
  ]) {
    const a='2026-'+x,b='2026-'+y;
    assert.equal(diffDays(a,b),days);
    assert.equal(cal.dutyGap(a,b),gap);
    assert.equal(cal.dutyGap(b,a),gap);
  }
  assert.equal(isFridayOrPreHoliday('2026-06-18',cal),true);
  const override=new CalendarIndex([{date:'2026-04-11',type:'publish'}]);
  assert.equal(override.dutyGap('2026-04-10','2026-04-13'),1);
});

test('重点例从初排到最终调换全程确定，锁定输入保持不变',()=>{
  for (const [date,start,mode] of [['2026-03-20',4,'both'],['2026-06-20',1,'first']]) {
    const c=fixture.cases.find(c=>c.anchorDate===date && c.fridayRotationStart===start && c.mode===mode);
    const copy=structuredClone(c);
    const run=()=>{
      const trace=[];
      const m=replay(c,t=>trace.push(t),true);
      assert.deepEqual(m.slots,c.oldCounts);
      assert.ok(trace.some(t=>t.reason==='间隔'));
      return {m,trace};
    };
    assert.deepEqual(run(),run());
    assert.deepEqual(c,copy);
  }
});

const p=(id,role)=>({id,name:id,role});
const a=p('甲','both'),b=p('乙','first_only'),c=p('丙','second_only');
const ms=d=>Date.parse('2026-'+d+'T00:00:00+08:00');
const run=(members,extra={})=>previewSchedule({anchorDate:'2026-03-20',calendars:[{year:2026,holidays:['2026-04-06']}],
  config:{members,fridayRotation:['乙']},...extra});

test('人手紧缺时由单角色补一版，二版不留可避免的空位。锁与休假不可绕开',()=>{
  const trace=[];
  const r=run([a,b],{trace:t=>trace.push(t)});
  assert.ok(trace.some(t=>t.source==='补位'));
  assert.ok(r.rows.every(r=>r.firstEditor.id==='乙' && r.secondEditor.id==='甲'));
  assert.ok(r.violations.some(v=>v.rule==='gap_too_small' && v.message.includes('有限调换')));
  assert.ok(r.violations.some(v=>v.rule==='too_many_per_week'));
  const locked=run([a,b,c],{rows:[{值班日期:ms('03-16'),一版锁定:true,一版编辑:[a]}],
    leaves:[{休假人:[c],开始日期:ms('03-16')}]});
  assert.equal(locked.ok,false);
  const day=locked.rows.find(r=>r.dutyDate==='2026-03-16');
  assert.equal(day.firstEditor.id,'甲');
  assert.equal(day.secondEditor,null);
  assert.match(locked.violations.find(v=>v.rule==='empty').message,/03-16 二版.*甲（同日另一版已排）.*丙（休假）/);
  assert.equal(locked.stats.totalSlots,locked.rows.length*2-1);
});

test('人工双锁冲突保留两格，职责和双排均报错。休假轮换不得挤占未锁格',()=>{
  const result=run([a,b,c],{rows:[{值班日期:ms('03-16'),一版锁定:true,一版编辑:[c],二版锁定:true,二版编辑:[c]}],
    leaves:[{休假人:[b],开始日期:ms('03-20')}]});
  assert.equal(result.ok,false);
  const day=result.rows.find(r=>r.dutyDate==='2026-03-16');
  assert.equal(day.firstEditor.id,'丙');
  assert.equal(day.secondEditor.id,'丙');
  for (const rule of ['locked_double','locked_role']) assert.ok(result.violations.some(v=>v.rule===rule && v.person==='丙'));
  assert.match(result.violations.find(v=>v.rule==='friday_rotation' && v.dutyDate==='2026-03-20').message,/一版.*乙.*休假/);
  assert.equal(result.stats.perPerson['丙'].total,result.rows.filter(r=>r.secondEditor?.id==='丙').length+1);
});

test('固定两端跨节日的短间隔保留并指明两版，minGapDays 控制阈值',()=>{
  const members=[a,b,c,...Array.from({length:9},(_,i)=>p('同事'+i,'both'))];
  const go=minGapDays=>run(members,{config:{members,fridayRotation:['乙'],minGapDays},rows:[
    {值班日期:ms('04-03'),二版编辑:[a],二版锁定:true},
    {值班日期:ms('04-08'),一版编辑:[a],一版锁定:true},
  ]});
  const find=r=>r.violations.find(v=>v.rule==='gap_too_small' && v.dutyDate==='2026-04-08' && v.person==='甲');
  assert.match(find(go(2)).message,/甲.*04-03 二版.*04-08 一版.*中间 1 个.*两端均已固定/);
  assert.equal(find(go(1)),undefined);
  assert.throws(()=>go(-1),/非负整数/);
});
