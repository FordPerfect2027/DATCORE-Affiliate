import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {makeServer} from './server.mjs';
import {encodeFixtureBatchCsv,parseFixtureBatchCsv} from './public/batch-csv.js';

async function app(t,clock,options){
 const dir=mkdtempSync(join(tmpdir(),'datcore-')),file=join(dir,'db.json');
 const servers=[];
 async function connect(){
  const server=makeServer(file,clock,options);servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const get=async(path)=>fetch(url+path);
  const post=async(path,data,status=200,headers={})=>{
   const r=await fetch(url+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
   const result=await r.json();
   if(Array.isArray(status))assert.ok(status.includes(r.status),JSON.stringify(result));
   else assert.equal(r.status,status,JSON.stringify(result));
   return result;
  };
  return {get,post,port:server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
 }
 t.after(async()=>{for(const s of servers)if(s.listening)await new Promise(resolve=>s.close(resolve));rmSync(dir,{recursive:true,force:true});});
 return {...await connect(),connect};
}
const demo={candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:'ja'};
const reviewer={reviewer:'テスト担当',note:'架空条件レビュー',decision:'承認'};
async function accepted(post,scope=demo){
 const d=await post('drafts',scope);
 await post('submit',{draftId:d.id,body:d.body});
 await post('review',{...reviewer,draftId:d.id});
 return d;
}
test('起動、静的画面、12候補、未確認候補の登録、外部オリジン拒否',async t=>{
 const {get,post}=await app(t);
 const home=await get('/');assert.equal(home.status,200);assert.match(await home.text(),/多言語アフィリエイト/);
 assert.equal((await get('/app.js')).status,200);assert.equal((await get('/style.css')).status,200);
 assert.equal((await get('/batch-csv.js')).status,200);
 assert.equal((await (await get('/api/state')).json()).candidates.length,12);
 const c=await post('candidates',{name:'追加候補',region:'US-NY',kind:'宝くじ',note:'根拠未確認',confirmed:true});
 assert.equal((await post('check',{...demo,candidateId:c.id,region:'US-NY'})).status,'未確認');
 await post('candidates',{name:'注入',region:'ZZ-DEMO',kind:'テスト',note:'テスト'},400);
 await post('check',demo,403,{Origin:'https://other.invalid'});
});
test('言語・対象地域・媒体を分離し、対象外と未確認を止める',async t=>{
 const {post}=await app(t);
 const gb={...demo,candidateId:'gb-bet365',region:'GB',lang:'ja'};
 assert.equal((await post('check',gb)).status,'未確認');
 assert.equal((await post('check',{...gb,region:'JP'})).status,'対象外');
 assert.equal((await post('check',{...gb,medium:'x'})).status,'対象外');
 assert.equal((await post('check',{...demo,medium:'video'})).status,'未確認');
 await post('drafts',{...demo,candidateId:'jp-illegal',region:'JP'},409);
 const d=await post('drafts',{...gb,confirmed:true});
 await post('submit',{draftId:d.id});
 await post('review',{...reviewer,draftId:d.id},409);
 await post('publish',{draftId:d.id},404);
});
test('3言語、レビュー前承認拒否、差戻し、再提出、レビュー履歴',async t=>{
 const {post}=await app(t);
 for(const [lang,pattern] of [['ja',/架空/],['en',/fictional/],['pt-BR',/fictício/]]){
  const d=await post('drafts',{...demo,lang});assert.match(d.body,pattern);
  await post('review',{...reviewer,draftId:d.id},409);
  await post('submit',{draftId:d.id});
  await post('review',{...reviewer,draftId:d.id,reviewer:''},400);
  await post('review',{...reviewer,draftId:d.id,decision:'差戻し'});
  await post('submit',{draftId:d.id,body:'review revision'});
  const done=await post('review',{...reviewer,draftId:d.id});
  assert.equal(done.status,'模擬承認済み');assert.equal(done.reviews.length,2);
  await post('submit',{draftId:d.id,body:'change after approval'},409);
 }
});
test('成果の順序・重複・別原稿・矛盾・入金額・再起動後の永続化',async t=>{
 const {post,close,connect}=await app(t);
 const unapproved=await post('drafts',demo);
 const d=await accepted(post),d2=await accepted(post,{...demo,lang:'en'});
 const e={draftId:d.id,sourceId:'TX-1',kind:'申込み',stage:'発生',evidence:'mock-1'};
 await post('outcomes',{...e,draftId:unapproved.id},409);
 await post('outcomes',{...e,stage:'承認'},409);
 const replays=await Promise.all([post('outcomes',e),post('outcomes',e)]);
 assert.equal(replays.filter(r=>r.replayed).length,1);
 await post('outcomes',{...e,draftId:d2.id},409);
 await post('outcomes',{...e,evidence:'conflict'},409);
 await post('outcomes',{...e,stage:'入金',currency:'JPY',amountMinor:5},409);
 await post('outcomes',{...e,stage:'承認',evidence:'mock-2'});
 await post('outcomes',{...e,stage:'入金',currency:'JPY',amountMinor:1.2},400);
 const paid={...e,stage:'入金',evidence:'mock-3',currency:'JPY',amountMinor:100};
 await post('outcomes',paid);
 await close();
 const restarted=await connect();
 const db=await (await restarted.get('/api/state')).json();
 assert.equal(db.outcomes.length,1);assert.deepEqual(db.outcomes[0].events.map(i=>i.stage),['発生','承認','入金']);
 assert.equal((await restarted.post('outcomes',paid)).replayed,true);
});

test('根拠の範囲、7項目すべて記録後も実承認拒否、JST期限・再確認・履歴',async t=>{
 let instant=new Date('2026-12-06T14:59:59Z');
 const {post,close,connect}=await app(t,()=>instant);
 const scope={candidateId:'jp-toto',region:'JP',medium:'web',lang:'ja'};
 const e={...scope,criterion:'legal',decision:'確認済み',source:'https://example.invalid/rule',reviewer:'模擬審査',note:'期限テスト用の架空根拠',confirmedOn:'2026-12-06',validThrough:'2026-12-06'};
 await post('evidence',{...e,source:'javascript:alert(1)'},400);
 await post('evidence',{...e,validThrough:'2026-02-30'},400);
 await post('evidence',{...e,confirmedOn:'2026-12-07',validThrough:'2026-12-07'},400);
 await post('evidence',{...e,region:'GB'},409);
 await post('evidence',{...e,...demo},409);
 for(const criterion of ['legal','corp','region','age','media','ai','payment'])await post('evidence',{...e,criterion});
 assert.equal((await post('check',scope)).status,'根拠記録済み・実案件承認不可');
 assert.equal((await post('check',{...scope,medium:'x'})).history.length,0);
 assert.equal((await post('check',{...scope,lang:'en'})).history.length,0);
 const d=await post('drafts',scope);await post('submit',{draftId:d.id});
 await post('review',{...reviewer,draftId:d.id},409);
 instant=new Date('2026-12-06T15:00:00Z');
 assert.equal((await post('check',scope)).status,'期限切れ・要再確認');
 await post('evidence',{...e,decision:'対象外',confirmedOn:'2026-12-07',validThrough:'2026-12-08'});
 assert.equal((await post('check',scope)).status,'対象外');
 await post('drafts',scope,409);
 await post('evidence',{...e,confirmedOn:'2026-12-07',validThrough:'2026-12-08'});
 await close();
 const restarted=await connect();
 const result=await restarted.post('check',scope);
 assert.equal(result.checks.legal.status,'確認済み');
 assert.equal(result.checks.ai.status,'期限切れ・要再確認');
 assert.equal(result.history.length,9);
});

test('Walletの許可と実行を分離し、別資産・別用途・Mainnet・署名・失効・解除を拒否',async t=>{
 let instant=new Date('2026-12-06T14:00:00Z');
 const {post,close,connect}=await app(t,()=>instant);
 const prefix='wallet/',scope={token:'DAT',kind:'token.balance',chainId:84532};
 const accept='acceptProposalGrant',read='readProposalContext',revoke='revokeProposalGrant';
 await post(prefix+accept,scope,400);
 await post(prefix+accept,{...scope,consent:true,chainId:8453},400);
 await post(prefix+read,{...scope,grantId:'missing'},403);
 await post(prefix+'personal_sign',scope,404);
 await post(prefix+'eth_sendTransaction',scope,404);
 const grant=await post(prefix+accept,{...scope,consent:true});
 assert.equal(grant.snapshot,undefined);
 const input={...scope,grantId:grant.id};
 assert.equal((await post(prefix+read,input)).snapshot.fixture,true);
 await post(prefix+read,{...input,token:'EMA'},403);
 await post(prefix+read,{...input,kind:'affiliate.snapshot'},403);
 assert.equal((await post(prefix+revoke,{grantId:grant.id})).revoked,true);
 await post(prefix+read,input,403);
 const timeout=await post(prefix+accept,{...scope,consent:true});
 instant=new Date('2026-12-06T14:05:00Z');
 await post(prefix+read,{...scope,grantId:timeout.id},403);
 const d=await accepted(post);
 await post('outcomes',{draftId:d.id,sourceId:'MOCK-101',kind:'購入',stage:'発生',evidence:'mock'});
 const dat={...scope,kind:'affiliate.snapshot'};
 const snapshot=await post(prefix+accept,{...dat,consent:true});
 assert.deepEqual((await post(prefix+read,{...dat,grantId:snapshot.id})).snapshot.outcomes,{'発生':1,'承認':0,'入金':0});
 await post(prefix+accept,{...dat,token:'EMA',consent:true},400);
 for(const token of ['EMA','CAWELON']){
  const row={...scope,token};const g=await post(prefix+accept,{...row,consent:true});
  assert.equal((await post(prefix+read,{...row,grantId:g.id})).token,token);
 }
 await close();
 await (await connect()).post(prefix+read,{...dat,grantId:snapshot.id},403);
});

test('Walletの模擬成果を言語別に集計し、成果IDやレビュー情報は返さない',async t=>{
 const {post,get}=await app(t);
 for(const [lang,kind] of [['ja','購入'],['en','申込み']]){
  const d=await accepted(post,{...demo,lang});
  const e={draftId:d.id,sourceId:'HIDDEN-'+lang,kind,evidence:'HIDDEN-REPORT'};
  await post('outcomes',{...e,stage:'発生'});
  if(lang==='ja')await post('outcomes',{...e,stage:'承認'});
 }
 const scope={token:'DAT',kind:'affiliate.snapshot',chainId:84532};
 const g=await post('wallet/acceptProposalGrant',{...scope,consent:true});
 const {snapshot}=await post('wallet/readProposalContext',{...scope,grantId:g.id});
 assert.deepEqual(snapshot.outcomes,{'発生':2,'承認':1,'入金':0});
 assert.deepEqual(snapshot.groups,[
  {region:'ZZ-DEMO',medium:'web',lang:'en',outcomes:{'発生':1,'承認':0,'入金':0}},
  {region:'ZZ-DEMO',medium:'web',lang:'ja',outcomes:{'発生':1,'承認':1,'入金':0}}
 ]);
 assert.doesNotMatch(JSON.stringify(snapshot),/HIDDEN|reviewer|draftId/);
 const response=await get('/api/affiliate/funnel');
 assert.equal(response.status,200);
 const funnel=await response.json();
 const [purchase,signup]=funnel.kinds;
 assert.equal(funnel.fixture,true);
 assert.equal(purchase.kind,'購入');
 assert.equal(purchase.approvalPending,0);
 assert.equal(purchase.paymentPending,1);
 assert.equal(purchase.groups[0].lang,'ja');
 assert.equal(signup.kind,'申込み');
 assert.equal(signup.approvalPending,1);
 assert.equal(signup.paymentPending,0);
 assert.equal(signup.groups[0].lang,'en');
 assert.doesNotMatch(JSON.stringify(funnel),/HIDDEN|reviewer|draftId/);
 const csv=await get('/api/affiliate/funnel.csv');
 assert.equal(csv.status,200);
 assert.match(csv.headers.get('content-type'),/^text\/csv/);
 assert.match(csv.headers.get('content-disposition'),/attachment.*datcore-fixture-funnel\.csv/);
 const bytes=Buffer.from(await csv.arrayBuffer());
 assert.deepEqual([...bytes.subarray(0,3)],[239,187,191]);
 const report=bytes.toString('utf8');
 assert.match(report,/"模擬","購入","内訳","ZZ-DEMO","web","ja",1,1,0,0,1/);
 assert.match(report,/"模擬","申込み","内訳","ZZ-DEMO","web","en",1,0,0,1,0/);
 assert.doesNotMatch(report,/HIDDEN|reviewer|draftId/);
 const dashboard=await (await get('/api/dashboard')).json();
 assert.deepEqual(dashboard.funnel,funnel);
 assert.equal(dashboard.state.outcomes.length,2);
 assert.equal('evidence' in dashboard.state,false);
 const row=dashboard.state.outcomes.find(o=>o.kind==='申込み');
 await post('outcomes',{draftId:row.draftId,sourceId:row.sourceId,kind:row.kind,stage:'承認',evidence:'mock-dashboard'});
 const refreshed=await (await get('/api/dashboard')).json();
 assert.equal(refreshed.state.outcomes.find(o=>o.sourceId===row.sourceId).events.length,2);
 assert.equal(refreshed.funnel.kinds.find(k=>k.kind==='申込み').approvalPending,0);
 assert.equal(refreshed.funnel.kinds.find(k=>k.kind==='申込み').paymentPending,1);
 const query='?kind=signup&lang=en';
 const filtered=await (await get('/api/dashboard'+query)).json();
 assert.deepEqual(filtered.funnel.filter,{kind:'signup',lang:'en',from:null,to:null});
 assert.deepEqual(filtered.funnel.kinds.map(k=>k.kind),['申込み']);
 assert.equal(filtered.funnel.kinds[0].groups[0].lang,'en');
 assert.equal(filtered.state.outcomes.length,2);
 const filteredCsv=await (await get('/api/affiliate/funnel.csv'+query)).text();
 assert.match(filteredCsv,/"模擬","申込み","言語別小計","","","en",1,1,0,0,1/);
 assert.doesNotMatch(filteredCsv,/"購入"/);
 for(const bad of ['?kind=ALL','?kind=signup&kind=signup','?lang=','?lang=th','?region=JP','?__proto__=signup']){
  assert.equal((await get('/api/affiliate/funnel'+bad)).status,400);
 }
 const none=await (await get('/api/affiliate/funnel?kind=purchase&lang=en')).json();
 assert.deepEqual(none.kinds[0].outcomes,{'発生':0,'承認':0,'入金':0});
 assert.deepEqual(none.kinds[0].groups,[]);




});

test('読み取り中に期限切れとなった結果と範囲外の数値を拒否',async t=>{
 let instant=new Date('2026-12-06T12:00:00Z'),answer,begin;
 let started=new Promise(resolve=>{begin=resolve;});
 const readBalance=()=>new Promise(resolve=>{answer=resolve;begin();});
 const {post}=await app(t,()=>instant,{readBalance});
 const scope={token:'DAT',kind:'token.balance',chainId:84532};
 const getGrant=async()=>post('wallet/acceptProposalGrant',{...scope,consent:true});
 const first=await getGrant();
 const p1=post('wallet/readProposalContext',{...scope,grantId:first.id},403);
 p1.catch(()=>{});
 await started;instant=new Date('2026-12-06T12:05:00Z');
 answer('1');await p1;
 started=new Promise(resolve=>{begin=resolve;});
 const second=await getGrant();
 const p2=post('wallet/readProposalContext',{...scope,grantId:second.id},502);
 p2.catch(()=>{});
 await started;answer(String(2n**256n));await p2;
});

test('発生期間は日本時間で区切り、翌日以降の承認・入金を対象コホートの進捗に残す',async t=>{
 let instant=new Date('2026-12-05T14:59:59.999Z');
 const {post,get}=await app(t,()=>instant);
 const d=await accepted(post,demo);
 const a={draftId:d.id,sourceId:'COHORT-A',kind:'購入',evidence:'mock-cohort'};
 const b={...a,sourceId:'COHORT-B'};
 await post('outcomes',{...a,stage:'発生'});
 instant=new Date('2026-12-05T15:00:00.000Z');
 await post('outcomes',{...b,stage:'発生'});
 await post('outcomes',{...a,stage:'承認'});
 instant=new Date('2026-12-06T15:00:00.000Z');
 await post('outcomes',{...a,stage:'入金',currency:'JPY',amountMinor:100});
 const report=async filter=> (await (await get('/api/affiliate/funnel?kind=purchase&'+filter)).json()).kinds[0];
 assert.deepEqual((await report('from=2026-12-05&to=2026-12-05')).outcomes,{'発生':1,'承認':1,'入金':1});
 assert.deepEqual((await report('from=2026-12-06')).outcomes,{'発生':1,'承認':0,'入金':0});
 assert.deepEqual((await report('to=2026-12-06')).outcomes,{'発生':2,'承認':1,'入金':1});
 assert.match(await (await get('/api/affiliate/funnel.csv?kind=purchase&from=2026-12-05&to=2026-12-05')).text(),
   /"模擬","購入","発生期間の小計","","","",1,1,1,0,0,"2026-12-05","2026-12-05"/);
 for(const bad of ['from=2026-02-29','from=2026-12-07&to=2026-12-01','to=2026-31-01','from=0000-01-01','from=2026-01-01&from=2026-01-01']){
  assert.equal((await get('/api/affiliate/funnel?'+bad)).status,400);
 }
});

test('再確認一覧は期限切れを先に並べ、根拠や担当者の詳細を含めない',async t=>{
 let instant=new Date('2026-12-05T14:00:00Z');
 const {post,get}=await app(t,()=>instant);
 const active={candidateId:'jp-toto',region:'JP',medium:'web',lang:'ja'};
 const stale={...active,lang:'en'};
 const evidence={criterion:'legal',decision:'確認済み',source:'https://example.invalid/private',reviewer:'MOCK PRIVATE',note:'MOCK NOTE',confirmedOn:'2026-12-05'};
 await post('evidence',{...active,...evidence,validThrough:'2026-12-08'});
 await post('evidence',{...stale,...evidence,validThrough:'2026-12-05'});
 const draft=await post('drafts',stale);
 await post('submit',{draftId:draft.id});
 await accepted(post,demo);
 instant=new Date('2026-12-05T15:00:00Z');
 const {reviewQueue}=await (await get('/api/dashboard')).json();
 assert.deepEqual(reviewQueue.map(r=>[r.key.lang,r.expired,r.confirmed,r.reviewPending]),[['en',1,0,1],['ja',0,1,0]]);
 assert.equal(reviewQueue[0].status,'期限切れ・要再確認');
 assert.equal(reviewQueue[1].earliestExpiry,'2026-12-08');
 assert.doesNotMatch(JSON.stringify(reviewQueue),/example\.invalid|MOCK PRIVATE|MOCK NOTE/);
});

test('模擬成果の一括処理は確認前に変更せず、重複を数えて一度に確定する',async t=>{
 const {post,get}=await app(t);
 const d=await accepted(post);
 const base={draftId:d.id,sourceId:'BATCH-FIXTURE',kind:'購入'};
 const event={...base,stage:'発生',evidence:'fixture-event'};
 const plain=[event,event,{...base,stage:'承認',evidence:'fixture-review'},{...base,stage:'入金',currency:'JPY',amountMinor:123,evidence:'fixture-payment'}];
 const rows=parseFixtureBatchCsv(encodeFixtureBatchCsv(plain));
 const read=async()=> (await (await get('/api/state')).json()).outcomes;
 const preview=await post('outcomes/preview',{rows});
 assert.equal(preview.recorded,3);assert.equal(preview.replayed,1);
 assert.match(preview.previewToken,/^[a-f0-9]{64}$/);
 assert.equal((await read()).length,0);
 await post('outcomes/batch',{rows},409);
 await post('outcomes/batch',{rows:rows.slice(1),previewToken:preview.previewToken},409);
 assert.equal((await read()).length,0);
 const applied=await Promise.all([1,2].map(()=>post('outcomes/batch',{rows,previewToken:preview.previewToken},[200,409])));
 assert.equal(applied.filter(result=>result.recorded===3).length,1);
 assert.equal(applied.filter(result=>typeof result.error==='string').length,1);
 const saved=await read();
 assert.equal(saved.length,1);
 assert.deepEqual(saved[0].events.map(e=>e.stage),['発生','承認','入金']);
 const replay=await post('outcomes/preview',{rows});
 assert.equal(replay.recorded,0);
 assert.equal((await post('outcomes/batch',{rows,previewToken:replay.previewToken})).replayed,4);
});

test('一括入力の途中で順序・形式が不正になるか台帳が変わると保存しない',async t=>{
 const {post,get,close,connect}=await app(t);
 const d=await accepted(post);
 const first={draftId:d.id,sourceId:'BATCH-VALID-FIRST',kind:'申込み',stage:'発生',evidence:'fixture-only'};
 const deposits={...first,stage:'入金',evidence:'fixture-credit',currency:'JPY',amountMinor:10};
 const invalid=await post('outcomes/preview',{rows:[first,deposits]},409);
 assert.match(invalid.error,/2行目/);
 await post('outcomes/preview',{rows:[first,{...first,extra:'not-an-input'}]},400);
 await post('outcomes/preview',{rows:Array(26).fill(first)},400);
 const preview=await post('outcomes/preview',{rows:[first]});
 await post('outcomes',{...first,sourceId:'OTHER-FIXTURE'});
 await post('outcomes/batch',{rows:[first],previewToken:preview.previewToken},409);
 const saved=(await (await get('/api/state')).json()).outcomes;
 assert.deepEqual(saved.map(item=>item.sourceId),['OTHER-FIXTURE']);
 const beforeRestart=await post('outcomes/preview',{rows:[first]});
 await close();const reopened=await connect();
 await reopened.post('outcomes/batch',{rows:[first],previewToken:beforeRestart.previewToken},409);
 assert.equal((await (await reopened.get('/api/state')).json()).outcomes.length,1);
});

test('一括プレビューはすべてのエラー行を返し、正常行があっても確定情報を発行しない',async t=>{
 const {post,get}=await app(t);
 const approved=await accepted(post);
 const base={draftId:approved.id,sourceId:'DIAG-FIXTURE',kind:'購入',evidence:'mock-only'};
 const created={...base,stage:'発生'};
 const rows=[{...base,stage:'承認'},created,{...base,stage:'入金',amountMinor:10,currency:'JPY'},
  {...base,stage:'承認'},created,{...base,stage:'入金',amountMinor:10,currency:'JPY'}];
 const result=await post('outcomes/preview',{rows},409);
 assert.equal(result.canApply,false);
 assert.equal(result.previewToken,undefined);
 assert.equal(result.recorded,3);
 assert.equal(result.replayed,1);
 assert.equal(result.rejected,2);
 assert.deepEqual(result.results.filter(r=>r.error).map(r=>r.row),[1,3]);
 assert.deepEqual((await (await get('/api/state')).json()).outcomes,[]);
 const good=await post('outcomes/preview',{rows:rows.filter((_,i)=>![0,2].includes(i))});
 assert.equal(good.canApply,true);assert.equal(good.rejected,0);
});

test('dots dispatch follows human input, records distinct revenue models, and learns from paid results', async t=>{
 const {get,post,close,connect}=await app(t);
 const lanes=async request=>(await (await request('/api/dots')).json()).lanes;
 const opinion=(laneId,priority)=>post('dots/opinion',{laneId,priority,reviewer:'現地担当',note:'この市場の検証順を変更'});
 await opinion('affiliate-en','hold');
 await opinion('fee-pt-BR','prefer');
 const one=await post('dots/dispatch',{roundId:'ROUND-1',limit:2});
 assert.deepEqual(one.allocations.map(a=>a.laneId),['fee-pt-BR','affiliate-ja']);
 assert.equal(new Set(one.allocations.map(a=>a.worker)).size,2);
 const [fee,affiliate]=one.allocations;
 const drafts=(await (await get('/api/state')).json()).drafts;
 assert.equal(drafts.length,2);
 assert.ok(drafts.every(d=>d.status==='下書き'&&d.region==='ZZ-DEMO'));
 assert.equal(drafts.find(d=>d.id===fee.draftId).lang,'pt-BR');
 const payload={draftId:fee.draftId,sourceId:'DEAL-1',kind:'成約',evidence:'fixture-deal'};
 await post('outcomes',{...payload,stage:'発生'},409);
 for(const a of one.allocations){
  await post('submit',{draftId:a.draftId});
  await post('review',{...reviewer,draftId:a.draftId});
 }
 await post('outcomes',{...payload,kind:'購入',stage:'発生'},409);
 await post('outcomes',{...payload,draftId:affiliate.draftId,stage:'発生'},409);
 await post('outcomes',{...payload,stage:'発生'});
 await post('outcomes',{...payload,stage:'承認'});
 assert.equal((await lanes(get)).find(l=>l.id===fee.laneId).counts.入金,0);
 const credit={...payload,stage:'入金',amountMinor:900,currency:'USD'};
 await post('outcomes',credit);
 assert.equal((await post('outcomes',credit)).replayed,true);
 await post('outcomes',{...payload,draftId:affiliate.draftId,kind:'購入',stage:'発生'},409);
 const after=(await lanes(get)).find(l=>l.id===fee.laneId);
 assert.deepEqual(after.counts,{発生:1,承認:1,入金:1});
 assert.deepEqual(after.paidMinor,{USD:'900'});
 const deals=(await (await get('/api/affiliate/funnel?kind=deal')).json()).kinds;
 assert.deepEqual(deals.map(d=>d.outcomes.入金),[1]);
 await opinion('fee-pt-BR','normal');
 assert.equal((await lanes(get))[0].id,fee.laneId);
 assert.match((await lanes(get))[0].reason,/模擬入金/);
 await close();
 const afterRestart=await connect();
 const replay=await afterRestart.post('dots/dispatch',{roundId:'ROUND-1',limit:2});
 assert.deepEqual(replay,{...one,replayed:true});
 await afterRestart.post('dots/dispatch',{roundId:'ROUND-1',limit:1},409);
 const next=await afterRestart.post('dots/dispatch',{roundId:'ROUND-2',limit:1});
 assert.deepEqual(next.allocations.map(a=>a.laneId),[fee.laneId]);
});

test('dots reject out-of-scope input and respect an all-hold decision',async t=>{
 const {get,post}=await app(t);
 await post('dots/opinion',{laneId:'real-market',priority:'prefer',reviewer:'test',note:'fake'},400);
 await post('dots/dispatch',{roundId:'bad',limit:4},400);
 for(const laneId of ['affiliate-ja','affiliate-en','fee-pt-BR']){
  await post('dots/opinion',{laneId,priority:'hold',reviewer:'test',note:'hold fixture'});
 }
 await post('dots/dispatch',{roundId:'HOLD',limit:3},409);
 const state=await (await get('/api/state')).json();
 assert.equal(state.drafts.length,0);
 assert.equal(state.dotRounds.length,0);
});

test('parallel dots claim a queued task at most once and completion is fenced and idempotent',async t=>{
 const {get,post,close,connect}=await app(t);
 const batch={roundId:'queue-parallel',limit:1};
 const queued=await post('dots/enqueue',batch);
 assert.equal(queued.queued.length,1);
 assert.deepEqual(await post('dots/enqueue',batch),{...queued,replayed:true});
 await post('dots/dispatch',batch,409);
 assert.equal((await (await get('/api/state')).json()).drafts.length,0);
 const claims=await Promise.all(Array.from({length:20},(_,i)=>post('dots/claim',{workerId:'dot-'+i}).then(r=>({r,i}))));
 const winners=claims.filter(c=>c.r.job);
 assert.equal(winners.length,1);
 const [{r,i}]=winners;
 const input={jobId:r.job.id,workerId:'dot-'+i,token:r.token,body:'Fictional copy'};
 await post('dots/complete',{...input,workerId:'other'},409);
 for(const path of ['/api/state','/api/dots/queue','/api/dashboard']){
  const raw=await (await get(path)).text();
  assert.ok(!raw.includes(r.token));
  assert.doesNotMatch(raw,/"hash"|"dotJobs"/);
 }
 await close();
 const restarted=await connect();
 const writes=await Promise.all(Array.from({length:10},()=>restarted.post('dots/complete',input)));
 assert.equal(new Set(writes.map(w=>w.draftId)).size,1);
 assert.equal(writes.filter(w=>!w.replayed).length,1);
 await restarted.post('dots/complete',{...input,body:'different'},409);
 const after=(await (await restarted.get('/api/state')).json()).drafts;
 assert.deepEqual(after.map(d=>d.status),['下書き']);
 await restarted.post('review',{...reviewer,draftId:after[0].id},409);
});
test('hold blocks unclaimed jobs and expired leases can be reclaimed only three times',async t=>{
 let time=0;
 const {get,post}=await app(t,()=>new Date(Date.UTC(2026,11,8)+time));
 const {queued:[job]}=await post('dots/enqueue',{roundId:'expiry',limit:1});
 const opinion=priority=>post('dots/opinion',{laneId:job.laneId,priority,reviewer:'human',note:'test'});
 await opinion('hold');
 assert.equal((await post('dots/claim',{workerId:'alpha'})).job,null);
 assert.equal((await (await get('/api/dots/queue')).json()).counts.held,1);
 await opinion('normal');
 const first=await post('dots/claim',{workerId:'alpha'});
 await post('dots/claim',{workerId:'alpha'},409);
 time=30_000;
 const firstResult={jobId:job.id,workerId:'alpha',token:first.token,body:'fixture'};
 await post('dots/complete',firstResult,409);
 const second=await post('dots/claim',{workerId:'beta'});
 assert.equal(second.job.id,job.id);
 assert.equal(second.attempt,2);
 await post('dots/complete',firstResult,409);
 time=60_000;
 assert.equal((await post('dots/claim',{workerId:'gamma'})).attempt,3);
 time=90_000;
 assert.equal((await post('dots/claim',{workerId:'delta'})).job,null);
 assert.equal((await (await get('/api/dots/queue')).json()).counts.exhausted,1);
});
test('DAT wallet previews currency-specific buyback budgets only from mock settled outcomes',async t=>{
 const {post}=await app(t);
 const a=await accepted(post);
 const b=await accepted(post,{...demo,lang:'en'});
 const add=async(d,sourceId,currency,amountMinor)=>{
  const base={draftId:d.id,sourceId,kind:'購入',evidence:'fixture'};
  await post('outcomes',{...base,stage:'発生'});
  await post('outcomes',{...base,stage:'承認'});
  if(currency)await post('outcomes',{...base,stage:'入金',currency,amountMinor});
 };
 await add(a,'SETTLED-USD','USD',999);
 await add(b,'SETTLED-JPY','JPY',12345);
 await add(a,'PENDING');
 const request={kind:'dat.buyback.preview',token:'DAT',chainId:84532,allocationBps:1250};
 await post('wallet/acceptProposalGrant',{...request,token:'EMA',consent:true},400);
 await post('wallet/acceptProposalGrant',{...request,allocationBps:10001,consent:true},400);
 const {id:grantId}=await post('wallet/acceptProposalGrant',{...request,consent:true});
 await post('wallet/readProposalContext',{...request,grantId,allocationBps:5000},403);
 const {snapshot}=await post('wallet/readProposalContext',{...request,grantId});
 assert.deepEqual(snapshot.currencies,[
  {currency:'JPY',settledOutcomes:1,grossSettledMinor:'12345',illustrativeBudgetMinor:'1543'},
  {currency:'USD',settledOutcomes:1,grossSettledMinor:'999',illustrativeBudgetMinor:'124'}
 ]);
 assert.equal(snapshot.buyback,'not-executed');
 assert.equal(snapshot.burn,'not-executed');
 await post('wallet/executeBuyback',{...request,grantId},404);
 await post('wallet/executeBurn',{...request,grantId},404);
 await post('wallet/revokeProposalGrant',{grantId});
 await post('wallet/readProposalContext',{...request,grantId},403);
});

test('two independent CLI dots share one local queue without duplicating drafts',async t=>{
 const {get,post,port}=await app(t);
 await post('dots/enqueue',{roundId:'two-processes',limit:1});
 const execute=promisify(execFile);
 const worker=fileURLToPath(new URL('dot-worker.mjs',import.meta.url));
 const reports=await Promise.all(['dot-process-a','dot-process-b'].map(async id=>{
  const {stdout}=await execute(process.execPath,[worker,id,String(port)],{timeout:10000});
  return JSON.parse(stdout);
 }));
 assert.equal(reports.filter(r=>r.draftId).length,1);
 assert.equal(reports.filter(r=>r.job===null).length,1);
 const queue=await (await get('/api/dots/queue')).json();
 assert.equal(queue.counts.complete,1);
});
