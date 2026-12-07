import {lanes} from './dots-coordinator.mjs';
const msDay=86400000,jst=9*3600000;
const stageNames=['発生','承認','入金'], currencyNames=['JPY','USD','CAD','GBP','BRL','AUD'];
const laneNames=['all','manual',...lanes.map(l=>l.id)];
const asDay=value=>new Date(value+jst).toISOString().slice(0,10);
const isoDay=value=>Number.isFinite(Date.parse(value))&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value).toISOString().slice(0,10)===value;
const bad=message=>{throw Object.assign(Error(message),{status:400});};
const empty=()=>({occurred:0,approved:0,paid:0});
const metricNames=Object.keys(empty());
export function parseDailyQuery(search,now=new Date()){
 const today=asDay(now.getTime()), query=new URLSearchParams(search);
 const selections={from:asDay(now.getTime()-6*msDay),to:today,lane:'all'};
 const provided=new Set();
 for(const [key,value] of query){
  if(!['from','to','lane'].includes(key)||provided.has(key)||!(key==='lane'?laneNames.includes(value):isoDay(value)))bad('日次レポートの条件が不正です');
  provided.add(key);selections[key]=value;
 }
 const range=Math.round((Date.parse(selections.to)-Date.parse(selections.from))/msDay)+1;
 if(range<1||range>31||selections.to>today)bad('日本時間の当日以前、1〜31日間を選んでください');
 return selections;
}
export function dailyOperations(state,now=new Date(),query=parseDailyQuery('',now)){
 const data=new Map();
 for(let d=Date.parse(query.from);d<=Date.parse(query.to);d+=msDay){
  const date=new Date(d).toISOString().slice(0,10);
  data.set(date,{date,cohort:empty(),activity:empty(),payments:{}});
 }
 const seen=new Set(), drafts=new Map(state.drafts.filter(d=>d.candidateId==='demo'&&d.region==='ZZ-DEMO'&&
  d.medium==='web'&&d.status==='模擬承認済み').map(d=>[d.id,d]));
 let ignoredInvalid=0,ignoredDuplicate=0;
 const end=now.getTime();
 for(const record of state.outcomes){
  const draft=drafts.get(record.draftId);
  if(!draft||record.candidateId!=='demo')continue;
  const lane=laneNames.includes(draft.dot?.laneId)&&draft.dot.laneId!=='all'?draft.dot.laneId:'manual';
  if(query.lane!=='all'&&lane!==query.lane)continue;
  if(typeof record.sourceId!=='string'||!record.sourceId){ignoredInvalid++;continue;}
  if(seen.has(record.sourceId)){ignoredDuplicate++;continue;}
  const events=record.events;
  if(!Array.isArray(events)||!events.length||events.length>3){ignoredInvalid++;continue;}
  const dates=events.map(e=>typeof e?.at==='string'?Date.parse(e.at):NaN);
  const terminal=events.at(-1);
  if(events.some((event,i)=>event?.stage!==stageNames[i]||!Number.isFinite(dates[i])||(i>0&&dates[i]<dates[i-1]))||
   (events.length===3&&(!Number.isSafeInteger(terminal.amountMinor)||terminal.amountMinor<=0||!currencyNames.includes(terminal.currency)))){
   ignoredInvalid++;continue;
  }
  seen.add(record.sourceId);
  const cohort=data.get(asDay(dates[0]));
  for(let i=0;i<events.length&&dates[i]<=end;i++){
   if(cohort)cohort.cohort[metricNames[i]]++;
   const current=data.get(asDay(dates[i]));
   if(!current)continue;
   current.activity[metricNames[i]]++;
   if(i===2){
    const payment=current.payments[terminal.currency]??{count:0,amountMinor:'0'};
    payment.count++;
    payment.amountMinor=(BigInt(payment.amountMinor)+BigInt(terminal.amountMinor)).toString();
    current.payments[terminal.currency]=payment;
   }
  }
 }
 return {fixture:true,onChain:false,timezone:'Asia/Tokyo',asOf:now.toISOString(),query,
  ignoredInvalid,ignoredDuplicate,days:[...data.values()]};
}
export function dailyOperationsCsv(report){
 const header=['dateJST','lane','series','occurred','approved','paid','currency','amountMinor'];
 const rows=[header];
 for(const {date,cohort,activity,payments} of report.days){
  for(const [label,metrics] of [['cohort',cohort],['activity',activity]])
   rows.push([date,report.query.lane,label,...Object.values(metrics),'','']);
  for(const [currency,payment] of Object.entries(payments).sort(([a],[b])=>a.localeCompare(b)))
   rows.push([date,report.query.lane,'settled','','',payment.count,currency,payment.amountMinor]);
 }
 return '\uFEFF'+rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
