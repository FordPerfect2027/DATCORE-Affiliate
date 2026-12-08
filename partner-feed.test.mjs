import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {makeServer} from './server.mjs';
import {feedSourceId,normalizePartnerPacket} from './partner-feed.mjs';
const t0=Date.parse('2026-12-08T03:00:00.000Z');
const now=new Date(t0);
const timestamp=seconds=>new Date(t0-seconds*1000).toISOString();
const actors={reviewer:'Fixture reviewer',note:'Fixture only'};
const packet=(provider='atlas-fixture',patch={})=>{
 const atlas=provider==='atlas-fixture';
 const types=atlas?['created','approved','settled']:['conversion','validated','remitted'];
 return {schema:'datcore-fixture-partner-feed-v1',fixture:true,provider,campaign:'DEMO-1',batchId:'F-BATCH-1',
  events:types.map((type,index)=>({eventId:'E-'+index,conversionId:'CONV-1',type,kind:'purchase',occurredAt:timestamp(180-index*60),
   ...(index===2?{currency:'USD',amount:atlas?'2000':'20.00'}:{})})),...patch};
};
async function app(t,clock=()=>now){
 const dir=mkdtempSync(join(tmpdir(),'datcore-partner-test-')),file=join(dir,'mvp.json');
 let current;
 t.after(async()=>{if(current)await current.close();rmSync(dir,{recursive:true,force:true});});
 const open=async()=>{
  const server=makeServer(file,clock);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const call=async(path,data,status=200,headers={})=>{
   const req=await fetch(url+'/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
   const out=await req.json();
   assert.equal(req.status,status,JSON.stringify(out));return out;
  };
  current={url,call,file,async close(){await new Promise(resolve=>server.close(resolve));current=undefined;}};
  return current;
 };
 return {...await open(),open};
}
async function makeDraft(call,approve=true){
 const draft=await call('drafts',{candidateId:'demo',region:'ZZ-DEMO',lang:'en',medium:'web'});
 if(approve){
  await call('submit',{draftId:draft.id,submit:true});
  await call('review',{draftId:draft.id,decision:'承認',...actors});
 }
 return draft.id;
}
const binding=(draftId,provider='atlas-fixture')=>({provider,campaign:'DEMO-1',draftId,confirm:true});

test('provider adapters normalize equivalent exact amounts without floating point or unknown fields',()=>{
 for(const provider of ['atlas-fixture','mosaic-fixture']){
  const out=normalizePartnerPacket(packet(provider),now);
  assert.equal(out.events.at(-1).amountMinor,2000);
  assert.equal(out.events[0].stage,'発生');
 }
 const jpy=packet('mosaic-fixture');Object.assign(jpy.events[2],{currency:'JPY',amount:'2000'});
 assert.equal(normalizePartnerPacket(jpy,now).events[2].amountMinor,2000);
 for(const invalid of ['20.0','2e1','0.00','-1.00','01.00','90071992547410.00']){
  const data=packet('mosaic-fixture');data.events[2].amount=invalid;
  assert.throws(()=>normalizePartnerPacket(data,now),{status:400});
 }
 for(const change of [
  p=>p.fixture=false,p=>p.events[0].customerEmail='not-allowed',p=>p.events[1].eventId='E-0',
  p=>p.events[0].occurredAt=new Date(t0+1).toISOString(),p=>p.events[0].occurredAt='2026-12-08',
  p=>p.events[2].amount=2000,p=>p.events[0].type='settled',p=>p.events[0].type=['created'],p=>p.events[0].kind=['purchase']
 ]){
  const data=packet();change(data);assert.throws(()=>normalizePartnerPacket(data,now),{status:400});
 }
});
test('explicit fixture binding, data preview, reordering and restart preserve idempotence and a settlement handoff',async t=>{
 const {call,open,close}=await app(t);
 const raw=packet();
 await call('partners/preview',{packet:raw},409);
 const pending=await makeDraft(call,false);
 await call('partners/bind',binding(pending),409);
 const active=await makeDraft(call);
 await call('partners/bind',{...binding(active),confirm:false},400);
 await call('partners/bind',binding(active));
 assert.equal((await call('partners/bind',binding(active))).replayed,true);
 await call('partners/bind',binding(await makeDraft(call)),409);
 const preview=await call('partners/preview',{packet:raw});
 assert.equal(preview.batch.inserted,3);
 assert.equal((await call('state')).outcomes.length,0);
 await call('partners/apply',{packet:raw,previewToken:preview.permit.token},409);
 const shuffled={...raw,events:[...raw.events].reverse()};
 const committed=await call('partners/apply',{packet:shuffled,previewToken:preview.permit.token,confirm:true});
 assert.equal(committed.committed,true);
 const sourceId=feedSourceId(raw.provider,'CONV-1');
 const current=await call('state');
 assert.equal(current.partnerFeed,undefined);
 assert.deepEqual(current.outcomes[0].events.map(x=>x.at),raw.events.map(x=>x.occurredAt));
 assert.equal(current.outcomes[0].sourceId,sourceId);
 await call('outcomes',{draftId:active,sourceId,stage:'発生',kind:'購入',evidence:'manual'},409);
 const settlement=await call('partners/settlement',{provider:raw.provider,batchId:raw.batchId,currency:'USD'});
 assert.equal(settlement.csv,'sourceId,amountMinor\n'+sourceId+',2000\n');
 const treasury=await call('treasury/preview',{...settlement,allocationBps:1250});
 assert.equal(treasury.previewBudgetMinor,'250');
 assert.equal(treasury.canPrepare,true);
 await close();
 const reopened=await open();
 const already=await reopened.call('partners/preview',{packet:shuffled});
 assert.equal(already.replayed,true);
 const after=await reopened.call('partners');
 assert.equal(after.batches.length,1);
 assert.equal(after.batches[0].countSettled,1);
 assert.equal((await reopened.call('operations/daily')).days.at(-1).activity.paid,1);
});
test('collisions, incorrect stage order and late malformed entries cannot partially write a batch',async t=>{
 const {call,file}=await app(t);
 const d=await makeDraft(call);
 await call('partners/bind',binding(d));
 const baseline=readFileSync(file,'utf8');
 const wrong=packet();wrong.events[2].occurredAt=timestamp(500);
 const invalid=await call('partners/preview',{packet:wrong});
 assert.equal(invalid.rejected,1);
 assert.match(invalid.results[2].error,/逆転/);
 await call('partners/apply',{packet:wrong,confirm:true,previewToken:'not-a-token'},409);
 assert.equal(readFileSync(file,'utf8'),baseline);
 const first=packet();
 const go=await call('partners/preview',{packet:first});
 await call('partners/apply',{packet:first,confirm:true,previewToken:go.permit.token});
 const altered=packet();altered.events[2].amount='2001';
 await call('partners/preview',{packet:altered},409);
 altered.batchId='F-BATCH-2';
 const bad=await call('partners/preview',{packet:altered});
 assert.equal(bad.batch.reused,2);
 assert.equal(bad.rejected,1);
 const repeated=packet('atlas-fixture',{batchId:'F-BATCH-2'});
 const repeatedPreview=await call('partners/preview',{packet:repeated});
 assert.equal(repeatedPreview.batch.reused,3);
 await call('partners/apply',{packet:repeated,confirm:true,previewToken:repeatedPreview.permit.token});
 await call('partners/settlement',{provider:'atlas-fixture',batchId:repeated.batchId,currency:'USD'},404);
 const other=packet('mosaic-fixture');
 await call('partners/bind',binding(d,other.provider));
 const second=await call('partners/preview',{packet:other});
 await call('partners/apply',{packet:other,confirm:true,previewToken:second.permit.token});
 assert.notEqual(feedSourceId(first.provider,'CONV-1'),feedSourceId(other.provider,'CONV-1'));
 assert.equal((await call('state')).outcomes.length,2);
});
test('preview permits expire, bind to revision and block foreign origins',async t=>{
 let at=t0;
 const {call}=await app(t,()=>new Date(at));
 await call('partners/bind',binding(await makeDraft(call)));
 const raw=packet();
 const examine=()=>call('partners/preview',{packet:raw});
 await call('partners/preview',{packet:raw},403,{Origin:'https://foreign.invalid'});
 const one=await examine();
 await makeDraft(call,false);
 await call('partners/apply',{packet:raw,confirm:true,previewToken:one.permit.token},409);
 const two=await examine();at+=5*60*1000;
 await call('partners/apply',{packet:raw,confirm:true,previewToken:two.permit.token},409);
 assert.equal((await call('state')).outcomes.length,0);
});

test('same-currency batch consolidation is deterministic and audit mismatches prevent CSV output',async t=>{
 const {call,open,close,file}=await app(t), d=await makeDraft(call);
 const providers=['atlas-fixture','mosaic-fixture'];
 const batches=[];
 for(const provider of providers){
  await call('partners/bind',binding(d,provider));
  const raw=packet(provider), preview=await call('partners/preview',{packet:raw});
  await call('partners/apply',{packet:raw,previewToken:preview.permit.token,confirm:true});
  batches.push({provider,batchId:raw.batchId});
 }
 const health=await call('partners/integrity');
 assert.deepEqual(health.checked,{batches:2,events:6,outcomes:2});
 assert.equal(health.verified,true);
 const combined=await call('partners/consolidate',{batches,currency:'USD'});
 assert.deepEqual(combined,await call('partners/consolidate',{batches:[...batches].reverse(),currency:'USD'}));
 assert.equal(combined.count,2);
 assert.equal(combined.totalMinor,'4000');
 await call('partners/consolidate',{batches,currency:'JPY'},409);
 await call('partners/consolidate',{batches:[batches[0],batches[0]],currency:'USD'},400);
 assert.equal((await call('treasury/preview',{...combined,allocationBps:1250})).previewBudgetMinor,'500');
 await close();
 const {writeFileSync}=await import('node:fs');
 const values=JSON.parse(readFileSync(file,'utf8'));
 values.outcomes[0].events[2].amountMinor++;
 writeFileSync(file,JSON.stringify(values),'utf8');
 const reopened=await open();
 const corrupt=await reopened.call('partners/integrity');
 assert.equal(corrupt.verified,false);
 assert.ok(corrupt.findings.some(item=>item.code==='outcome-mismatch'));
 await reopened.call('partners/settlement',{...batches[0],currency:'USD'},409);
 await reopened.call('partners/consolidate',{batches,currency:'USD'},409);
});
