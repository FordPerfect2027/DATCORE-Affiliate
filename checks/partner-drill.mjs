import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {makeServer} from '../server.mjs';

const dir=mkdtempSync(join(tmpdir(),'datcore-partner-drill-'));
const clock=()=>new Date('2026-12-08T03:00:00.000Z');
const server=makeServer(join(dir,'fixture.json'),clock);
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const root='http://127.0.0.1:'+server.address().port;
 const api=async(path,body)=>{
  const r=await fetch(root+'/api/'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await r.json();assert.ok(r.ok,JSON.stringify(result));return result;
 };
 const reviewer='Drill fixture reviewer',reason='Synthetic review';
 const draft=await api('drafts',{candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:'en'});
 await api('submit',{draftId:draft.id,submit:true});
 await api('review',{draftId:draft.id,decision:'承認',reviewer,note:reason});
 const batches=[];
 for(const provider of ['atlas-fixture','mosaic-fixture']){
  const atlas=provider==='atlas-fixture';
  const types=atlas?['created','approved','settled']:['conversion','validated','remitted'];
  const campaign='DRILL',batchId='BATCH-1';
  await api('partners/bind',{provider,campaign,draftId:draft.id,confirm:true});
  const events=Array.from({length:33},(_,n)=>types.map((type,m)=>({
   eventId:'EVENT-'+n+'-'+m,conversionId:'CONVERSION-'+n,type,kind:'purchase',occurredAt:clock().toISOString(),
   ...(m===2?{currency:'USD',amount:atlas?'2000':'20.00'}:{})
  }))).flat().reverse();
  const packet={schema:'datcore-fixture-partner-feed-v1',fixture:true,provider,campaign,batchId,events};
  const preflight=await api('partners/preview',{packet});
  assert.equal(preflight.batch.inserted,99);
  await api('partners/apply',{packet,previewToken:preflight.permit.token,confirm:true});
  assert.equal((await api('partners/preview',{packet})).replayed,true);
  batches.push({provider,batchId});
 }
 const report=await api('partners/integrity');
 assert.deepEqual(report.checked,{batches:2,events:198,outcomes:66});
 assert.equal(report.verified,true);
 const statement=await api('partners/consolidate',{batches,currency:'USD'});
 assert.equal(statement.count,66);
 const terms={...statement,allocationBps:1250};
 const preview=await api('treasury/preview',terms);
 assert.equal(preview.previewBudgetMinor,'16500');
 const created=await api('treasury/create',{...terms,policy:'classical',previewHash:preview.previewHash,confirm:true});
 const caseId=created.case.id;
 await api('treasury/approve',{caseId,reviewer,reason,planHash:created.planHash,confirm:true});
 const {request}=await api('treasury/request',{caseId});
 const {attachment:response}=await api('treasury/sign',{caseId,requestId:request.id,confirm:true});
 const bought=await api('treasury/accept',{caseId,response,confirm:true});
 await api('treasury/burn',{caseId,buybackExecutionId:bought.results.buyback.executionId,confirm:true});
 const archive=await api('treasury/archive',{caseId});
 const registered=await api('audit/register',{...archive,confirm:true});
 assert.equal(registered.record.spentMinor,'16500');
 const result=await api('recovery/receipt',{planHash:registered.record.planHash});
 assert.equal(result.result.verified,true);
 const daily=await api('operations/daily');
 assert.equal(daily.days.at(-1).activity.paid,66);
 assert.equal(daily.days.at(-1).payments.USD.amountMinor,'132000');
 console.log(JSON.stringify({fixture:true,onChain:false,providers:batches.length,importedEvents:report.checked.events,
  mockSettlements:statement.count,matchedCurrency:statement.currency,matchedMinor:statement.totalMinor,
  simulatedBudgetMinor:registered.record.spentMinor,receiptVerified:result.result.verified},null,2));
}finally{
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 rmSync(dir,{force:true,recursive:true});
}
