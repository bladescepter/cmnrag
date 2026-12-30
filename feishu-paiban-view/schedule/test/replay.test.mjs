import test from 'node:test';
import assert from 'node:assert/strict';
import {compare, evidence, fixture, replay} from '../scripts/replay.mjs';
import {generateSchedule} from '../engine/index.mjs';

test('原 TS 与迁移版逐格比较 480 例，核对锁来源、有效日间隔、实际版数和双排',()=>{
  const {totals,strict} = compare();
  assert.deepEqual(totals,{filled:20080,empty:0,double:0,overLimit:13});
  assert.equal(strict.filled,20080);
  assert.equal(strict.empty,0);
  assert.equal(strict.double,0);
  assert.equal(strict.overLimit,0);
});

test('关键例保留锁前锁后证据和贪心候选顺序，固定随机源',()=>{
  const log = evidence();
  assert.match(log,/郭笑羽 2026-04-08 → 2026-04-09/);
  assert.match(log,/史光浩 2026-04-09 → 2026-04-10/);
  assert.match(log,/李悦 2026-07-10 → 2026-07-14/);
  for (const [date,start,mode,before] of [['2026-03-20',4,'both',0],['2026-06-20',1,'first',1]]) {
    const get = mode => fixture.cases.find(c=>c.anchorDate===date && c.fridayRotationStart===start && c.mode===mode);
    const c = get(mode), base = replay(get('none')), locked = replay(c);
    assert.equal(base.pairs.length,before);
    assert.equal(locked.pairs.length,3);
    assert.equal(locked.consecutive,2);
    assert.deepEqual(generateSchedule({anchorDate:date,fridayRotationStart:start,settings:fixture.settings,
      entries:fixture.entries,lockedCells:new Map(c.lockedCells)}),locked.rows);
    assert.deepEqual(replay(c,null,true,false).rows,locked.rows);
    const fixed = replay(c,null,true);
    assert.deepEqual(fixed.slots,locked.slots);
    assert.deepEqual(fixed.pairs,[]);
    assert.equal(fixed.consecutive,0);
  }
});
