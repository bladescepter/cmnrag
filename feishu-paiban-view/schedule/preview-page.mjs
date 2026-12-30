import {previewSchedule} from './preview.mjs';
import {label} from './model.mjs';

const byId = id => document.getElementById(id);
byId('run').onclick = () => {
  const body = byId('result');
  body.replaceChildren();
  try {
    const input = JSON.parse(byId('input').value);
    const result = previewSchedule(input);
    const counts = input.config.members.map(({id,name})=>`${name} ${result.stats.perPerson[id]?.total ?? 0}`);
    byId('status').textContent = [result.ok ? '预览完成' : '排班不完整，请核对',
      `共 ${result.stats.totalSlots} 版，含另行保留的 ${result.preserved.length} 条非值班日记录中的手填版位`,
      `与输入相比变动 ${result.changes.length} 格（含新增，未写回）`,
      counts.join(' · '), ...result.warnings, ...result.violations.map(v=>v.message)].join('\n');
    for (const r of result.rows) {
      const tr = body.insertRow();
      const editor = (p,locked)=>(p?.name ?? '空缺') + (locked ? '（锁）' : '');
      for (const text of [r.dutyDate,r.publishDate,r.weekday,editor(r.firstEditor,r.lockedFirst),
        editor(r.secondEditor,r.lockedSecond),label(r.remark),
        result.changes.filter(c=>c.dutyDate===r.dutyDate).map(c=>c.message).join('，') || '无变化']) tr.insertCell().textContent = text;
    }
  } catch(error) {
    byId('status').textContent = error.message;
  }
};
