import {canonicalData,ruleFields} from './rules.mjs';
import {bitable} from '@lark-opdev/block-bitable-api';
import {datedRows,dayOf,iso,editions,label,leaveOf,overlaps,persons,timestamp} from './model.mjs';

const BASE='CeW1bMTA3amk6uslb9vcJLwDnAg';
const TABLE='tblmnDXQfBWsRlj0';
const KIND='记录类型';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const stale=()=>new Error('其他人已修改记录，请关闭编辑框并刷新后重试。');
const fields=['值班日期','见报日期','星期','一版编辑','二版编辑','一版锁定','二版锁定','备注','周期','统计对象','休假人员','休假至','当日出版'];
const leaveFields=['休假人','开始日期','结束日期','已取消'];

function signature(key,value){
  if(key===KIND)return label(value);
  if(key==='休假人'||key.endsWith('编辑'))return persons(value).map(p=>p.id).sort().join(',');
  if(key==='已取消'||key.endsWith('锁定'))return !!value;
  if(key==='备注')return JSON.stringify((value||[]).map(s=>[s.type,s.text,s.link,s.id]));
  return value??null;
}
// 以记录 ID 对齐两次读取。备注不参与排班，也不写回。
function planVersion(rows,leaves,rules){
  function snapshot(list,keys){
    return list.map(row=>[row.id,...keys.map(k=>{
      if(['周期','当日出版'].includes(k))return label(row[k]);
      if(['统计对象','休假人员','休假人','一版编辑','二版编辑'].includes(k))
        return persons(row[k]).map(p=>[p.id,p.name]);
      return signature(k,row[k]);
    })]).sort(([a],[b])=>a.localeCompare(b));
  }
  return JSON.stringify([snapshot(rows,fields.filter(k=>!['备注','星期'].includes(k))),snapshot(leaves,leaveFields),snapshot(rules,ruleFields)]);
}
function encodePerson(p){return [{id:p.id,name:p.name}];}
async function adapter(id,names){
  const table=await bitable.base.getTableById(id);
  const meta=await table.getFieldMetaList();
  const ids=Object.fromEntries(meta.map(f=>[f.name,f.id]));
  const leaveOption=meta.find(f=>f.name===KIND)?.property?.options?.find(o=>o.name==='休假');
  for(const k of names)if(!ids[k])throw Error('飞书缺少字段或读取权限 · '+k);
  const decode=(r,id=r.recordId)=>({id,...Object.fromEntries(names.map(k=>[k,r.fields[ids[k]]]))});
  const encode=values=>({fields:Object.fromEntries(Object.entries(values).map(([k,v])=>[ids[k],v]))});
  const read=async id=>decode(await table.getRecordById(id),id);
  async function all(){
    const rows=[];
    let pageToken;
    do{
      const page=await table.getRecordsByPage({pageToken,pageSize:100});
      rows.push(...page.records.map(r=>decode(r)));
      if(!page.hasMore)break;
      if(!page.pageToken||page.pageToken===pageToken)throw Error('未能读取完整记录');
      pageToken=page.pageToken;
    }while(true);
    return rows;
  }
  async function check(old,keys){
    const current=await read(old.id);
    if(keys.some(k=>signature(k,current[k])!==signature(k,old[k])))throw stale();
  }
  async function verify(id,expected){
    for(const ms of [150,400,900,1400]){
      await sleep(ms);
      const next=await read(id);
      if(Object.keys(expected).every(k=>k==='备注'?label(expected[k])===label(next[k]):signature(k,expected[k])===signature(k,next[k])))return next;
    }
    throw Error('写入结果尚未确认，请刷新核对，避免重复提交。');
  }
  async function update(old,values,keys){
    await check(old,keys);
    const entries=Object.entries(values);
    if(entries.length===1){
      const [k,v]=entries[0];
      await table.setCellValue(ids[k],old.id,v);
    }else await table.setRecord(old.id,encode(values));
    return verify(old.id,values);
  }
  function watch(fn){
    for(const event of ['onRecordAdd','onRecordModify','onRecordDelete'])table[event](fn);
  }
  return {all,update,verify,encode,decode,table,watch,leaveOption};
}
export async function connect(){
  const selected=await bitable.base.getSelection();
  if(selected.baseId!==BASE||selected.tableId!==TABLE)throw Error('请在试验区「采访中心排班」表打开。');
  const duty=await adapter(TABLE,[KIND,...fields,...leaveFields,...ruleFields.filter(k=>k!=='结束日期'),'规则截止日']);
  async function read(records=duty.all()){
    const rows=[],leaves=[],rules=[];
    for(const row of await records){
      const type=label(row[KIND]);
      if(type==='值班')rows.push(row);
      else if(type==='休假')leaves.push(row);
      else if(type==='排班规则')rules.push({...row,结束日期:row.规则截止日});
      else if(row.值班日期||row.人员?.length||row.休假人?.length)
        throw Error('全部数据中有未分类记录，请补填记录类型。');
    }
    return canonicalData(datedRows(rows),leaves,rules);
  }
  async function commit(patches){
    try{
      await duty.table.setRecords(patches.map(({recordId,values})=>({recordId,...duty.encode(values)})));
      for(const ms of [150,500,1200]){
        await sleep(ms);
        const latest=await read();
        const actual=new Map(latest[0].map(r=>[r.id,r]));
        if(patches.every(({recordId,values})=>actual.has(recordId)&&Object.entries(values).every(([k,v])=>
          signature(k,actual.get(recordId)[k])===signature(k,v))))return latest;
      }
    }catch{
      throw Error('飞书写入或回读失败，可能已保存部分班次，请刷新核对，勿重复提交。');
    }
    throw Error('部分版位未通过回读核对，请刷新查看飞书实际结果。');
  }
  return {
    read,
    planVersion,
    async inspectClear(period){
      const records=await duty.all();
      const data=await read(records);
      const originals=new Map(records.map(r=>[r.id,r]));
      const entries=[];
      let locked=0;
      for(const row of data[0]){
        if(row.周期!==period)continue;
        // 预览与提交均读取最新日期，首日尚未填人或已锁定也算开始。
        if(!(dayOf(row.值班日期)>dayOf(Date.now())))throw Error('本周期已开始，不能清空。');
        for(const edition of editions){
          const editors=originals.get(row.id)[edition+'编辑'];
          if(!editors?.length)continue;
          if(row[edition+'锁定']){locked++;continue;}
          entries.push({recordId:row.id,date:iso(dayOf(row.值班日期)),edition,
            editors:editors.map(({id,name})=>({id,name}))});
        }
      }
      entries.sort((a,b)=>a.date.localeCompare(b.date)||editions.indexOf(a.edition)-editions.indexOf(b.edition));
      return {period,locked,entries,version:planVersion(...data)};
    },
    async clearPeriod(preview,isStale){
      const current=await this.inspectClear(preview.period);
      if(isStale()||current.version!==preview.version||JSON.stringify(current.entries)!==JSON.stringify(preview.entries))throw stale();
      const changes=new Map();
      for(const {recordId,edition} of current.entries){
        if(!changes.has(recordId))changes.set(recordId,{});
        changes.get(recordId)[edition+'编辑']=null;
      }
      if(!changes.size||changes.size>200)throw Error('请重新核对清空范围');
      return commit([...changes].map(([recordId,values])=>({recordId,values})));
    },
    async savePlan({period,version,plan},isStale){
      if(!plan.ok||!plan.changes.length)throw Error('当前排班不可保存。');
      const [rows,leaves,rules]=await read();
      if(isStale()||version!==planVersion(rows,leaves,rules))throw Error('排班或休假已经变化，本次未写入，请刷新后重新生成。');
      const current=new Map(rows.map(r=>[r.id,r]));
      const patches=[];
      let total=0;
      for(const next of plan.rows){
        const raw=current.get(next.recordId);
        if(!raw||label(raw.周期)!==period||iso(dayOf(raw.值班日期))!==next.dutyDate)throw stale();
        const values={};
        for(const [i,p] of [next.firstEditor,next.secondEditor].entries()){
          const edition=editions[i],key=edition+'编辑';
          if(!p?.id||raw[key]?.length>1)throw Error(next.dutyDate+' 有空缺或多人合班，本次未写入。');
          if(raw[key]?.[0]?.id===p.id)continue;
          if(raw[edition+'锁定'])throw stale();
          values[key]=encodePerson(p);
          total++;
        }
        if(Object.keys(values).length)patches.push({recordId:raw.id,values});
      }
      if(total!==plan.changes.length||patches.length>200)throw Error('保存范围与预览不符，请刷新后重新生成。');
      return commit(patches);
    },
    readLeaves:async()=>(await read())[1],
    watch(fn){duty.watch(fn);},
    async edit(row,key,value){
      const keys=[KIND,'值班日期','见报日期',key];
      if(key==='备注')value=value?[{type:'text',text:value}]:null;
      else{
        keys.push('一版锁定','二版锁定','一版编辑','二版编辑');
        if(key.endsWith('编辑')){
          if(row[key[0]+'版锁定'])throw Error('请先解除该版锁定。');
          value=value?encodePerson(value):null;
        }
      }
      const current=await duty.table.getRecordById(row.id);
      const old=duty.decode(current,row.id);
      const rules=(await read())[2];
      const normalized=canonicalData([old],[],rules)[0][0];
      if(keys.some(k=>signature(k,normalized[k])!==signature(k,row[k])))throw stale();
      const saved=await duty.update(old,{[key]:value},keys);
      return {...canonicalData([saved],[],rules)[0][0],周期:row.周期,issueDay:row.issueDay};
    },
    async saveLeave(person,segments,old,legacy){
      const all=(await read())[1];
      const active=all.map(leaveOf).filter(Boolean).concat(legacy);
      if(overlaps(person.id,segments,active,old?.id))throw Error('该人员已有重叠休假，请先核对。');
      const values=segments.map(([a,b])=>({休假人:encodePerson(person),开始日期:timestamp(a),结束日期:b===a?null:timestamp(b)}));
      if(old){
        if(values.length!==1)throw Error('修改时请保留一个连续区间。');
        await duty.update(old,values[0],[KIND,...leaveFields]);
      }else{
        if(!duty.leaveOption?.id)throw Error('记录类型中缺少休假选项');
        const typed=values.map(v=>({...v,[KIND]:{id:duty.leaveOption.id,text:'休假'}}));
        const ids=await duty.table.addRecords(typed.map(duty.encode));
        if(ids.length!==typed.length)throw Error('部分休假可能已保存，请刷新核对。');
        await Promise.all(ids.map((id,i)=>duty.verify(id,typed[i])));
      }
    },
    cancel:old=>duty.update(old,{已取消:true},[KIND,...leaveFields])
  };
}
