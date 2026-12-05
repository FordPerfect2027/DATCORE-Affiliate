import {randomUUID} from 'node:crypto';
export const controls=Object.freeze({legal:'地域規制',corp:'日本法人の契約',region:'紹介先の地域',age:'年齢・広告',media:'媒体・配信条件',ai:'AI原稿の利用',payment:'成果承認・支払'});
export const statuses=['確認済み','未確認','対象外'];
const tokyo=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'});
export const dateJST=(now)=>tokyo.format(now);
const valid=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const sameScope=(a,b)=>['candidateId','region','medium','lang'].every(k=>a[k]===b[k]);

export function summarize(history,scope,now) {
 const current=new Map();
 const changes=history.filter(row=>sameScope(row,scope));
 for(const row of changes)current.set(row.criterion,row);
 const checks=Object.fromEntries(Object.entries(controls).map(([key,label])=>{
  const latest=current.get(key);
  const status=!latest?'未確認':latest.validThrough<dateJST(now)?'期限切れ・要再確認':latest.decision;
  return [key,{label,status,latest:latest||null}];
 }));
 return {checks,history:changes.slice().reverse()};
}
export function newEvidence(body,scope,clock,field,fail){
 if(!Object.hasOwn(controls,body.criterion)||!statuses.includes(body.decision)) fail(400,'確認項目・判定を確認してください');
 let source;
 try{
  source=new URL(field(body.source,'公式根拠URL',2000));
  if(source.protocol!=='https:'||!source.hostname.includes('.')||source.username||source.password)throw Error();
 }catch{fail(400,'HTTPSの公式根拠URLを入力してください');}
 const confirmedOn=body.confirmedOn,validThrough=body.validThrough;
 if(!valid(confirmedOn)||!valid(validThrough)||confirmedOn>dateJST(clock)||validThrough<confirmedOn)fail(400,'確認日・有効期限を確認してください（日本時間）');
 return {id:randomUUID(),...scope,criterion:body.criterion,decision:body.decision,source:source.href,
  reviewer:field(body.reviewer,'確認者'),note:field(body.note,'根拠の要約',1000),confirmedOn,validThrough,recordedAt:clock.toISOString()};
}
