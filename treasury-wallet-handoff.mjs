import {sign,verify} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {signTreasuryApproval,treasuryPlanHash} from './treasury-rehearsal.mjs';

const schema='datcore-wallet-handoff-v1';
const responseSchema='datcore-wallet-handoff-response-v1';
const domain='DATCORE OFFLINE WALLET HANDOFF ONLY v1\0';
const policies=Object.freeze({classical:['ed25519'],'dual-required':['ed25519','ml-dsa-65']});
const algorithms=policy=>Object.hasOwn(policies,policy)?policies[policy]:null;
const maxAge=15*60*1000;
const check=(ok,code)=>{if(!ok)throw Error(code);};

export function makeWalletHandoff({plan,approval,issuance}){
 const approvedAt=Date.parse(approval?.approvedAt);
 check(plan?.fixture===true&&plan.schema==='datcore-treasury-plan-v1'&&plan.token==='DAT'&&
  approval?.fixture===true&&approval.schema==='datcore-treasury-approval-v1'&&approval.wallet==='FIXTURE-WALLET'&&
  approval.planId===plan.planId&&approval.planHash===treasuryPlanHash(plan)&&
  algorithms(approval.policy)&&Number.isFinite(approvedAt),'WALLET_HANDOFF_APPROVAL_REQUIRED');
 let issuedAt=approvedAt;
 if(issuance!==undefined){
  check(issuance&&Reflect.ownKeys(issuance).length===5&&Number.isSafeInteger(issuance.generation)&&issuance.generation>=2&&
   typeof issuance.priorRequestId==='string'&&/^[a-f0-9]{64}$/.test(issuance.priorRequestId)&&
   typeof issuance.reviewer==='string'&&issuance.reviewer.trim()&&issuance.reviewer.length<=140&&
   typeof issuance.reason==='string'&&issuance.reason.trim()&&issuance.reason.length<=600,'WALLET_HANDOFF_ISSUANCE_INVALID');
  issuedAt=Date.parse(issuance.issuedAt);
  check(Number.isFinite(issuedAt)&&new Date(issuedAt).toISOString()===issuance.issuedAt&&issuedAt>=approvedAt,'WALLET_HANDOFF_ISSUANCE_INVALID');
 }
 const payload={schema,fixture:true,action:'authorize-mock-dat-buyback',broadcast:false,expiresAt:new Date(issuedAt+maxAge).toISOString(),
  ...(issuance?{issuance:structuredClone(issuance)}:{}),
  plan:structuredClone(plan),approval:structuredClone(approval)};
 return {...payload,requestId:treasuryPlanHash(payload)};
}
function checkTime(request,clock){
 const current=clock().getTime();
 check(Number.isFinite(current)&&current>=Date.parse(request.issuance?.issuedAt??request.approval.approvedAt)&&current<Date.parse(request.expiresAt),'WALLET_HANDOFF_NOT_CURRENT');
}
const payloadBytes=(request,approvalSignatures,algorithm)=>Buffer.from(domain+algorithm+'\0'+JSON.stringify([request,approvalSignatures]),'utf8');
const normalizedSignatures=(rows,names)=>{
 check(Array.isArray(rows)&&rows.length===names.length,'WALLET_HANDOFF_SIGNATURES_REQUIRED');
 return names.map((algorithm,index)=>{
  const row=rows[index],length=algorithm==='ed25519'?64:3309;
  check(row?.algorithm===algorithm&&typeof row.value==='string'&&row.value.length===Math.ceil(length*4/3),'WALLET_HANDOFF_SIGNATURE_FORMAT');
  const raw=Buffer.from(row.value,'base64url');
  check(raw.length===length&&raw.toString('base64url')===row.value&&Reflect.ownKeys(row).length===2,'WALLET_HANDOFF_SIGNATURE_FORMAT');
  return {algorithm,value:row.value};
 });
};
export function signWalletHandoff(request,{expectedRequestId,signing,clock=()=>new Date()}={}){
 const canonical=makeWalletHandoff(request);
 check(isDeepStrictEqual(request,canonical)&&expectedRequestId===canonical.requestId,'WALLET_HANDOFF_REQUEST_MISMATCH');
 checkTime(canonical,clock);
 const approvalSignatures=signTreasuryApproval(canonical.approval,signing);
 const handoffSignatures=algorithms(canonical.approval.policy).map(algorithm=>({algorithm,
  value:sign(null,payloadBytes(canonical,approvalSignatures,algorithm),signing[algorithm]).toString('base64url')}));
 return {schema:responseSchema,fixture:true,requestId:canonical.requestId,approvalSignatures,handoffSignatures};
}

export function verifyWalletHandoffResponse(request,response,{trusted,clock=()=>new Date()}={}){
 const canonical=makeWalletHandoff(request);
 check(isDeepStrictEqual(request,canonical),'WALLET_HANDOFF_REQUEST_MISMATCH');
 checkTime(canonical,clock);
 check(response?.schema===responseSchema&&response.fixture===true&&response.requestId===canonical.requestId&&
  Reflect.ownKeys(response).length===5,'WALLET_HANDOFF_RESPONSE_MISMATCH');
 const required=algorithms(canonical.approval.policy);
 const approvalSignatures=normalizedSignatures(response.approvalSignatures,required);
 const handoffSignatures=normalizedSignatures(response.handoffSignatures,required);
 for(const {algorithm,value} of handoffSignatures){
  const key=trusted?.[algorithm];
  check(key?.type==='public'&&key.asymmetricKeyType===algorithm&&
   verify(null,payloadBytes(canonical,approvalSignatures,algorithm),key,Buffer.from(value,'base64url')),'WALLET_HANDOFF_SIGNATURE_INVALID');
 }
 // The journal separately verifies these signatures against its own approved record.
 return approvalSignatures;
}
