const $=id=>document.getElementById(id);
const intake=$('audit-import'),filter=$('audit-filter');
let busy=false,prepared,nextCursor,selected;
const msg=(message,error=false)=>{const view=$('audit-feedback');view.textContent=message;view.dataset.error=String(error);};
function wrap(fn){return async event=>{
 event?.preventDefault();if(busy)return;
 busy=true;document.querySelector('main').setAttribute('aria-busy','true');
 try{await fn(event);}
 catch(e){msg(e.message,true);}
 finally{busy=false;document.querySelector('main').setAttribute('aria-busy','false');}
};}
async function api(path,data){
 const response=await fetch('/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const result=await response.json();
 if(!response.ok)throw Error(result.error??'監査操作に失敗しました');
 return result;
}
async function jsonFile(file,max){
 if(!file||!file.size||file.size>max)throw Error('JSONファイルのサイズを確認してください');
 try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());}
 catch{throw Error('UTF-8のJSONファイルを選択してください');}
}
const pretty=data=>JSON.stringify(data,null,2);
const syncSave=()=>{$('audit-save').disabled=!(prepared&&intake.elements.confirm.checked);};
intake.addEventListener('input',event=>{
 if(event.target.name!=='confirm'){
  prepared=null;
  intake.elements.confirm.checked=false;
  $('import-result').textContent='';
 }
 syncSave();
});
function cell(text){const td=document.createElement('td');td.textContent=text;return td;}
function clearDetail(){
 selected=null;$('audit-detail').textContent='';
 $('audit-proof-download').disabled=$('audit-trust-download').disabled=true;
}
async function details(planHash){
 clearDetail();
 selected=(await api('audit/inspect',{planHash})).record;
 $('audit-detail').textContent=pretty(selected);
 $('audit-proof-download').disabled=$('audit-trust-download').disabled=false;
}
async function refresh(cursor=null){
 const params=new URLSearchParams(new FormData(filter));
 $('audit-csv').href='/api/audit.csv?'+params.toString();
 if(cursor)params.set('cursor',cursor);
 const data=await api('audit?'+params.toString());
 nextCursor=data.nextCursor;$('audit-next').disabled=!nextCursor;
 $('audit-inventory').textContent='一致 '+data.matching+'件 / 署名・形式が壊れている記録 '+data.corruptedCount+'件';
 const body=$('audit-rows');
 body.replaceChildren(...data.rows.map(record=>{
  const tr=document.createElement('tr'),target=document.createElement('button'),td=document.createElement('td');
  target.type='button';target.textContent=record.planHash.slice(0,12);target.setAttribute('aria-label','計画 '+record.planHash+' の詳細');
  target.onclick=wrap(()=>details(record.planHash));
  td.append(target);
  tr.append(td,...[record.recordedAt,record.currency+' '+record.spentMinor,record.mockDatUnitsBurned,record.policy,
   record.walletHandoffVerified?'署名依頼も検証済み':'執行証跡のみ'].map(cell));
  return tr;
 }));
}
intake.onsubmit=wrap(async e=>{
 if(e.submitter?.value==='save'){
  if(!prepared||!intake.elements.confirm.checked)throw Error('先に証跡の検証と保存を確認してください');
  const result=await api('audit/register',{...prepared,confirm:true});
  intake.elements.confirm.checked=false;syncSave();
  msg(result.replayed?'同じ証跡がすでに登録されています。':'模擬証跡を保存しました。');
  await refresh();await details(result.record.planHash);
 }else{
  prepared=null;syncSave();$('import-result').textContent='';
  const proofFile=intake.elements.proof.files[0], trustFile=intake.elements.trust.files[0], hash=intake.elements.trustSha256.value;
  const [proof,trust]=await Promise.all([jsonFile(proofFile,65536),jsonFile(trustFile,16384)]);
  const next={proof,trust,trustSha256:hash};
  const result=await api('treasury/verify',next);
  // Never allow a result to authorize a later file selection.
  if(intake.elements.proof.files[0]!==proofFile||intake.elements.trust.files[0]!==trustFile||
   intake.elements.trustSha256.value!==next.trustSha256)throw Error('選択が変わりました。もう一度検証してください');
  prepared=next;$('import-result').textContent=pretty(result);
  msg('証跡を検証しました。まだ保存されていません。');syncSave();
 }
});
filter.onsubmit=wrap(async()=>{clearDetail();await refresh();});
$('audit-first').onclick=wrap(async()=>{clearDetail();await refresh();});
$('audit-next').onclick=wrap(async()=>{if(nextCursor){clearDetail();await refresh(nextCursor);}});
function download(name,text){
 const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
 const link=document.createElement('a');link.href=url;link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
for(const name of ['proof','trust'])$('audit-'+name+'-download').onclick=wrap(async()=>{
 if(!selected)return;
 const archive=await api('audit/archive',{planHash:selected.planHash});
 download(name+'.json',archive[name]);
});
refresh().catch(error=>msg(error.message,true));
