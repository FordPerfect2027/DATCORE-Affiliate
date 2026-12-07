import {settledFixtureOutcomes} from './dat-treasury-fixture.mjs';
import {treasuryPlanHash} from './treasury-rehearsal.mjs';

export const settlementCurrencies=Object.freeze(['JPY','USD','CAD','GBP','BRL','AUD']);
const id=/^[A-Za-z0-9._-]{1,100}$/;
const check=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{status:400});};

export function parseSettlementCsv(csv){
 check(typeof csv==='string'&&Buffer.byteLength(csv,'utf8')<=12000,'12 KB以下の模擬入金CSVを指定してください');
 const lines=csv.replace(/^\uFEFF/,'').replace(/(?:\r?\n)+$/,'').split(/\r?\n/);
 check(lines[0]==='sourceId,amountMinor'&&lines.length>=2&&lines.length<=101,
  'ヘッダーは sourceId,amountMinor、明細は1〜100行です');
 return lines.slice(1).map((line,index)=>{
  const columns=line.split(',');
  const [sourceId,number]=columns;
  const amountMinor=Number(number);
  check(columns.length===2&&id.test(sourceId)&&/^[1-9][0-9]{0,15}$/.test(number)&&Number.isSafeInteger(amountMinor),
   (index+2)+'行目の成果ID・金額が不正です');
  return {sourceId,amountMinor};
 });
}

export function previewSettlement(state,{statementId,currency,allocationBps,csv},reserved=new Set()){
 check(typeof statementId==='string'&&id.test(statementId),'明細IDは半角英数と . _ - で指定してください');
 check(settlementCurrencies.includes(currency),'通貨が不正です');
 check(Number.isInteger(allocationBps)&&allocationBps>=1&&allocationBps<=10_000,'配分率は1〜10000 bpsです');
 const ledger=settledFixtureOutcomes(state), entries=parseSettlementCsv(csv), used=new Set();
 let total=0n;
 const lines=entries.map((row,index)=>{
  const match=ledger.get(row.sourceId);
  const problem=used.has(row.sourceId)?'duplicate':reserved.has(row.sourceId)?'reserved':
   !match?'not-settled':match.currency!==currency?'currency-mismatch':match.amountMinor!==row.amountMinor?'amount-mismatch':null;
  used.add(row.sourceId);
  if(!problem)total+=BigInt(row.amountMinor);
  return {line:index+2,...row,problem};
 });
 const budget=total*BigInt(allocationBps)/10_000n;
 const statement={statementId,currency,allocationBps,rows:entries};
 const canPrepare=budget>0n&&lines.every(l=>!l.problem);
 return {fixture:true,onChain:false,statement,lines,matchedMinor:total.toString(),previewBudgetMinor:budget.toString(),
  canPrepare,previewHash:canPrepare?treasuryPlanHash({domain:'SETTLEMENT-INTAKE-FIXTURE-v1',statement}):null};
}

export function listSettledFixtureRows(state,reserved=new Set()){
 const rows=[...settledFixtureOutcomes(state).values()];
 return {fixture:true,total:rows.length,rows:rows.slice(-100).reverse().map(row=>({...row,reserved:reserved.has(row.sourceId)}))};
}
