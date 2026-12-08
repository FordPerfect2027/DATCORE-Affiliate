import http from 'node:http';
import {readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {auditPartnerFeed,bindFixtureCampaign,combinePartnerSettlements,confirmFeedToken,exportPartnerSettlement,feedView,isFeedSourceId,issueFeedToken,newPartnerFeedState,processPartnerPacket} from './partner-feed.mjs';
import {controls,summarize,newEvidence} from './evidence.mjs';
import {openTreasuryRecovery} from './treasury-recovery.mjs';
import {buildFixtureReceipts,verifyFixtureReceiptPair} from './fixture-chain-receipts.mjs';
import {verifyTreasuryArchiveBytes} from './treasury-proof-archive.mjs';
import {openTreasuryAuditStore,parseAuditFilters} from './treasury-audit-store.mjs';
import {makeTreasuryWorkbench,treasuryActions} from './treasury-workbench.mjs';
import {dailyOperations,dailyOperationsCsv,parseDailyQuery} from './operations-daily.mjs';
import {operationsOverview,operationsCsv} from './operations-overview.mjs';
import {makeWalletBridge} from './wallet-bridge.mjs';
import {coordinatorView,laneById,outcomeKinds} from './dots-coordinator.mjs';
import {queueView,enqueueDots,claimDot,completeDot,releaseDot,renewDot} from './dot-queue.mjs';
import {draftFixture} from './public/fixture-dot.js';
import {buildReviewQueue} from './review-queue.mjs';
import {summarizeAffiliateFunnel,exportAffiliateFunnelCsv,parseAffiliateFunnelFilter} from './affiliate-funnel.mjs';

const read = name => readFileSync(new URL(name,import.meta.url));
const sample = JSON.parse(read('sample.json'));
const languages = ['ja','en','pt-BR'];
const media = ['web','x','video','email'];
function fail(status,msg){throw Object.assign(new Error(msg),{status});}
function field(x,label,max=120){
 if(typeof x!=='string'||!x.trim()||x.trim().length>max) fail(400,label+'を確認してください');
 return x.trim();
}
function scope(state,b,clock=new Date(),scopeEvidence=state.evidence||[]) {
 const c=state.candidates.find(x=>x.id===b.candidateId);
 if(!c) fail(404,'候補が見つかりません');
 const region=field(b.region,'対象地域',30).toUpperCase();
 if(!media.includes(b.medium)||!languages.includes(b.lang)) fail(400,'媒体と言語を選んでください');
 const excluded=c.excluded||region!==c.region||(c.id==='gb-bet365'&&b.medium==='x');
 const confirmed=!excluded&&c.id==='demo'&&b.medium==='web';
 const hardStatus=excluded?'対象外':confirmed?'確認済み（模擬）':null;
 const key={candidateId:c.id,region,medium:b.medium,lang:b.lang};
 const summary=summarize(scopeEvidence,key,clock);
 const checks=hardStatus?Object.fromEntries(Object.entries(controls).map(([k,label])=>[k,{label,status:hardStatus}])):summary.checks;
 let status=hardStatus;
 if(!status){
  const values=Object.values(checks).map(c=>c.status);
  status=values.includes('対象外')?'対象外':values.includes('期限切れ・要再確認')?'期限切れ・要再確認':
    values.every(s=>s==='確認済み')?'根拠記録済み・実案件承認不可':'未確認';
 }
 return {status,confirmed,hardStatus,region,key,checks,history:summary.history};
}
const stages=['発生','承認','入金'];
const batchFields=new Set(['draftId','sourceId','kind','stage','evidence','amountMinor','currency']);
const site = {'/partners':['partners.html','text/html'],'/partners.js':['partners.js','text/javascript'],'/recovery':['recovery.html','text/html'],'/recovery.js':['recovery.js','text/javascript'],'/audit':['audit.html','text/html'],'/audit.js':['audit.js','text/javascript'],'/treasury':['treasury.html','text/html'],'/treasury.js':['treasury.js','text/javascript'],'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/batch-csv.js':['batch-csv.js','text/javascript'],'/fixture-dot.js':['fixture-dot.js','text/javascript'],'/style.css':['style.css','text/css']};
export function makeServer(file=resolve(process.env.DATCORE_DB||'data/mvp.json'),clock=()=>new Date(),options={}) {
 let db;
 try{db=JSON.parse(readFileSync(file,'utf8'));}catch(e){
  if(e.code!=='ENOENT') throw e;
  db={candidates:sample,drafts:[],outcomes:[]};
 }
 db.evidence??=[];
 db.dotOpinions??=[];
 db.dotRounds??=[];
 db.dotJobs??=[];
 db.partnerFeed??=newPartnerFeedState();
 const wallet=makeWalletBridge({clock,fail,getState:()=>db,readBalance:options.readBalance});
 const audit=openTreasuryAuditStore(file+'.audit',clock);
 const recovery=openTreasuryRecovery(file+'.recovery',clock);
 const treasury=makeTreasuryWorkbench(()=>db,clock);
 const now=()=>clock().toISOString();
 const batchKey=randomBytes(32), feedKey=randomBytes(32);
 let revision=0;
 const batchToken=rows=>createHmac('sha256',batchKey).update(JSON.stringify([revision,rows])).digest('hex');
 function recordOutcome(next,b,{occurredAt,bySource}={}){
  const d=next.drafts.find(x=>x.id===b.draftId);
  if(!d||d.status!=='模擬承認済み'||!scope(next,d,clock()).confirmed) fail(409,'模擬承認済みの原稿が必要です');
  const sourceId=field(b.sourceId,'事業者成果ID',100);
  if(!/^[A-Za-z0-9._-]+$/.test(sourceId)) fail(400,'成果IDは半角の英数・._- を使用してください');
  if(isFeedSourceId(sourceId)&&occurredAt===undefined)fail(409,'模擬フィード成果は専用の取込経路で記録してください');
  if(!stages.includes(b.stage)) fail(400,'成果段階が不正です');
  const ref=field(b.evidence,'根拠参照',140);
  const indexKey=d.candidateId+'|'+sourceId;
  const found=bySource?bySource.get(indexKey):next.outcomes.find(x=>x.candidateId===d.candidateId&&x.sourceId===sourceId);
  let amountMinor, currency;
  if(b.stage==='入金'){
   amountMinor=b.amountMinor;currency=b.currency;
   if(!Number.isSafeInteger(amountMinor)||amountMinor<=0||!['JPY','USD','CAD','GBP','BRL','AUD'].includes(currency)) fail(400,'通貨と正の最小通貨単位を入力してください');
  }
  const event={stage:b.stage,evidence:ref,...(b.stage==='入金'?{amountMinor,currency}:{})};
  if(found){
   if(found.draftId!==d.id||(b.kind&&b.kind!==found.kind)) fail(409,'同じ事業者成果IDが別の原稿または成果種別で使用されています');
   const old=found.events.find(x=>x.stage===b.stage);
   if(old){
    if(old.evidence!==ref||old.amountMinor!==amountMinor||old.currency!==currency) fail(409,'記録済みの段階と内容が異なります');
    return {outcome:found,replayed:true};
   }
   if(stages[found.events.length]!==b.stage) fail(409,'発生 → 承認 → 入金の順に記録してください');
   if(occurredAt!==undefined&&Date.parse(occurredAt)<Date.parse(found.events.at(-1).at))fail(409,'発生・承認・入金の日時が逆転しています');
   found.events.push({...event,at:occurredAt??now()});return {outcome:found,replayed:false};
  } else {
   if(b.stage!=='発生'||!outcomeKinds(d).includes(b.kind)) fail(409,'この原稿の収益区分に対応する成果の発生を先に記録してください');
   const outcome={candidateId:d.candidateId,draftId:d.id,sourceId,kind:b.kind,events:[{...event,at:occurredAt??now()}]};
   next.outcomes.push(outcome);bySource?.set(indexKey,outcome);return {outcome,replayed:false};
  }
 }

 function save(next){
  mkdirSync(dirname(file),{recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,JSON.stringify(next,null,2),{flag:'wx',mode:0o600});
  renameSync(tmp,file);
  db=next;
  revision++;
 }
 const server=http.createServer(async(req,res)=>{
  const send=(status,body,type='application/json',extra={})=>{
   res.writeHead(status,{...extra,'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
   res.end(type==='application/json'?JSON.stringify(body):body);
  };
  try{
   if(!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host||'')) fail(403,'ローカル専用です');
   const path=req.url;
   if(req.method==='GET'&&Object.hasOwn(site,path)){
    const [name,type]=site[path];
    return send(200,read('public/'+name),type);
   }
   if(req.method==='GET'&&path==='/api/state'){
    const {dotJobs,partnerFeed,...rest}=db;
    return send(200,rest);
   }
   if(req.method==='GET'&&path==='/api/audit/snapshot')return send(200,audit.snapshot());
   if(req.method==='GET'&&path==='/api/partners/integrity')return send(200,auditPartnerFeed(db));
   if(req.method==='GET'&&path==='/api/partners')return send(200,feedView(db));
   if(req.method==='GET'&&path==='/api/dots/queue')return send(200,queueView(db,coordinatorView(db).lanes,clock().getTime()));
   if(req.method==='GET'&&path==='/api/operations')return send(200,operationsOverview(db,clock()));
   if(req.method==='GET'&&path==='/api/operations.csv')return send(200,operationsCsv(operationsOverview(db,clock())),
    'text/csv',{'Content-Disposition':'attachment; filename="datcore-fixture-operations.csv"'});
   if(req.method==='GET'&&path==='/api/dots') return send(200,coordinatorView(db));
   const funnelRoutes=['/api/dashboard','/api/affiliate/funnel','/api/affiliate/funnel.csv'];
   const stem=path.split('?',1)[0];
   if(req.method==='GET'&&['/api/operations/daily','/api/operations/daily.csv'].includes(stem)){
    const search=path.slice(stem.length+1);
    if(search.length>160)fail(400,'日次レポートの絞り込みが長すぎます');
    const timestamp=clock(), report=dailyOperations(db,timestamp,parseDailyQuery(search,timestamp));
    if(stem.endsWith('.csv'))return send(200,dailyOperationsCsv(report),'text/csv',{'Content-Disposition':'attachment; filename="datcore-fixture-daily.csv"'});
    return send(200,report);
   }
   if(req.method==='GET'&&['/api/audit','/api/audit.csv'].includes(stem)){
    const query=path.slice(stem.length+1);
    if(query.length>256)fail(400,'監査一覧の絞り込みが長すぎます');
    const filters=parseAuditFilters(query);
    if(stem==='/api/audit.csv')return send(200,audit.csv(filters),'text/csv',{'Content-Disposition':'attachment; filename="datcore-fixture-audit.csv"'});
    return send(200,audit.list(filters));
   }
   if(req.method==='GET'&&funnelRoutes.includes(stem)){
    const query=path.slice(stem.length+1);
    if(query.length>200)fail(400,'集計の絞り込みが長すぎます');
    let filter;
    try{filter=parseAffiliateFunnelFilter(query);}catch{fail(400,'集計の絞り込み条件が不正です');}
    const state=db;
    if(stem==='/api/dashboard'){
     const timestamp=clock();
     const coordinator=coordinatorView(state);
     return send(200,{state:{candidates:state.candidates,drafts:state.drafts,outcomes:state.outcomes},
      coordinator,queue:queueView(state,coordinator.lanes,timestamp.getTime()),funnel:summarizeAffiliateFunnel(state,filter),reviewQueue:buildReviewQueue(state,(key,history)=>scope(state,key,timestamp,history))});
    }
    if(stem==='/api/affiliate/funnel.csv')return send(200,exportAffiliateFunnelCsv(state,filter),'text/csv',{'Content-Disposition':'attachment; filename="datcore-fixture-funnel.csv"'});
    return send(200,summarizeAffiliateFunnel(state,filter));
   }
   const routes=['/api/dots/opinion','/api/dots/dispatch','/api/dots/enqueue','/api/dots/claim','/api/dots/complete','/api/dots/release','/api/dots/renew','/api/check','/api/evidence','/api/candidates','/api/drafts','/api/submit','/api/review','/api/outcomes','/api/outcomes/preview','/api/outcomes/batch'];
   const treasuryAction=typeof path==='string'&&path.startsWith('/api/treasury/')?path.slice('/api/treasury/'.length):null;
   const treasuryRoute=treasuryActions.includes(treasuryAction);
   if(req.method==='GET'&&treasuryAction==='status')return send(200,treasury.route('status'));
   const walletAction=typeof path==='string'&&path.startsWith('/api/wallet/')?path.slice('/api/wallet/'.length):null;
   const auditRoute=['/api/audit/register','/api/audit/inspect','/api/audit/archive'].includes(path);
   const recoveryRoute=['/api/recovery/preview','/api/recovery/restore','/api/recovery/inspect','/api/recovery/receipt'].includes(path);
   const partnerRoute=['/api/partners/bind','/api/partners/preview','/api/partners/apply','/api/partners/settlement','/api/partners/consolidate'].includes(path);
   if(req.method!=='POST'||!(routes.includes(path)||walletAction||treasuryRoute||auditRoute||recoveryRoute||partnerRoute)) fail(404,'機能はありません');
   if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host) fail(403,'同一オリジンのみ');
   if(req.headers['content-type']!=='application/json') fail(415,'JSONのみ');
   const snapshotInput=path==='/api/recovery/preview'||path==='/api/recovery/restore';
   const maxBytes=snapshotInput?9*1024*1024:partnerRoute?64*1024:(treasuryAction==='verify'||path==='/api/audit/register')?192*1024:treasuryRoute?48*1024:16000;
   let bytes=0;const chunks=[];
   for await(const buf of req){bytes+=buf.length;if(bytes>maxBytes)fail(413,'入力が大きすぎます');chunks.push(buf);}
   let raw;try{raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}catch{fail(400,'UTF-8のJSONが必要です');}
   let b;try{b=JSON.parse(raw);}catch{fail(400,'JSONが不正です');}
   if(!b||typeof b!=='object'||Array.isArray(b)) fail(400,'入力形式を確認してください');
   if(partnerRoute){
    if(path==='/api/partners/consolidate')return send(200,combinePartnerSettlements(db,b));
    if(path==='/api/partners/settlement')return send(200,exportPartnerSettlement(db,b));
    const next=structuredClone(db), at=clock();
    const approveDraft=id=>{
     const d=next.drafts.find(item=>item.id===id);
     if(!d||d.status!=='模擬承認済み'||!scope(next,d,at).confirmed)fail(409,'承認済みの模擬原稿が必要です');
    };
    if(path==='/api/partners/bind'){
     const out=bindFixtureCampaign(next,b,{clock:at,approveDraft});
     if(!out.replayed)save(next);
     return send(200,out);
    }
    const bySource=new Map(next.outcomes.map(outcome=>[outcome.candidateId+'|'+outcome.sourceId,outcome]));
    const result=processPartnerPacket(next,b.packet,{clock:at,approveDraft,writeOutcome:(row,occurredAt)=>
     recordOutcome(next,row,{occurredAt,bySource})});
    if(result.replayed)return send(200,result);
    if(path==='/api/partners/preview'){
     const permit=result.canApply?issueFeedToken(feedKey,result.fingerprint,revision,at):null;
     return send(200,{...result,permit});
    }
    if(b.confirm!==true||!result.canApply||!confirmFeedToken(b.previewToken,feedKey,result.fingerprint,revision,at))
     fail(409,'5分以内の事前確認と明示承認が必要です。台帳または明細が変わった場合は再確認してください');
    save(next);
    return send(200,{...result,committed:true,canApply:false});
   }
   if(recoveryRoute){
    if(path==='/api/recovery/preview')return send(200,recovery.preview(b));
    if(path==='/api/recovery/restore')return send(200,recovery.restore(b));
    if(path==='/api/recovery/inspect')return send(200,recovery.inspect(b.recoveryId));
    const archive=audit.archive(b.planHash);
    const verified=verifyTreasuryArchiveBytes(Buffer.from(archive.trust),Buffer.from(archive.proof),archive.trustSha256);
    const receipts=b.receipts??buildFixtureReceipts(verified,b.variant);
    return send(200,{result:verifyFixtureReceiptPair(verified,receipts,b.minimumConfirmations),receipts});
   }
   if(auditRoute){
    const output=path==='/api/audit/register'?audit.register(b):path==='/api/audit/inspect'?audit.get(b.planHash):audit.archive(b.planHash);
    return send(200,output);
   }
   if(treasuryRoute)return send(200,treasury.route(treasuryAction,b));
   if(walletAction)return send(200,await wallet(walletAction,b));
   if(path==='/api/check') return send(200,scope(db,b,clock()));
   const next=structuredClone(db);
   let output;
   if(['/api/dots/enqueue','/api/dots/claim','/api/dots/complete','/api/dots/release','/api/dots/renew'].includes(path)){
    const at=clock();
    const verify=key=>{if(!scope(next,key,at).confirmed)fail(409,'模擬条件が確認できません');};
    if(path==='/api/dots/enqueue')output=enqueueDots(next,coordinatorView(next).lanes,b,at.getTime(),verify,fail);
    if(path==='/api/dots/claim')output=claimDot(next,coordinatorView(next).lanes,b,at.getTime(),fail);
    if(path==='/api/dots/complete')output=completeDot(next,b,at.getTime(),verify,fail);
    if(path==='/api/dots/release')output=releaseDot(next,b,at.getTime(),fail);
    if(path==='/api/dots/renew')output=renewDot(next,b,at.getTime(),fail);
    if(output.replayed||output.job===null)return send(200,output);
   } else if(path==='/api/dots/opinion'){
    if(!laneById(b.laneId)||!['prefer','normal','hold'].includes(b.priority))fail(400,'仕事と優先方針を選んでください');
    output={laneId:b.laneId,priority:b.priority,reviewer:field(b.reviewer,'提案者'),note:field(b.note,'判断理由',1000),at:now()};
    next.dotOpinions.push(output);
   } else if(path==='/api/dots/dispatch'){
    const roundId=field(b.roundId,'実行ID',100);
    if(!/^[A-Za-z0-9._-]+$/.test(roundId)||!Number.isInteger(b.limit)||b.limit<1||b.limit>3)fail(400,'実行IDと仕事数（1〜3）を確認してください');
    const previous=next.dotRounds.find(r=>r.roundId===roundId);
    if(previous){
     if(previous.limit!==b.limit||previous.queued)fail(409,'同じ実行IDが異なる仕事数で使われています');
     return send(200,{...previous,replayed:true});
    }
    const picked=coordinatorView(next).lanes.filter(l=>l.priority!=='hold').slice(0,b.limit);
    if(!picked.length)fail(409,'すべての仕事が保留です');
    const allocations=picked.map((lane,i)=>{
     const key={candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:lane.lang};
     if(!scope(next,key,clock()).confirmed)fail(409,'模擬条件が確認できません');
     const dot={worker:'fixture-dot-'+(i+1),laneId:lane.id,model:lane.model,roundId,reason:lane.reason};
     const draft={id:randomUUID(),...key,body:draftFixture(key),status:'下書き',createdAt:now(),dot};
     next.drafts.push(draft);
     return {draftId:draft.id,...dot};
    });
    output={fixture:true,roundId,limit:b.limit,allocations};
    next.dotRounds.push(output);
   } else if(path==='/api/evidence'){
    const result=scope(next,b,clock());
    if(result.hardStatus) fail(409,'固定の模擬条件・対象外の組み合わせには根拠を登録できません');
    output=newEvidence(b,result.key,clock(),field,fail);
    next.evidence.push(output);
   } else if(path==='/api/candidates'){
    const region=field(b.region,'地域',30).toUpperCase();
    if(!/^[A-Z]{2}(?:-[A-Z0-9]{1,16})?$/.test(region)||region.startsWith('ZZ')) fail(400,'国・州コードを確認してください');
    output={id:randomUUID(),name:field(b.name,'候補名'),region,kind:field(b.kind,'区分'),note:field(b.note,'根拠・未確認事項',1500)};
    next.candidates.push(output);
   } else if(path==='/api/drafts'){
    const result=scope(next,b,clock());
    if(result.status==='対象外') fail(409,'対象外の組み合わせです');
    output={id:randomUUID(),candidateId:b.candidateId,region:result.region,lang:b.lang,medium:b.medium,
      body:draftFixture({candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:b.lang}),status:'下書き',createdAt:now()};
    next.drafts.push(output);
   } else if(path==='/api/submit'||path==='/api/review'){
    const d=next.drafts.find(x=>x.id===b.draftId);
    if(!d) fail(404,'下書きがありません');
    if(path==='/api/submit'){
     if(d.status!=='下書き') fail(409,'下書き段階のみ編集・提出できます');
     if(b.body!==undefined) d.body=field(b.body,'本文',4000);
     if(b.submit!==false){d.status='承認待ち';d.submittedAt=now();}
    } else {
     if(d.status!=='承認待ち') fail(409,'承認待ちではありません');
     if(!['承認','差戻し'].includes(b.decision)) fail(400,'承認または差戻しを選んでください');
     if(b.decision==='承認'&&!scope(next,d,clock()).confirmed) fail(409,'未確認・対象外の案件は承認できません');
     const reviewer=field(b.reviewer,'確認者');
     const reviewNote=field(b.note,'確認メモ',1000);
     d.reviews??=[];
     d.reviews.push({reviewer,reviewNote,decision:b.decision,at:now()});
     d.status=b.decision==='承認'?'模擬承認済み':'下書き';
    }
    output=d;
   } else if(path==='/api/outcomes'){
    output=recordOutcome(next,b);
    if(output.replayed)return send(200,output);
   } else if(path==='/api/outcomes/preview'||path==='/api/outcomes/batch'){
    if(!Array.isArray(b.rows)||!b.rows.length||b.rows.length>25)fail(400,'1～25件の模擬成果行を指定してください');
    const expected=batchToken(b.rows);
    if(path==='/api/outcomes/batch'){
     if(typeof b.previewToken!=='string'||!/^[a-f0-9]{64}$/.test(b.previewToken)||
       !timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(b.previewToken,'hex')))fail(409,'入力または台帳が変わりました。もう一度プレビューしてください');
    }
    const results=b.rows.map((row,i)=>{
     try{
      if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(k=>!batchFields.has(k)))fail(400,'模擬成果の項目を確認してください');
      if(!['購入','申込み','成約'].includes(row.kind))fail(400,'成果種別を確認してください');
      if(row.stage!=='入金'&&(row.amountMinor!==undefined||row.currency!==undefined))fail(400,'通貨・入金額は入金行だけに指定できます');
      const result=recordOutcome(next,row);
      return {row:i+1,stage:row.stage,replayed:result.replayed};
     }catch(e){
      if(!e.status)throw e;
      return {row:i+1,status:e.status,error:e.message};
     }
    });
    const invalid=results.filter(row=>row.error);
    const recorded=results.filter(row=>!row.error&&!row.replayed).length;
    const summary={fixture:true,recorded,replayed:results.filter(row=>row.replayed).length,rejected:invalid.length,results};
    if(invalid.length){
     const first=invalid[0];
     return send(first.status,{...summary,canApply:false,error:first.row+'行目: '+first.error});
    }
    if(path==='/api/outcomes/preview')return send(200,{...summary,canApply:true,previewToken:expected});
    if(!recorded)return send(200,summary);
    output=summary;
   }
   save(next);return send(200,output);
  }catch(e){if(!e.status)console.error(e);if(!res.headersSent)send(e.status||500,{error:e.status?e.message:'保存または処理に失敗しました'});}
 });
 server.once('close',()=>treasury.close());
 return server;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const port=Number(process.env.PORT||4173);
 makeServer().listen(port,'127.0.0.1',()=>console.log('DATCORE MVP: http://127.0.0.1:'+port));
}
