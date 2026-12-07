import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyOperations,dailyOperationsCsv,parseDailyQuery} from './operations-daily.mjs';
const at=new Date('2026-12-08T03:00:00Z');
const draft=(id,laneId,region='ZZ-DEMO')=>({id,candidateId:'demo',region,medium:'web',status:'模擬承認済み',dot:{laneId}});
const stage=(stage,at,extra)=>({stage,at,...extra});
const output=(sourceId,draftId,events)=>({sourceId,draftId,events,candidateId:'demo'});
test('Tokyo cohort and daily activity do not conflate events across midnight',()=>{
 const previous=stage('発生','2026-12-07T14:59:59Z'),today=stage('承認','2026-12-07T15:00:00Z');
 const credit=stage('入金','2026-12-08T00:00:00Z',{currency:'USD',amountMinor:250});
 const included=output('x','a',[previous,today,credit]);
 const state={drafts:[draft('a','affiliate-en'),draft('b','unknown'),draft('c','affiliate-en','JP')],
  outcomes:[included,included,output('future','b',[stage('発生','2026-12-08T05:00:00Z')]),
   output('invalid','a',[today,previous]),output('out-of-scope','c',[previous])]};
 const report=dailyOperations(state,at,parseDailyQuery('from=2026-12-07&to=2026-12-08&lane=affiliate-en',at));
 assert.deepEqual(report.days[0].cohort,{occurred:1,approved:1,paid:1});
 assert.deepEqual(report.days[0].activity,{occurred:1,approved:0,paid:0});
 assert.deepEqual(report.days[1].activity,{occurred:0,approved:1,paid:1});
 assert.deepEqual(report.days[1].payments,{USD:{count:1,amountMinor:'250'}});
 assert.equal(report.ignoredInvalid,1);
 assert.equal(report.ignoredDuplicate,1);
 assert.match(dailyOperationsCsv(report),/"2026-12-08","affiliate-en","settled","","","1","USD","250"/);
 const manual=dailyOperations(state,at,parseDailyQuery('lane=manual',at));
 assert.equal(manual.days.at(-1).activity.occurred,0);
});
test('daily range rejects invalid, future or too-long periods and duplicate keys',()=>{
 for(const q of ['from=2026-02-30','to=2026-12-09','from=2026-11-01','lane=hi','lane=all&lane=all','extra=1','from=2026-12-08&to=2026-12-07'])
  assert.throws(()=>parseDailyQuery(q,at),{status:400});
 assert.deepEqual(parseDailyQuery('',at),{from:'2026-12-02',to:'2026-12-08',lane:'all'});
});
