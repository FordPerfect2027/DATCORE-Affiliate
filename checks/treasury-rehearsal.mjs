import {exportTreasuryProof} from '../treasury-proof-archive.mjs';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {signWalletHandoff} from '../treasury-wallet-handoff.mjs';
import {openTreasuryJournal} from '../treasury-journal.mjs';
import {createEphemeralFixtureKeys} from '../fixture-receipt.mjs';
import {makeTreasuryRehearsal,treasuryPlanHash,signTreasuryApproval,verifyTreasuryProof} from '../treasury-rehearsal.mjs';

const args=process.argv.slice(2);
const exportIndex=args.indexOf('--export');
const exportDirectory=exportIndex<0?null:args[exportIndex+1];
if(exportIndex>=0&&(!exportDirectory||exportDirectory.startsWith('--')))throw Error('ARCHIVE_DIRECTORY_REQUIRED');
const flags=args.filter((_,i)=>exportIndex<0||(i!==exportIndex&&i!==exportIndex+1));
if(flags.some(x=>!['--dual','--journal','--handoff','--renew'].includes(x))||new Set(flags).size!==flags.length)throw Error('Usage: node checks/treasury-rehearsal.mjs [--dual] [--journal] [--handoff] [--renew] [--export <directory>]');
const policy=flags.includes('--dual')?'dual-required':'classical';
const {trusted,signing}=createEphemeralFixtureKeys(policy);
const simulator=createEphemeralFixtureKeys('classical');
const ledger={
 drafts:[{id:'synthetic-draft',candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み'}],
 outcomes:[{candidateId:'demo',draftId:'synthetic-draft',sourceId:'MOCK-PAY-001',events:[
  {stage:'発生'},{stage:'承認'},{stage:'入金',currency:'USD',amountMinor:2000}
 ]}]
};
const statement={statementId:'MOCK-STATEMENT-A',currency:'USD',rows:[{sourceId:'MOCK-PAY-001',amountMinor:2000}],allocationBps:1250};
const config={policy,trusted,simulatorTrusted:simulator.trusted.ed25519};
const renew=flags.includes('--renew');
const handoff=flags.includes('--handoff')||renew;
const directory=flags.includes('--journal')||handoff?mkdtempSync(join(tmpdir(),'datcore-journal-demo-')):null;
try{
 const memory=directory?null:makeTreasuryRehearsal(ledger,{...config,simulatorKey:simulator.signing.ed25519});
 const open=(withSimulator=false)=>memory??openTreasuryJournal(join(directory,'ledger.json'),ledger,
  {...config,...(withSimulator?{simulatorKey:simulator.signing.ed25519}:{})});
 const plan=open().reconcile(statement);
 const expectedPlanHash=treasuryPlanHash(plan);
 const approval=open().approve(plan.planId,{reviewer:'Demo reviewer (fixture)',note:'Simulated human approval for the linked settlement plan',planHash:expectedPlanHash});
 let buyback;
 if(handoff){
  let request=open().walletRequest(plan.planId);
  if(renew){
   const decision={requestId:request.requestId,reviewer:'Demo reviewer (fixture)',reason:'Replace the offline request'};
   open().cancelWalletRequest(plan.planId,decision);
   request=open().renewWalletRequest(plan.planId,decision);
  }
  const exchange=(name,value)=>{
   const path=join(directory,name+'.json');
   writeFileSync(path,JSON.stringify(value),{flag:'wx',mode:0o600});
   return JSON.parse(readFileSync(path,'utf8'));
  };
  const response=signWalletHandoff(exchange('wallet-request',request),{expectedRequestId:request.requestId,signing});
  buyback=open().acceptWalletResponse(plan.planId,exchange('wallet-response',response));
 }else buyback=open().buyback(plan.planId,signTreasuryApproval(approval,signing));
 open(true).burn(plan.planId,buyback);
 const handoffProof=handoff?open().proofWithHandoff(plan.planId):null;
 const proof=handoffProof?.proof??open().proof(plan.planId);
 if(!verifyTreasuryProof(proof,{...config,expectedPlanHash}))throw Error('FIXTURE_PROOF_NOT_VERIFIED');
 const archive=exportDirectory?exportTreasuryProof(exportDirectory,proof,{...config,expectedPlanHash,handoff:handoffProof?.handoff}):null;
 console.log(JSON.stringify({
  mode:'offline-fixture-only',policy,journalReopened:!!directory,walletHandoff:handoff,handoffRenewed:renew,statementId:plan.statementId,currency:plan.currency,grossMinor:plan.grossMinor,budgetMinor:plan.budgetMinor,
  stages:['settlement-matched','fixture-approval-recorded','fixture-wallet-signature-verified','mock-buyback','mock-burn','proof-verified'],
  mockDatUnitsBought:proof.buyback.receivedDatUnits,mockDatUnitsBurned:proof.burn.burnedDatUnits,
  onChain:false,...(archive?{archive}:{})
 },null,2));
}finally{if(directory)rmSync(directory,{recursive:true,force:true});}
