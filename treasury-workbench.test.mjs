import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {makeServer} from './server.mjs';
import {parseSettlementCsv} from './settlement-intake.mjs';

async function app(t,clock){
 const dir=mkdtempSync(join(tmpdir(),'datcore-workbench-api-'));
 const server=makeServer(join(dir,'db.json'),clock);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});});
 const root='http://127.0.0.1:'+server.address().port;
 const request=async(path,data,status=200,headers={})=>{
  const res=await fetch(root+path,data===undefined?{}:{method:'POST',
   body:typeof data==='string'?data:JSON.stringify(data),headers:{'Content-Type':'application/json',...headers}});
  const result=await res.json();
  assert.equal(res.status,status,JSON.stringify(result));
  return result;
 };
 return {root,request,w:(action,data,status)=>request('/api/treasury/'+action,data,status)};
}
async function seed(request,{sourceId='FIXTURE-USD',currency='USD',amountMinor=2000}={}){
 const draft=await request('/api/drafts',{candidateId:'demo',region:'ZZ-DEMO',lang:'en',medium:'web'});
 await request('/api/submit',{draftId:draft.id,submit:true});
 await request('/api/review',{draftId:draft.id,decision:'承認',reviewer:'Fixture reviewer',note:'Fixture'});
 const b={draftId:draft.id,sourceId,kind:'購入',evidence:'Fixture only'};
 for(const stage of ['発生','承認','入金'])await request('/api/outcomes',{...b,stage,...(stage==='入金'?{amountMinor,currency}:{})});
 return draft;
}
const statement={statementId:'STATEMENT-1',currency:'USD',allocationBps:1250,policy:'classical',csv:'sourceId,amountMinor\nFIXTURE-USD,2000'};
const actor={reviewer:'Fixture reviewer',reason:'Reviewed the synthetic plan',confirm:true};
async function create(w,config=statement){
 const preview=await w('preview',config);
 assert.equal(preview.canPrepare,true);
 return w('create',{...config,previewHash:preview.previewHash,confirm:true});
}
test('settlement CSV rejects malformed rows, non-integer amounts and arbitrary formulas',()=>{
 assert.deepEqual(parseSettlementCsv('\ufeffsourceId,amountMinor\r\nABC-1,2000\r\n'),[{sourceId:'ABC-1',amountMinor:2000}]);
 for(const bad of ['id,total\na,2','sourceId,amountMinor\n=FORMULA,12','sourceId,amountMinor\na,0','sourceId,amountMinor\na,1.2','sourceId,amountMinor\na,9007199254740992','sourceId,amountMinor\na,2,USD'])
  assert.throws(()=>parseSettlementCsv(bad));
});
test('workbench diagnoses each settlement mismatch and never reserves a partial batch',async t=>{
 const {request,w}=await app(t);
 await seed(request);
 await seed(request,{sourceId:'FIXTURE-JPY',currency:'JPY',amountMinor:3000});
 const viewed=await w('preview',{...statement,csv:'sourceId,amountMinor\nFIXTURE-USD,2000\nFIXTURE-USD,2000\nFIXTURE-JPY,3000\nMISSING,100\nFIXTURE-JPY,234'});
 assert.deepEqual(viewed.lines.map(l=>l.problem),[null,'duplicate','currency-mismatch','not-settled','duplicate']);
 assert.equal(viewed.canPrepare,false);
 assert.equal(viewed.matchedMinor,'2000');
 const bad=await w('preview',{...statement,csv:'sourceId,amountMinor\nFIXTURE-USD,1999'});
 assert.equal(bad.lines[0].problem,'amount-mismatch');
 await w('create',{...statement,previewHash:viewed.previewHash,confirm:true},409);
 const status=await w('status');
 assert.equal(status.cases.length,0);
 assert.equal(status.settled.rows.every(r=>!r.reserved),true);
});
test('approvals, explicit signature acceptance and burn produce an independently verified browser-transport archive',async t=>{
 const {request,w,root}=await app(t);
 const html=await (await fetch(root+'/treasury')).text();
 assert.match(html,/入金照合とDAT模擬執行/);
 assert.match(await (await fetch(root+'/treasury.js')).text(),/proof-verify/);
 await seed(request);
 const made=await create(w);
 assert.equal(made.plan.budgetMinor,'250');
 const caseId=made.case.id;
 await w('create',{...statement,confirm:true},409);
 await w('approve',{caseId,planHash:made.planHash},400);
 await w('approve',{caseId,...actor,planHash:'wrong'},409);
 await w('approve',{caseId,...actor,planHash:made.planHash});
 const req=await w('request',{caseId});
 const token=req.request.id;
 await w('sign',{caseId,requestId:token},409);
 const signed=await w('sign',{caseId,requestId:token,confirm:true});
 assert.deepEqual((await w('sign',{caseId,requestId:token,confirm:true})).attachment,signed.attachment);
 await w('burn',{caseId,confirm:true},409);
 await w('accept',{caseId,response:signed.attachment},400);
 const bought=await w('accept',{caseId,response:signed.attachment,confirm:true});
 await w('accept',{caseId,response:signed.attachment,confirm:true},409);
 await w('burn',{caseId,confirm:true,buybackExecutionId:'different'},409);
 const result=await w('burn',{caseId,confirm:true,buybackExecutionId:bought.results.buyback.executionId});
 assert.equal(result.results.burn.mockDatUnits,'750');
 assert.deepEqual(result.timeline.map(e=>e.action),['create','approve','request','sign','accept','burn']);
 const archive=await w('archive',{caseId});
 assert.doesNotMatch(archive.trust+archive.proof,/PRIVATE KEY|signingKey/);
 const verified=await w('verify',archive);
 assert.equal(verified.walletHandoffVerified,true);
 assert.equal(verified.onChain,false);
 await w('verify',{...archive,trustSha256:'a'.repeat(64)},400);
 await w('discard',{caseId},400);
 await w('discard',{caseId,confirm:true});
 assert.equal((await w('status')).settled.rows[0].reserved,false);
 await w('inspect',{caseId},404);
});
test('cancelled requests cannot be accepted, reissue is explicit and stale cases release their fixture rows',async t=>{
 let time=Date.UTC(2026,11,8);
 const {request,w}=await app(t,()=>new Date(time));
 await seed(request);
 const made=await create(w),caseId=made.case.id;
 await w('approve',{caseId,...actor,planHash:made.planHash});
 const initial=await w('request',{caseId});
 const sign=async id=>(await w('sign',{caseId,requestId:id,confirm:true})).attachment;
 const old=await sign(initial.request.id);
 await w('cancel',{caseId,requestId:initial.request.id,...actor});
 await w('accept',{caseId,confirm:true,response:old},409);
 const renewed=await w('renew',{caseId,requestId:initial.request.id,...actor});
 assert.equal(renewed.request.generation,2);
 await w('accept',{caseId,confirm:true,response:old},409);
 time+=15*60*1000;
 assert.equal((await w('inspect',{caseId})).request.status,'expired');
 await w('sign',{caseId,requestId:renewed.request.id,confirm:true},409);
 time+=45*60*1000;
 assert.equal((await w('status')).settled.rows[0].reserved,false);
 assert.equal((await w('status')).cases.length,0);
});
test('workbench restricts non-local origins and malformed UTF-8 bodies',async t=>{
 const {request,root}=await app(t);
 await request('/api/treasury/preview',statement,403,{Origin:'https://other.invalid'});
 const result=await fetch(root+'/api/treasury/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:Buffer.from([0x7b,0xff,0x7d])});
 assert.equal(result.status,400);
 assert.match((await result.json()).error,/UTF-8/);
});

test('changing preview inputs or racing use of a simulated source leaves only one case',async t=>{
 const {request,w}=await app(t);
 await seed(request);
 const preview=await w('preview',statement);
 await w('create',{...statement,allocationBps:9900,previewHash:preview.previewHash,confirm:true},409);
 const second={...statement,statementId:'STATEMENT-2'};
 const compare=await w('preview',second);
 await w('create',{...statement,previewHash:preview.previewHash,confirm:true});
 await w('create',{...second,previewHash:compare.previewHash,confirm:true},409);
 const report=await request('/api/operations');
 assert.equal(report.overall.currencies.USD.minor,'2000');
 assert.equal((await w('status')).cases.length,1);
});
