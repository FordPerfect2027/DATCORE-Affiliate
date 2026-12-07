import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {operationsOverview} from '../operations-overview.mjs';
const count=Number(process.argv[2]??300_000);
if(!Number.isInteger(count)||count<1||count>300_000)throw Error('Use a synthetic row count from 1 to 300000');
const clock=new Date('2026-12-08T00:00:00Z');
const baseline={candidateId:'demo',region:'ZZ-DEMO',lang:'en',medium:'web',status:'模擬承認済み'};
const occurred={stage:'発生',at:'2026-12-01T00:00:00Z'},approved={stage:'承認',at:'2026-12-07T00:00:00Z'};
const paid={stage:'入金',currency:'USD',amountMinor:7,at:'2026-12-07T01:00:00Z'};
const formats=[[occurred],[occurred,approved],[occurred,approved,paid]];
const state={drafts:[{id:'demo',...baseline}],dotJobs:[],outcomes:Array.from({length:count},(_,index)=>({
 candidateId:'demo',draftId:'demo',sourceId:'SYNTHETIC-'+index,events:formats[index%3]
}))};
const start=performance.now(), report=operationsOverview(state,clock), durationMs=Math.round(performance.now()-start);
assert.equal(report.overall.total,count);
assert.equal(report.overall.settled,Math.floor(count/3));
assert.equal(report.overall.approvalPending.over7d,Math.ceil(count/3));
assert.equal(report.overall.paymentPending.from24hTo7d,Math.floor((count+1)/3));
console.log(JSON.stringify({fixture:true,scope:'in-memory aggregation only',rows:count,durationMs,
 settled:report.overall.settled,network:false,persistenceBenchmark:false},null,2));
