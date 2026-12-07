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
  const run=makeTreasuryRehearsal(fixtureState,{policy,trusted:keys,simulatorKey,simulatorTrusted:publicSimulator,
   planIdFactory:()=>event.planId,clock:()=>new Date(event.at),restoreAttestation:()=>event.attestation});
  function apply(next){
   event=next;
   switch(event?.action){
    case 'reconcile':return run.reconcile(event.statement);
    case 'approve':return run.approve(event.planId,event.approval);
    case 'buyback':return run.buyback(event.planId,event.signatures);
    case 'wallet-buyback':{
     const entry=run.inspect(event.planId);
     check(entry.stage==='approved','APPROVAL_AND_UNUSED_PLAN_REQUIRED');
     const request=makeWalletHandoff(entry);
     const signatures=verifyWalletHandoffResponse(request,event.response,{trusted:keys,clock:()=>new Date(event.at)});
     return run.buyback(event.planId,signatures);
    }
    case 'burn':return run.burn(event.planId,event.receipt);
    default:throw Error('UNKNOWN_JOURNAL_EVENT');
   }
  }
  for(const prior of events){
   if(prior?.action==='burn')check(typeof prior.attestation==='string','MISSING_STORED_ATTESTATION');
   apply(prior);
  }
  return {run,apply};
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
   const entry=recover(load()).run.inspect(planId);
   check(entry.stage==='approved','APPROVAL_AND_UNUSED_PLAN_REQUIRED');
   return makeWalletHandoff(entry);
  },
  acceptWalletResponse:(planId,response)=>transaction({action:'wallet-buyback',planId,at:clock().toISOString(),response:structuredClone(response)}),
  burn:(planId,receipt)=>transaction({action:'burn',planId,receipt:structuredClone(receipt)}),
  inspect:planId=>recover(load()).run.inspect(planId),
  proof:planId=>recover(load()).run.proof(planId)
 };
}
