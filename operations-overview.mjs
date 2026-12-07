import {settledFixtureOutcomes} from './dat-treasury-fixture.mjs';
import {queueView} from './dot-queue.mjs';
import {lanes,coordinatorView} from './dots-coordinator.mjs';

const isoTime=value=>typeof value==='string'?Date.parse(value):NaN;
const elapsed=(date,at)=>Number.isFinite(date)&&date<=at?Math.floor((at-date)/3600000):null;
const age=()=>({under24h:0,from24hTo7d:0,over7d:0,unknown:0});
const tally=(object,hours)=>{
 object[hours===null?'unknown':hours<24?'under24h':hours<168?'from24hTo7d':'over7d']++;
};
const newGroup=id=>({id,total:0,approvalPending:age(),paymentPending:age(),settled:0,currencies:{}});
const reportGroups=()=>new Map([...lanes.map(row=>[row.id,newGroup(row.id)]),['manual',newGroup('manual')]]);
export function operationsOverview(state,clock=new Date()){
 const at=clock.getTime(), groups=reportGroups(), overall=newGroup('all');
 const drafts=new Map(state.drafts.filter(d=>d.candidateId==='demo'&&d.region==='ZZ-DEMO'&&d.medium==='web'&&d.status==='模擬承認済み').map(d=>[d.id,d]));
 const settlements=settledFixtureOutcomes(state),seen=new Set();
 for(const o of state.outcomes){
  const d=drafts.get(o.draftId);
  if(!d||o.candidateId!==d.candidateId||seen.has(o.sourceId))continue;
  const occurred=o.events.find(e=>e.stage==='発生');
  if(!occurred)continue;
  seen.add(o.sourceId);
  const approved=o.events.find(e=>e.stage==='承認');
  const payment=approved?settlements.get(o.sourceId):undefined;
  const pair=[overall,groups.get(d.dot?.laneId)??groups.get('manual')];
  for(const record of pair){
   record.total++;
   if(payment){
    record.settled++;
    const currency=record.currencies[payment.currency]??{settled:0,minor:'0'};
    currency.settled++;
    currency.minor=(BigInt(currency.minor)+BigInt(payment.amountMinor)).toString();
    record.currencies[payment.currency]=currency;
   }else if(approved)tally(record.paymentPending,elapsed(isoTime(approved.at),at));
   else tally(record.approvalPending,elapsed(isoTime(occurred.at),at));
  }
 }
 const queue=queueView(state,coordinatorView(state).lanes,at);
 return {fixture:true,onChain:false,asOf:clock.toISOString(),overall,lanes:[...groups.values()],
  queue:{...queue.counts,everReleased:state.dotJobs.filter(job=>job.lastReleasedAt).length,
   retried:state.dotJobs.filter(job=>job.attempts>1).length}};
}
export function operationsCsv(report){
 const lines=[['用途','経路','系列','通貨','件数','金額最小単位','基準UTC']];
 const append=(id,metric,currency,count,minor='')=>lines.push(['模擬',id,metric,currency,count,minor,report.asOf]);
 for(const r of [report.overall,...report.lanes]){
  append(r.id,'発生合計','',r.total);
  for(const [label,buckets] of [['承認待ち',r.approvalPending],['入金待ち',r.paymentPending]])
   for(const [bucket,n] of Object.entries(buckets))append(r.id,label+'_'+bucket,'',n);
  for(const [currency,v] of Object.entries(r.currencies).sort(([a],[b])=>a.localeCompare(b)))
   append(r.id,'入金済み',currency,v.settled,v.minor);
 }
 for(const [key,n] of Object.entries(report.queue))append('dots','キュー_'+key,'',n);
 return '\uFEFF'+lines.map(columns=>columns.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
