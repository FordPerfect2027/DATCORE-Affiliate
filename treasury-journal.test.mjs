import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEphemeralFixtureKeys} from './fixture-receipt.mjs';
import {signTreasuryApproval,treasuryPlanHash,verifyTreasuryProof} from './treasury-rehearsal.mjs';
import {signWalletHandoff} from './treasury-wallet-handoff.mjs';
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
 const open=(withExecutor=false,clock)=>openTreasuryJournal(file,state,{...options,clock,...(withExecutor?{simulatorKey:executor.signing.ed25519}:{})});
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
 import {signWalletHandoff} from './treasury-wallet-handoff.mjs';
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

test('offline Wallet exchange is bound to the journal plan, expires on import, and cannot be replayed',t=>{
 const {open,file,wallet,options}=setup(t);
 let now=Date.UTC(2026,11,8);
 const clock=()=>new Date(now);
 const entry=()=>open(false,clock);
 const plan=entry().reconcile(statement);
 assert.throws(()=>entry().walletRequest(plan.planId),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 entry().approve(plan.planId,{reviewer:'Test reviewer',note:'Wallet handoff',planHash:treasuryPlanHash(plan)});
 const request=JSON.parse(JSON.stringify(entry().walletRequest(plan.planId)));
 const cfg={expectedRequestId:request.requestId,signing:wallet.signing,clock};
 assert.throws(()=>signWalletHandoff({...request,broadcast:true},cfg),/WALLET_HANDOFF_REQUEST_MISMATCH/);
 assert.throws(()=>signWalletHandoff(request,{...cfg,expectedRequestId:'different'}),/WALLET_HANDOFF_REQUEST_MISMATCH/);
 assert.equal(request.broadcast,false);
 const response=JSON.parse(JSON.stringify(signWalletHandoff(request,cfg)));
 const other=openTreasuryJournal(file+'.other',state,{...options,clock});
 const otherPlan=other.reconcile(statement);
 other.approve(otherPlan.planId,{reviewer:'Test reviewer',note:'Wallet handoff',planHash:treasuryPlanHash(otherPlan)});
 const otherRequest=other.walletRequest(otherPlan.planId);
 const otherResponse=signWalletHandoff(otherRequest,{...cfg,expectedRequestId:otherRequest.requestId});
 const original=readFileSync(file,'utf8');
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,otherResponse),/WALLET_HANDOFF_RESPONSE_MISMATCH/);
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,{...response,requestId:'different'}),/WALLET_HANDOFF_RESPONSE_MISMATCH/);
 const attacker=createEphemeralFixtureKeys('classical');
 const forged=signWalletHandoff(request,{...cfg,signing:attacker.signing});
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,forged),/WALLET_HANDOFF_SIGNATURE_INVALID/);
 now+=15*60*1000;
 assert.throws(()=>signWalletHandoff(request,cfg),/WALLET_HANDOFF_NOT_CURRENT/);
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,response),/WALLET_HANDOFF_NOT_CURRENT/);
 assert.equal(readFileSync(file,'utf8'),original);
 now--;
 const result=entry().acceptWalletResponse(plan.planId,response);
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,response),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
 now+=60_000;
 open(true,clock).burn(plan.planId,result);
 const proof=entry().proof(plan.planId);
 assert.equal(verifyTreasuryProof(proof,{...options,policy:'classical',expectedPlanHash:treasuryPlanHash(plan)}),true);
});

test('dual handoff validates both transport signatures before a simulated buyback',t=>{
 let wallet;
 try{wallet=createEphemeralFixtureKeys('dual-required');}
 catch(e){if(/key type|unsupported|not supported/i.test(e.message)){t.skip('ML-DSA-65 unavailable');return;}throw e;}
 const {file,options}=setup(t);
 const open=()=>openTreasuryJournal(file,state,{...options,policy:'dual-required',trusted:wallet.trusted});
 const plan=open().reconcile(statement);
 approve(open,plan);
 const req=open().walletRequest(plan.planId);
 const response=signWalletHandoff(req,{expectedRequestId:req.requestId,signing:wallet.signing});
 assert.throws(()=>open().acceptWalletResponse(plan.planId,{...response,handoffSignatures:response.handoffSignatures.slice(0,1)}),
  /WALLET_HANDOFF_SIGNATURES_REQUIRED/);
 const res=open().acceptWalletResponse(plan.planId,response);
 assert.equal(res.fixture,true);
});

test('a reviewer can cancel and replace a request without allowing the previous signatures',t=>{
 const {open,file,wallet}=setup(t);
 const plan=open().reconcile(statement);
 approve(open,plan);
 const original=open().walletRequest(plan.planId);
 const sign=req=>signWalletHandoff(req,{expectedRequestId:req.requestId,signing:wallet.signing});
 const signedOriginal=sign(original);
 const meta={requestId:original.requestId,reviewer:'Test reviewer',reason:'Replace the previous request'};
 const before=readFileSync(file,'utf8');
 assert.throws(()=>open().renewWalletRequest(plan.planId,meta),/WALLET_HANDOFF_STILL_CURRENT/);
 assert.throws(()=>open().cancelWalletRequest(plan.planId,{...meta,reason:''}),/WALLET_HANDOFF_REVIEW_REQUIRED/);
 assert.equal(readFileSync(file,'utf8'),before);
 open().cancelWalletRequest(plan.planId,meta);
 assert.throws(()=>open().walletRequest(plan.planId),/WALLET_HANDOFF_REVOKED/);
 assert.throws(()=>open().acceptWalletResponse(plan.planId,signedOriginal),/WALLET_HANDOFF_REVOKED/);
 assert.throws(()=>open().buyback(plan.planId,signedOriginal.approvalSignatures),/WALLET_HANDOFF_REQUIRED/);
 const replacement=open().renewWalletRequest(plan.planId,meta);
 assert.equal(replacement.issuance.generation,2);
 assert.equal(replacement.issuance.priorRequestId,original.requestId);
 assert.notEqual(replacement.requestId,original.requestId);
 assert.deepEqual(open().walletRequest(plan.planId),replacement);
 assert.throws(()=>open().cancelWalletRequest(plan.planId,meta),/WALLET_HANDOFF_REQUEST_MISMATCH/);
 assert.throws(()=>open().acceptWalletResponse(plan.planId,signedOriginal),/WALLET_HANDOFF_RESPONSE_MISMATCH/);
 open().acceptWalletResponse(plan.planId,sign(replacement));
 assert.throws(()=>open().renewWalletRequest(plan.planId,{...meta,requestId:replacement.requestId}),/APPROVAL_AND_UNUSED_PLAN_REQUIRED/);
});

test('expired handoffs can be renewed only by an explicit recorded reviewer decision',t=>{
 const {open,wallet}=setup(t);
 let now=Date.UTC(2026,11,8);
 const clock=()=>new Date(now), entry=()=>open(false,clock);
 const plan=entry().reconcile(statement);
 entry().approve(plan.planId,{reviewer:'Test reviewer',note:'Matched mock statement',planHash:treasuryPlanHash(plan)});
 const old=entry().walletRequest(plan.planId);
 const sign=req=>signWalletHandoff(req,{expectedRequestId:req.requestId,signing:wallet.signing,clock});
 const oldResponse=sign(old);
 now+=15*60*1000;
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,oldResponse),/WALLET_HANDOFF_NOT_CURRENT/);
 const current=entry().renewWalletRequest(plan.planId,{requestId:old.requestId,reviewer:'Second reviewer',reason:'Expired before offline signing'});
 assert.equal(Date.parse(current.expiresAt),now+15*60*1000);
 assert.equal(current.issuance.reviewer,'Second reviewer');
 assert.throws(()=>entry().acceptWalletResponse(plan.planId,oldResponse),/WALLET_HANDOFF_RESPONSE_MISMATCH/);
 assert.equal(entry().acceptWalletResponse(plan.planId,sign(current)).fixture,true);
});
