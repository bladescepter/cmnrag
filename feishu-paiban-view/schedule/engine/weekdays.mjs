// 周一至周日按 1..7 编号。按值班日期统计，两版合计，合班分别计人。
export function weekdayCounts(rows){
  const counts=new Map();
  for(const {day,roles} of rows){
    const weekday=new Date(day*86400000).getUTCDay()||7;
    for(const people of roles)for(const {id} of people){
      if(!counts.has(id))counts.set(id,Array(8).fill(0));
      counts.get(id)[weekday]++;
    }
  }
  return counts;
}

// 本期每多一次同星期值班都加重代价。历史偏差按个人实际版数和各星期的版位占比计算。
export function weekdayHistory(rows){
  const history=weekdayCounts(rows),totals=Array(8).fill(0);
  for(const counts of history.values())counts.forEach((n,w)=>totals[w]+=n);
  const sum=totals.reduce((a,b)=>a+b,0);
  for(const counts of history.values()){
    const share=counts.reduce((a,b)=>a+b,0)/sum;
    for(let w=1;w<=7;w++)counts[w]-=share*totals[w];
  }
  return history;
}

// 连续几周同一天值班，即使中间还有别的班次也计入。
export function weeklyRepeats(sorted,inside){
  const seen=new Set();
  let cost=0;
  for(const day of sorted){
    if(seen.has(day-7)&&(inside(day)||inside(day-7)))cost+=6;
    if(seen.has(day-7)&&seen.has(day-14)&&(inside(day)||inside(day-7)||inside(day-14)))cost+=60;
    seen.add(day);
  }
  return cost;
}

export function weekdayCost(counts,history){
  let cost=0;
  for(let w=1;w<=7;w++){
    const n=counts[w];
    if(!n)continue;
    // 前两期没有值班的人没有历史欠额。第三次起特别惩罚集中排班。
    cost+=8*n*(n-1)/2+40*Math.max(0,n-2)**2+4*n*(history?.[w]??0);
  }
  return cost;
}
