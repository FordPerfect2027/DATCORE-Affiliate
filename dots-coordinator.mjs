export const lanes=Object.freeze([
 {id:'affiliate-ja',model:'affiliate',lang:'ja',label:'紹介報酬 / 日本語'},
 {id:'affiliate-en',model:'affiliate',lang:'en',label:'紹介報酬 / 英語'},
 {id:'fee-pt-BR',model:'transaction-fee',lang:'pt-BR',label:'取引手数料 / ポルトガル語'}
].map(Object.freeze));
export const laneById=id=>lanes.find(l=>l.id===id);
export function outcomeKinds(draft){
 return draft.dot?.model==='transaction-fee'?['成約']:['購入','申込み'];
}

export function coordinatorView(state){
 const groups=new Map(lanes.map(l=>[l.id,{...l,jobs:0,counts:{発生:0,承認:0,入金:0},paidMinor:{},priority:'normal',opinion:null}]));
 const byDraft=new Map();
 for(const d of state.drafts){
  const row=groups.get(d.dot?.laneId);
  if(row){row.jobs++;byDraft.set(d.id,row);}
 }
 for(const o of state.outcomes){
  const row=byDraft.get(o.draftId);
  if(!row)continue;
  for(const e of o.events){
   row.counts[e.stage]++;
   if(e.stage==='入金')row.paidMinor[e.currency]=(row.paidMinor[e.currency]??0n)+BigInt(e.amountMinor);
  }
 }
 for(const o of state.dotOpinions??[]){
  const row=groups.get(o.laneId);
  if(row){row.priority=o.priority;row.opinion=o;}
 }
 const ranked=[...groups.values()].map(row=>({...row,
  paidMinor:Object.fromEntries(Object.entries(row.paidMinor).map(([currency,total])=>[currency,total.toString()])),
  reason:row.priority==='hold'?'人間の意見により保留':row.priority==='prefer'?'人間の優先提案':
   !row.jobs?'未検証の仕事を試す':row.counts.入金?'模擬入金件数 / 割り振り件数':'入金実績なし・配分の少ない順'
 })).sort((a,b)=>{
  const weight={prefer:2,normal:1,hold:0};
  return weight[b.priority]-weight[a.priority]||
   Number(a.jobs>0)-Number(b.jobs>0)||
   (b.counts.入金/(b.jobs||1))-(a.counts.入金/(a.jobs||1))||a.jobs-b.jobs||
   (a.id<b.id?-1:a.id>b.id?1:0);
 });
 return {fixture:true,lanes:ranked};
}
