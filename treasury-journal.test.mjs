import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEphemeralFixtureKeys} from './fixture-receipt.mjs';
import {signTreasuryApproval,treasuryPlanHash,verifyTreasuryProof} from './treasury-rehearsal.mjs';
import {openTreasuryJournal} from './treasury-journal.mjs';

const state={drafts:[{id:'draft',candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み'}],
 outcomes:[{candidateId:'demo',draftId:'draft',sourceId:'MOCK-1',events:[{stage:'発生'},{stage:'承認'},{stage:'入金',currency:'USD',amountMinor:2000}]}]};
const statement={statementId:'statement-1',currency:'USD',allocationBps:1250,rows:[{sourceId:'MOCK-1',amountMinor:2000}]};
const execute=promisify(execFile);
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'datcore-test-journal-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'journal.json');
 const wallet=createEphemeralFixtureKeys('classical');
 const executor=createEphemeralFixtureKeys('classical');
 const options={trusted:wallet.trusted,simulatorTrusted:executor.trusted.ed25519};
 const open=(withExecutor=false)=>openTreasuryJournal(file,state,{...options,...(withExecutor?{simulatorKey:executor.signing.ed25519}:{})});
 return {open,file,options,wallet};
}
const approve=(open,plan)=>open().approve(plan.planId,{reviewer:'Test reviewer',note:'Matched mock statement',planHash:treasuryPlanHash(plan)});
test('treasury resumes in a new process, reads proof without the executor private key, and rejects duplicate stages',async t=>{
 const {open,file,options,wallet}=setup(t),plan=open().reconcile(statement),approval=approve(open,plan);
 assert.deepEqual(open().inspect(plan.planId).approval,approval);
 assert.throws(()=>open().reconcile({...statement,statementId:'new-statement'}),/SETTLEMENT_MISMATCH_OR_USED/);
 const signatures=signTreasuryApproval(approval,wallet.signing);
 const pub=key=>key.export({type:'spki',format:'der'}).toString('base64url');
 const child=`
 import {createPublicKey} from 'node:crypto';
 import {openTreasuryJournal} from ${JSON.stringify(new URL('./treasury-journal.mjs',import.meta.url).href)};
 const [file,fixture,wallet,executor,plan,sigs]=process.argv.slice(1);
 const key=s=>createPublicKey({key:Buffer.from(s,'base64url'),format:'der',type:'spki'});
 try{
  const journal=openTreasuryJournal(file,JSON.parse(fixture),{trusted:{ed25519:key(wallet)},simulatorTrusted:key(executor)});
  console.log(JSON.stringify({receipt:journal.buyback(plan,JSON.parse(sigs))}));
 }catch(e){console.log(JSON.stringify({error:e.message}));}
 `;
 const run=async()=>JSON.parse((await execute(process.execPath,['--input-type=module','-e',child,file,JSON.stringify(state),
  pub(options.trusted.ed25519),pub(options.simulatorTrusted),plan.planId,JSON.stringify(signatures)],{timeout:10000})).stdout);
 const pair=await Promise.all([run(),run()]);
 assert.equal(pair.filter(x=>x.receipt).length,1);
 assert.match(pair.find(x=>x.error).error,/JOURNAL_BUSY_OR_STALE_LOCK|APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 const before=readFileSync(file,'utf8');
 const buyback=open().inspect(plan.planId).buyback;
 assert.equal(buyback.receivedDatUnits,'750');
 assert.throws(()=>open().burn(plan.planId,buyback),/SIMULATOR_KEY_REQUIRED/);
 assert.equal(readFileSync(file,'utf8'),before);
 const burned=open(true).burn(plan.planId,buyback);
 assert.equal(burned.burnedDatUnits,'750');
 const proof=open().proof(plan.planId);
 assert.equal(verifyTreasuryProof(proof,{...options,policy:'classical',expectedPlanHash:treasuryPlanHash(plan)}),true);
 assert.throws(()=>open(true).burn(plan.planId,buyback),/VERIFIED_BUYBACK_REQUIRED/);
 assert.throws(()=>open().buyback(plan.planId,signatures),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 const saved=readFileSync(file,'utf8');
 assert.doesNotMatch(saved,/PRIVATE KEY|simulatorKey/);
 const altered=JSON.parse(saved);
 altered.events.at(-1).attestation='A'.repeat(86);
 const {schema,context,events}=altered;
 altered.head=treasuryPlanHash({schema,context,events});
 writeFileSync(file,JSON.stringify(altered));
 assert.throws(()=>open().proof(plan.planId),/INVALID_SIMULATOR_ATTESTATION/);
});
test('journal rejects corrupted records and changed trust without changing the saved data',t=>{
 const {open,file,options}=setup(t),plan=open().reconcile(statement);
 const before=readFileSync(file,'utf8');
 const newKey=createEphemeralFixtureKeys('classical').trusted;
 assert.throws(()=>openTreasuryJournal(file,state,{...options,trusted:newKey}).inspect(plan.planId),/JOURNAL_CONTEXT_MISMATCH/);
 assert.equal(readFileSync(file,'utf8'),before);
 const corrupted=before.replace('statement-1','statement-2');
 writeFileSync(file,corrupted);
 assert.throws(()=>open().inspect(plan.planId),/JOURNAL_CHECKSUM_MISMATCH/);
 assert.throws(()=>approve(open,plan),/JOURNAL_CHECKSUM_MISMATCH/);
 assert.equal(readFileSync(file,'utf8'),corrupted);
});
