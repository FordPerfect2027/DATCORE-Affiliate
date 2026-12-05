const scopeFields=['candidateId','region','medium','lang'];
const order=Object.freeze({'期限切れ・要再確認':0,'未確認':1,'根拠記録済み・実案件承認不可':2,'対象外':3});
export function buildReviewQueue(state,inspect){
 const candidates=new Map(state.candidates.map(c=>[c.id,c]));
 const scopes=new Map();
 function add(item){
  const candidate=candidates.get(item.candidateId);
  if(!candidate||candidate.id==='demo')return;
  const key=Object.fromEntries(scopeFields.map(k=>[k,item[k]]));
  const id=JSON.stringify(scopeFields.map(k=>key[k]));
  if(!scopes.has(id))scopes.set(id,{key,name:candidate.name,reviewPending:0,evidence:[]});
  return scopes.get(id);
 }
 for(const evidence of state.evidence??[]){const item=add(evidence);if(item)item.evidence.push(evidence);}
 for(const draft of state.drafts){
  const item=add(draft);
  if(item&&draft.status==='承認待ち')item.reviewPending++;
 }
 return [...scopes.values()].map(({key,name,reviewPending,evidence})=>{
  const {status,checks}=inspect(key,evidence),values=Object.values(checks);
  const confirmed=values.filter(item=>item.status==='確認済み');
  return {key,name,status,reviewPending,confirmed:confirmed.length,total:values.length,
   missing:values.filter(item=>item.status==='未確認').length,
   expired:values.filter(item=>item.status==='期限切れ・要再確認').length,
   earliestExpiry:confirmed.map(item=>item.latest.validThrough).sort()[0]??null};
 }).sort((a,b)=>(order[a.status]??9)-(order[b.status]??9)||b.reviewPending-a.reviewPending||
  (a.earliestExpiry??'9999-99-99').localeCompare(b.earliestExpiry??'9999-99-99')||
  a.name.localeCompare(b.name)||JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
}
