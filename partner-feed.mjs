import {createHash,createHmac,timingSafeEqual} from 'node:crypto';

const schema='datcore-fixture-partner-feed-v1';
const providers=Object.freeze({
 'atlas-fixture':{types:{created:'発生',approved:'承認',settled:'入金'},amount:'minor'},
 'mosaic-fixture':{types:{conversion:'発生',validated:'承認',remitted:'入金'},amount:'major'}
});
const kinds={purchase:'購入',signup:'申込み',deal:'成約'};
const stages=['発生','承認','入金'];
const currencies=['JPY','USD','CAD','GBP','BRL','AUD'];
const cap={rows:100,batches:500,events:10000,bindings:100};
const reference=s=>typeof s==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(s);
const stamp=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const check=(ok,status,message)=>{if(!ok)fail(status,message);};
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const digest=value=>createHash('sha256').update(JSON.stringify(value)??'null').digest('hex');
const key=(a,b)=>a+'|'+b;
export const providerIds=Object.freeze(Object.keys(providers));
export const feedSourceId=(provider,conversionId)=>'FEED1-'+digest([provider,conversionId]).slice(0,48);
export const isFeedSourceId=value=>typeof value==='string'&&/^FEED1-/i.test(value.trim());

function normalizeAmount(raw,currency,format){
 check(currencies.includes(currency)&&typeof raw==='string',400,'模擬入金の通貨と文字列の金額を指定してください');
 let text;
 if(format==='minor'){
  check(/^[1-9][0-9]{0,15}$/.test(raw),400,'最小通貨単位の正の整数が必要です');
  text=raw;
 }else if(currency==='JPY'){
  check(/^[1-9][0-9]{0,15}$/.test(raw),400,'JPYの金額に小数は使えません');
  text=raw;
 }else{
  check(/^(?:0|[1-9][0-9]{0,13})\.[0-9]{2}$/.test(raw),400,'金額は小数点以下2桁が必要です');
  text=raw.replace('.','');
 }
 const number=BigInt(text);
 check(number>0n&&number<=BigInt(Number.MAX_SAFE_INTEGER),400,'模擬入金額は正の安全な整数範囲に収めてください');
 return Number(number);
}
export function normalizePartnerPacket(packet,clock){
 check(exact(packet,['schema','fixture','provider','campaign','batchId','events'])&&packet.schema===schema&&
  packet.fixture===true&&providerIds.includes(packet.provider)&&reference(packet.campaign)&&reference(packet.batchId)&&
  Array.isArray(packet.events)&&packet.events.length>=1&&packet.events.length<=cap.rows,400,'模擬提携先フィードの形式を確認してください（1〜100行）');
 const {provider,campaign,batchId}=packet, config=providers[provider];
 const ids=new Set();
 const events=packet.events.map((row,index)=>{
  const line=index+1;
  try{
   const stage=typeof row?.type==='string'&&Object.hasOwn(config.types,row.type)?config.types[row.type]:null;
   const paid=stage==='入金';
   check(exact(row,['eventId','conversionId','type','kind','occurredAt',...(paid?['currency','amount']:[])])&&stage&&
    reference(row.eventId)&&reference(row.conversionId)&&typeof row.kind==='string'&&Object.hasOwn(kinds,row.kind)&&stamp(row.occurredAt)&&
    Date.parse(row.occurredAt)<=clock.getTime(),400,'イベント・日時・種別が不正です');
   check(!activeEvent(ids,row.eventId),400,'同じイベントIDがパケット内で重複しています');
   return {eventId:row.eventId,conversionId:row.conversionId,stage,kind:kinds[row.kind],occurredAt:row.occurredAt,line,
    ...(paid?{currency:row.currency,amountMinor:normalizeAmount(row.amount,row.currency,config.amount)}:{})};
  }catch(e){
   if(!e.status)throw e;
   fail(e.status,'明細 '+line+'行目: '+e.message);
  }
 }).sort((a,b)=>a.conversionId<b.conversionId?-1:a.conversionId>b.conversionId?1:stages.indexOf(a.stage)-stages.indexOf(b.stage)||a.line-b.line);
 return {provider,campaign,batchId,events};
}
function activeEvent(ids,id){const found=ids.has(id);ids.add(id);return found;}
const identity=({line,...event})=>event;

export function newPartnerFeedState(){return {bindings:[],events:[],batches:[]};}
export function bindFixtureCampaign(state,input,{clock,approveDraft}){
 check(input.confirm===true&&providerIds.includes(input.provider)&&reference(input.campaign)&&typeof input.draftId==='string',400,'模擬キャンペーンと原稿を確認してください');
 approveDraft(input.draftId);
 const feed=state.partnerFeed;
 const old=feed.bindings.find(b=>b.provider===input.provider&&b.campaign===input.campaign);
 if(old){
  check(old.draftId===input.draftId,409,'既存のキャンペーンと別の原稿を結び直すことはできません');
  return {...old,replayed:true};
 }
 check(feed.bindings.length<cap.bindings,429,'模擬バインド数の上限です');
 const binding={provider:input.provider,campaign:input.campaign,draftId:input.draftId,boundAt:clock.toISOString()};
 feed.bindings.push(binding);
 return binding;
}
export function processPartnerPacket(state,input,{clock,approveDraft,writeOutcome}){
 const {provider,campaign,batchId,events}=normalizePartnerPacket(input,clock);
 const feed=state.partnerFeed;
 const binding=feed.bindings.find(x=>x.provider===provider&&x.campaign===campaign);
 check(binding,409,'先に模擬キャンペーンを承認済み原稿に割り当ててください');
 approveDraft(binding.draftId);
 const fingerprint=digest([provider,campaign,batchId,events.map(identity)]);
 const old=feed.batches.find(x=>x.provider===provider&&x.batchId===batchId);
 if(old){
  check(old.fingerprint===fingerprint,409,'同じバッチIDに異なる明細が使われています');
  return {fixture:true,committed:true,replayed:true,canApply:false,fingerprint,batch:old,results:[]};
 }
 check(feed.batches.length<cap.batches,429,'模擬取込のバッチ上限です');
 const byEvent=new Map(feed.events.map(e=>[key(e.provider,e.eventId),e]));
 const results=[],settlements=[];
 let inserted=0,reused=0;
 for(const row of events){
  const rowHash=digest([provider,campaign,binding.draftId,identity(row)]);
  const eventKey=key(provider,row.eventId), existing=byEvent.get(eventKey);
  try{
   if(existing){
    check(existing.rowHash===rowHash,409,'同じイベントIDで内容が変わっています');
    reused++;
    results.push({line:row.line,eventId:row.eventId,stage:row.stage,status:'repeat'});
    continue;
   }
   check(feed.events.length<cap.events,429,'模擬イベントの保存上限です');
   const sourceId=feedSourceId(provider,row.conversionId);
   const evidence='fixture-feed:'+provider+':'+row.eventId;
   const outcome=writeOutcome({draftId:binding.draftId,sourceId,kind:row.kind,stage:row.stage,evidence,
    ...(row.stage==='入金'?{currency:row.currency,amountMinor:row.amountMinor}:{})},row.occurredAt);
   check(!outcome.replayed,409,'取り込んだイベントの記録と成果台帳が一致しません');
   const item={provider,campaign,draftId:binding.draftId,eventId:row.eventId,rowHash,sourceId,batchId,data:identity(row)};
   byEvent.set(eventKey,item);feed.events.push(item);
   if(row.stage==='入金')settlements.push({sourceId,currency:row.currency,amountMinor:row.amountMinor});
   inserted++;
   results.push({line:row.line,eventId:row.eventId,stage:row.stage,status:'new'});
  }catch(e){
   if(!e.status)throw e;
   results.push({line:row.line,eventId:row.eventId,stage:row.stage,status:'rejected',error:e.message});
  }
 }
 results.sort((a,b)=>a.line-b.line);
 const rejected=results.filter(row=>row.status==='rejected').length;
 const batch={provider,campaign,batchId,draftId:binding.draftId,fingerprint,inserted,reused,settlements,eventIds:events.map(e=>e.eventId),at:clock.toISOString()};
 if(!rejected)feed.batches.push(batch);
 return {fixture:true,committed:false,canApply:!rejected,fingerprint,batch,rejected,results};
}

export function issueFeedToken(secret,fingerprint,revision,clock){
 const expires=clock.getTime()+5*60*1000;
 const mac=createHmac('sha256',secret).update(JSON.stringify(['fixture-partner-feed',fingerprint,revision,expires])).digest('hex');
 return {token:expires+'.'+mac,expiresAt:new Date(expires).toISOString()};
}
export function confirmFeedToken(token,secret,fingerprint,revision,clock){
 const parts=typeof token==='string'&&/^([0-9]{1,16})\.([a-f0-9]{64})$/.exec(token);
 if(!parts)return false;
 const expires=Number(parts[1]), current=clock.getTime();
 if(!Number.isSafeInteger(expires)||expires<=current||expires-current>5*60*1000)return false;
 const expected=issueFeedToken(secret,fingerprint,revision,new Date(expires-5*60*1000)).token.split('.')[1];
 return timingSafeEqual(Buffer.from(parts[2],'hex'),Buffer.from(expected,'hex'));
}

export function feedView(state){
 return {fixture:true,onChain:false,providers:providerIds,bindings:state.partnerFeed.bindings,
  approved:state.drafts.filter(d=>d.candidateId==='demo'&&d.status==='模擬承認済み'&&d.region==='ZZ-DEMO'&&d.medium==='web')
   .map(({id,lang,dot})=>({id,lang,...(dot?.laneId?{laneId:dot.laneId}:{})})),
  batches:state.partnerFeed.batches.slice(-50).reverse().map(({settlements,fingerprint,eventIds,...rest})=>({...rest,countSettled:settlements.length}))};
}
export function auditPartnerFeed(state){
 const feed=state.partnerFeed, findings=[], eventMap=new Map(), batchMap=new Map(), bindings=new Map(), bySource=new Map(), expected=new Set();
 let issueCount=0;
 const report=(code,provider=null,reference=null)=>{
  issueCount++;
  if(findings.length<25)findings.push({code,provider,reference});
 };
 for(const b of feed.bindings){
  const id=key(b.provider,b.campaign);
  if(bindings.has(id))report('duplicate-binding',b.provider,b.campaign);
  bindings.set(id,b.draftId);
 }
 for(const outcome of state.outcomes){
  if(!isFeedSourceId(outcome.sourceId))continue;
  if(bySource.has(outcome.sourceId))report('duplicate-outcome');
  bySource.set(outcome.sourceId,outcome);
 }
 for(const b of feed.batches){
  const id=key(b.provider,b.batchId);
  if(batchMap.has(id))report('duplicate-batch',b.provider,b.batchId);
  batchMap.set(id,b);
 }
 for(const e of feed.events){
  const id=key(e.provider,e.eventId);
  if(eventMap.has(id))report('duplicate-event',e.provider,e.eventId);
  eventMap.set(id,e);
  const d=e.data, owningBatch=batchMap.get(key(e.provider,e.batchId));
  if(!d||d.eventId!==e.eventId||feedSourceId(e.provider,d?.conversionId)!==e.sourceId||
   digest([e.provider,e.campaign,e.draftId,d])!==e.rowHash)report('event-integrity',e.provider,e.eventId);
  if(!owningBatch||owningBatch.campaign!==e.campaign||owningBatch.draftId!==e.draftId||(!Array.isArray(owningBatch.eventIds)||!owningBatch.eventIds.includes(e.eventId))||
   bindings.get(key(e.provider,e.campaign))!==e.draftId)report('event-origin',e.provider,e.eventId);
  const outcome=bySource.get(e.sourceId);
  const match=Array.isArray(outcome?.events)?outcome.events.find(row=>row?.stage===d?.stage):null;
  if(!match||outcome.candidateId!=='demo'||outcome.draftId!==e.draftId||outcome.kind!==d.kind||
   match.at!==d.occurredAt||match.evidence!=='fixture-feed:'+e.provider+':'+e.eventId||
   match.currency!==d.currency||match.amountMinor!==d.amountMinor)report('outcome-mismatch',e.provider,e.eventId);
  else expected.add(key(e.sourceId,match.stage));
 }
 for(const [sourceId,outcome] of bySource){
  if(!Array.isArray(outcome.events)){report('invalid-outcome');continue;}
  for(const e of outcome.events)if(!expected.has(key(sourceId,e?.stage)))report('unlinked-outcome');
 }
 for(const b of feed.batches){
  const ids=Array.isArray(b.eventIds)?b.eventIds:[];
  const rows=ids.map(id=>eventMap.get(key(b.provider,id)));
  const owned=rows.filter(e=>e?.batchId===b.batchId);
  const expectedSettlements=owned.filter(e=>e.data?.stage==='入金')
   .map(e=>({sourceId:e.sourceId,currency:e.data.currency,amountMinor:e.data.amountMinor}));
  if(!ids.length||new Set(ids).size!==ids.length||rows.some(e=>!e||e.draftId!==b.draftId||
   e.campaign!==b.campaign)||b.inserted!==owned.length||b.reused!==rows.length-owned.length||
   b.fingerprint!==digest([b.provider,b.campaign,b.batchId,rows.map(e=>e?.data)])||
   digest(b.settlements)!==digest(expectedSettlements))report('batch-integrity',b.provider,b.batchId);
 }
 return {fixture:true,onChain:false,verified:issueCount===0,issueCount,findings,checked:{batches:feed.batches.length,events:feed.events.length,outcomes:bySource.size}};
}

export function exportPartnerSettlement(state,{provider,batchId,currency}){
 check(providerIds.includes(provider)&&reference(batchId)&&currencies.includes(currency),400,'模擬提携先・バッチ・通貨を選んでください');
 const batch=state.partnerFeed.batches.find(b=>b.provider===provider&&b.batchId===batchId);
 check(batch,404,'模擬取込バッチがありません');
 check(auditPartnerFeed(state).verified,409,'模擬成果と取込証跡が一致しません。入金CSVは生成しません');
 const rows=batch.settlements.filter(r=>r.currency===currency);
 check(rows.length,404,'この通貨の新規模擬入金はありません');
 return {fixture:true,onChain:false,statementId:'FEED-STMT-'+digest([provider,batchId,currency]).slice(0,32),currency,
  count:rows.length,csv:['sourceId,amountMinor',...rows.map(x=>x.sourceId+','+x.amountMinor)].join('\n')+'\n'};
}


export function combinePartnerSettlements(state,{batches,currency}){
 check(Array.isArray(batches)&&batches.length>=1&&batches.length<=20&&currencies.includes(currency),400,'同じ通貨の1〜20バッチを選んでください');
 check(batches.every(b=>exact(b,['provider','batchId'])&&providerIds.includes(b.provider)&&reference(b.batchId)),400,'模擬バッチの形式が不正です');
 const ordered=batches.map(b=>key(b.provider,b.batchId)).sort();
 check(new Set(ordered).size===ordered.length,400,'同じバッチを重複指定できません');
 check(auditPartnerFeed(state).verified,409,'模擬成果と取込証跡が一致しません');
 const index=new Map(state.partnerFeed.batches.map(b=>[key(b.provider,b.batchId),b]));
 const rows=[];
 for(const id of ordered){
  const batch=index.get(id);
  check(batch,404,'指定した模擬バッチがありません');
  const exactCurrency=batch.settlements.filter(r=>r.currency===currency);
  check(exactCurrency.length>0,409,'指定したバッチに対象通貨の新規入金がありません');
  rows.push(...exactCurrency);
 }
 check(rows.length<=100&&new Set(rows.map(row=>row.sourceId)).size===rows.length,409,'入金行が100件を超えたか、同じ成果IDが含まれています');
 const csv=['sourceId,amountMinor',...rows.map(row=>row.sourceId+','+row.amountMinor)].join('\n')+'\n';
 return {fixture:true,onChain:false,statementId:'FEED-CONS-'+digest([ordered,currency]).slice(0,32),currency,
  count:rows.length,totalMinor:rows.reduce((total,row)=>total+BigInt(row.amountMinor),0n).toString(),csv};
}
