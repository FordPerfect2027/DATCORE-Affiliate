import {createEphemeralFixtureKeys} from '../fixture-receipt.mjs';
import {makeTreasuryRehearsal,treasuryPlanHash,signTreasuryApproval,verifyTreasuryProof} from '../treasury-rehearsal.mjs';

const flag=process.argv[2];
if((flag!==undefined&&flag!=='--dual')||process.argv.length>3)throw Error('Usage: node checks/treasury-rehearsal.mjs [--dual]');
const policy=flag==='--dual'?'dual-required':'classical';
const {trusted,signing}=createEphemeralFixtureKeys(policy);
const simulator=createEphemeralFixtureKeys('classical');
const ledger={
 drafts:[{id:'synthetic-draft',candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み'}],
 outcomes:[{candidateId:'demo',draftId:'synthetic-draft',sourceId:'MOCK-PAY-001',events:[
  {stage:'発生'},{stage:'承認'},{stage:'入金',currency:'USD',amountMinor:2000}
 ]}]
};
const statement={statementId:'MOCK-STATEMENT-A',currency:'USD',rows:[{sourceId:'MOCK-PAY-001',amountMinor:2000}],allocationBps:1250};
const rehearsal=makeTreasuryRehearsal(ledger,{policy,trusted,simulatorKey:simulator.signing.ed25519});
const plan=rehearsal.reconcile(statement);
const expectedPlanHash=treasuryPlanHash(plan);
const approval=rehearsal.approve(plan.planId,{reviewer:'Demo reviewer (fixture)',note:'Simulated human approval for the linked settlement plan',planHash:expectedPlanHash});
const signatures=signTreasuryApproval(approval,signing);
const buyback=rehearsal.buyback(plan.planId,signatures);
rehearsal.burn(plan.planId,buyback);
const proof=rehearsal.proof(plan.planId);
if(!verifyTreasuryProof(proof,{policy,expectedPlanHash,trusted,simulatorTrusted:simulator.trusted.ed25519}))throw Error('FIXTURE_PROOF_NOT_VERIFIED');
console.log(JSON.stringify({
 mode:'offline-fixture-only',policy,statementId:plan.statementId,currency:plan.currency,grossMinor:plan.grossMinor,budgetMinor:plan.budgetMinor,
 stages:['settlement-matched','fixture-approval-recorded','fixture-wallet-signature-verified','mock-buyback','mock-burn','proof-verified'],
 mockDatUnitsBought:proof.buyback.receivedDatUnits,mockDatUnitsBurned:proof.burn.burnedDatUnits,
 onChain:false
},null,2));
