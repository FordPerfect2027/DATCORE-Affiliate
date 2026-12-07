import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEphemeralFixtureKeys} from './fixture-receipt.mjs';
import {makeTreasuryRehearsal,treasuryPlanHash,signTreasuryApproval,verifyTreasuryProof} from './treasury-rehearsal.mjs';

const baseDraft={id:'draft',candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み'};
const outcome=(sourceId,currency,amountMinor,draftId='draft')=>({candidateId:'demo',draftId,sourceId,events:[
 {stage:'発生'},{stage:'承認'},...(currency?[{stage:'入金',currency,amountMinor}]:[])]});
const ledger={drafts:[baseDraft,{...baseDraft,id:'unapproved',status:'下書き'}],
 outcomes:[outcome('PAID','USD',1235),outcome('YEN','JPY',600),outcome('PENDING'),outcome('INVALID','USD',100,'unapproved')]};
const statement={statementId:'mock-1',currency:'USD',allocationBps:1000,rows:[{sourceId:'PAID',amountMinor:1235}]};
const setup=(policy='classical')=>{
 const keys=createEphemeralFixtureKeys(policy);
 const simulator=createEphemeralFixtureKeys('classical');
 return {...keys,simulatorTrusted:simulator.trusted.ed25519,run:makeTreasuryRehearsal(ledger,{trusted:keys.trusted,simulatorKey:simulator.signing.ed25519,policy,clock:()=>new Date(0)})};
};
function approve(run,plan){
 return run.approve(plan.planId,{reviewer:'Human fixture operator',note:'Statement checked',planHash:treasuryPlanHash(plan)});
}

test('reconciliation excludes pending and unapproved earnings, checks amount and currency, and reserves settled IDs exactly once',()=>{
 const {run}=setup();
 for(const rows of [[{sourceId:'PAID',amountMinor:1234}],[{sourceId:'YEN',amountMinor:600}],
  [{sourceId:'PENDING',amountMinor:1}],[{sourceId:'INVALID',amountMinor:100}],statement.rows.concat(statement.rows)]){
  assert.throws(()=>run.reconcile({...statement,rows}),/SETTLEMENT_MISMATCH_OR_USED/);
 }
 const plan=run.reconcile(statement);
 assert.equal(plan.grossMinor,'1235');assert.equal(plan.budgetMinor,'123');
 assert.throws(()=>run.reconcile(statement),/INVALID_OR_USED_STATEMENT/);
 assert.throws(()=>run.reconcile({...statement,statementId:'alternate'}),/SETTLEMENT_MISMATCH_OR_USED/);
});
test('approval, trusted offline signature, mock buyback and mock burn form a single ordered proof',()=>{
 const {run,signing,trusted,simulatorTrusted}=setup(),plan=run.reconcile(statement);
 assert.throws(()=>run.proof(plan.planId),/BURN_PROOF_REQUIRED/);
 assert.throws(()=>run.buyback(plan.planId,[]),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 assert.throws(()=>run.approve(plan.planId,{reviewer:'test',note:'test',planHash:'different'}),/EXACT_PLAN_APPROVAL_REQUIRED/);
 const approval=approve(run,plan);
 assert.throws(()=>run.burn(plan.planId,{}),/VERIFIED_BUYBACK_REQUIRED/);
 const fake=createEphemeralFixtureKeys('classical');
 assert.throws(()=>run.buyback(plan.planId,signTreasuryApproval(approval,fake.signing)),/INVALID_WALLET_SIGNATURE/);
 assert.throws(()=>run.buyback(plan.planId,signTreasuryApproval({...approval,note:'altered'},signing)),/INVALID_WALLET_SIGNATURE/);
 const signatures=signTreasuryApproval(approval,signing), buy=run.buyback(plan.planId,signatures);
 assert.equal(buy.receivedDatUnits,'369');
 assert.equal(buy.after.cashMinor,'1112');
 assert.throws(()=>run.buyback(plan.planId,signatures),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 assert.throws(()=>run.burn(plan.planId,{...buy,receivedDatUnits:'1'}),/BUYBACK_RECEIPT_MISMATCH/);
 const burn=run.burn(plan.planId,buy);
 assert.equal(burn.burnedDatUnits,'369');
 assert.equal(BigInt(burn.before.totalDatSupplyUnits)-BigInt(burn.after.totalDatSupplyUnits),369n);
 assert.equal(burn.after.walletDatUnits,'0');
 assert.throws(()=>run.burn(plan.planId,buy),/VERIFIED_BUYBACK_REQUIRED/);
 const expected={policy:'classical',expectedPlanHash:treasuryPlanHash(plan),trusted,simulatorTrusted}, proof=run.proof(plan.planId);
 assert.equal(verifyTreasuryProof(proof,expected),true);
 assert.equal(verifyTreasuryProof(proof,{...expected,expectedPlanHash:'untrusted'}),false);
 assert.equal(verifyTreasuryProof({...proof,attestation:undefined},expected),false);
 assert.equal(verifyTreasuryProof(proof,{...expected,simulatorTrusted:fake.trusted.ed25519}),false);
 assert.equal(verifyTreasuryProof({...proof,burn:{...proof.burn,burnedDatUnits:'1'}},expected),false);
 assert.equal(verifyTreasuryProof({...proof,buyback:{...proof.buyback,spentMinor:'1'}},expected),false);
});
test('dual approval requires both offline signatures and rejects downgrade',t=>{
 let ctx;
 try{ctx=setup('dual-required');}catch(e){if(/key type|unsupported|not supported/i.test(e.message)){t.skip('ML-DSA-65 unavailable');return;}throw e;}
 const {run,signing,trusted,simulatorTrusted}=ctx,plan=run.reconcile(statement),approval=approve(run,plan);
 const signatures=signTreasuryApproval(approval,signing);
 assert.deepEqual(signatures.map(x=>x.algorithm),['ed25519','ml-dsa-65']);
 assert.throws(()=>run.buyback(plan.planId,signatures.slice(0,1)),/INVALID_WALLET_SIGNATURE/);
 run.burn(plan.planId,run.buyback(plan.planId,signatures));
 const proof=run.proof(plan.planId),expected={expectedPlanHash:treasuryPlanHash(plan),trusted,simulatorTrusted};
 assert.equal(verifyTreasuryProof(proof,{...expected,policy:'dual-required'}),true);
 assert.equal(verifyTreasuryProof(proof,{...expected,policy:'classical'}),false);
});
