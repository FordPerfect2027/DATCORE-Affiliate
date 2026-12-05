import {summarizeAffiliate} from './wallet-bridge.mjs';

const kinds=['購入','申込み'];
const backlog=counts=>({
 approvalPending:counts['発生']-counts['承認'],
 paymentPending:counts['承認']-counts['入金']
});

export function summarizeAffiliateFunnel(state){
 return {
  schema:'datcore-affiliate-fixture-funnel-v1',
  fixture:true,
  kinds:kinds.map(kind=>{
   const result=summarizeAffiliate({drafts:state.drafts,outcomes:state.outcomes.filter(o=>o.kind===kind)});
   return {kind,outcomes:result.outcomes,...backlog(result.outcomes),
    groups:result.groups.map(group=>({...group,...backlog(group.outcomes)}))};
  })
 };
}
