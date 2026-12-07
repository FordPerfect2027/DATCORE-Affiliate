import {summarizeAffiliate} from './wallet-bridge.mjs';
import {dateJST} from './evidence.mjs';

const kinds=Object.freeze({purchase:'購入',signup:'申込み',deal:'成約'});
const languages=['ja','en','pt-BR'];
function calendarDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.slice(0,4)==='0000')return false;
 const parsed=new Date(value+'T00:00:00Z');
 return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
}
function inPeriod(outcome,{from,to}){
 if(!from&&!to)return true;
 const stamp=outcome.events.find(e=>e.stage==='発生')?.at;
 if(typeof stamp!=='string')return false;
 const parsed=new Date(stamp);
 if(!Number.isFinite(parsed.valueOf()))return false;
 const day=dateJST(parsed);
 return (!from||day>=from)&&(!to||day<=to);
}

const backlog=counts=>({
 approvalPending:counts['発生']-counts['承認'],
 paymentPending:counts['承認']-counts['入金']
});

export function parseAffiliateFunnelFilter(query=''){
 const values=new URLSearchParams(query);
 const filter={};
 for(const [key,value] of values){
  if(Object.hasOwn(filter,key)||
     !((key==='kind'&&Object.hasOwn(kinds,value))||(key==='lang'&&languages.includes(value))||(['from','to'].includes(key)&&calendarDate(value))))throw Error('INVALID_FUNNEL_FILTER');
  filter[key]=value;
 }
 if(filter.from&&filter.to&&filter.from>filter.to)throw Error('INVALID_FUNNEL_RANGE');
 return filter;
}
export function summarizeAffiliateFunnel(state,filter={}){
 return {
  schema:'datcore-affiliate-fixture-funnel-v1',
  fixture:true,
  filter:{kind:filter.kind??null,lang:filter.lang??null,from:filter.from??null,to:filter.to??null},
  kinds:Object.entries(kinds).filter(([key])=>!filter.kind||key===filter.kind).map(([,kind])=>{
   const drafts=filter.lang?state.drafts.filter(d=>d.lang===filter.lang):state.drafts;
   const result=summarizeAffiliate({drafts,outcomes:state.outcomes.filter(o=>o.kind===kind&&inPeriod(o,filter))});
   return {kind,outcomes:result.outcomes,...backlog(result.outcomes),
    groups:result.groups.map(group=>({...group,...backlog(group.outcomes)}))};
  })
 };
}

const columns=['用途','成果種別','集計範囲','地域','媒体','言語','発生','承認','入金','承認待ち','入金待ち','発生日開始（JST）','発生日終了（JST）'];
function csvCell(value){
 if(typeof value==='number')return String(value);
 const input=String(value);
 const cell=/^[\s\p{Cc}]*[=+@-]|^[\t\r\n]/u.test(input)?"'"+input:input;
 return '"'+cell.replaceAll('"','""')+'"';
}
export function exportAffiliateFunnelCsv(state,filter={}){
 const report=summarizeAffiliateFunnel(state,filter),rows=[columns];
 const dates=[report.filter.from??'',report.filter.to??''];
 for(const kind of report.kinds){
  const counts=row=>[row.outcomes['発生'],row.outcomes['承認'],row.outcomes['入金'],row.approvalPending,row.paymentPending];
  rows.push(['模擬',kind.kind,report.filter.lang?'言語別小計':(report.filter.from||report.filter.to)?'発生期間の小計':'全体','','',report.filter.lang??'',...counts(kind),...dates]);
  for(const g of kind.groups)rows.push(['模擬',kind.kind,'内訳',g.region,g.medium,g.lang,...counts(g),...dates]);
 }
 return '\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
