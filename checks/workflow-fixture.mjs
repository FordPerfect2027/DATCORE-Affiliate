import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeServer} from '../server.mjs';

export async function collectWorkflowSnapshots(){
 const workspace=mkdtempSync(join(tmpdir(),'datcore-audit-fixture-'));
 const server=makeServer(join(workspace,'fixture.json'));
 async function approved(post,lang){
  const d=await post('drafts',{candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang});
  await post('submit',{draftId:d.id});
  await post('review',{draftId:d.id,reviewer:'Offline fixture reviewer',note:'Synthetic review only',decision:'承認'});
  return d.id;
 }
 try{
  const listening=once(server,'listening');
  server.listen(0,'127.0.0.1');await listening;
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const post=async(path,data)=>{
   const res=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(8000)});
   if(!res.ok)throw Error('FIXTURE_WORKFLOW_FAILED: '+path+' ('+res.status+')');
   return res.json();
  };
  const scope={token:'DAT',chainId:84532,kind:'affiliate.snapshot'};
  const grant=await post('wallet/acceptProposalGrant',{...scope,consent:true});
  const binding={...scope,grantId:grant.id};
  const snapshot=async()=> (await post('wallet/readProposalContext',binding)).snapshot;
  const a=await approved(post,'ja');
  const first={draftId:a,sourceId:'MOCK-WORKFLOW-01',kind:'購入'};
  const event={...first,stage:'発生',evidence:'fixture-purchase'};
  await post('outcomes',event);
  const receipt1=await snapshot();
  assert.equal((await post('outcomes',event)).replayed,true);
  assert.deepEqual(await snapshot(),receipt1);
  await post('outcomes',{...first,stage:'承認',evidence:'fixture-approval'});
  const receipt2=await snapshot();
  await post('outcomes',{...first,stage:'入金',evidence:'fixture-credit',currency:'JPY',amountMinor:100});
  const receipt3=await snapshot();
  const b=await approved(post,'en');
  await post('outcomes',{draftId:b,sourceId:'MOCK-WORKFLOW-02',kind:'申込み',stage:'発生',evidence:'fixture-enrollment'});
  const receipt4=await snapshot();
  await post('wallet/revokeProposalGrant',{grantId:grant.id});
  const results=[receipt1,receipt2,receipt3,receipt4];
  const stages=['発生','承認','入金'];
  assert.deepEqual(results.map(x=>stages.map(s=>x.outcomes[s])),[[1,0,0],[1,1,0],[1,1,1],[2,1,1]]);
  return results;
 }finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(workspace,{recursive:true,force:true});
 }
}
