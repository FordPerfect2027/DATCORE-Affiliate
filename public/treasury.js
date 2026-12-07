const $=id=>document.getElementById(id);
const form=$('statement-form'), workflow=$('workflow-form');
let status,preview,selected,archive,busy=false;
const money=(value,currency)=>currency+' '+value+'（最小単位）';
const stage={reconciled:'照合済み',approved:'承認済み','bought-back':'模擬買い戻し済み',burned:'模擬バーン済み'};
const requestStage={current:'有効',expired:'期限切れ',revoked:'取消済み',accepted:'受理済み'};
function notice(text,error=false){const o=$('workbench-feedback');o.textContent=text;o.dataset.error=String(error);}
function child(tag,text){const el=document.createElement(tag);el.textContent=text;return el;}
function row(texts){const tr=document.createElement('tr');tr.append(...texts.map(text=>child('td',text)));return tr;}
async function api(action,body){
 const r=await fetch('/api/treasury/'+action,body===undefined?{}:{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await r.json();
 if(!r.ok)throw Error(data.error??'模擬操作に失敗しました');
 return data;
}
function wrap(handler){return async e=>{
 e?.preventDefault();
 if(busy)return;
 busy=true;
 document.querySelector('main').setAttribute('aria-busy','true');
 try{await handler(e);}
 catch(error){notice(error.message,true);}
 finally{busy=false;document.querySelector('main').setAttribute('aria-busy','false');}
};}
function clearPreview(){
 preview=null;
 $('create').disabled=true;
 $('preview-lines').replaceChildren();
 $('reconcile-summary').textContent='';
}
function clearAttachments(){
 for(const id of ['wallet-request','wallet-response'])$(id).value='';
 $('download-request').disabled=true;
 $('download-response').disabled=true;
}
function fillPreview(next){
 preview=next;
 const messages={duplicate:'明細内で重複',reserved:'別の模擬案件で使用中','not-settled':'模擬入金なし',
  'currency-mismatch':'通貨不一致','amount-mismatch':'金額不一致'};
 $('preview-lines').replaceChildren(...next.lines.map(r=>row([r.line,r.sourceId,r.amountMinor,messages[r.problem]??'一致'])));
 $('reconcile-summary').textContent=next.canPrepare?'照合成功。模擬予算 '+money(next.previewBudgetMinor,next.statement.currency):
  '未照合行があるか、配分後の模擬予算が0です。';
 $('create').disabled=!next.canPrepare;
}
async function loadStatus(){
 status=await api('status');
 const names=status.cases.map(c=>{
  const o=child('option',c.statementId+' / '+stage[c.status]);o.value=c.id;return o;
 });
 const picker=$('case-picker'), empty=child('option','選択してください');empty.value='';
 picker.replaceChildren(empty,...names);
 if(selected&&status.cases.some(c=>c.id===selected.case.id))picker.value=selected.case.id;
 else if(selected){selected=null;clearAttachments();renderCase();}
 $('settlement-rows').replaceChildren(...status.settled.rows.map(r=>row([r.sourceId,r.currency,r.amountMinor,r.reserved?'模擬計画で使用中':'未使用'])));
 $('fill').disabled=!status.settled.rows.some(r=>!r.reserved);
}
function renderCase(){
 $('case-panel').hidden=!selected;
 if(!selected)return;
 const {case:c,plan,planHash,request,timeline,results}=selected;
 const fields=[['状態',stage[c.status]],['模擬入金',money(plan.grossMinor,plan.currency)],['模擬予算',money(plan.budgetMinor,plan.currency)],
  ['計画ハッシュ',planHash],['模擬案件の期限（UTC）',c.expiresAt]];
 if(request)fields.push(['署名依頼',requestStage[request.status]+' / 世代 '+request.generation],['署名依頼の期限（UTC）',request.expiresAt]);
 if(results.buyback)fields.push(['模擬買い戻し',results.buyback.mockDatUnits+' 模擬DAT単位']);
 if(results.burn)fields.push(['模擬バーン',results.burn.mockDatUnits+' 模擬DAT単位']);
 $('plan-details').replaceChildren(...fields.flatMap(([label,value])=>[child('dt',label),child('dd',value)]));
 $('action-history').replaceChildren(...timeline.map(e=>child('li',e.at+' · '+e.label)));
 const allowed={
  approve:c.status==='reconciled',
  request:c.status==='approved'&&request?.status!=='revoked',
  cancel:c.status==='approved'&&request?.status==='current',
  renew:c.status==='approved'&&['expired','revoked'].includes(request?.status),
  sign:c.status==='approved'&&request?.status==='current',
  accept:c.status==='approved'&&request?.status==='current',
  burn:c.status==='bought-back',archive:c.status==='burned',discard:true
 };
 for(const b of workflow.querySelectorAll('button'))b.disabled=!allowed[b.value];
}
async function choose(id){
 clearAttachments();
 selected=id?await api('inspect',{caseId:id}):null;
 renderCase();
}
function download(name,text){
 const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
 const link=document.createElement('a');link.href=url;link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function fileText(file,max){
 if(!file||file.size<1||file.size>max)throw Error('ファイルサイズを確認してください');
 const bytes=await file.arrayBuffer();
 try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
 catch{throw Error('UTF-8ファイルを選択してください');}
}
form.addEventListener('input',clearPreview);
$('statement-file').onchange=wrap(async()=>{form.elements.csv.value=await fileText($('statement-file').files[0],12000);clearPreview();});
$('signature-file').onchange=wrap(async()=>{$('wallet-response').value=await fileText($('signature-file').files[0],16000);});
$('refresh').onclick=wrap(async()=>{
 await loadStatus();
 if(selected)selected=await api('inspect',{caseId:selected.case.id});
 renderCase();
 notice('一覧を更新しました。');
});
$('fill').onclick=()=>{
 const first=status?.settled.rows.find(r=>!r.reserved);
 if(!first)return;
 form.elements.currency.value=first.currency;
 form.elements.csv.value='sourceId,amountMinor\n'+status.settled.rows.filter(r=>!r.reserved&&r.currency===first.currency)
  .map(r=>r.sourceId+','+r.amountMinor).join('\n');
 clearPreview();
};
form.onsubmit=wrap(async e=>{
 const data=Object.fromEntries(new FormData(form));
 data.allocationBps=Number(data.allocationBps);
 if(e.submitter?.value==='create'){
  if(!preview?.canPrepare)throw Error('先に明細を照合してください');
  selected=await api('create',{...data,previewHash:preview.previewHash,confirm:true});
  clearPreview();clearAttachments();renderCase();await loadStatus();
  notice('模擬計画を作成しました。');
 }else{
  fillPreview(await api('preview',data));
  notice('照合結果を表示しました。');
 }
});
$('case-picker').onchange=wrap(async()=>choose($('case-picker').value));
workflow.onsubmit=wrap(async e=>{
 if(!selected)return;
 const action=e.submitter?.value;
 if(!action)return;
 const data=Object.fromEntries(new FormData(workflow));
 const options={caseId:selected.case.id,planHash:selected.planHash,requestId:selected.request?.id,
  buybackExecutionId:selected.results.buyback?.executionId,reviewer:data.reviewer,reason:data.reason,confirm:workflow.elements.confirm.checked};
 workflow.elements.confirm.checked=false;
 if(action==='accept'){
  try{options.response=JSON.parse($('wallet-response').value);}
  catch{throw Error('署名応答JSONを確認してください');}
 }
 const result=await api(action,options);
 if(action==='archive'){
  archive=result;
  $('export-hash').textContent='別経路で共有する照合値 · '+result.trustSha256;
  $('download-proof').disabled=$('download-trust').disabled=false;
  notice('署名付きの模擬証跡を作成しました。');
  return;
 }
 if(action==='discard'){selected=null;clearAttachments();await loadStatus();renderCase();notice('模擬案件を破棄しました。');return;}
 selected=result;
 if(['cancel','renew'].includes(action))clearAttachments();
 if(result.attachment&&['request','renew'].includes(action)){
  $('wallet-request').value=JSON.stringify(result.attachment,null,2);
  $('download-request').disabled=false;
 }
 if(result.attachment&&action==='sign'){
  $('wallet-response').value=JSON.stringify(result.attachment,null,2);
  $('download-response').disabled=false;
 }
 renderCase();await loadStatus();notice('模擬操作の状態を更新しました。');
});
for(const [id,name,source] of [
 ['download-request','wallet-request.json',()=>$('wallet-request').value],
 ['download-response','wallet-response.json',()=>$('wallet-response').value],
 ['download-proof','proof.json',()=>archive?.proof],
 ['download-trust','trust.json',()=>archive?.trust]
])$(id).onclick=()=>{const data=source();if(data)download(name,data);};
$('proof-verify').onsubmit=wrap(async e=>{
 const v=new FormData(e.target);
 const result=$('verify-result');result.textContent='';
 const [proof,trust]=await Promise.all([fileText(v.get('proof'),65536),fileText(v.get('trust'),16384)]);
 const verified=await api('verify',{proof,trust,trustSha256:v.get('trustSha256')});
 result.textContent=JSON.stringify(verified,null,2);
 notice('模擬証跡を検証できました。');
});
loadStatus().catch(e=>notice(e.message,true));
