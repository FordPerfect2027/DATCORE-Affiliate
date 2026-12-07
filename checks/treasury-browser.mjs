import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {makeServer} from '../server.mjs';

const browserPath=[process.env.DATCORE_CHROMIUM,
 process.env.ProgramFiles&&join(process.env.ProgramFiles,'Google','Chrome','Application','chrome.exe'),
 process.env['ProgramFiles(x86)']&&join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe'),
 '/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
assert.ok(browserPath,'Set DATCORE_CHROMIUM to a trusted, installed Chromium browser');
assert.equal(typeof WebSocket,'function','Use Node.js 22+ for the optional browser smoke test');
const dir=mkdtempSync(join(tmpdir(),'datcore-v047-browser-'));
const server=makeServer(join(dir,'fixture.json'));
let browser,ws;
async function until(fn,label){
 for(let n=0;n<100;n++){const value=await fn();if(value)return value;await wait(100);}
 throw Error('Timeout: '+label);
}
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const root='http://127.0.0.1:'+server.address().port;
 const post=async(path,body)=>{
  const r=await fetch(root+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await r.json();assert.ok(r.ok,JSON.stringify(result));return result;
 };
 const draft=await post('drafts',{candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:'en'});
 await post('submit',{draftId:draft.id,submit:true});
 await post('review',{draftId:draft.id,decision:'承認',reviewer:'Fixture reviewer',note:'Synthetic'});
 for(const stage of ['発生','承認','入金'])await post('outcomes',{draftId:draft.id,sourceId:'BROWSER-FIXTURE',stage,
  kind:'購入',evidence:'Browser fixture',...(stage==='入金'?{currency:'USD',amountMinor:2000}:{})});

 browser=spawn(browserPath,['--headless=new','--disable-background-networking','--no-first-run','--no-default-browser-check',
  '--remote-debugging-port=0','--user-data-dir='+join(dir,'profile'),'about:blank'],{stdio:'ignore',windowsHide:true});
 let failed;browser.on('error',e=>{failed=e;});
 const portFile=join(dir,'profile','DevToolsActivePort');
 const port=await until(()=>{
  if(failed)throw failed;
  if(browser.exitCode!==null)throw Error('Chromium exited before launch (code '+browser.exitCode+')');
  return existsSync(portFile)&&readFileSync(portFile,'utf8').split(/\r?\n/)[0];
 },'Chromium debug port');
 const page=await until(async()=>{
  try{return (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page');}catch{}
 },'test page');
 ws=new WebSocket(page.webSocketDebuggerUrl);await once(ws,'open');
 let nextId=0;
 const errors=[];
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});
 function cdp(method,params={}){
  return new Promise((resolve,reject)=>{
   const id=++nextId;
   const timer=setTimeout(()=>{ws.removeEventListener('message',listener);reject(Error('CDP timeout: '+method));},10000);
   function listener(e){const m=JSON.parse(e.data);if(m.id!==id)return;clearTimeout(timer);ws.removeEventListener('message',listener);
    if(m.error)reject(Error(JSON.stringify(m.error)));else resolve(m.result);}
   ws.addEventListener('message',listener);ws.send(JSON.stringify({id,method,params}));
  });
 }
 const evalInPage=async expression=>{
  const r=await cdp('Runtime.evaluate',{expression,returnByValue:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
 };
 const waitFor=async(label,expression)=>{
  try{return await until(()=>evalInPage(expression),label);}
  catch(error){
   const state=await evalInPage("({feedback:document.querySelector('#workbench-feedback')?.textContent,details:document.querySelector('#plan-details')?.textContent})");
   throw Error(error.message+' '+JSON.stringify(state),{cause:error});
  }
 };
 const idle=()=>waitFor('workbench idle',"document.querySelector('main').getAttribute('aria-busy')!=='true'");
 const click=async selector=>{await idle();return evalInPage('document.querySelector('+JSON.stringify(selector)+').click()');};
 await cdp('Runtime.enable');
 await cdp('Page.navigate',{url:root+'/treasury'});
 await waitFor('settlement row',"document.querySelector('#settlement-rows')?.textContent.includes('BROWSER-FIXTURE')");
 await click('#fill');await click('#statement-form button[value=preview]');
 await waitFor('verified input',"document.querySelector('#create')?.disabled===false");
 await click('#create');
 await waitFor('created plan',"document.querySelector('#workflow-form button[value=approve]')?.disabled===false");
 const action=async(name,confirmed=true)=>{
  await idle();
  if(confirmed)await evalInPage("document.querySelector('#workflow-form input[name=confirm]').checked=true");
  await click('#workflow-form button[value='+name+']');
 };
 await evalInPage("(()=>{const f=document.querySelector('#workflow-form');f.elements.reviewer.value='UI fixture reviewer';f.elements.reason.value='Checked synthetic plan';})()");
 await action('approve');await waitFor('approved',"document.querySelector('#workflow-form button[value=request]')?.disabled===false");
 await action('request',false);await waitFor('request download',"document.querySelector('#download-request')?.disabled===false");
 await action('cancel');await waitFor('cancelled',"document.querySelector('#workflow-form button[value=renew]')?.disabled===false");
 await action('renew');await waitFor('renewed',"document.querySelector('#plan-details')?.textContent.includes('世代 2')");
 await action('sign');await waitFor('signed',"document.querySelector('#wallet-response')?.value.includes('handoffSignatures')");
 await action('accept');await waitFor('mock buyback',"document.querySelector('#workflow-form button[value=burn]')?.disabled===false");
 await action('burn');await waitFor('mock burn',"document.querySelector('#workflow-form button[value=archive]')?.disabled===false");
 await action('archive',false);await waitFor('downloadable proof',"document.querySelector('#download-proof')?.disabled===false");
 assert.equal(await evalInPage("document.querySelector('#proof-verify input[name=trustSha256]').value"),'');
 const {cases:[selected]}=await (await fetch(root+'/api/treasury/status')).json();
 const archive=await post('treasury/archive',{caseId:selected.id});
 await idle();
 await evalInPage('('+String(data=>{
  const f=document.querySelector('#proof-verify');
  for(const key of ['proof','trust']){
   const transfer=new DataTransfer();
   transfer.items.add(new File([data[key]],key+'.json',{type:'application/json'}));
   f.elements[key].files=transfer.files;
  }
  f.elements.trustSha256.value=data.trustSha256;
  f.querySelector('button').click();
 })+')('+JSON.stringify(archive)+')');
 await waitFor('independent upload verification',"document.querySelector('#verify-result')?.textContent.includes('walletHandoffVerified')");
 await cdp('Page.navigate',{url:root+'/audit'});
 await waitFor('audit ready',"document.querySelector('#audit-inventory')?.textContent.includes('一致 0件')");
 await evalInPage('('+String(data=>{
  const form=document.querySelector('#audit-import');
  for(const key of ['proof','trust']){
   const transfer=new DataTransfer();
   transfer.items.add(new File([data[key]],key+'.json',{type:'application/json'}));
   form.elements[key].files=transfer.files;
  }
  form.elements.trustSha256.value=data.trustSha256;
  form.querySelector('button[value=verify]').click();
 })+')('+JSON.stringify(archive)+')');
 await waitFor('audit read-only preview',"document.querySelector('#import-result')?.textContent.includes('walletHandoffVerified')");
 await idle();
 assert.equal(await evalInPage("document.querySelectorAll('#audit-rows tr').length"),0);
 await evalInPage("(()=>{const input=document.querySelector('#audit-import input[name=confirm]');input.checked=true;input.dispatchEvent(new Event('input',{bubbles:true}));})()");
 await click('#audit-save');
 await waitFor('audit saved',"document.querySelector('#audit-feedback')?.textContent.includes('模擬証跡を保存しました')");
 await cdp('Page.reload');
 await waitFor('audit retained',"document.querySelectorAll('#audit-rows tr').length===1");
 await click('#audit-rows button');
 await waitFor('audit detail',"document.querySelector('#audit-detail')?.textContent.includes('mockDatUnitsBurned')");
 await idle();
 await cdp('Page.navigate',{url:root+'/'});
 await waitFor('Tokyo daily report',"document.querySelectorAll('#daily-rows tr').length===7");
 assert.deepEqual(errors,[]);
 console.log('BROWSER PASS: settlement → approval → cancel/renew → simulate → verify → audit save/reload → Tokyo daily report');
}finally{
 if(ws)ws.close();
 if(browser&&browser.pid&&browser.exitCode===null){const exited=once(browser,'exit');browser.kill();await exited;}
 if(server.listening)await new Promise(resolve=>server.close(resolve));
 try{rmSync(dir,{recursive:true,force:true,maxRetries:3});}catch{}
}
