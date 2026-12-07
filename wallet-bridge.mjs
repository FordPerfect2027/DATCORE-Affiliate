import {randomUUID} from 'node:crypto';
import {createFixtureReader} from './threecore-fixture.mjs';
import {previewDatTreasury} from './dat-treasury-fixture.mjs';
export const PROFILE=Object.freeze({mode:'mock-read-only',network:'Base Sepolia (fixture)',chainId:84532,signatureProvider:null,transactionProvider:null});
const tokens=new Set(['DAT','EMA','CAWELON']);
const scopes=new Set(['token.balance','affiliate.snapshot','dat.buyback.preview']);
const stages=['発生','承認','入金'];
const emptyCounts=()=>Object.fromEntries(stages.map(s=>[s,0]));

export function summarizeAffiliate(state){
 const drafts=new Map(state.drafts.map(d=>[d.id,d]));
 const totals=emptyCounts(), groups=new Map();
 for(const outcome of state.outcomes){
  const draft=drafts.get(outcome.draftId);
  if(!draft||draft.candidateId!==outcome.candidateId||draft.candidateId!=='demo'||draft.status!=='模擬承認済み')continue;
  const {region,medium,lang}=draft;
  const key=JSON.stringify([region,medium,lang]);
  if(!groups.has(key))groups.set(key,{region,medium,lang,outcomes:emptyCounts()});
  const group=groups.get(key);
  const observed=new Set(outcome.events.map(event=>event.stage));
  for(const stage of stages)if(observed.has(stage)){totals[stage]++;group.outcomes[stage]++;}
 }
 return {outcomes:totals,groups:[...groups.values()].sort((a,b)=>a.region.localeCompare(b.region)||a.medium.localeCompare(b.medium)||a.lang.localeCompare(b.lang)),fixture:true};
}

export function makeWalletBridge({clock,fail,getState,readBalance=createFixtureReader()}) {
 const grants=new Map(), ttl=5*60_000, cap=100, maxPending=32;
 let pending=0;
 function revoke(id){
  const entry=grants.get(id);
  if(!entry)return false;
  grants.delete(id);entry.controller.abort();return true;
 }
 function sweep(now){for(const [id,{grant}] of grants)if(grant.expiresAt<=now)revoke(id);}
 function validate(b){
  if(!scopes.has(b.kind)||!tokens.has(b.token)||b.chainId!==PROFILE.chainId)fail(400,'許可できないネットワーク・資産・読み取り種別です');
  if(b.kind!=='token.balance'&&b.token!=='DAT')fail(400,'この読み取りはDATの試作のみです');
  if(b.kind==='dat.buyback.preview'&&(!Number.isInteger(b.allocationBps)||b.allocationBps<0||b.allocationBps>10_000))fail(400,'模擬配分率は0〜10000 bpsです');
 }
 return async function wallet(action,b){
  const now=clock().getTime();sweep(now);
  if(action==='acceptProposalGrant'){
   validate(b);
   if(b.consent!==true)fail(400,'明示的な読み取り許可が必要です');
   if(grants.size>=cap)fail(429,'許可数上限です。失効または解除後に再試行してください');
   const grant={id:randomUUID(),kind:b.kind,token:b.token,chainId:b.chainId,...(b.kind==='dat.buyback.preview'?{allocationBps:b.allocationBps}:{}),expiresAt:now+ttl};
   grants.set(grant.id,{grant,controller:new AbortController()});
   return {...grant,profile:PROFILE};
  }
  if(action==='revokeProposalGrant')return {revoked:revoke(b.grantId)};
  if(action!=='readProposalContext')fail(404,'読み取り機能のみです');
  validate(b);
  const entry=grants.get(b.grantId);
  if(!entry||['kind','token','chainId'].some(k=>b[k]!==entry.grant[k])||(b.kind==='dat.buyback.preview'&&entry.grant.allocationBps!==b.allocationBps))fail(403,'許可範囲外、期限切れ、または解除済みです');
  const isCurrent=()=>{sweep(clock().getTime());return grants.get(b.grantId)===entry;};
  let snapshot;
  if(b.kind==='token.balance'){
   if(pending>=maxPending)fail(429,'読み取りが混み合っています');
   pending++;
   try{
    const balanceRaw=await readBalance({token:b.token,isCurrent,signal:entry.controller.signal});
    if(!isCurrent())fail(403,'読み取りの許可が失効または解除されました');
    if(typeof balanceRaw!=='string'||balanceRaw.length>78||! /^(0|[1-9]\d*)$/.test(balanceRaw)||BigInt(balanceRaw)>=2n**256n)fail(502,'読み取り結果が不正です');
    snapshot={balanceRaw,fixture:true};
   }catch(e){
    if(!isCurrent())fail(403,'読み取りの許可が失効または解除されました');
    if(e.status===502)throw e;
    fail(502,'模擬残高を読み取れませんでした');
   }finally{pending--;}
  }else if(b.kind==='dat.buyback.preview')snapshot=previewDatTreasury(getState(),entry.grant.allocationBps);
  else snapshot=summarizeAffiliate(getState());
  return {profile:PROFILE,token:b.token,kind:b.kind,snapshot};
 };
}
