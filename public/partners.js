const $=id=>document.getElementById(id), intake=$('partner-import'), bind=$('partner-bind'), exportsForm=$('partner-settlement'), consolidated=$('partner-consolidate');
let status,permit,settlement,busy=false;
const values=form=>Object.fromEntries(new FormData(form));
function notify(message,error=false){
 const panel=$('partner-feedback');panel.textContent=message;panel.dataset.error=String(error);
}
function wrap(fn){return async event=>{
 event?.preventDefault();if(busy)return;
 busy=true;document.querySelector('main').setAttribute('aria-busy','true');
 try{await fn(event);}catch(e){notify(e.message,true);}
 finally{busy=false;document.querySelector('main').setAttribute('aria-busy','false');}
};}
async function api(action,body){
 const response=await fetch('/api/partners'+(action?'/'+action:''),body===undefined?{}:{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const result=await response.json();if(!response.ok)throw Error(result.error??'模擬取込に失敗しました');return result;
}
const child=(tag,text)=>{const node=document.createElement(tag);node.textContent=text??'';return node;};
function row(items){const tr=document.createElement('tr');tr.append(...items.map(x=>child('td',x)));return tr;}
function options(select,items){
 const before=select.value;
 select.replaceChildren(...items.map(([value,label])=>{const option=child('option',label);option.value=value;return option;}));
 if([...select.options].some(o=>o.value===before))select.value=before;
}
function sync(){ $('partner-apply').disabled=!(permit&&intake.elements.confirm.checked); }
function resetPreview(){
 permit=null;intake.elements.confirm.checked=false;
 $('partner-preview').textContent='';$('partner-results').replaceChildren();sync();
}
function resetSettlement(){
 settlement=null;$('partner-settlement-id').textContent='';$('partner-download').disabled=true;
}
async function refresh(){
 status=await api();
 options(bind.elements.draftId,[['','模擬原稿を選択'],...status.approved.map(d=>[d.id,d.lang+' / '+d.id.slice(0,8)])]);
 options($('partner-example-binding'),[['','割り当てを選択'],...status.bindings.map((b,i)=>[String(i),b.provider+' / '+b.campaign])]);
 $('partner-bindings').replaceChildren(...status.bindings.map(b=>child('li',b.provider+' / '+b.campaign+' → '+b.draftId.slice(0,8))));
 $('partner-batches').replaceChildren(...status.batches.map(b=>row([b.provider,b.batchId,b.inserted,b.reused,b.countSettled])));
 const batches=status.batches.map((b,i)=>[String(i),b.provider+' / '+b.batchId]);
 options(exportsForm.elements.batch,[['','バッチを選択'],...batches]);
 options(consolidated.elements.batches,batches);
 consolidated.elements.batches.selectedIndex=-1;
}
bind.onsubmit=wrap(async()=>{
 await api('bind',{...values(bind),confirm:bind.elements.confirm.checked});bind.elements.confirm.checked=false;
 resetPreview();await refresh();notify('模擬キャンペーンを割り当てました。');
});
$('partner-refresh').onclick=wrap(async()=>{resetPreview();resetSettlement();await refresh();});
$('partner-example').onclick=wrap(()=>{
 const selected=$('partner-example-binding').value, binding=selected&&status?.bindings[Number(selected)];
 if(!binding)throw Error('先に割り当てを選択してください');
 const short=crypto.randomUUID().slice(0,12), at=new Date().toISOString(), atlas=binding.provider==='atlas-fixture';
 const kind=status.approved.find(d=>d.id===binding.draftId)?.laneId==='fee-pt-BR'?'deal':'purchase';
 const types=atlas?['created','approved','settled']:['conversion','validated','remitted'];
 const events=types.map((type,i)=>({eventId:'DEMO-'+short+'-'+i,conversionId:'DEMO-'+short,type,kind,occurredAt:at,
  ...(i===2?{currency:'USD',amount:atlas?'2000':'20.00'}:{})}));
 intake.elements.packet.value=JSON.stringify({schema:'datcore-fixture-partner-feed-v1',fixture:true,provider:binding.provider,
  campaign:binding.campaign,batchId:'DEMO-BATCH-'+short,events},null,2);
 resetPreview();
});
$('partner-file').onchange=wrap(async e=>{
 const file=e.target.files[0];
 if(!file||file.size<1||file.size>48000)throw Error('48 KB以下のJSONを選択してください');
 const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
 if(file!==e.target.files[0])throw Error('選択したファイルが変わりました');
 intake.elements.packet.value=text;resetPreview();
});
intake.addEventListener('input',event=>{if(event.target.name==='confirm')sync();else resetPreview();});
function show(result){
 const label={new:'新規',repeat:'再送済み',rejected:'拒否'};
 $('partner-results').replaceChildren(...result.results.map(x=>row([x.line,x.eventId,x.stage,label[x.status]+(x.error?' / '+x.error:'')])));
 $('partner-preview').textContent=result.replayed?'この模擬バッチは取り込み済みです。':
  result.rejected?'拒否 '+result.rejected+'件。いずれの行も保存しません。':
  '新規 '+result.batch.inserted+'件 / 再送 '+result.batch.reused+'件'+(result.committed?' / 確定済み':' / 未確定');
}
intake.onsubmit=wrap(async event=>{
 const raw=intake.elements.packet.value, isApply=event.submitter?.value==='apply';
 if(!isApply)resetPreview();
 let packet;
 try{packet=JSON.parse(raw);}catch{throw Error('模擬明細のJSONを確認してください');}
 if(isApply){
  if(!permit||!intake.elements.confirm.checked)throw Error('事前確認と明示承認が必要です');
  const token=permit.token;
  resetPreview();
  const result=await api('apply',{packet,previewToken:token,confirm:true});
  show(result);await refresh();notify(result.replayed?'この模擬明細は取り込み済みです。':'模擬明細を取り込みました。');
 }else{
  const result=await api('preview',{packet});
  if(raw!==intake.elements.packet.value)throw Error('明細の選択が変わったため、もう一度照合してください');
  permit=result.permit;show(result);sync();
  notify(result.replayed?'取り込み済みのバッチです。':'事前確認しました。台帳はまだ変更されていません。');
 }
});
exportsForm.addEventListener('input',resetSettlement);
consolidated.addEventListener('input',resetSettlement);
function displaySettlement(data){
 settlement=data;
 $('partner-settlement-id').textContent='明細ID '+data.statementId+' / '+data.currency+' / '+data.count+'件'+
  (data.totalMinor?' / 合計 '+data.totalMinor+'（最小単位）':'');
 $('partner-download').disabled=false;notify('模擬入金CSVを準備しました。');
}
exportsForm.onsubmit=wrap(async()=>{
 resetSettlement();
 const v=values(exportsForm), batch=v.batch&&status?.batches[Number(v.batch)];
 if(!batch)throw Error('取り込み済みバッチを選択してください');
 displaySettlement(await api('settlement',{provider:batch.provider,batchId:batch.batchId,currency:v.currency}));
});
consolidated.onsubmit=wrap(async()=>{
 resetSettlement();
 const v=new FormData(consolidated);
 const batches=v.getAll('batches').map(i=>{
  const {provider,batchId}=status.batches[Number(i)];
  return {provider,batchId};
 });
 displaySettlement(await api('consolidate',{batches,currency:v.get('currency')}));
});
$('partner-integrity').onclick=wrap(async()=>{
 const report=await api('integrity');
 $('partner-integrity-result').textContent=JSON.stringify(report,null,2);
 notify(report.verified?'模擬取込と成果台帳が一致しました。':'模擬取込と成果台帳に差異があります。',!report.verified);
});
$('partner-download').onclick=()=>{
 if(!settlement)return;
 const text=new Blob([settlement.csv],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(text),link=document.createElement('a');link.href=url;link.download=settlement.statementId+'.csv';link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
};
refresh().catch(error=>notify(error.message,true));
