import {createPublicKey,createHash,randomUUID,sign,verify} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {settledFixtureOutcomes} from './dat-treasury-fixture.mjs';

const domain='DATCORE LOCAL TREASURY REHEARSAL v1\0';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=(value,max=140)=>typeof value==='string'&&value.trim().length>0&&value.length<=max;
const id=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(value);
const assert=(ok,code)=>{if(!ok)throw Error(code);};
const policies=Object.freeze({classical:['ed25519'], 'dual-required':['ed25519','ml-dsa-65']});
const required=policy=>Object.hasOwn(policies,policy)?policies[policy]:null;
const signBytes=(approval,algorithm)=>Buffer.from(domain+algorithm+'\0'+JSON.stringify(approval),'utf8');
const defaultWallet='FIXTURE-WALLET';
const executionBytes=(buyback,burn)=>Buffer.from(domain+'SIMULATOR PROOF\0'+JSON.stringify([buyback,burn]),'utf8');
function verifyAttestation(value,buyback,burn,key){
 if(typeof value!=='string'||value.length!==86||key?.type!=='public'||key.asymmetricKeyType!=='ed25519')return false;
 const raw=Buffer.from(value,'base64url');
 return raw.length===64&&raw.toString('base64url')===value&&verify(null,executionBytes(buyback,burn),key,raw);
}

export function signTreasuryApproval(approval,signing){
 const algorithms=required(approval?.policy);
 assert(approval?.fixture===true&&approval.schema==='datcore-treasury-approval-v1'&&algorithms,'APPROVAL_REQUIRED');
 return algorithms.map(algorithm=>{
  const key=signing[algorithm];
  assert(key?.type==='private'&&key.asymmetricKeyType===algorithm,'WRONG_FIXTURE_SIGNING_KEY');
  return {algorithm,value:sign(null,signBytes(approval,algorithm),key).toString('base64url')};
 });
}
function validSignatures(approval,signatures,trusted){
 const names=required(approval.policy);
 if(!Array.isArray(signatures)||signatures.length!==names.length)return false;
 return names.every((algorithm,index)=>{
  const sig=signatures[index], key=trusted[algorithm], size=algorithm==='ed25519'?64:3309;
  if(!sig||Reflect.ownKeys(sig).length!==2||!Object.hasOwn(sig,'algorithm')||!Object.hasOwn(sig,'value')||sig.algorithm!==algorithm||typeof sig.value!=='string'||sig.value.length!==Math.ceil(size*4/3)||key?.type!=='public'||key.asymmetricKeyType!==algorithm)return false;
  const bytes=Buffer.from(sig.value,'base64url');
  return bytes.length===size&&bytes.toString('base64url')===sig.value&&verify(null,signBytes(approval,algorithm),key,bytes);
 });
}
function evidence(plan,approval,signatures){
 const budget=BigInt(plan.budgetMinor), units=budget*3n; // Fixed synthetic ratio, never a market quote.
 const before={cashMinor:plan.grossMinor,walletDatUnits:'0',totalDatSupplyUnits:'1000000000000000000000000000000'};
 const afterBuyback={cashMinor:(BigInt(before.cashMinor)-budget).toString(),walletDatUnits:units.toString(),totalDatSupplyUnits:before.totalDatSupplyUnits};
 const afterBurn={cashMinor:afterBuyback.cashMinor,walletDatUnits:'0',totalDatSupplyUnits:(BigInt(before.totalDatSupplyUnits)-units).toString()};
 const signedApprovalHash=digest([approval,signatures]);
 const buyback={fixture:true,stage:'buyback',executionId:'SIM-'+digest([signedApprovalHash,'buyback']),planHash:digest(plan),signedApprovalHash,
  spentMinor:plan.budgetMinor,receivedDatUnits:units.toString(),before,after:afterBuyback};
 const burn={fixture:true,stage:'burn',executionId:'SIM-'+digest([signedApprovalHash,'burn']),planHash:digest(plan),signedApprovalHash,
  buybackHash:digest(buyback),burnedDatUnits:units.toString(),before:afterBuyback,after:afterBurn};
 return {buyback,burn};
}

export function makeTreasuryRehearsal(state,{policy='classical',trusted,simulatorKey,simulatorTrusted,restoreAttestation,planIdFactory=randomUUID,clock=()=>new Date()}={}){
 assert(required(policy)&&trusted,'FIXTURE_TRUST_REQUIRED');
 const canSign=simulatorKey?.type==='private'&&simulatorKey.asymmetricKeyType==='ed25519';
 const simulatorPublic=simulatorTrusted??(canSign?createPublicKey(simulatorKey):null);
 assert(simulatorPublic?.type==='public'&&simulatorPublic.asymmetricKeyType==='ed25519','SIMULATOR_TRUST_REQUIRED');
 const keys={...trusted}, settled=settledFixtureOutcomes(state), reserved=new Set(), plans=new Map(), statementIds=new Set();
 const now=()=>clock().toISOString();
 function entry(planId){
  const found=plans.get(planId);
  assert(found,'PLAN_NOT_FOUND');
  return found;
 }
 function reconcile({statementId,currency,rows,allocationBps}){
  assert(id(statementId)&&!statementIds.has(statementId)&&Array.isArray(rows)&&rows.length>=1&&rows.length<=100&&
   ['JPY','USD','CAD','GBP','BRL','AUD'].includes(currency)&&Number.isInteger(allocationBps)&&allocationBps>=1&&allocationBps<=10000,'INVALID_OR_USED_STATEMENT');
  const seen=new Set();
  let gross=0n;
  for(const row of rows){
   const matched=settled.get(row?.sourceId);
   assert(matched&&!seen.has(row.sourceId)&&!reserved.has(row.sourceId)&&matched.currency===currency&&row.amountMinor===matched.amountMinor,'SETTLEMENT_MISMATCH_OR_USED');
   seen.add(row.sourceId);gross+=BigInt(matched.amountMinor);
  }
  const budget=gross*BigInt(allocationBps)/10_000n;
  assert(budget>0n,'ZERO_FIXTURE_BUDGET');
  const planId=planIdFactory();
  assert(id(planId)&&!plans.has(planId),'UNIQUE_PLAN_ID_REQUIRED');
  const plan={fixture:true,schema:'datcore-treasury-plan-v1',planId,token:'DAT',statementId,currency,allocationBps,
   grossMinor:gross.toString(),budgetMinor:budget.toString(),settlementHash:digest([...seen].sort().map(k=>settled.get(k)))};
  for(const k of seen)reserved.add(k);
  statementIds.add(statementId);
  plans.set(plan.planId,{plan,stage:'reconciled'});
  return structuredClone(plan);
 }
 function approve(planId,{reviewer,note,planHash}){
  const e=entry(planId);
  assert(e.stage==='reconciled','RECONCILED_PLAN_REQUIRED');
  assert(text(reviewer)&&text(note,600)&&planHash===digest(e.plan),'EXACT_PLAN_APPROVAL_REQUIRED');
  e.approval={fixture:true,schema:'datcore-treasury-approval-v1',policy,wallet:defaultWallet,planId,planHash,reviewer:reviewer.trim(),note:note.trim(),approvedAt:now()};
  e.stage='approved';
  return structuredClone(e.approval);
 }
 function buyback(planId,signatures){
  const e=entry(planId);
  assert(e.stage==='approved','APPROVAL_AND_UNUSED_PLAN_REQUIRED');
  assert(validSignatures(e.approval,signatures,keys),'INVALID_WALLET_SIGNATURE');
  e.signatures=structuredClone(signatures);
  e.buyback=evidence(e.plan,e.approval,e.signatures).buyback;
  e.stage='bought-back';
  return structuredClone(e.buyback);
 }
 function burn(planId,buybackReceipt){
  const e=entry(planId);
  assert(e.stage==='bought-back','VERIFIED_BUYBACK_REQUIRED');
  assert(isDeepStrictEqual(e.buyback,buybackReceipt),'BUYBACK_RECEIPT_MISMATCH');
  const burnReceipt=evidence(e.plan,e.approval,e.signatures).burn;
  const restored=restoreAttestation?.();
  assert(restored!==undefined||canSign,'SIMULATOR_KEY_REQUIRED');
  const attestation=restored??sign(null,executionBytes(e.buyback,burnReceipt),simulatorKey).toString('base64url');
  assert(verifyAttestation(attestation,e.buyback,burnReceipt,simulatorPublic),'INVALID_SIMULATOR_ATTESTATION');
  e.burn=burnReceipt;
  e.attestation=attestation;
  e.stage='burned';
  return structuredClone(e.burn);
 }
 function proof(planId){
  const e=entry(planId);
  assert(e.stage==='burned','BURN_PROOF_REQUIRED');
  const {stage,...proof}=e;
  return structuredClone(proof);
 }
 function inspect(planId){
  return structuredClone(entry(planId));
 }
 return {reconcile,approve,buyback,burn,proof,inspect};
}
export const treasuryPlanHash=digest;

export function verifyTreasuryProof(proof,{policy,expectedPlanHash,trusted,simulatorTrusted}){
 try{
  const {plan,approval,signatures,buyback,burn,attestation}=proof;
  if(plan.fixture!==true||plan.schema!=='datcore-treasury-plan-v1'||plan.token!=='DAT'||digest(plan)!==expectedPlanHash||
   policy!==approval.policy||approval.wallet!==defaultWallet||approval.schema!=='datcore-treasury-approval-v1'||approval.fixture!==true||
   approval.planId!==plan.planId||approval.planHash!==expectedPlanHash||!validSignatures(approval,signatures,trusted))return false;
  const expected=evidence(plan,approval,signatures);
  return isDeepStrictEqual(expected.buyback,buyback)&&isDeepStrictEqual(expected.burn,burn)&&
   verifyAttestation(attestation,buyback,burn,simulatorTrusted);
 }catch{return false;}
}
