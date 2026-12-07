import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {makeServer} from './server.mjs';
import {openTreasuryAuditStore,parseAuditFilters} from './treasury-audit-store.mjs';
import {createEphemeralFixtureKeys} from './fixture-receipt.mjs';
import {makeTreasuryArchiveFiles} from './treasury-proof-archive.mjs';
import {openTreasuryJournal} from './treasury-journal.mjs';
import {treasuryPlanHash,signTreasuryApproval} from './treasury-rehearsal.mjs';
import {signWalletHandoff} from './treasury-wallet-handoff.mjs';
const root=t=>{const dir=mkdtempSync(join(tmpdir(),'datcore-audit-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
let step=0;
function fixture(dir,{handoff=true,currency='USD',policy='classical'}={}){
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
test('audit persists verified public receipts, ignores repeat submissions and returns original bytes',t=>{
 const dir=root(t), archive=fixture(dir), db=join(dir,'saved');
 const stamp='2026-12-08T00:00:00.000Z';
 const first=openTreasuryAuditStore(db,()=>new Date(stamp));
 assert.throws(()=>first.register({...archive,confirm:false}),{status:400});
 assert.throws(()=>first.register({...archive,trustSha256:'a'.repeat(64)}),{status:400});
 assert.equal(first.list().rows.length,0);
 const created=first.register(archive);
 assert.equal(created.record.walletHandoffVerified,true);
 assert.equal(created.record.recordedAt,stamp);
 assert.equal(created.replayed,false);
 const reopened=openTreasuryAuditStore(db);
 assert.equal(reopened.register(archive).replayed,true);
 assert.equal(reopened.get(archive.hash).record.mockDatUnitsBurned,'750');
 const fetched=reopened.archive(archive.hash);
 assert.equal(fetched.trust,archive.trust);
 assert.equal(fetched.proof,archive.proof);
 assert.throws(()=>reopened.register({...archive,proof:JSON.stringify(JSON.parse(archive.proof))}),{status:409});
 assert.equal(reopened.list().rows.length,1);
 assert.doesNotMatch(readFileSync(join(db,archive.hash+'.json'),'utf8'),/PRIVATE KEY|signingKey/);
});
test('audit filters and paginates receipts, excludes corrupt files, and protects local paths',t=>{
 const dir=root(t), db=join(dir,'saved'), store=openTreasuryAuditStore(db);
 const a=fixture(dir), b=fixture(dir,{currency:'JPY',handoff:false});
 store.register(a);store.register(b);
 const first=store.list(parseAuditFilters('limit=1'));
 const second=store.list(parseAuditFilters('limit=1&cursor='+first.nextCursor));
 assert.equal(new Set([first.rows[0].planHash,second.rows[0].planHash]).size,2);
 assert.equal(store.list(parseAuditFilters('type=proof-only&currency=JPY')).rows[0].planHash,b.hash);
 assert.equal(store.list(parseAuditFilters('type=handoff&currency=JPY')).rows.length,0);
 assert.equal(store.csv(parseAuditFilters('currency=JPY')).includes(a.hash),false);
 assert.throws(()=>parseAuditFilters('currency=all&currency=JPY'),{status:400});
 assert.throws(()=>parseAuditFilters('limit=0'),{status:400});
 assert.throws(()=>store.archive('../other'),{status:400});
 const path=join(db,a.hash+'.json'), text=readFileSync(path,'utf8');
 writeFileSync(path,text.replace('"proofSha256":"','"proofSha256":"bad'));
 assert.equal(store.list().corruptedCount,1);
 assert.throws(()=>store.get(a.hash),{status:409});
});
test('HTTP audit service keeps the original read-only verification separate from persistent registration',async t=>{
 const dir=root(t), file=join(dir,'state.json'), a=fixture(dir);
 async function listen(){
  const server=makeServer(file);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  return {server,url,call:async(path,data,status=200,extra={})=>{
   const response=await fetch(url+'/api/'+path,data?{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json',...extra}}:{});
   const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
  }};
 }
 const server1=await listen();
 try{
  assert.match(await (await fetch(server1.url+'/audit')).text(),/証跡台帳/);
  await server1.call('treasury/verify',a);
  assert.equal((await server1.call('audit')).matching,0);
  await server1.call('audit/register',a,403,{Origin:'https://external.invalid'});
  await server1.call('audit/register',a);
 }finally{await new Promise(resolve=>server1.server.close(resolve));}
 const server2=await listen();
 try{
  assert.equal((await server2.call('audit')).rows[0].planHash,a.hash);
  assert.equal((await server2.call('audit/inspect',{planHash:a.hash})).record.spentMinor,'250');
  const out=await fetch(server2.url+'/api/audit.csv?policy=classical');
  assert.match(out.headers.get('content-disposition'),/datcore-fixture-audit\.csv/);
  assert.match(await out.text(),new RegExp(a.hash));
 }finally{await new Promise(resolve=>server2.server.close(resolve));}
});
