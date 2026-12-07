// A quote-free projection of a hypothetical DAT buyback budget, not a balance.
export function previewDatTreasury(state,allocationBps){
 if(!Number.isInteger(allocationBps)||allocationBps<0||allocationBps>10_000)throw Error('Invalid allocation basis points');
 const currencies=new Map();
 for(const payment of settledFixtureOutcomes(state).values()){
  const previous=currencies.get(payment.currency)??{gross:0n,count:0};
  previous.gross+=BigInt(payment.amountMinor);
  previous.count++;
  currencies.set(payment.currency,previous);
 }
 return {fixture:true,token:'DAT',mode:'buyback-and-burn-preview',allocationBps,
  currencies:[...currencies].sort(([a],[b])=>a.localeCompare(b)).map(([currency,{gross,count}])=>({
   currency,settledOutcomes:count,grossSettledMinor:gross.toString(),illustrativeBudgetMinor:(gross*BigInt(allocationBps)/10_000n).toString()
  })),
  buyback:'not-executed',burn:'not-executed'};
}


export function settledFixtureOutcomes(state){
 const drafts=new Map(state.drafts.filter(d=>d.candidateId==='demo'&&d.region==='ZZ-DEMO'&&d.medium==='web'&&d.status==='模擬承認済み').map(d=>[d.id,d]));
 const rows=new Map();
 for(const outcome of state.outcomes){
  const draft=drafts.get(outcome.draftId);
  if(!draft||outcome.candidateId!==draft.candidateId)continue;
  const payment=outcome.events.find(e=>e.stage==='入金');
  if(!payment)continue;
  const {currency,amountMinor}=payment;
  if(!Number.isSafeInteger(amountMinor)||amountMinor<=0||!['JPY','USD','CAD','GBP','BRL','AUD'].includes(currency))continue;
  if(!rows.has(outcome.sourceId))rows.set(outcome.sourceId,{sourceId:outcome.sourceId,currency,amountMinor});
 }
 return rows;
}
