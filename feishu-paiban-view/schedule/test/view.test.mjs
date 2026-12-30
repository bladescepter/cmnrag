import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {dayOf,iso,timestamp,runs,interval,overlaps} from '../model.mjs';

test('北京时间跨年、分段及相交边界',()=>{
  const end=dayOf(Date.parse('2026-12-31T00:00:00+08:00'));
  assert.equal(iso(end+1),'2027-01-01');
  assert.equal(dayOf(timestamp(end)),end);
  assert.deepEqual(runs([...interval(5,1),7,7,10]),[[1,5],[7,7],[10,10]]);
  const other=[{person:{id:'a'},start:5,end:7,id:'r'}];
  assert.ok(overlaps('a',[[1,5]],other));
  assert.ok(!overlaps('a',[[1,5]],other,'r'));
  assert.ok(!overlaps('b',[[1,5]],other));
});

// Mock only the SDK boundary. All reads/writes stay inside this browser page.
function simulatedHost(){
  const people=['甲','乙','丙'].map((name,i)=>({id:'user'+i,name}));
  const days=Array.from({length:62},(_,i)=>({recordId:'d'+i,fields:{
    记录类型:{text:'值班',id:'a'},值班日期:Date.UTC(2026,11,14+i,16),周期:[{type:'text',text:i<31?'2026-12':'2027-01'}],
    一版编辑:[people[i%3]],二版编辑:[people[(i+1)%3]],统计对象:i<3?[people[i]]:[]
  }}));
  function table(names,records){
    return {records,getFieldMetaList:async()=>names.split(' ').map(name=>({id:name,name,property:{options:[{name:'休假',id:'b'}]}})),
      getRecordsByPage:async({pageToken=0})=>({records:structuredClone(records.slice(pageToken,pageToken+12)),pageToken:pageToken+12,hasMore:records.length>pageToken+12}),
      getRecordById:async id=>structuredClone(records.find(r=>r.recordId===id)),
      setCellValue:async(id,rid,val)=>{records.find(r=>r.recordId===rid).fields[id]=val;return true},
      setRecord:async(id,r)=>{Object.assign(records.find(v=>v.recordId===id).fields,r.fields);return id},
      addRecords:async rows=>rows.map(r=>{const recordId='l'+records.length;records.push({recordId,...r});return recordId}),
      onRecordAdd(){},onRecordModify(fn){this.notify=fn},onRecordDelete(){}
    };
  }
  window.duty=table('记录类型 见报日期 值班日期 星期 一版编辑 二版编辑 一版锁定 二版锁定 备注 周期 统计对象 休假人员 休假至 当日出版 休假人 开始日期 结束日期 已取消 人员 历史账号 轮次起算日 参与值班 一版资格 二版资格 优先版面 周期上限 每周上限 互斥组 参与周五轮换 参与本轮轮换 轮换顺序 生效日期 规则截止日',days);
  window.leave=table('休假人 开始日期 结束日期 已取消',[]);
  window.rules=table('人员 历史账号 轮次起算日 参与值班 一版资格 二版资格 优先版面 周期上限 每周上限 互斥组 参与周五轮换 参与本轮轮换 轮换顺序 生效日期 结束日期',people.map((p,i)=>({recordId:'rule'+i,fields:{人员:[p],参与值班:true,一版资格:true,二版资格:true,参与周五轮换:true,参与本轮轮换:true,轮换顺序:i+1}})));
  for(const r of window.rules.records){r.fields.记录类型={text:'排班规则',id:'c'};days.push(r);}
  window.bitable={base:{getSelection:async()=>({baseId:'CeW1bMTA3amk6uslb9vcJLwDnAg',tableId:'tblmnDXQfBWsRlj0'}),getTableById:async id=>{if(id!=='tblmnDXQfBWsRlj0')throw Error('不应访问其他表');return window.duty;}}};
}

async function offlineBrowser(t){
  const tmp = `${process.cwd()}/.t`;
  mkdirSync(tmp,{recursive:true});
  process.env.TMPDIR=tmp;
  const browser=await chromium.launch({
    executablePath:process.env.CHROME_BIN||(['/usr/sbin/google-chrome-stable','/usr/bin/google-chrome','/usr/bin/chromium'].find(existsSync)),
    env:{...process.env,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  return browser;
}

test('离线预览页面只读模拟 JSON，锁定、备注和缺配置提示', async t=>{
  const browser=await offlineBrowser(t);
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const extra=[];
  await page.route('**/*',async route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin!=='https://example.invalid' || !/^\/(preview\.html|preview-page\.mjs|preview\.mjs|model\.mjs|engine\/(index|generate|repair|validate|cycle|calendar|rotation|weekdays)\.mjs)$/.test(pathname)) {
      extra.push(pathname);
      return route.abort();
    }
    const text=readFileSync(new URL('..'+pathname,import.meta.url),'utf8');
    await route.fulfill({contentType:pathname.endsWith('html')?'text/html':'text/javascript',
      body:text.replace('<script src="./preview.js"','<script type="module" src="./preview-page.mjs"')});
  });
  await page.goto('https://example.invalid/preview.html');
  const members=Array.from('甲乙丙丁戊己庚辛壬癸',(name,i)=>({id:`p${i}`,name,role:'both'}));
  const input={anchorDate:'2026-03-20',config:{members,fridayRotation:members.map(m=>m.id)},calendars:[{year:2026,holidays:[]}],
    rows:[{值班日期:Date.parse('2026-03-13T00:00:00+08:00'),二版锁定:true,二版编辑:[members[1]],备注:[{text:'<备注>'}]}]};
  await page.fill('#input',JSON.stringify(input));
  await page.click('#run');
  assert.match(await page.textContent('#status'),/预览完成/);
  assert.match(await page.locator('#result tr').first().textContent(),/乙（锁）<备注>/);
  await page.fill('#input','{}');await page.click('#run');
  assert.match(await page.textContent('#status'),/缺少参与名单/);
  assert.equal(await page.locator('#result tr').count(),0);
  assert.deepEqual(extra,[]);
});

test('打包工作台实际调用 PaibanPreview，独立预览列出差异和不可排原因，全程无写入',async t=>{
  const browser=await offlineBrowser(t);
  execFileSync(process.execPath,['scripts/build.cjs','--mock-sdk']);
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const extra=[];
  await page.route('**/*',async route=>{
    const {origin,pathname}=new URL(route.request().url());
    if (origin!=='https://example.invalid' || !/^\/(index.html|preview.html|view.js|preview.js)$/.test(pathname)) {
      extra.push(pathname);
      return route.abort();
    }
    await route.fulfill({path:`.t/mock-dist${pathname}`});
  });
  await page.addInitScript(simulatedHost);
  await page.goto('https://example.invalid/index.html');
  await page.waitForFunction(()=>document.querySelectorAll('#rows tr').length===31);
  const members=['both','first_only','second_only'].map((role,i)=>({name:'甲乙丙'[i],id:`p${i}`,role}));
  const date=Date.parse('2026-03-16');
  const input={anchorDate:'2026-03-20',calendars:[{year:2026,holidays:[]}],config:{members,fridayRotation:['p1']},
    rows:[{值班日期:date,一版编辑:[members[0]],一版锁定:true,二版编辑:[members[2]]}],
    leaves:[{休假人:[members[2]],开始日期:date}]};
  const result=await page.evaluate(input=>{
    for (const table of [window.duty,window.leave]) for (const k of ['setCellValue','setRecord','addRecords']) {
      table[k]=()=>{throw Error('禁止写入')};
    }
    window.duty.records[2].fields.一版编辑=[];
    return window.PaibanPreview(input);
  },input);
  assert.equal(result.ok,false);
  await page.evaluate(()=>{
    window.duty.records[0].fields.一版锁定=true;
    window.duty.records[0].fields.二版锁定=true;
  });
  await page.click('#refresh');
  await page.click('#toggleStats');
  assert.match(await page.textContent('#threeMonths'),/10月.*11月.*本期.*合计/);
  await page.click('#weekdayStats');
  assert.ok(await page.isVisible('#weekGrid'));
  assert.match(await page.textContent('#weekGrid'),/编辑一二三四五六日合计/);
  assert.match(await page.textContent('#statTitle'),/三期/);
  await page.click('#weekdayStats');
  await page.click('#rotationProgress');
  assert.match(await page.textContent('#roundList'),/待排/);
  await page.click('#toggleStats');
  const original=await page.locator('#rows select').evaluateAll(els=>els.map(e=>e.value));
  await page.click('#autoPlan');
  await page.waitForSelector('#planBar');
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.match(await page.textContent('#planHint'),/推算/);
  assert.equal(await page.locator('#rows tr').first().locator('[aria-pressed=true]').count(),2);
  assert.ok(await page.locator('#rows .changed').count()>0);
  assert.equal(await page.locator('#rows select:enabled').count(),0);
  assert.match(await page.textContent('#stats'),/甲.*→/);
  await page.click('#weekdayStats');
  const total=await page.locator('#weekGrid .weekRow').evaluateAll(rs=>rs.slice(1).reduce((n,r)=>n+Number(r.lastChild.textContent),0));
  assert.equal(total,await page.locator('#rows select').evaluateAll(es=>es.filter(e=>e.value).length));
  assert.ok(await page.locator('#weekGrid .frequent').count()>0);
  await page.click('#weekdayStats');
  await page.click('#onlyChanges');
  assert.equal(await page.locator('#rows tr').first().isVisible(),false);
  assert.match(await page.textContent('#gapStats'),/≥3 天.*2 天.*不足 2 天/);
  await page.locator('#gapStats button:enabled').first().click();
  assert.match(await page.textContent('#gapDetail'),/→.*间隔/);
  assert.ok(await page.locator('#rows .gapHit:visible').count()>0);
  assert.equal(await page.textContent('#onlyChanges'),'只看变动');
  await page.click('#settings summary');
  await page.fill('#rotation','甲');await page.click('#rerun');
  assert.match(await page.textContent('#error'),/所有一版人员/);
  await page.fill('#rotation','甲、乙、丙');await page.click('#rerun');
  assert.equal(await page.isVisible('#planBar'),true);
  await page.evaluate(()=>window.duty.notify());
  assert.match(await page.textContent('#error'),/有变动/);
  await page.click('#autoPlan');
  assert.deepEqual(await page.locator('#rows select').evaluateAll(els=>els.map(e=>e.value)),original);
  assert.equal(await page.isVisible('#planBar'),false);
  await page.click('#autoPlan');await page.waitForSelector('#planBar');
  await page.click('#next');
  assert.equal(await page.isVisible('#planBar'),false);
  assert.equal(await page.locator('#rows .changed').count(),0);
  assert.ok(result.changes.some(c=>c.dutyDate==='2026-03-16' && c.before==='p2' && c.after===null));
  assert.ok(!result.changes.some(c=>c.dutyDate==='2026-03-16' && c.edition==='一版'));
  await page.goto('https://example.invalid/preview.html');
  await page.fill('#input',JSON.stringify(input));await page.click('#run');
  assert.match(await page.textContent('#status'),/03-16 二版.*甲（同日另一版已排）.*丙（休假）/);
  assert.match(await page.textContent('#result'),/二版 丙 → 空缺/);
  assert.equal(await page.locator('#result tr').count(),result.rows.length);
  assert.deepEqual(extra,[]);
});

test('保存排班只写本期变动编辑，拒绝过期预览并核对写入结果',async t=>{
  const browser=await offlineBrowser(t);
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(simulatedHost);
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(!['/index.html','/view.js'].includes(path))return route.abort();
    return route.fulfill({path:'.t/mock-dist'+path});
  });
  await page.goto('https://example.invalid/index.html');
  await page.waitForSelector('#rows tr');
  await page.evaluate(()=>{
    const table=window.duty;
    window.calls=[];
    table.records[0].fields.一版锁定=true;
    table.records[0].fields.备注=[{text:'保留'}];
    table.records[2].fields.一版编辑=[];
    table.setRecords=async patches=>{
      window.calls.push(patches);
      for(const p of patches)await table.setRecord(p.recordId,p);
      table.notify();
      return patches.map(p=>p.recordId);
    };
  });
  const generate=async()=>{await page.click('#autoPlan');await page.waitForSelector('#planBar');};
  await generate();
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  await page.evaluate(()=>window.duty.records[1].fields.二版锁定=true);
  await page.click('#savePlan');
  await page.waitForSelector('#error');
  assert.match(await page.textContent('#error'),/未写入/);
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  await page.click('#refresh');
  await generate();
  await page.evaluate(()=>window.rules.records[0].fields.周期上限=25);
  await page.click('#savePlan');
  await page.waitForSelector('#error');
  assert.match(await page.textContent('#error'),/未写入/);
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  await page.click('#refresh');
  await generate();
  const expected=await page.locator('#rows select').evaluateAll(els=>els.map(e=>e.value));
  const changes=await page.locator('#rows .changed').count();
  await page.click('#savePlan');
  await page.waitForSelector('#planBar',{state:'hidden'});
  const calls=await page.evaluate(()=>window.calls);
  assert.equal(calls.length,1);
  assert.equal(calls[0].flatMap(p=>Object.keys(p.fields)).length,changes);
  for(const {fields,recordId} of calls[0]){
    assert.ok(Number(recordId.slice(1))<31);
    assert.ok(Object.keys(fields).every(k=>['一版编辑','二版编辑'].includes(k)));
    if(recordId==='d0')assert.ok(!fields.一版编辑);
    if(recordId==='d1')assert.ok(!fields.二版编辑);
  }
  assert.deepEqual(await page.locator('#rows select').evaluateAll(els=>els.map(e=>e.value)),expected);
  assert.match(await page.textContent('#notice'),/已保存到飞书试验表/);
  assert.ok(await page.isVisible('#gapStats'));
  await page.locator('#gapStats button:enabled').first().click();
  assert.ok(await page.locator('#rows .gapHit').count()>0);

  const downloads=[];
  page.on('download',d=>downloads.push(d));
  const setTime=async value=>{
    await page.clock.setFixedTime(new Date(value+'+08:00'));
    await page.click('#toggleStats');
  };
  await setTime('2026-12-16T10:00:00');
  assert.ok(await page.isDisabled('#clearPeriod'));
  await setTime('2026-12-14T23:59:59');
  await page.click('#clearPeriod');
  await page.waitForSelector('#clearBox[open]');
  await page.clock.setFixedTime(new Date('2026-12-15T00:00:00+08:00'));
  await page.click('#confirmClear');
  await page.waitForFunction(()=>document.querySelector('#clearBox .failure').textContent.includes('已开始'));
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  await page.click('#clearBox footer [data-close]');
  assert.ok(await page.isDisabled('#clearPeriod'));
  await setTime('2026-12-13T12:00:00');
  await page.click('#refresh');
  const before=await page.evaluate(()=>window.duty.records.map(r=>r.fields));
  await page.click('#clearPeriod');
  await page.waitForSelector('#clearBox[open]');
  assert.match(await page.textContent('#clearSummary'),/保留 2 个锁定版位/);
  await page.click('#clearBox footer [data-close]');
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  await page.click('#clearPeriod');
  await page.waitForSelector('#clearBox[open]');
  await page.evaluate(()=>window.duty.records[3].fields.一版锁定=true);
  await page.click('#confirmClear');
  await page.waitForFunction(()=>document.querySelector('#clearBox .failure').textContent);
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  await page.click('#clearBox footer [data-close]');
  await page.evaluate(()=>window.duty.records[3].fields.一版锁定=false);
  await page.click('#refresh');
  await page.click('#clearPeriod');
  await page.waitForSelector('#clearBox[open]');
  await page.click('#confirmClear');
  await page.waitForSelector('#clearBox',{state:'hidden'});
  assert.equal(downloads.length,0);
  const after=await page.evaluate(()=>window.duty.records.map(r=>r.fields));
  assert.equal(await page.evaluate(()=>window.calls.length),2);
  assert.deepEqual(after.slice(31),before.slice(31));
  assert.deepEqual(after[0].备注,before[0].备注);
  for(let i=0;i<31;i++)for(const k of ['一版','二版']){
    if(before[i][k+'锁定'])assert.deepEqual(after[i][k+'编辑'],before[i][k+'编辑']);
    else assert.ok(!after[i][k+'编辑']?.length);
  }
});

test('工作台调班、锁定、备注、休假、冲突、周期和并发保护',async t=>{
  const browser=await offlineBrowser(t);
  const page=await browser.newPage({viewport:{width:1140,height:700}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.addInitScript(simulatedHost);
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(!['index.html','index.js','model.mjs','feishu.js','workbench.mjs','rules.mjs','preview.mjs'].includes(path)&&!/^engine\/\w+\.mjs$/.test(path))return route.abort();
    const text=readFileSync(new URL('../'+path,import.meta.url),'utf8');
    await route.fulfill({contentType:path.endsWith('.html')?'text/html':'text/javascript',body:text.replace('<script src="./view.js"','<script type="module" src="./index.js"').replace("import {bitable} from '@lark-opdev/block-bitable-api';",'const bitable=window.bitable;')});
  });
  await page.goto('https://example.invalid/');
  const at=s=>page.locator(s),click=s=>at(s).click();
  const wait=()=>page.waitForFunction(()=>!document.getElementById('app').inert);
  await wait();
  assert.equal(await at('#rows tr').count(),31,errors.join(','));
  assert.equal(await at('th').count(),5);
  assert.ok(await at('.sheet').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await click('#next');assert.equal(await at('#period').inputValue(),'2027-01');await click('#prev');
  const editor=at('.pair select').first();
  await editor.selectOption('user2');await wait();
  assert.equal(await editor.inputValue(),'user2');
  assert.equal(await at('.person b').first().textContent(),'20');
  await at('.lock').first().click();await wait();assert.ok(await editor.isDisabled());
  await at('.lock').first().click();await wait();assert.ok(await editor.isEnabled());
  await at('.memo').first().click();await at('#note').fill('<备注>');await click('#saveNote');await wait();
  assert.equal(await at('.memo').first().textContent(),'<备注>');
  await at('.person').nth(2).click();
  const pick=d=>click(`#days [aria-label="${d}"]`);
  await pick('2026-12-15');await pick('2026-12-19');
  assert.match(await at('#preview').textContent(),/5 天.*需调班/);
  await click('#saveLeave');await wait();assert.equal(await at('.entry').count(),1);
  assert.equal(await page.evaluate(()=>window.duty.records.at(-1).fields.记录类型.text),'休假');
  assert.equal(await at('#rows tr').count(),31);
  assert.ok(await at('.conflict').count()>0);await click('#jump');
  await click('.entry button');await pick('2026-12-30');await click('#later');await pick('2027-01-03');
  assert.match(await at('#preview').textContent(),/5 天/);await click('#saveLeave');await wait();
  await click('.entry button');await click('#cancelLeave');await click('#cancelLeave');await wait();
  assert.equal(await at('.entry').count(),0);assert.equal(await at('.conflict').count(),0);
  await click('#add');await at('#who').selectOption('user0');await click('#mode');
  for(const d of [16,17,20,23])await pick(`2026-12-${d}`);
  await click('#saveLeave');await wait();assert.equal(await at('.entry').count(),3);
  await at('.person').first().click();await pick('2026-12-17');assert.ok(await at('#saveLeave').isDisabled());await page.keyboard.press('Escape');
  await at('.memo').first().click();await page.evaluate(()=>{window.duty.records[0].fields.备注=[{type:'text',text:'他人修改'}]});
  await at('#note').fill('覆盖');await click('#saveNote');await wait();assert.match(await at('#noteBox .failure').textContent(),/其他人/);
  await page.keyboard.press('Escape');await click('#refresh');await wait();assert.equal(await at('.memo').first().textContent(),'他人修改');
  await page.evaluate(()=>{window.duty.records[0].fields.备注=[{type:'text',text:'后台更新'}];window.duty.notify()});
  await page.waitForFunction(()=>document.querySelector('.memo').textContent==='后台更新');
  await at('.memo').first().click();await at('#note').fill('我的草稿');
  await page.evaluate(()=>window.duty.notify());await page.waitForTimeout(1000);
  assert.equal(await at('#note').inputValue(),'我的草稿');await page.keyboard.press('Escape');
  await page.setViewportSize({width:720,height:780});
  assert.ok(await at('.sheet').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  assert.deepEqual(errors,[]);
});
