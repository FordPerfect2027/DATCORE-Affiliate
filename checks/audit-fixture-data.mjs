import {join} from 'node:path';
import {createEphemeralFixtureKeys} from '../fixture-receipt.mjs';
import {makeTreasuryArchiveFiles} from '../treasury-proof-archive.mjs';
import {openTreasuryJournal} from '../treasury-journal.mjs';
import {treasuryPlanHash,signTreasuryApproval} from '../treasury-rehearsal.mjs';
import {signWalletHandoff} from '../treasury-wallet-handoff.mjs';
let step=0;
export function makeAuditFixture(dir,{handoff=true,currency='USD',policy='classical'}={}){
 const scope={drafts:[{id:'draft',candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み'}],
  outcomes:[{candidateId:'demo',draftId:'draft',sourceId:'MOCK-1',events:[{stage:'発生'},{stage:'承認'},{stage:'入金',currency,amountMinor:2000}]}]};
 const {trusted,signing}=createEphemeralFixtureKeys(policy), executor=createEphemeralFixtureKeys('classical');
 const config={trusted,simulatorTrusted:executor.trusted.ed25519,policy};
 const journal=openTreasuryJournal(join(dir,'source-'+(++step)+'.json'),scope,{...config,simulatorKey:executor.signing.ed25519});
 const plan=journal.reconcile({statementId:'TEST-1',currency,allocationBps:1250,rows:[{sourceId:'MOCK-1',amountMinor:2000}]});
 const hash=treasuryPlanHash(plan);
 const approved=journal.approve(plan.planId,{reviewer:'Audit fixture operator',note:'synthetic only',planHash:hash});
 let buyback;
 if(handoff){
  const req=journal.walletRequest(plan.planId);
  buyback=journal.acceptWalletResponse(plan.planId,signWalletHandoff(req,{expectedRequestId:req.requestId,signing}));
 }else buyback=journal.buyback(plan.planId,signTreasuryApproval(approved,signing));
 journal.burn(plan.planId,buyback);
 const proof=handoff?journal.proofWithHandoff(plan.planId):{proof:journal.proof(plan.planId)};
 const files=makeTreasuryArchiveFiles(proof.proof,{...config,expectedPlanHash:hash,handoff:proof.handoff});
 return {proof:files.proof.toString('utf8'),trust:files.trust.toString('utf8'),trustSha256:files.trustSha256,confirm:true,hash};
}
