import {createPublicKey,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {makeTreasuryRehearsal,treasuryPlanHash} from './treasury-rehearsal.mjs';
import {makeWalletHandoff,verifyWalletHandoffResponse} from './treasury-wallet-handoff.mjs';
import {settledFixtureOutcomes} from './dat-treasury-fixture.mjs';

const schema='datcore-fixture-treasury-journal-v1';
const maxEvents=512,maxBytes=2*1024*1024;
const check=(ok,error)=>{if(!ok)throw Error(error);};
const toDer=key=>key?.type==='public'?key.export({type:'spki',format:'der'}).toString('base64url'):null;
const remove=path=>{try{unlinkSync(path);}catch(error){if(error.code!=='ENOENT')throw error;}};

export function openTreasuryJournal(file,state,{policy='classical',trusted,simulatorTrusted,simulatorKey,clock=()=>new Date()}={}){
 const target=resolve(file),lock=target+'.lock';
 const fixtureState=structuredClone(state);
 const publicSimulator=simulatorTrusted??(simulatorKey?createPublicKey(simulatorKey):null);
 const policyKeys=policy==='classical'?['ed25519']:policy==='dual-required'?['ed25519','ml-dsa-65']:null;
 check(policyKeys&&policyKeys.every(name=>trusted?.[name]?.type==='public'&&trusted[name].asymmetricKeyType===name)&&
  publicSimulator?.type==='public'&&publicSimulator.asymmetricKeyType==='ed25519','INVALID_JOURNAL_TRUST');
 if(simulatorKey)check(simulatorKey.type==='private'&&toDer(createPublicKey(simulatorKey))===toDer(publicSimulator),'SIMULATOR_KEY_MISMATCH');
 const keys=Object.fromEntries(policyKeys.map(name=>[name,trusted[name]]));
 const context=treasuryPlanHash({policy,keys:policyKeys.map(name=>toDer(keys[name])),simulator:toDer(publicSimulator),
  settlements:[...settledFixtureOutcomes(fixtureState).values()].sort((a,b)=>a.sourceId<b.sourceId?-1:a.sourceId>b.sourceId?1:0)});
 const headFor=events=>treasuryPlanHash({schema,context,events});

 function load(){
  let raw;
  try{
   check(statSync(target).size<=maxBytes,'JOURNAL_TOO_LARGE');
   raw=readFileSync(target,'utf8');
  }catch(error){if(error.code==='ENOENT')return [];throw error;}
  let record;
  try{record=JSON.parse(raw);}catch{throw Error('INVALID_JOURNAL');}
  check(record?.schema===schema&&Array.isArray(record.events)&&record.events.length<=maxEvents,'INVALID_JOURNAL');
  check(record.context===context,'JOURNAL_CONTEXT_MISMATCH');
  check(record.head===headFor(record.events),'JOURNAL_CHECKSUM_MISMATCH');
  return record.events;
 }
 function recover(events){
  let event;
  const lifecycle=new Map(), acceptedHandoffs=new Map();
  const run=makeTreasuryRehearsal(fixtureState,{policy,trusted:keys,simulatorKey,simulatorTrusted:publicSimulator,
   planIdFactory:()=>event.planId,clock:()=>new Date(event.at),restoreAttestation:()=>event.attestation});
  function walletEntry(planId){
   const entry=run.inspect(planId);
   check(entry.stage==='approved','APPROVAL_AND_UNUSED_PLAN_REQUIRED');
   const status=lifecycle.get(planId);
   const request=makeWalletHandoff({...entry,issuance:status?.issuance});
   return {request,status};
  }
  function changeWalletRequest(event){
   const {request,status}=walletEntry(event.planId);
   const at=Date.parse(event.at);
   const start=Date.parse(request.issuance?.issuedAt??request.approval.approvedAt);
   const end=Date.parse(request.expiresAt);
   check(Number.isFinite(at)&&at>=start,'WALLET_HANDOFF_NOT_CURRENT');
   check(event.requestId===request.requestId,'WALLET_HANDOFF_REQUEST_MISMATCH');
   check(typeof event.reviewer==='string'&&event.reviewer.trim()&&event.reviewer.length<=140&&
    typeof event.reason==='string'&&event.reason.trim()&&event.reason.length<=600,'WALLET_HANDOFF_REVIEW_REQUIRED');
   if(event.action==='wallet-cancel'){
    check(!status?.revoked&&at<end,'WALLET_HANDOFF_NOT_CURRENT');
    const revoked={at:event.at,reviewer:event.reviewer,reason:event.reason};
    lifecycle.set(event.planId,{issuance:status?.issuance,revoked});
    return {requestId:request.requestId,revoked};
   }
   check(status?.revoked?at>=Date.parse(status.revoked.at):at>=end,'WALLET_HANDOFF_STILL_CURRENT');
   const issuance={generation:(status?.issuance?.generation??1)+1,priorRequestId:request.requestId,issuedAt:event.at,
    reviewer:event.reviewer,reason:event.reason};
   const replacement=makeWalletHandoff({...run.inspect(event.planId),issuance});
   lifecycle.set(event.planId,{issuance});
   return replacement;
  }
  function apply(next){
   event=next;
   switch(event?.action){
    case 'reconcile':return run.reconcile(event.statement);
    case 'approve':return run.approve(event.planId,event.approval);
    case 'buyback':
     check(!lifecycle.has(event.planId),'WALLET_HANDOFF_REQUIRED');
     return run.buyback(event.planId,event.signatures);
    case 'wallet-cancel':
    case 'wallet-renew':return changeWalletRequest(event);
    case 'wallet-buyback':{
     const {request,status}=walletEntry(event.planId);
     check(!status?.revoked,'WALLET_HANDOFF_REVOKED');
     const signatures=verifyWalletHandoffResponse(request,event.response,{trusted:keys,clock:()=>new Date(event.at)});
     const receipt=run.buyback(event.planId,signatures);
     acceptedHandoffs.set(event.planId,{request,response:structuredClone(event.response),acceptedAt:event.at});
     return receipt;
    }
    case 'burn':return run.burn(event.planId,event.receipt);
    default:throw Error('UNKNOWN_JOURNAL_EVENT');
   }
  }
  for(const prior of events){
   if(prior?.action==='burn')check(typeof prior.attestation==='string','MISSING_STORED_ATTESTATION');
   apply(prior);
  }
  return {run,apply,walletEntry,acceptedHandoffs};
 }
 function save(events){
  const tmp=target+'.'+randomUUID()+'.tmp';
  const data=JSON.stringify({schema,context,events,head:headFor(events)});
  check(Buffer.byteLength(data)<=maxBytes,'JOURNAL_TOO_LARGE');
  const fd=openSync(tmp,'wx',0o600);
  try{
   try{writeFileSync(fd,data,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
   renameSync(tmp,target);
  }finally{remove(tmp);}
 }
 function transaction(event){
  mkdirSync(dirname(target),{recursive:true});
  let fd;
  try{fd=openSync(lock,'wx',0o600);}catch(error){
   if(error.code==='EEXIST')throw Error('JOURNAL_BUSY_OR_STALE_LOCK');
   throw error;
  }
  try{
   const events=load();
   check(events.length<maxEvents,'JOURNAL_EVENT_LIMIT');
   const {run,apply}=recover(events);
   const output=apply(event);
   if(event.action==='burn')event.attestation=run.proof(event.planId).attestation;
   save([...events,event]);
   return output;
  }finally{
   try{closeSync(fd);}finally{remove(lock);}
  }
 }
 return {
  reconcile:({statementId,currency,rows,allocationBps})=>transaction({action:'reconcile',planId:randomUUID(),
   statement:{statementId,currency,allocationBps,rows:Array.isArray(rows)?rows.map(r=>({sourceId:r?.sourceId,amountMinor:r?.amountMinor})):null}}),
  approve:(planId,{reviewer,note,planHash})=>transaction({action:'approve',planId,at:clock().toISOString(),approval:{reviewer,note,planHash}}),
  buyback:(planId,signatures)=>transaction({action:'buyback',planId,signatures:structuredClone(signatures)}),
  walletRequest:planId=>{
   const {request,status}=recover(load()).walletEntry(planId);
   check(!status?.revoked,'WALLET_HANDOFF_REVOKED');
   return request;
  },
  cancelWalletRequest:(planId,{requestId,reviewer,reason})=>transaction({action:'wallet-cancel',planId,requestId,reviewer,reason,at:clock().toISOString()}),
  renewWalletRequest:(planId,{requestId,reviewer,reason})=>transaction({action:'wallet-renew',planId,requestId,reviewer,reason,at:clock().toISOString()}),
  acceptWalletResponse:(planId,response)=>transaction({action:'wallet-buyback',planId,at:clock().toISOString(),response:structuredClone(response)}),
  burn:(planId,receipt)=>transaction({action:'burn',planId,receipt:structuredClone(receipt)}),
  inspect:planId=>recover(load()).run.inspect(planId),
  proof:planId=>recover(load()).run.proof(planId),
  proofWithHandoff:planId=>{
   const {run,acceptedHandoffs}=recover(load());
   const proof=run.proof(planId), handoff=acceptedHandoffs.get(planId);
   check(handoff,'RECORDED_WALLET_HANDOFF_REQUIRED');
   return {proof,handoff:structuredClone(handoff)};
  }
 };
}
