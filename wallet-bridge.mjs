import {randomUUID} from 'node:crypto';
export const PROFILE=Object.freeze({mode:'mock-read-only',network:'Base Sepolia (fixture)',chainId:84532,signatureProvider:null,transactionProvider:null});
const tokens=new Set(['DAT','EMA','CAWELON']);
const fixture=Object.freeze({DAT:'12000000',EMA:'4625000',CAWELON:'252000000000'});
const scopes=new Set(['token.balance','affiliate.snapshot']);
export function makeWalletBridge({clock,fail,getState}) {
 const grants=new Map(), ttl=5*60_000, cap=100;
 function sweep(now){for(const [id,grant] of grants)if(grant.expiresAt<=now)grants.delete(id);}
 function validate(b){
  if(!scopes.has(b.kind)||!tokens.has(b.token)||b.chainId!==PROFILE.chainId)fail(400,'許可できないネットワーク・資産・読み取り種別です');
  if(b.kind==='affiliate.snapshot'&&b.token!=='DAT')fail(400,'成果集計はDATの試作のみです');
 }
 return function wallet(action,b){
  const now=clock().getTime();sweep(now);
  if(action==='acceptProposalGrant'){
   validate(b);
   if(b.consent!==true)fail(400,'明示的な読み取り許可が必要です');
   if(grants.size>=cap)fail(429,'許可数上限です。失効または解除後に再試行してください');
   const grant={id:randomUUID(),kind:b.kind,token:b.token,chainId:b.chainId,expiresAt:now+ttl};
   grants.set(grant.id,grant);
   return {...grant,profile:PROFILE};
  }
  if(action==='revokeProposalGrant')return {revoked:grants.delete(b.grantId)};
  if(action!=='readProposalContext')fail(404,'読み取り機能のみです');
  validate(b);
  const grant=grants.get(b.grantId);
  if(!grant||['kind','token','chainId'].some(k=>b[k]!==grant[k]))fail(403,'許可範囲外、期限切れ、または解除済みです');
  const snapshot=b.kind==='token.balance'?{balanceRaw:fixture[b.token],fixture:true}:{
   outcomes:Object.fromEntries(['発生','承認','入金'].map(stage=>[stage,getState().outcomes.filter(o=>o.events.some(e=>e.stage===stage)).length])),fixture:true
  };
  return {profile:PROFILE,token:b.token,kind:b.kind,snapshot};
 };
}
