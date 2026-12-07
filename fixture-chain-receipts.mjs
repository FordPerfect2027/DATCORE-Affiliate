import {createHash} from 'node:crypto';

const chain='DATCORE-LOCAL-RECEIPT-LAB-v1', asset='DAT-FIXTURE-TOKEN', account='FIXTURE-TREASURY';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const hash=(...fields)=>createHash('sha256').update(JSON.stringify([chain,...fields])).digest('hex');
const errors=(status,message)=>{throw Object.assign(Error(message),{status});};
const check=(ok,message)=>{if(!ok)errors(400,message);};
const exact=(data,fields)=>data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).length===fields.length&&fields.every(field=>Object.hasOwn(data,field));
export const receiptVariants=Object.freeze(['confirmed','pending','buyback-failed','burn-failed','block-mismatch','wrong-amount','wrong-chain']);
function expectations(verified){
 check(verified?.fixture===true&&verified.onChain===false&&verified.verified===true&&hex(verified.planHash)&&
  ['JPY','USD','CAD','GBP','BRL','AUD'].includes(verified.currency)&&
  typeof verified.spentMinor==='string'&&/^[1-9][0-9]{0,32}$/.test(verified.spentMinor)&&
  typeof verified.mockDatUnitsBurned==='string'&&/^[1-9][0-9]{0,32}$/.test(verified.mockDatUnitsBurned),'検証済みの模擬計画が必要です');
 return [
  {phase:'buyback',currency:verified.currency,spentMinor:verified.spentMinor,datUnits:verified.mockDatUnitsBurned},
  {phase:'burn',currency:verified.currency,spentMinor:'0',datUnits:verified.mockDatUnitsBurned}
 ];
}
export function buildFixtureReceipts(verified,variant='confirmed'){
 check(receiptVariants.includes(variant),'未対応の模擬ケースです');
 const planHash=verified?.planHash;
 const receipts=expectations(verified).map((expected,i)=>{
  const blockNumber=100+i;
  return {...expected,fixture:true,chain,asset,account,planHash,blockNumber,blockHash:hash(planHash,'block',blockNumber),
   receiptId:hash(planHash,'receipt',expected.phase),status:'success'};
 });
 const canonical=Object.fromEntries(receipts.map(r=>[String(r.blockNumber),r.blockHash]));
 let height=104;
 if(variant==='pending')height=101;
 if(variant==='buyback-failed')receipts[0].status='reverted';
 if(variant==='burn-failed')receipts[1].status='reverted';
 if(variant==='block-mismatch')canonical['101']=hash(planHash,'alternate-block',101);
 if(variant==='wrong-amount')receipts[1].datUnits=(BigInt(receipts[1].datUnits)+1n).toString();
 if(variant==='wrong-chain')receipts[0].chain='OTHER-LOCAL-FIXTURE';
 return {fixture:true,chain,receipts,head:{height,canonical}};
}

export function verifyFixtureReceiptPair(verified,data,minimumConfirmations=3){
 const expected=expectations(verified);
 check(Number.isInteger(minimumConfirmations)&&minimumConfirmations>=1&&minimumConfirmations<=20,'模擬確認数は1〜20を指定してください');
 check(exact(data,['fixture','chain','receipts','head'])&&data.fixture===true&&data.chain===chain&&Array.isArray(data.receipts)&&
  data.receipts.length===2&&exact(data.head,['height','canonical'])&&Number.isSafeInteger(data.head.height)&&data.head.height>=0&&
  data.head.canonical&&typeof data.head.canonical==='object'&&!Array.isArray(data.head.canonical)&&Object.keys(data.head.canonical).length<=32,
  '模擬レシートの形式が不正です');
 check(Object.entries(data.head.canonical).every(([block,digest])=>/^\d{1,15}$/.test(block)&&hex(digest)),'模擬ブロック表が不正です');
 const recordFields=['phase','currency','spentMinor','datUnits','fixture','chain','asset','account','planHash','blockNumber','blockHash','receiptId','status'];
 const markers=new Set(), results=[];
 let priorBlock=-1;
 for(const [i,row] of data.receipts.entries()){
  const goal=expected[i];
  check(exact(row,recordFields)&&Number.isSafeInteger(row.blockNumber)&&row.blockNumber>=0&&
   hex(row.blockHash)&&hex(row.receiptId)&&['success','reverted'].includes(row.status),'模擬レシート行の形式が不正です');
  const confirmations=row.blockNumber<=data.head.height?data.head.height-row.blockNumber+1:0;
  let state='confirmed';
  if(row.phase!==goal.phase||markers.has(row.receiptId)||priorBlock>=row.blockNumber)state='order-mismatch';
  else if(row.fixture!==true||row.chain!==chain||row.asset!==asset||row.account!==account||row.planHash!==verified.planHash)state='binding-mismatch';
  else if(row.currency!==goal.currency||row.spentMinor!==goal.spentMinor||row.datUnits!==goal.datUnits)state='amount-mismatch';
  else if(row.status==='reverted')state='reverted';
  else if(data.head.canonical[String(row.blockNumber)]!==row.blockHash)state='block-mismatch';
  else if(confirmations<minimumConfirmations)state='pending';
  if(i===1&&state==='confirmed'&&results[0].state!=='confirmed')state='blocked-by-buyback';
  markers.add(row.receiptId);
  priorBlock=row.blockNumber;
  results.push({phase:goal.phase,state,confirmations,receiptId:row.receiptId});
 }
 return {fixture:true,onChain:false,chain,planHash:verified.planHash,minimumConfirmations,verified:results.every(r=>r.state==='confirmed'),steps:results};
}
