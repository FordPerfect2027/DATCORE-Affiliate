import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {previewSettlement,listSettledFixtureRows} from './settlement-intake.mjs';
import {createEphemeralFixtureKeys} from './fixture-receipt.mjs';
import {openTreasuryJournal} from './treasury-journal.mjs';
import {treasuryPlanHash} from './treasury-rehearsal.mjs';
import {signWalletHandoff} from './treasury-wallet-handoff.mjs';
import {makeTreasuryArchiveFiles,verifyTreasuryArchiveBytes} from './treasury-proof-archive.mjs';

const caseTtl=60*60*1000,maxCases=12;
export const treasuryActions=Object.freeze(['status','preview','create','inspect','approve','request','cancel','renew','sign','accept','burn','archive','verify','discard']);
const error=(status,message)=>{throw Object.assign(Error(message),{status});};
const check=(ok,status,message)=>{if(!ok)error(status,message);};
const string=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const auditLabels={
 create:'入金照合・計画作成',approve:'模擬承認',request:'署名依頼取得',cancel:'署名依頼取消',renew:'署名依頼再発行',
 sign:'模擬署名',accept:'署名応答受理・模擬買い戻し',burn:'模擬バーン'
};
function keys(policy){
 try{return createEphemeralFixtureKeys(policy);}
 catch(e){if(/key type|unsupported|not supported/i.test(e.message))error(422,'このNode.jsはML-DSA-65に未対応です');throw e;}
}
export function makeTreasuryWorkbench(getState,clock){
 const cases=new Map();
 let directory;
 const config=()=>({fixture:true,onChain:false,caseTtlMs:caseTtl,maxCases});
 const at=()=>clock().getTime();
 function destroy(c){
  rmSync(c.path,{force:true,recursive:true});
  cases.delete(c.id);
 }
 function sweep(){
  const now=at();
  for(const c of cases.values())if(c.expiresAt<=now)destroy(c);
 }
 function shutdown(){
  for(const c of cases.values())destroy(c);
  if(directory){rmSync(directory,{force:true,recursive:true});directory=undefined;}
 }
 const reserved=()=>new Set([...cases.values()].flatMap(c=>c.sourceIds));
 const examine=(c)=>c.journal.inspect(c.planId);
 function summary(c,record=examine(c)){
  return {id:c.id,policy:c.policy,planId:c.planId,statementId:record.plan.statementId,currency:record.plan.currency,
   status:record.stage,expiresAt:new Date(c.expiresAt).toISOString()};
 }
 function present(c){
  const record=examine(c);
  const request=c.request?{
   id:c.request.requestId,generation:c.request.issuance?.generation??1,expiresAt:c.request.expiresAt,
   status:c.revoked?'revoked':record.stage!=='approved'?'accepted':Date.parse(c.request.expiresAt)<=at()?'expired':'current'
  }:null;
  return {...config(),case:summary(c,record),plan:record.plan,planHash:treasuryPlanHash(record.plan),
   approval:record.approval??null,request,timeline:structuredClone(c.timeline),
   results:{buyback:record.buyback?{executionId:record.buyback.executionId,spentMinor:record.buyback.spentMinor,mockDatUnits:record.buyback.receivedDatUnits}:null,
    burn:record.burn?{mockDatUnits:record.burn.burnedDatUnits}:null}};
 }
 const record=(c,action)=>c.timeline.push({action,label:auditLabels[action],at:clock().toISOString()});
 function route(action,input={}){
  sweep();
  if(action==='status')return {...config(),cases:[...cases.values()].map(c=>summary(c)),settled:listSettledFixtureRows(getState(),reserved())};
  if(action==='verify'){
   check(typeof input.trust==='string'&&typeof input.proof==='string',400,'検証ファイルを指定してください');
   try{return verifyTreasuryArchiveBytes(Buffer.from(input.trust,'utf8'),Buffer.from(input.proof,'utf8'),input.trustSha256);}
   catch(e){error(400,e.message);}
  }
  if(action==='preview')return previewSettlement(getState(),input,reserved());
  if(action==='create'){
   check(input.confirm===true,400,'模擬計画の作成を確認してください');
   check(['classical','dual-required'].includes(input.policy),400,'署名方式を選んでください');
   check(cases.size<maxCases,429,'模擬案件の上限です。不要な案件を破棄してください');
   check(![...cases.values()].some(c=>c.statementId===input.statementId),409,'有効な案件がすでに同じ明細IDを使っています');
   const state=getState(), preview=previewSettlement(state,input,reserved());
   check(preview.canPrepare&&preview.previewHash===input.previewHash,409,'照合結果が変わりました。再照合してください');
   const wallet=keys(input.policy), executor=keys('classical');
   directory??=mkdtempSync(join(tmpdir(),'datcore-workbench-'));
   const id=randomUUID(), path=join(directory,id);
   const trust={trusted:wallet.trusted,simulatorTrusted:executor.trusted.ed25519,policy:input.policy};
   const sourceIds=preview.statement.rows.map(row=>row.sourceId);
   const selectedIds=new Set(sourceIds);
   const outcomes=state.outcomes.filter(row=>row.candidateId==='demo'&&selectedIds.has(row.sourceId));
   const drafts=new Set(outcomes.map(row=>row.draftId));
   const snapshot={outcomes,drafts:state.drafts.filter(row=>drafts.has(row.id))};
   const journal=openTreasuryJournal(join(path,'journal.json'),snapshot,{...trust,simulatorKey:executor.signing.ed25519,clock});
   let plan;
   try{plan=journal.reconcile(preview.statement);}
   catch(e){rmSync(path,{force:true,recursive:true});throw e;}
   const c={statementId:plan.statementId,id,path,planId:plan.planId,policy:input.policy,journal,trust,signing:wallet.signing,timeline:[],
    sourceIds,expiresAt:at()+caseTtl};
   cases.set(id,c);
   record(c,action);
   return present(c);
  }
  const c=cases.get(input.caseId);
  check(c,404,'模擬案件が見つかりません。期限切れの場合は作り直してください');
  if(action==='inspect')return present(c);
  if(action==='discard'){
   check(input.confirm===true,400,'模擬案件の破棄を確認してください');
   destroy(c);
   return {...config(),discarded:true};
  }
  if(action==='archive'){
   const {proof,handoff}=c.journal.proofWithHandoff(c.planId);
   const files=makeTreasuryArchiveFiles(proof,{...c.trust,expectedPlanHash:treasuryPlanHash(proof.plan),handoff});
   return {...config(),trustSha256:files.trustSha256,trust:files.trust.toString('utf8'),proof:files.proof.toString('utf8')};
  }
  let attachment;
  if(action==='approve'){
   check(input.confirm===true&&string(input.reviewer,140)&&string(input.reason,600),400,'模擬承認には確認と担当者・理由が必要です');
   c.journal.approve(c.planId,{reviewer:input.reviewer,note:input.reason,planHash:input.planHash});
  }else if(action==='request'){
   const request=c.journal.walletRequest(c.planId);
   if(at()>=Date.parse(request.expiresAt)){
    c.request=request;
    return present(c);
   }
   if(c.request?.requestId===request.requestId)return {...present(c),attachment:request};
   c.request=request;
   c.revoked=false;
   attachment=structuredClone(request);
  }else if(action==='cancel'||action==='renew'){
   check(input.confirm===true&&string(input.reviewer,140)&&string(input.reason,600),400,'担当者・理由・明示確認が必要です');
   const decision={requestId:input.requestId,reviewer:input.reviewer,reason:input.reason};
   if(action==='cancel'){
    c.journal.cancelWalletRequest(c.planId,decision);
    c.revoked=true;
   }else{
    c.request=c.journal.renewWalletRequest(c.planId,decision);
    c.revoked=false;
    attachment=structuredClone(c.request);
   }
  }else if(action==='sign'){
   check(input.confirm===true&&c.request&&input.requestId===c.request.requestId&&!c.revoked,409,'現在の署名依頼を明示確認してください');
   c.journal.walletRequest(c.planId);
   if(c.signedRequestId===input.requestId&&c.signedResponse&&at()<Date.parse(c.request.expiresAt))return {...present(c),attachment:structuredClone(c.signedResponse)};
   attachment=signWalletHandoff(c.request,{expectedRequestId:input.requestId,signing:c.signing,clock});
   c.signedRequestId=input.requestId;
   c.signedResponse=structuredClone(attachment);
  }else if(action==='accept'){
   check(input.confirm===true&&input.response&&typeof input.response==='object'&&!Array.isArray(input.response),400,'署名応答と受理の確認が必要です');
   c.journal.acceptWalletResponse(c.planId,input.response);
  }else if(action==='burn'){
   const record=examine(c);
   check(input.confirm===true&&record.buyback?.executionId&&input.buybackExecutionId===record.buyback.executionId,409,'模擬買い戻し結果とバーンの確認が必要です');
   c.journal.burn(c.planId,record.buyback);
  }else error(404,'機能はありません');
  record(c,action);
  return {...present(c),...(attachment?{attachment}:{})};
 }
 return {route(action,input){
  try{return route(action,input);}
  catch(e){
   if(e.status)throw e;
   if(/^[A-Z0-9_]+$/.test(e.message))error(409,e.message);
   throw e;
  }
 },close:shutdown};
}
