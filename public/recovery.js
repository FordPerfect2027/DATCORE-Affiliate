const $=id=>document.getElementById(id),form=$('recovery-form'), maxBytes=4*1024*1024;
let prepared,busy=false;
function notice(message,error=false){
 const output=$('recovery-feedback');output.textContent=message;output.dataset.error=String(error);
}
const pretty=value=>JSON.stringify(value,null,2);
function wrap(fn){return async e=>{
 e?.preventDefault();if(busy)return;
 busy=true;document.querySelector('main').setAttribute('aria-busy','true');
 try{await fn(e);}catch(error){notice(error.message,true);}
 finally{busy=false;document.querySelector('main').setAttribute('aria-busy','false');}
};}
async function api(route,body){
 const res=await fetch('/api/'+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const value=await res.json();
 if(!res.ok)throw Error(value.error??'模擬復元に失敗しました');
 return value;
}
function download(name,text){
 const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download=name;a.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function enable(){
 $('recovery-apply').disabled=!(prepared&&form.elements.confirm.checked);
}
form.addEventListener('input',e=>{
 if(e.target.name!=='confirm'){prepared=null;form.elements.confirm.checked=false;$('recovery-result').textContent='';}
 enable();
});
$('snapshot-export').onclick=wrap(async()=>{
 const data=await api('audit/snapshot');
 download('datcore-audit-snapshot.json',data.snapshot);
 $('snapshot-result').textContent='記録 '+data.count+'件 · 別経路で共有するSHA-256: '+data.snapshotSha256;
 notice('模擬バックアップを作成しました。');
});
form.onsubmit=wrap(async e=>{
 if(e.submitter?.value==='restore'){
  if(!prepared||!form.elements.confirm.checked)throw Error('事前確認と明示承認が必要です');
  const data=await api('recovery/restore',{...prepared,confirm:true});
  form.elements.confirm.checked=false;
  enable();$('recovery-result').textContent=pretty(data);
  $('recovery-inspect').elements.recoveryId.value=data.recoveryId;
  notice(data.replayed?'この隔離復元はすでに確認済みです。':'隔離復元を実行し、全記録を再検証しました。');
 }else{
  prepared=null;enable();$('recovery-result').textContent='';
  const file=form.elements.snapshot.files[0], snapshotSha256=form.elements.snapshotSha256.value;
  if(!file||!file.size||file.size>maxBytes)throw Error('4 MiB以下のJSONを選択してください');
  let snapshot;
  try{snapshot=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());}
  catch{throw Error('UTF-8のバックアップが必要です');}
  const result=await api('recovery/preview',{snapshot,snapshotSha256});
  if(file!==form.elements.snapshot.files[0]||snapshotSha256!==form.elements.snapshotSha256.value)throw Error('入力が変更されました');
  prepared={snapshot,snapshotSha256,previewToken:result.previewToken};
  const {previewToken,...visible}=result;
  $('recovery-result').textContent=pretty(visible);
  notice('事前確認しました。まだ復元されていません。');enable();
 }
});
$('recovery-inspect').onsubmit=wrap(async e=>{
 $('recovery-inspect-result').textContent='';
 const data=await api('recovery/inspect',Object.fromEntries(new FormData(e.target)));
 $('recovery-inspect-result').textContent=pretty(data);
 notice('隔離復元を再検証しました。');
});
$('receipt-form').onsubmit=wrap(async e=>{
 $('receipt-result').textContent='';
 const values=Object.fromEntries(new FormData(e.target));
 values.minimumConfirmations=Number(values.minimumConfirmations);
 const {result}=await api('recovery/receipt',values);
 $('receipt-result').textContent=pretty(result);
 notice(result.verified?'模擬レシートを照合できました。':'一致しない模擬レシートを検出しました。');
});
