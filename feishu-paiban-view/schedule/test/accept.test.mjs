import test from 'node:test';
import assert from 'node:assert/strict';
import {accept} from '../scripts/accept.mjs';

test('480 例通过人员 ID 适配和引擎双重重跑，独立复核差异、间隔分布与逐例退化',()=>{
  const groups=accept();
  for (const [mode,g] of Object.entries(groups)) {
    assert.equal(g.final.totals.slots,5020);
    assert.equal(g.final.totals.locked,({none:0,first:480,second:480,both:960})[mode]);
    assert.equal(Object.values(g.final.gaps).reduce((a,b)=>a+b,0),3700);
    assert.deepEqual(g.vsStrict,{});
  }
});
