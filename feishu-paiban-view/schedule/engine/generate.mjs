// 排班生成器 (贪心 + 轮换)

import {
  CalendarIndex,
  weekdayName, dayOfWeek,
  isFridayOrPreHoliday,
} from './calendar.mjs';
import {repairSchedule} from './repair.mjs';
import { cyclePublishDates, computeCycle } from './cycle.mjs';

/**
 * 生成一个周期的排班候选。
 * 策略:
 *  1. 先锁定 "周五/节前值班日" 的一版编辑 (按 fridayRotation 轮换)。
 *     周五/节前以 **值班日** 判定 (见 isFridayOrPreHoliday)。
 *  2. 其余值班日按贪心分配一版/二版:
 *     - 优先选当前周期值班次数最少的人 (均衡)
 *     - 优先保留 minGap 个中间值班日，配额优先，必要时放宽间隔
 *     - 角色匹配 (一版需 first-capable, 二版需 second-capable)
 *     - 刘钊每周期 <= liuZhaoMax
 *     - 同一人同周最多 2 块版
 *     - 同时做一版/二版的人, 两类数量尽量均等
 *     - 避免同一人连续在同一星期值班 (如连续周一)
 */
export function generateSchedule(params) {
  const { anchorDate, entries, settings } = params;
  // 兼容模式复现原始输入，插件严格模式还检查轮换、预约和反向单版锁定。
  const { trace, boundary = [], strict = false, optimize = strict } = params;
  const special = settings.specialFirst ?? '刘钊';
  const cal = params.calendar ?? new CalendarIndex(entries);
  const cycle = computeCycle(anchorDate, cal);
  const pairs=params.issuePairs??cyclePublishDates(cycle,cal).map(publishDate=>({publishDate,dutyDate:cal.dutyDateOf(publishDate)}));

  const activeMembers = settings.members.filter(
    m => m.role !== 'inactive'
  );
  const bothSet = new Set(
    activeMembers.filter(m => m.role === 'both').map(m => m.name)
  );
  const firstCapable = activeMembers.filter(
    m => m.role === 'both' || m.role === 'first_only'
  ).map(m => m.name);
  const secondCapable = activeMembers.filter(
    m => m.role === 'both' || m.role === 'second_only'
  ).map(m => m.name);

  // 仅改变贪心阶段同分候选的先后，不改变配额、职责、轮换或锁定。
  if(params.offset){
    for(const pool of [firstCapable,secondCapable]){
      if(pool.length)pool.push(...pool.splice(0,params.offset%pool.length));
    }
  }
  const rotation = settings.fridayRotation.filter(n =>
    firstCapable.includes(n) || (!strict && secondCapable.includes(n))
  );
  const liuZhaoMax = settings.liuZhaoMax ?? 2;
  // minGap: 两次值班之间至少间隔多少个 **值班日** (中间夹的值班日数)
  const minGap = settings.minGapDays ?? 2;
  // 均衡目标: 每人理想值班次数 (一版+二版共 publishDates*2 个槽, 均分到 active 人员)
  const ideal = Math.ceil((pairs.length * 2) / activeMembers.length);

  // 休假排除: date|name 集合
  const excludeSet = new Set();
  for (const ex of settings.exclusions) {
    for (const d of ex.dates) {
      excludeSet.add(`${d}|${ex.name}`);
    }
  }

  // 统计
  const count = new Map();
  for (const m of activeMembers) count.set(m.name, { first: 0, second: 0 });
  // 每人所有已分配值班日，未锁定轮换位到一版阶段才计入。
  const personDuties = new Map();
  // 每人最近一次值班日 (用于避免连续同一星期)
  const lastDuty = new Map();

  // 周内次数: key = ISO周-年, value = Map<name, count>
  const weekCount = new Map();

  // 上下周期仅参与间隔和周次数，不占本周期配额。
  for (const { dutyDate, firstEditor, secondEditor } of boundary) {
    for (const name of [firstEditor, secondEditor]) {
      if (name) recordDuty(personDuties, weekCount, name, dutyDate);
    }
  }
  function unavailable(name, duty, other) {
    if (excludeSet.has(`${duty}|${name}`)) return true;
    if (!strict) return false;
    const rule=settings.policy?.people.get(name);
    if(rule){
      const wc=weekCount.get(isoWeekKey(duty));
      if((wc?.get(name)??0)>=(rule.weekly??Infinity))return true;
      if(rule.group&&[...wc.keys()].some(id=>settings.policy.people.get(id)?.group===rule.group))return true;
    }
    const c = count.get(name);
    const max = settings.limits?.get(name) ?? Infinity;
    if (name === other || c.first + c.second >= max) return true;
    return name === special && (c.first + c.second >= liuZhaoMax || weekCount.get(isoWeekKey(duty))?.has(name));
  }

  const fridayFirst = new Map(); // dutyDate -> 周五轮换编辑
  let rotIdx = params.fridayRotationStart ?? 0;

  // 已锁定格子预填: 锁定编辑计入版数统计 (均衡正确), 分配时直接保留
  const lockedCells = params.lockedCells ?? new Map();
  for (const [duty, cell] of lockedCells) {
    if (cell.first) {
      assignEditor(count, personDuties, lastDuty, weekCount, cell.first, 'first', duty);
    }
    if (cell.second) {
      assignEditor(count, personDuties, lastDuty, weekCount, cell.second, 'second', duty);
    }
  }

  // 先处理周五/节前值班日 (以值班日判定)
  // 仅记录轮换位, 不在此处 assignEditor (避免与主循环重复计数)
  for (const {dutyDate:duty} of pairs) {
    if (isFridayOrPreHoliday(duty, cal)) {
      const editor = rotation[rotIdx % rotation.length] ?? null;
      rotIdx++;
      if (editor) fridayFirst.set(duty, editor);
    }
  }

  // 两阶段分配: 先全部分配一版, 再全部分配二版。
  // 这样二版分配能看到完整的一版结果, 对"一版少的人"优先补二版,
  // 避免逐行交替分配时一版/二版互相干扰造成的两极分化。
  const rows = pairs.map(({dutyDate,publishDate}) => ({
    dutyDate,publishDate,
    weekday: weekdayName(dutyDate),
    firstEditor: null,
    secondEditor: null,
    remark: null,
  }));

  // 先按本期总数均分，余数交给过去两期相对少排的人，包含已锁定的版位。
  let targets;
  if(settings.policy){
    const ordinary=activeMembers.map(m=>m.name).filter(id=>!settings.capped.has(id));
    const assigned=id=>count.get(id).first+count.get(id).second;
    targets=new Map(ordinary.map(id=>[id,assigned(id)]));
    const lighter=(a,b)=>{
      const {debt,recent}=settings.policy;
      const delta=(debt.get(a)??0)-(debt.get(b)??0);
      if(Math.abs(delta)>1e-8)return delta<0;
      return (recent.get(a)??0)<=(recent.get(b)??0);
    };
    for(const r of rows)for(const role of ['first','second']){
      if(lockedCells.get(r.dutyDate)?.[role]||!ordinary.length)continue;
      const next=ordinary.reduce((a,b)=>targets.get(a)<targets.get(b)||
        (targets.get(a)===targets.get(b)&&lighter(a,b))?a:b);
      targets.set(next,targets.get(next)+1);
    }
    settings.targets=targets;
  }
  // 单角色人员 (first_only 等) 名额预约: 若其轮换位在周期后半,
  // 则贪心名额会自然落到周期末尾与轮换位撞车 (如刘钊 10-08 + 10-09 连续)。
  // 故将贪心名额预约到前 1/3 末的非轮换日, 使两个名额分散 (一前一后)。
  // 轮换位在前半时无需预约 (贪心名额自然靠后)。
  const reserveByDuty = new Map(); // duty -> name
  for (const n of firstCapable.filter(nm => !bothSet.has(nm))) {
    let rotPos = -1;
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i].dutyDate, lock = lockedCells.get(d);
      if (fridayFirst.get(d) !== n) continue;
      // 锁定覆盖、二版同人或休假时，该轮换不会执行，不能据此另占预约位。
      if (strict && optimize && (lock?.first || unavailable(n,d,lock?.second))) continue;
      rotPos = i;
      break;
    }
    if (rotPos < 0 || rotPos < rows.length / 2) continue; // 无轮换位或轮换位在前半 → 不预约 (贪心名额自然靠后)
    // 轮换位在后半: 从后往前找前 1/3 末的非轮换、非休假日预约
    const limit = Math.min(Math.floor(rows.length / 3), rows.length - 1);
    for (let i = limit; i >= 0; i--) {
      const d = rows[i].dutyDate;
      if (strict && optimize && (lockedCells.get(d)?.first || unavailable(n,d,lockedCells.get(d)?.second))) continue;
      if (!fridayFirst.has(d) && !excludeSet.has(`${d}|${n}`)) { reserveByDuty.set(d, n); break; }
    }
  }

  // 同一套配额下，第二组候选在初排同分时也考虑前两期的星期负担。
  const history=params.balanceWeekdays?settings.policy?.weekdays:null;
  // 阶段 1: 一版
  for (const row of rows) {
    const duty = row.dutyDate;
    const wk = isoWeekKey(duty);
    if (!weekCount.has(wk)) weekCount.set(wk, new Map());
    const wc = weekCount.get(wk);

    // 一版: 锁定格优先保留 → 轮换位 → 名额预约 → 贪心
    const lockedFirst = lockedCells.get(duty)?.first;
    const other = lockedCells.get(duty)?.second;
    const rotationName = fridayFirst.get(duty);
    const reserved = reserveByDuty.get(duty);
    let source;
    if (lockedFirst) {
      source = '锁定';
      row.firstEditor = lockedFirst;
    } else if (rotationName && !unavailable(rotationName, duty, other)) {
      source = '轮换';
      row.firstEditor = rotationName;
    } else if (!rotationName && reserved && count.get(reserved).first === 0 && !unavailable(reserved, duty, other)) {
      source = '预约';
      row.firstEditor = reserved;
    } else {
      row.firstEditor = pickEditor({
        candidates: firstCapable, targets, count, personDuties, lastDuty, wc, duty,
        history, minGap, liuZhaoMax, ideal, role: 'first', trace, special,
        cal, bothSet, weekday: row.weekday,
        exclude: firstCapable.filter(n => unavailable(n, duty, other)),
      });
    }
    if (source) trace?.({ duty, role: 'first', source, chosen: row.firstEditor });
    if (row.firstEditor && row.firstEditor !== lockedFirst) {
      assignEditor(count, personDuties, lastDuty, weekCount, row.firstEditor, 'first', duty);
    }
  }

  // 阶段 2: 二版 (能看到完整一版结果)
  for (const row of rows) {
    const duty = row.dutyDate;
    const wk = isoWeekKey(duty);
    if (!weekCount.has(wk)) weekCount.set(wk, new Map());
    const wc = weekCount.get(wk);

    // 二版: 锁定格优先保留, 否则贪心 (且不与一版同一人)
    const lockedSecond = lockedCells.get(duty)?.second;
    if (lockedSecond) {
      row.secondEditor = lockedSecond;
      trace?.({ duty, role: 'second', source: '锁定', chosen: lockedSecond });
    } else {
      row.secondEditor = pickEditor({
        candidates: secondCapable, targets,
        count, personDuties, lastDuty, wc, duty,
        history, minGap, liuZhaoMax, ideal, role: 'second', trace, special,
        cal, bothSet, weekday: row.weekday,
        exclude: secondCapable.filter(n => unavailable(n, duty, row.firstEditor) || n === row.firstEditor),
      });
      if (row.secondEditor) {
        assignEditor(count, personDuties, lastDuty, weekCount, row.secondEditor, 'second', duty);
      } else if (strict && optimize && !lockedCells.get(duty)?.first && bothSet.has(row.firstEditor)) {
        // 一版占用了当天唯一能做二版的人，先尝试由另一位一版人员补位。
        const previous = row.firstEditor;
        const replacement = pickEditor({
          candidates:firstCapable, targets, count, personDuties, lastDuty, wc, duty,
          history, minGap, liuZhaoMax, ideal, role:'first', special, cal, bothSet, weekday:row.weekday,
          exclude:firstCapable.filter(n=>unavailable(n,duty,previous)),
        });
        if (replacement) {
          row.firstEditor=replacement;
          row.secondEditor=previous;
          count.get(previous).first--;
          count.get(previous).second++;
          assignEditor(count,personDuties,lastDuty,weekCount,replacement,'first',duty);
          trace?.({source:'补位',duty,role:'first',previous,chosen:replacement});
        }
      }
    }
  }

  if (strict && optimize) repairSchedule({rows,boundary,lockedCells,fridayFirst,cal,minGap,
    special,excludeSet,settings,weekOf:isoWeekKey,trace});
  return rows;
}
function pickEditor(args) {
  // 刘钊为硬约束: 每周期 ≤ liuZhaoMax、每周 ≤ 1 版, 在候选过滤阶段即排除,
  // 任何放宽阶段均不放宽。
  // 其余人员 (含史光浩等单角色) 不设硬上限: 均衡靠排序主键 (总版数最少优先)
  // + 分级放宽自然达成, 配额 (ideal) 仅是软偏好, 人手紧时允许超配。
  const info = args.candidates
    .filter(n => !args.exclude.includes(n))
    .filter(n => n !== args.special || (
      (args.count.get(n).first + args.count.get(n).second) < args.liuZhaoMax &&
      (args.wc.get(n) ?? 0) < 1
    ))
    .map((n, seedIdx) => {
      const c = args.count.get(n);
      const total = c.first + c.second;
      const quota = args.targets?.get(n) ?? (n === args.special ? args.liuZhaoMax : args.ideal);
      const weekOk = n === args.special ? (args.wc.get(n) ?? 0) < 1 : (args.wc.get(n) ?? 0) < 2;
      const quotaOk = total < quota;
      // 间隔: 与所有已分配值班日的最近距离 (双向)
      const duties = args.personDuties.get(n);
      let nearest = Infinity;
      let dutyOk = true;
      if (duties) {
        for (const d of duties) {
          if (d === args.duty) { dutyOk = false; break; }
          const gap = args.cal.dutyGap(d,args.duty);
          if (gap < nearest) nearest = gap;
        }
        if (nearest < args.minGap) dutyOk = false;
      }
      // 一版/二版数量均衡 (仅 both 编辑)
      // 单角色人员 (first_only/second_only) 不参与: 设 +Infinity 使其同 total 时排在 both 之后,
      // 避免其因 imbalance 恒为 0 而在周期开头被优先选中 (如刘钊第一天就占满名额),
      // 让单角色名额自然落到周期中后段, 与轮换位名额时间上分散。
      let imbalance = Number.POSITIVE_INFINITY;
      if (args.bothSet.has(n)) {
        const afterFirst = args.role === 'first' ? c.first + 1 : c.first;
        const afterSecond = args.role === 'second' ? c.second + 1 : c.second;
        imbalance = Math.abs(afterFirst - afterSecond);
      }
      // 连续同一星期值班惩罚
      const last = args.lastDuty.get(n);
      const sameWeekday = last ? weekdayName(last) === args.weekday : false;
      let load=0;
      if(args.history){
        const weekday=dayOfWeek(args.duty);
        load=(nearest<3?10:0)+(args.history.get(n)?.[weekday]??0);
        for(const d of duties??[])if(dayOfWeek(d)===weekday)load+=3;
      }
      return { n, load, total, weekOk, quotaOk, dutyOk, nearest, imbalance, sameWeekday, first: c.first, second: c.second, seedIdx };
    });
  // 软约束分级 (刘钊已在候选过滤中被硬约束, 超限者不在 info 中):
  // 全满足 → 放宽间隔(保持配额) → 放宽配额(保持间隔) → 全放宽 → 兜底
  // 注意: 配额(均衡)优先级高于间隔, 尽量让每人不超过理想配额
  const levels = [
    f => f.weekOk && f.quotaOk && f.dutyOk,
    f => f.weekOk && f.quotaOk,
    f => f.weekOk && f.dutyOk,
    f => f.weekOk,
    () => true,
  ];
  for (const pred of levels) {
    const pool = info.filter(pred);
    if (pool.length) {
      // 确定性排序 (无随机):
      //  1. 总版数最少 (均衡主键)
      //  2. 一/二版差更小者优先 (避免纯一版或纯二版)
      //  3. 避免连续同星期 → 4. 名单顺序
      // 注意: 不用 first/second 或 nearest 做 tie-break —— 前者会制造
      // "一版少的人垄断二版"的马太效应, 后者会因间隔最大化把版数推给少数人;
      // 间隔由上面的分级筛选处理。
      pool.sort((a, b) =>
        a.total - b.total || a.load - b.load ||
        a.imbalance - b.imbalance ||
        (a.sameWeekday ? 1 : 0) - (b.sameWeekday ? 1 : 0) ||
        a.seedIdx - b.seedIdx
      );
      // 固定取同分组首人，与原引擎 rng: () => 0 完全一致。
      const chosen = pool[0].n;
      args.trace?.({ duty: args.duty, role: args.role, source: '贪心', chosen,
        level: levels.indexOf(pred), pool: pool.map(f => f.n), info, exclude: args.exclude });
      return chosen;
    }
  }
  args.trace?.({ duty: args.duty, role: args.role, source: '无候选', chosen: null });
  return null;
}
function assignEditor(
  count,
  personDuties,
  lastDuty,
  weekCount,
  name,
  role,
  duty
) {
  const c = count.get(name);
  if (c) {
    if (role === 'first') c.first++;
    else c.second++;
  }
  lastDuty.set(name, duty);
  recordDuty(personDuties, weekCount, name, duty);
}

function recordDuty(personDuties, weekCount, name, duty) {
  let ds = personDuties.get(name);
  if (!ds) { ds = new Set(); personDuties.set(name, ds); }
  ds.add(duty);
  const wk = isoWeekKey(duty);
  if (!weekCount.has(wk)) weekCount.set(wk, new Map());
  const wc = weekCount.get(wk);
  wc.set(name, (wc.get(name) ?? 0) + 1);
}

export function isoWeekKey(date) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const week1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(
    ((d.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getUTCDay() + 6) % 7)) / 7
  );
  return `${d.getUTCFullYear()}-W${week}`;
}
