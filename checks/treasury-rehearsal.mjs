import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTreasuryJournal} from '../treasury-journal.mjs';
import {createEphemeralFixtureKeys} from '../fixture-receipt.mjs';
import {makeTreasuryRehearsal,treasuryPlanHash,signTreasuryApproval,verifyTreasuryProof} from '../treasury-rehearsal.mjs';

const flags=process.argv.slice(2);
if(flags.some(x=>!['--dual','--journal'].includes(x))||new Set(flags).size!==flags.length)throw Error('Usage: node checks/treasury-rehearsal.mjs [--dual] [--journal]');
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
const directory=flags.includes('--journal')?mkdtempSync(join(tmpdir(),'datcore-journal-demo-')):null;
try{
 const memory=directory?null:makeTreasuryRehearsal(ledger,{...config,simulatorKey:simulator.signing.ed25519});
 const open=(withSimulator=false)=>memory??openTreasuryJournal(join(directory,'ledger.json'),ledger,
  {...config,...(withSimulator?{simulatorKey:simulator.signing.ed25519}:{})});
 const plan=open().reconcile(statement);
 const expectedPlanHash=treasuryPlanHash(plan);
 const approval=open().approve(plan.planId,{reviewer:'Demo reviewer (fixture)',note:'Simulated human approval for the linked settlement plan',planHash:expectedPlanHash});
 const signatures=signTreasuryApproval(approval,signing);
 const buyback=open().buyback(plan.planId,signatures);
 open(true).burn(plan.planId,buyback);
 const proof=open().proof(plan.planId);
 if(!verifyTreasuryProof(proof,{...config,expectedPlanHash}))throw Error('FIXTURE_PROOF_NOT_VERIFIED');
 console.log(JSON.stringify({
  mode:'offline-fixture-only',policy,journalReopened:!!directory,statementId:plan.statementId,currency:plan.currency,grossMinor:plan.grossMinor,budgetMinor:plan.budgetMinor,
  stages:['settlement-matched','fixture-approval-recorded','fixture-wallet-signature-verified','mock-buyback','mock-burn','proof-verified'],
  mockDatUnitsBought:proof.buyback.receivedDatUnits,mockDatUnitsBurned:proof.burn.burnedDatUnits,
  onChain:false
 },null,2));
}finally{if(directory)rmSync(directory,{recursive:true,force:true});}
