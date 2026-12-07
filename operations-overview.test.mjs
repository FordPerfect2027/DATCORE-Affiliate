import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operationsOverview,operationsCsv} from './operations-overview.mjs';
import {claimDot,completeDot,releaseDot} from './dot-queue.mjs';
import {runDot} from './public/fixture-dot.js';

const stamp=Date.UTC(2026,11,8), time=h=>new Date(stamp+h*3_600_000).toISOString();
const draft=(id,laneId)=>({id,candidateId:'demo',region:'ZZ-DEMO',medium:'web',status:'模擬承認済み',dot:laneId?{laneId}:undefined});
const outcome=(sourceId,draftId,events)=>({sourceId,candidateId:'demo',draftId,events});
const stage=(name,h)=>({stage:name,at:time(h)});
test('daily operations aggregate fixture rows once, use each pending stage age, and keep amounts separate by currency',()=>{
 const data={drafts:[draft('a','affiliate-ja'),draft('b','fee-pt-BR'),draft('c'),{...draft('other'),region:'JP'}],dotJobs:[],
  outcomes:[outcome('1','a',[stage('発生',-25)]),outcome('1','a',[stage('発生',-25)]),
   outcome('2','b',[stage('発生',-200),stage('承認',-168)]),
   outcome('3','b',[stage('発生',-100),stage('承認',-15),{...stage('入金',-5),currency:'JPY',amountMinor:31}]),
   outcome('4','c',[stage('発生',-1),stage('承認',-1),{...stage('入金',0),currency:'USD',amountMinor:400}]),
   outcome('5','c',[{stage:'発生',at:'invalid'}]),outcome('no','other',[stage('発生',0)])]};
 const report=operationsOverview(data,new Date(stamp));
 assert.equal(report.overall.total,5);
 assert.equal(report.overall.approvalPending.from24hTo7d,1);
 assert.equal(report.overall.approvalPending.unknown,1);
 assert.equal(report.overall.paymentPending.over7d,1);
 assert.deepEqual(report.overall.currencies,{JPY:{settled:1,minor:'31'},USD:{settled:1,minor:'400'}});
 assert.equal(report.lanes.find(r=>r.id==='fee-pt-BR').total,2);
 assert.match(operationsCsv(report),/"模擬","all","入金済み","JPY","1","31"/);
 assert.doesNotMatch(operationsCsv(report),/0x|invalid|other/);
});
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const make=()=>({drafts:[],dotJobs:[{id:'job',laneId:'affiliate-ja',model:'affiliate',roundId:'round',attempts:0,
 key:{candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:'ja'}}]});
const lanes=[{id:'affiliate-ja',priority:'normal'}];
test('authenticated release frees the lease immediately and the stale worker cannot finish after reassignment',()=>{
 const data=make(), c=claimDot(data,lanes,{workerId:'alpha'},0,fail);
 const old={jobId:'job',workerId:'alpha',token:c.token,body:'old'};
 assert.throws(()=>releaseDot(data,{...old,workerId:'beta'},1,fail),{status:409});
 assert.equal(releaseDot(data,old,2,fail).status,'ready');
 const next=claimDot(data,lanes,{workerId:'beta'},2,fail);
 assert.equal(next.attempt,2);
 assert.throws(()=>completeDot(data,old,3,()=>{},fail),{status:409});
 const completed=completeDot(data,{...old,workerId:'beta',token:next.token,body:'fresh'},3,()=>{},fail);
 assert.ok(completed.draftId);
 assert.equal(data.drafts.length,1);
});
test('fixture worker releases adapter failures without sending the error text',async()=>{
 const sent=[];
 const api=async(action,input)=>{sent.push([action,input]);return {job:{id:'job'},token:'fixture'};};
 await assert.rejects(runDot(api,'alpha',()=>{throw Error('sensitive local error');}),/sensitive local error/);
 assert.deepEqual(sent,[['dots/claim',{workerId:'alpha'}],['dots/release',{jobId:'job',workerId:'alpha',token:'fixture'}]]);
});

test('lease heartbeats are bounded and do not revive an expired lease',async()=>{
 const {renewDot}=await import('./dot-queue.mjs');
 const data=make(), c=claimDot(data,lanes,{workerId:'a'},0,fail);
 const lease={jobId:'job',workerId:'a',token:c.token};
 assert.throws(()=>renewDot(data,{...lease,workerId:'b'},1,fail),{status:409});
 assert.equal(renewDot(data,lease,1,fail).expiresAt,60_000);
 assert.equal(renewDot(data,lease,2,fail).expiresAt,90_000);
 assert.throws(()=>renewDot(data,lease,3,fail),{status:409});
 assert.throws(()=>renewDot(data,lease,90_000,fail),{status:409});
 assert.equal(claimDot(data,lanes,{workerId:'b'},90_000,fail).attempt,2);
});
test('bounded drain stops at an empty queue and refuses an excessive batch',async()=>{
 const {drainDots}=await import('./public/fixture-dot.js');
 let tasks=2, completed=0;
 const api=async action=>{
  if(action==='dots/claim')return tasks-- >0?{job:{id:'job-'+tasks},token:'fixture'}:{job:null};
  return {draftId:'result-'+(++completed)};
 };
 const result=await drainDots(api,'a',4,()=> 'mock');
 assert.equal(result.completed,2);
 assert.equal(result.idle,true);
 await assert.rejects(drainDots(api,'a',26),/1〜25/);
});
