import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {generateSchedule, CalendarIndex, cyclePublishDates, computeCycle, computeStats, diffDays, addDays, isFriday, isoWeekKey} from '../engine/index.mjs';

const root = new URL('../../reference/', import.meta.url);
export const fixture = JSON.parse(readFileSync(new URL('friday-cases.json', root), 'utf8'));
const {settings, entries} = fixture;
// Node 原生剥离 TS 类型，只为参照模块补全相对导入扩展名。
const hook = registerHooks({resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(root.href) && specifier.startsWith('./')) specifier += '.ts';
  return next(specifier, context);
}});
const {generateSchedule: original} = await import(new URL('engine/generate.ts', root));
hook.deregister();
const cal = new CalendarIndex(entries);
const roles = ['first', 'second'];

export function measure(rows) {
  const oldCounts = [], slots = [], pairs = [];
  for (const {name} of settings.members) {
    const shifts = rows.filter(r => r.firstEditor === name || r.secondEditor === name);
    oldCounts.push(shifts.length);
    slots.push(shifts.reduce((n,r) => n + roles.filter(k => r[k+'Editor'] === name).length, 0));
    for (let i = 1; i < shifts.length; i++) {
      const a = shifts[i-1].dutyDate, b = shifts[i].dutyDate;
      if (cal.publishDatesBetween(addDays(a,1), addDays(b,-1)).length < 2) pairs.push([name,a,b]);
    }
  }
  const filled = slots.reduce((a,b) => a+b,0);
  return {oldCounts, slots, pairs, filled, empty: rows.length*2-filled,
    double: rows.filter(r => r.firstEditor && r.firstEditor === r.secondEditor).length,
    consecutive: pairs.filter(([,a,b]) => diffDays(a,b) === 1).length};
}

export function replay(c, trace, strict = false, optimize = strict) {
  const {anchorDate, fridayRotationStart} = c;
  const params = {anchorDate, fridayRotationStart, settings, entries, lockedCells:new Map(c.lockedCells), rng:()=>0};
  const rows = generateSchedule({...params, trace, strict, optimize});
  if (!strict) assert.deepEqual(rows, original({...params, lockedCells:new Map(c.lockedCells)}));
  const dates = cyclePublishDates(computeCycle(anchorDate,cal),cal);
  assert.deepEqual(rows.map(r => r.dutyDate), dates.map(d => cal.dutyDateOf(d)));
  for (const r of rows) for (const [k,v] of Object.entries(params.lockedCells.get(r.dutyDate) ?? {})) {
    assert.equal(r[k+'Editor'],v);
  }
  return {rows, ...measure(rows)};
}

export function compare() {
  const counts = {filled:0,empty:0,double:0,overLimit:0,changed:0,shortPairs:0,consecutive:0};
  const summary = {}, totals = {filled:0, empty:0, double:0, overLimit:0};
  const special = settings.members.findIndex(m=>m.name==='刘钊');
  assert.ok(special>=0);
  function repeatedWeek(rows) {
    const weeks = rows.filter(r=>r.firstEditor==='刘钊' || r.secondEditor==='刘钊').map(r=>isoWeekKey(r.dutyDate));
    return weeks.length>new Set(weeks).size;
  }
  let oldWeekExcess = 0;
  const unlocked = new Map();
  const key = c => `${c.anchorDate}/${c.fridayRotationStart}`;
  const all = [...fixture.cases].sort((a,b) => Number(b.mode==='none') - Number(a.mode==='none'));
  assert.equal(new Set(all.map(c => key(c)+'/'+c.mode)).size,480);
  for (const c of all) {
    const m = replay(c);
    const strict = replay(c,null,true,false); // 固定第 01 轮严格模式，优化对照见 diagnose.mjs
    for (const k of ['filled','empty','double','consecutive']) counts[k] += strict[k];
    counts.shortPairs += strict.pairs.length;
    if (strict.slots[special]>2) counts.overLimit++;
    if (repeatedWeek(m.rows)) oldWeekExcess++;
    assert.ok(!repeatedWeek(strict.rows));
    if (strict.rows.some((r,i)=>roles.some(k=>r[k+'Editor']!==m.rows[i][k+'Editor']))) counts.changed++;
    for (const r of strict.rows) for (const role of roles) {
      const member = settings.members.find(p => p.name===r[role+'Editor']);
      assert.ok(member && ['both',role+'_only'].includes(member.role),`${r.dutyDate} ${role} 空缺或职责不符`);
    }
    if (c.mode === 'none') unlocked.set(key(c),m);
    const base = unlocked.get(key(c));
    const expectedLocks = c.mode === 'none' ? [] : base.rows.filter(r => isFriday(r.dutyDate)).map(r =>
      [r.dutyDate,Object.fromEntries(roles.filter(k => c.mode === k || c.mode === 'both').map(k => [k,r[k+'Editor']]))]);
    assert.deepEqual(c.lockedCells,expectedLocks);
    assert.deepEqual(m.oldCounts,c.oldCounts);
    assert.deepEqual([...m.pairs].sort(),[...c.oldGapPairs].sort());
    for (const k of ['filled','empty','double']) totals[k] += m[k];
    const {perPerson,totalSlots} = computeStats(m.rows);
    assert.deepEqual(m.slots,settings.members.map(({name})=>perPerson[name]?.total ?? 0));
    assert.equal(m.filled,totalSlots);
    if (m.slots[special]>2) totals.overLimit++;
    const s = summary[c.mode] ??= {cases:0,shortPairs:0,consecutive:0,worseWithLocked:0};
    s.cases++;
    s.shortPairs += m.pairs.length;
    s.consecutive += m.consecutive;
    const locks = new Map(c.lockedCells);
    if (m.pairs.length > base.pairs.length && m.pairs.some(([name,a,b]) =>
      [a,b].some(d => Object.values(locks.get(d) ?? {}).includes(name)))) s.worseWithLocked++;
  }
  assert.deepEqual(summary,fixture.summary);
  return {summary, totals, oldWeekExcess, strict:counts};
}

export function evidence() {
  const output = ['# 01 固定输入逐班记录','',
    `名单顺序为 ${settings.members.map(m=>m.name).join('、')}。`, '',
    '每组标题依次为锚点、轮换起点和锁定模式。每格先列人选及来源。锁定仅指该版，轮换或预约均未锁定。贪心后按实选顺序列出首个非空候选池，括号内为选择前已排总版数和最近的中间有效值班日数，∞ 表示尚未排过。', '',
    '贪心 0 满足周次数、配额和间隔。1 放宽间隔，2 放宽配额并保留间隔，3 同时放宽配额和间隔，4 再放宽周次数。每个周期先分配全部一版，再分配二版。',''];
  for (const [anchor,start,lock] of [['2026-03-20',4,'both'],['2026-06-20',1,'first']]) {
    for (const mode of ['none',lock]) {
      const c = fixture.cases.find(c => c.anchorDate===anchor && c.fridayRotationStart===start && c.mode===mode);
      const trace = [];
      const {rows,pairs,slots} = replay(c,t=>trace.push(t));
      assert.equal(trace.length,rows.length*2);
      output.push(`## ${anchor} / ${start} / ${mode}`, '', `实际版数（名单顺序） ${slots.join(' ')}`, '',
        ...pairs.map(([n,a,b])=>`- ${n} ${a} → ${b}`),'',
        '| 值班日 | 一版 · 选择 | 二版 · 选择 |','|---|---|---|');
      for (const row of rows) {
        const cells = roles.map(role => {
          const t = trace.find(t=>t.duty===row.dutyDate && t.role===role);
          assert.equal(t.chosen,row[role+'Editor']);
          const pool = t.pool?.map(n=>{
            const f = t.info.find(f=>f.n===n);
            return `${n}(${f.total},${Number.isFinite(f.nearest)?f.nearest:'∞'})`;
          });
          return `${t.chosen} · ${t.source}${pool ? t.level+' '+pool.join(' ') : ''}`;
        });
        output.push(`| ${row.dutyDate} | ${cells.join(' | ')} |`);
      }
      output.push('');
    }
  }
  return output.join('\n');
}
if (import.meta.main) {
  if (!process.argv.includes('--trace')) console.log(compare());
  console.log(evidence());
}
