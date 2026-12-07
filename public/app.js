import {runDot} from './fixture-dot.js';
import {parseFixtureBatchCsv,encodeFixtureBatchCsv,readFixtureBatchCsv} from './batch-csv.js';

const $=id=>document.getElementById(id);
const el=(tag,value)=>{const x=document.createElement(tag);if(value!==undefined)x.textContent=value;return x;};
const values=form=>Object.fromEntries(new FormData(form));
const option=(value,label)=>{const o=el('option',label);o.value=value;return o;};
let db, hide, renderGeneration=0, scopeReadGeneration=0;
async function api(path,body){
 const r=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 const data=await r.json();if(!r.ok) throw Object.assign(new Error(data.error),{response:data});return data;
}
function feedback(message,error=false){
 const o=$('feedback');o.textContent=message;o.hidden=false;o.dataset.error=String(error);
 clearTimeout(hide);hide=setTimeout(()=>o.hidden=true,6500);
}
function bind(form,fn){
 form.addEventListener('submit',async e=>{e.preventDefault();try{await fn(values(form),e.submitter);}catch(err){feedback(err.message,true);}});
}
const btn=(label,action)=>{const b=el('button',label);if(action)b.value=action;return b;};
const input=(name,placeholder)=>{const i=el('input');i.name=name;i.placeholder=placeholder;i.required=true;i.setAttribute('aria-label',placeholder);return i;};
function tableRow(container,items){const tr=el('tr');for(const value of items)tr.append(el('td',value));container.append(tr);}
const candidateName=id=>db.candidates.find(c=>c.id===id)?.name||id;
async function render(){
 const generation=++renderGeneration;
 const params=new URLSearchParams(Object.entries(values($('funnel-filter'))).filter(([,v])=>v));
 const query=params.size?'?'+params:'';
 const {state,funnel,reviewQueue,coordinator,queue}=await api('dashboard'+query);
 if(generation!==renderGeneration)return;
 const candidate=$('candidate'),prev=candidate.value;
 const approved=$('approved'),prevDraft=approved.value;
 db=state;
 showFunnel(funnel);
 showCoordinator(coordinator);
 showDotQueue(queue);
 $('reviewQueue').replaceChildren();
 $('reviewQueueEmpty').hidden=reviewQueue.length>0;
 for(const row of reviewQueue){
  tableRow($('reviewQueue'),[row.name,[row.key.region,row.key.medium,row.key.lang].join(' / '),
   row.status,row.confirmed+'/'+row.total,row.expired,row.reviewPending,row.earliestExpiry??'—']);
  const actions=el('td');
  const open=btn('根拠を確認');
  open.type='button';
  open.setAttribute('aria-label',row.name+' '+row.key.lang+' の根拠を確認');
  open.addEventListener('click',()=>openReviewScope(row.key).catch(err=>feedback(err.message,true)));
  actions.append(open);$('reviewQueue').lastElementChild.append(actions);
 }

 $('funnel-csv').href='/api/affiliate/funnel.csv'+query;
 candidate.replaceChildren(...db.candidates.map(c=>option(c.id,c.name)));
 if(prev)candidate.value=prev;
 $('candidates').replaceChildren();
 for(const c of db.candidates)tableRow($('candidates'),[c.name,c.region,c.kind,(c.excluded?'対象外':c.id==='demo'?'模擬':'実案件は未確認')+'｜'+c.note]);
 approved.replaceChildren(option('','選択してください'),...db.drafts.filter(d=>d.status==='模擬承認済み').map(d=>option(d.id,d.lang+' / '+d.id.slice(0,8))));
 if(prevDraft&&[...approved.options].some(o=>o.value===prevDraft))approved.value=prevDraft;
 showOutcomeKinds();
 $('recordButton').disabled=approved.options.length===1;
 $('drafts').replaceChildren();
 if(!db.drafts.length)$('drafts').append(el('p','下書きはまだありません。'));
 for(const d of [...db.drafts].reverse()){
  const a=el('article');
  a.append(el('strong',[candidateName(d.candidateId),d.region,d.medium,d.lang,d.status].join(' / ')));
  if(d.dot)a.append(el('p',[d.dot.worker,d.dot.model==='affiliate'?'紹介報酬':'取引手数料',d.dot.reason].join(' / ')));
  const area=el('textarea');area.value=d.body;area.setAttribute('aria-label','原稿本文');area.readOnly=d.status!=='下書き';
  a.append(area);
  if(d.status==='下書き'){
   const form=el('form');form.append(btn('保存','save'),btn('人間の承認待ちへ','submit'));a.append(form);
   bind(form,async(_,b)=>{await api('submit',{draftId:d.id,body:area.value,submit:b.value==='submit'});await render();feedback('保存しました');});
  }else if(d.status==='承認待ち'){
   const form=el('form');
   const canApprove=d.candidateId==='demo'&&d.region==='ZZ-DEMO'&&d.medium==='web';
   const approve=btn('模擬承認','承認');approve.disabled=!canApprove;
   form.append(input('reviewer','確認者名'),input('note','レビュー根拠'),approve,btn('差戻し','差戻し'));
   if(!canApprove)a.append(el('p','条件が未確認のため承認できません。'));
   a.append(form);bind(form,async(v,b)=>{await api('review',{...v,draftId:d.id,decision:b.value});await render();feedback('レビューを記録しました');});
  }
  for(const h of d.reviews||[])a.append(el('p',h.decision+'｜'+h.reviewer+'｜'+h.reviewNote+'｜'+h.at));
  $('drafts').append(a);
 }
 $('outcomes').replaceChildren();
 const stages=['発生','承認','入金'];
 for(const o of db.outcomes){
  tableRow($('outcomes'),[o.sourceId,o.kind,...stages.map(s=>{
   const e=o.events.find(v=>v.stage===s);
   return e?e.at+' / '+e.evidence+(s==='入金'?' / '+e.currency+' '+e.amountMinor+' (最小単位)':''):'—';
  })]);
 }
 $('totals').textContent=stages.map(s=>s+' '+db.outcomes.filter(o=>o.events.some(e=>e.stage===s)).length+'件').join('　');
}
function showCoordinator(report){
 const select=$('dot-opinion').elements.laneId, previous=select.value;
 select.replaceChildren(...report.lanes.map(row=>option(row.id,row.label)));
 if(previous)select.value=previous;
 $('dot-lanes').replaceChildren();
 for(const row of report.lanes){
  const paid=Object.entries(row.paidMinor).map(([currency,amount])=>currency+' '+amount).join(' / ');
  tableRow($('dot-lanes'),[row.label,row.reason,row.opinion?row.opinion.reviewer+'｜'+row.opinion.note:'—',
   row.jobs,Object.values(row.counts).join(' / '),paid||'—']);
 }
}
function showOutcomeKinds(){
 const selected=$('outcome-kind'),previous=selected.value;
 const draft=db?.drafts.find(d=>d.id===$('approved').value);
 const kinds=draft?.dot?.model==='transaction-fee'?['成約']:['購入','申込み'];
 selected.replaceChildren(...kinds.map(k=>option(k,k)));
 if(kinds.includes(previous))selected.value=previous;
}
$('approved').addEventListener('change',showOutcomeKinds);
bind($('dot-opinion'),async v=>{
 await api('dots/opinion',v);await render();feedback('次の割り振りに人間の意見を反映します');
});
let roundId=crypto.randomUUID();
bind($('dots-dispatch'),async(v,button)=>{
 button.disabled=true;
 try{
  const result=await api('dots/enqueue',{roundId,limit:Number(v.limit)});
  roundId=crypto.randomUUID();
  await render();feedback(result.queued.length+'件を仕事キューに追加しました');
 }finally{button.disabled=false;}
});
const dotWorkerId='browser-'+crypto.randomUUID();
const queueLabels={ready:'待機',held:'保留',leased:'処理中',complete:'完了',exhausted:'期限切れ（上限）'};
function showDotQueue(queue){
 $('dot-queue-counts').textContent=Object.entries(queue.counts).map(([key,n])=>queueLabels[key]+' '+n+'件').join(' / ');
 $('dot-queue').replaceChildren();
 for(const job of queue.recent)tableRow($('dot-queue'),[job.laneId,queueLabels[job.status],job.worker??'—',job.attempts]);
}
$('dot-run').onclick=async()=>{
 $('dot-run').disabled=true;
 try{
  const result=await runDot(api,dotWorkerId);
  await render();
  feedback(result.draftId?'模擬下書きができました。人間のレビュー待ちです。':'処理できる仕事はありません。');
 }catch(e){feedback(e.message,true);}
 finally{$('dot-run').disabled=false;}
};
$('dot-refresh').onclick=()=>render().catch(e=>feedback(e.message,true));
let opsGeneration=0;
async function refreshOperations(){
 const generation=++opsGeneration;
 const report=await api('operations');
 if(generation!==opsGeneration)return;
 const body=$('ops-lanes');body.replaceChildren();
 const names={all:'全体',manual:'手動', 'affiliate-ja':'紹介 / 日本語','affiliate-en':'紹介 / 英語','fee-pt-BR':'手数料 / ポルトガル語'};
 for(const r of [report.overall,...report.lanes]){
  const curr=Object.entries(r.currencies).map(([code,v])=>code+' '+v.minor+'（'+v.settled+'件）').join(' / ');
  tableRow(body,[names[r.id],r.total,Object.values(r.approvalPending).join(' / '),Object.values(r.paymentPending).join(' / '),curr||'—']);
 }
 const q=report.queue;
 $('ops-queue').textContent='返却された仕事 '+q.everReleased+'件 / 再試行 '+q.retried+'件 / 上限終了 '+q.exhausted+'件';
}
$('ops-refresh').onclick=()=>refreshOperations().catch(e=>feedback(e.message,true));
let dailyGeneration=0;
async function refreshDaily(){
 const generation=++dailyGeneration;
 const data=values($('daily-filter'));
 const params=new URLSearchParams(Object.entries(data).filter(([,value])=>value));
 const report=await api('operations/daily?'+params.toString());
 if(generation!==dailyGeneration)return;
 const table=$('daily-rows');table.replaceChildren();
 for(const day of report.days){
  const payments=Object.entries(day.payments).map(([currency,amount])=>currency+' '+amount.amountMinor+'（'+amount.count+'件）').join(' / ');
  tableRow(table,[day.date,Object.values(day.cohort).join(' / '),Object.values(day.activity).join(' / '),payments||'—']);
 }
 $('daily-notes').textContent='不正な模擬行 '+report.ignoredInvalid+'件 / 重複 '+report.ignoredDuplicate+'件';
 $('daily-csv').href='/api/operations/daily.csv?'+new URLSearchParams(report.query).toString();
}
bind($('daily-filter'),async()=>refreshDaily());
function showFunnel(report){
 const tbody=$('affiliateFunnel');tbody.replaceChildren();
 for(const kind of report.kinds){
  const cells=(row,label,filter)=>[label,filter,row.outcomes['発生'],row.outcomes['承認'],row.outcomes['入金'],row.approvalPending,row.paymentPending];
  tableRow(tbody,cells(kind,kind.kind,report.filter.lang?'言語別小計 / '+report.filter.lang:(report.filter.from||report.filter.to)?'発生期間の小計':'全体'));
  for(const group of kind.groups)tableRow(tbody,cells(group,kind.kind,group.region+' / '+group.medium+' / '+group.lang));
 }
}
bind($('funnel-filter'),async()=>{await render();});
$('candidate').onchange=()=>{$('scope').elements.region.value=db.candidates.find(c=>c.id===$('candidate').value).region;$('checks').textContent='';};
$('scope').oninput=()=>{scopeReadGeneration++;$('checks').textContent='';$('evidenceHistory').replaceChildren();};
bind($('add'),async(v)=>{await api('candidates',v);$('add').reset();await render();feedback('未確認候補を追加しました');});
bind($('scope'),async(v,b)=>{
 const generation=++scopeReadGeneration;
 const c=await api('check',v);
 if(generation===scopeReadGeneration)showCheck(c);
 if(b.value==='draft'){await api('drafts',v);await render();feedback('下書きを作成しました');}
});
let batchPreview,batchGeneration=0;
function showBatchRows(rows=[]){
 const list=$('batch-rows');
 list.replaceChildren();
 for(const row of rows)tableRow(list,[row.row,row.stage??'—',row.error??(row.replayed?'登録済み':'新規')]);
 $('batch-results').hidden=!rows.length;
}
function clearBatchPreview(){
 batchGeneration++;
 batchPreview=null;
 $('batch-apply').disabled=true;
 $('batch-summary').textContent='';
 showBatchRows();
}
$('batch-json').addEventListener('input',clearBatchPreview);
$('batch-format').addEventListener('change',clearBatchPreview);
$('batch-file').addEventListener('change',async event=>{
 const selected=event.currentTarget.files?.[0];
 event.currentTarget.value='';
 if(!selected)return;
 clearBatchPreview();
 const generation=batchGeneration;
 try{
  const csv=await readFixtureBatchCsv(selected);
  if(generation!==batchGeneration)return;
  $('batch-format').value='csv';
  $('batch-json').value=csv;
  $('batch-summary').textContent='CSVを読み込みました。プレビューするまで送信・保存しません。';
 }catch(err){
  if(generation!==batchGeneration)return;
  $('batch-summary').textContent=err.message;
 }
});

$('batch-example').addEventListener('click',()=>{
 const draftId=$('approved').value;
 if(!draftId){feedback('模擬承認済みの原稿を選択してください',true);return;}
 const base={draftId,sourceId:'DUMMY-'+crypto.randomUUID().slice(0,8),kind:$('outcome-kind').value};
 const example=[
  {...base,stage:'発生',evidence:'mock-origin'},
  {...base,stage:'承認',evidence:'mock-approval'},
  {...base,stage:'入金',evidence:'mock-credit',amountMinor:100,currency:'JPY'}
 ];
 $('batch-json').value=$('batch-format').value==='csv'?encodeFixtureBatchCsv(example):JSON.stringify(example,null,2);
 clearBatchPreview();
});
bind($('batch-form'),async(_values,button)=>{
 const text=$('batch-json').value,format=$('batch-format').value;
 let rows;
 try{rows=format==='csv'?parseFixtureBatchCsv(text):JSON.parse(text);}
 catch(err){clearBatchPreview();throw Error(format==='csv'?err.message:'JSON配列の形式を確認してください');}
 if(button?.value!=='apply'){
  clearBatchPreview();
  const generation=batchGeneration;
  let result;
  try{result=await api('outcomes/preview',{rows});}
  catch(err){
   if(generation!==batchGeneration||$('batch-json').value!==text)return;
   if(!Array.isArray(err.response?.results))throw err;
   showBatchRows(err.response.results);
   $('batch-summary').textContent='修正が必要な行が '+err.response.rejected+' 件あります。保存していません。';
   return;
  }
  if(generation!==batchGeneration||$('batch-json').value!==text)return;
  if(result.canApply!==true||typeof result.previewToken!=='string')throw Error('プレビュー結果を確認できません');
  batchPreview={text,format,token:result.previewToken};
  $('batch-apply').disabled=false;
  showBatchRows(result.results);
  $('batch-summary').textContent='未保存。新規 '+result.recorded+' 行、登録済み '+result.replayed+' 行。';
 }else{
  if(!batchPreview||batchPreview.text!==text||batchPreview.format!==format)throw Error('最新の入力をプレビューしてください');
  const previewToken=batchPreview.token;
  clearBatchPreview();
  const generation=batchGeneration;
  try{
   const result=await api('outcomes/batch',{rows,previewToken});
   await render();
   if(generation===batchGeneration)$('batch-summary').textContent='保存済み。新規 '+result.recorded+' 行、登録済み '+result.replayed+' 行。';
  }catch(e){if(generation===batchGeneration)$('batch-summary').textContent='確定できませんでした。もう一度プレビューしてください。';throw e;}
 }
});
bind($('record'),async(v)=>{const r=await api('outcomes',{...v,amountMinor:Number(v.amountMinor)});await render();feedback(r.replayed?'同じ記録が登録済みです。件数は増えていません。':'模擬成果を記録しました');});
async function openReviewScope(scope){
 const form=$('scope');
 if(![...$('candidate').options].some(option=>option.value===scope.candidateId))return;
 for(const field of ['candidateId','region','medium','lang'])form.elements.namedItem(field).value=scope[field];
 $('checks').textContent='確認中…';
 $('evidenceHistory').replaceChildren();
 const generation=++scopeReadGeneration;
 const check=await api('check',scope);
 if(generation!==scopeReadGeneration)return;
 showCheck(check);
 $('evidencePanel').open=true;
 $('evidencePanel').querySelector('summary').focus();
}
function showCheck(c){
 $('checks').textContent=c.status+'｜'+Object.values(c.checks).map(x=>x.label+' '+x.status).join(' / ');
 const h=$('evidenceHistory');h.replaceChildren();
 if(!c.history.length){h.append(el('p','この条件の根拠履歴はありません。'));return;}
 for(const item of c.history){
  const row=el('p',c.checks[item.criterion].label+'｜'+item.decision+'｜'+item.reviewer+'｜'+item.confirmedOn+' ～ '+item.validThrough+'｜'+item.note);
  const link=el('a','公式根拠');link.href=item.source;link.target='_blank';link.rel='noopener noreferrer';
  row.append(' ',link);h.append(row);
 }
}
bind($('evidence'),async v=>{
 const target=values($('scope'));
 await api('evidence',{...target,...v});
 await render();
 const generation=++scopeReadGeneration;
 const check=await api('check',values($('scope')));
 if(generation===scopeReadGeneration)showCheck(check);
 feedback('根拠を台帳に追記しました');
});
let grant, walletGeneration=0;
function walletView(message){
 $('walletResult').textContent=message;
 for(const button of $('walletForm').querySelectorAll('button:not([value=grant])'))button.disabled=!grant;
}
async function revokeGrant(){
 const old=grant;grant=null;walletView('読み取り未許可');
 if(old)await api('wallet/revokeProposalGrant',{grantId:old.id});
}
function refreshAllocation(){
 const elements=$('walletForm').elements;
 const enabled=elements.kind.value==='dat.buyback.preview';
 $('allocation-label').hidden=!enabled;
 elements.allocationBps.disabled=!enabled;
 elements.allocationBps.required=enabled;
}
refreshAllocation();
$('walletForm').onchange=()=>{refreshAllocation();walletGeneration++;revokeGrant().catch(e=>feedback(e.message,true));};
bind($('walletForm'),async(v,b)=>{
 const scope={token:v.token,kind:v.kind,chainId:84532,...(v.kind==='dat.buyback.preview'?{allocationBps:Number(v.allocationBps)}:{})};
 if(b.value==='grant'){
  const generation=++walletGeneration;
  await revokeGrant();
  if(generation!==walletGeneration)return;
  const issued=await api('wallet/acceptProposalGrant',{...scope,consent:true});
  const selected=values($('walletForm'));
  if(generation!==walletGeneration||selected.token!==v.token||selected.kind!==v.kind||selected.allocationBps!==v.allocationBps){
   await api('wallet/revokeProposalGrant',{grantId:issued.id});return;
  }
  grant=issued;walletView(v.token+' / '+v.kind+' を許可しました。読み取りはまだ実行していません。');
 } else if(b.value==='revoke'){
  const generation=++walletGeneration;
  await revokeGrant();if(generation===walletGeneration)walletView('許可を解除しました。');
 } else {
  const current=grant;
  if(!current)return;
  try{
   const r=await api('wallet/readProposalContext',{...scope,grantId:current.id});
   if(grant===current)walletView(formatSnapshot(r.snapshot));
  }catch(e){
   if(grant===current){grant=null;walletView('読み取り不可。必要に応じて再許可してください。');}
   throw e;
  }
 }
});
function formatSnapshot(snapshot){
 if(snapshot.mode==='buyback-and-burn-preview'){
  return ['DAT 買い戻し・バーン模擬予算（実行なし） / '+snapshot.allocationBps+' bps',
   ...snapshot.currencies.map(c=>c.currency+' 模擬総入金 '+c.grossSettledMinor+' / 模擬予算 '+c.illustrativeBudgetMinor+'（最小単位）'),
   snapshot.currencies.length?'実残高や手数料控除後の資金ではありません。':'模擬入金はありません。'].join('\n');
 }
 if(snapshot.balanceRaw!==undefined)return '模擬残高（最小単位） '+snapshot.balanceRaw;
 const line=o=>Object.entries(o).map(([stage,count])=>stage+' '+count+'件').join(' / ');
 return ['模擬成果合計　'+line(snapshot.outcomes),...snapshot.groups.map(g=>g.region+' / '+g.medium+' / '+g.lang+'　'+line(g.outcomes))].join('\n');
}
render().catch(err=>feedback(err.message,true));
refreshOperations().catch(err=>feedback(err.message,true));

refreshDaily().catch(err=>feedback(err.message,true));
