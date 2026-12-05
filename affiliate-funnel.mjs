import {summarizeAffiliate} from './wallet-bridge.mjs';

const kinds=Object.freeze({purchase:'購入',signup:'申込み'});
const languages=['ja','en','pt-BR'];
const backlog=counts=>({
 approvalPending:counts['発生']-counts['承認'],
 paymentPending:counts['承認']-counts['入金']
});

export function parseAffiliateFunnelFilter(query=''){
 const values=new URLSearchParams(query);
 const filter={};
 for(const [key,value] of values){
  if(Object.hasOwn(filter,key)||
     !((key==='kind'&&Object.hasOwn(kinds,value))||(key==='lang'&&languages.includes(value))))throw Error('INVALID_FUNNEL_FILTER');
  filter[key]=value;
 }
 return filter;
}
export function summarizeAffiliateFunnel(state,filter={}){
 return {
  schema:'datcore-affiliate-fixture-funnel-v1',
  fixture:true,
  filter:{kind:filter.kind??null,lang:filter.lang??null},
  kinds:Object.entries(kinds).filter(([key])=>!filter.kind||key===filter.kind).map(([,kind])=>{
   const drafts=filter.lang?state.drafts.filter(d=>d.lang===filter.lang):state.drafts;
   const result=summarizeAffiliate({drafts,outcomes:state.outcomes.filter(o=>o.kind===kind)});
   return {kind,outcomes:result.outcomes,...backlog(result.outcomes),
    groups:result.groups.map(group=>({...group,...backlog(group.outcomes)}))};
  })
 };
}

const columns=['用途','成果種別','集計範囲','地域','媒体','言語','発生','承認','入金','承認待ち','入金待ち'];
function csvCell(value){
 if(typeof value==='number')return String(value);
 const input=String(value);
 const cell=/^[\s\p{Cc}]*[=+@-]|^[\t\r\n]/u.test(input)?"'"+input:input;
 return '"'+cell.replaceAll('"','""')+'"';
}
export function exportAffiliateFunnelCsv(state,filter={}){
 const report=summarizeAffiliateFunnel(state,filter),rows=[columns];
 for(const kind of report.kinds){
  const counts=row=>[row.outcomes['発生'],row.outcomes['承認'],row.outcomes['入金'],row.approvalPending,row.paymentPending];
  rows.push(['模擬',kind.kind,report.filter.lang?'言語別小計':'全体','','',report.filter.lang??'',...counts(kind)]);
  for(const g of kind.groups)rows.push(['模擬',kind.kind,'内訳',g.region,g.medium,g.lang,...counts(g)]);
 }
 return '\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
