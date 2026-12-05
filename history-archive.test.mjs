import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('./checks/history-archive.mjs',import.meta.url));
const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:8000});
let pq=true;
try{generateKeyPairSync('ml-dsa-65');}catch(e){
 if(!['ERR_INVALID_ARG_VALUE','ERR_OSSL_EVP_UNSUPPORTED','ERR_CRYPTO_UNSUPPORTED_OPERATION'].includes(e.code))throw e;
 pq=false;
}
test('別プロセスで鍵なし検証、チェックポイントすり替え・履歴の削除・上書きを拒否',{skip:!pq},t=>{
 const workspace=mkdtempSync(join(tmpdir(),'datcore-pqc-portable-'));
 t.after(()=>rmSync(workspace,{recursive:true,force:true}));
 const dir=join(workspace,'package');
 const made=run('create',dir);
 assert.equal(made.status,0,made.stderr);
 const pin=made.stdout.match(/[a-f0-9]{64}/)?.[0];
 assert.ok(pin);
 assert.deepEqual(readdirSync(dir).sort(),['records.json','trust.json']);
 const records=join(dir,'records.json'),trust=join(dir,'trust.json');
 const verification=run('verify',records,trust,pin);
 assert.equal(verification.status,0,verification.stderr);
 assert.match(verification.stdout,/Verified 3 fixture records/);
 assert.notEqual(run('create',dir).status,0);
 assert.match(run('verify',records,trust,'0'.repeat(64)).stderr,/TRUST_SHA256_MISMATCH/);
 const fakeTrust=join(workspace,'fake-trust.json');
 writeFileSync(fakeTrust,readFileSync(trust,'utf8').replace('"count":3','"count":2'));
 assert.match(run('verify',records,fakeTrust,pin).stderr,/TRUST_SHA256_MISMATCH/);
 const fakeRecords=join(workspace,'fake-records.json');
 const parsed=JSON.parse(readFileSync(records,'utf8'));
 parsed.records.pop();writeFileSync(fakeRecords,JSON.stringify(parsed)+'\n');
 assert.match(run('verify',fakeRecords,trust,pin).stderr,/HISTORY_VERIFICATION_FAILED/);
});

test('別プロセスで耐量子移行をまたぐ追記を検証し、巻き戻しと別履歴を拒否',{skip:!pq},t=>{
 const workspace=mkdtempSync(join(tmpdir(),'datcore-pqc-extension-'));
 t.after(()=>rmSync(workspace,{recursive:true,force:true}));
 const series=folder=>{
  const output=run('create-series',folder);
  assert.equal(output.status,0,output.stderr);
  const before=output.stdout.match(/^Previous trust SHA-256: ([a-f0-9]{64})$/m)?.[1];
  const after=output.stdout.match(/^Trust SHA-256: ([a-f0-9]{64})$/m)?.[1];
  assert.ok(before&&after);
  return {before,after,old:join(folder,'previous-trust.json'),current:join(folder,'trust.json'),
   oldRecords:join(folder,'previous-records.json'),records:join(folder,'records.json')};
 };
 const one=series(join(workspace,'first')),two=series(join(workspace,'second'));
 function extend(records,old,oldPin,next,nextPin){return run('verify-extension',records,old,oldPin,next,nextPin);}
 const valid=extend(one.records,one.old,one.before,one.current,one.after);
 assert.equal(valid.status,0,valid.stderr);
 assert.match(valid.stdout,/1 -> 4 fixture records/);
 const snapshots=JSON.parse(readFileSync(one.records,'utf8')).records.map(entry=>JSON.parse(entry.receipt.payload).snapshot);
 assert.deepEqual(snapshots.map(s=>Object.values(s.outcomes)),[[1,0,0],[1,1,0],[1,1,1],[2,1,1]]);
 assert.deepEqual(snapshots[3].groups.map(g=>[g.lang,Object.values(g.outcomes)]),[['en',[1,0,0]],['ja',[1,1,1]]]);
 assert.doesNotMatch(JSON.stringify(snapshots),/MOCK-WORKFLOW|Offline fixture reviewer|fixture-credit/);

 assert.match(extend(one.oldRecords,one.current,one.after,one.old,one.before).stderr,/HISTORY_EXTENSION_FAILED/);
 assert.match(extend(two.records,one.old,one.before,two.current,two.after).stderr,/HISTORY_EXTENSION_FAILED/);
 assert.match(extend(one.records,one.old,one.after,one.current,one.after).stderr,/TRUST_SHA256_MISMATCH/);
 assert.equal(run('verify',one.records,one.current,one.after).status,0);
});

test('ローカルの検証済み地点を次回も使い、同時更新・巻き戻し・不正ファイルを拒否',{skip:!pq},async t=>{
 const dir=mkdtempSync(join(tmpdir(),'datcore-pqc-local-state-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const dataset=join(dir,'series'),state=join(dir,'verifier');
 const made=run('create-series',dataset);
 assert.equal(made.status,0,made.stderr);
 const previous=made.stdout.match(/^Previous trust SHA-256: ([a-f0-9]{64})$/m)?.[1];
 const next=made.stdout.match(/^Trust SHA-256: ([a-f0-9]{64})$/m)?.[1];
 assert.ok(previous&&next);
 const oldArgs=[join(dataset,'previous-records.json'),join(dataset,'previous-trust.json'),previous];
 const newArgs=[join(dataset,'records.json'),join(dataset,'trust.json'),next];
 const original=run('init-state',state,...oldArgs);assert.equal(original.status,0,original.stderr);
 const statePath=join(state,'checkpoint.json');
 const before=readFileSync(statePath);
 assert.equal(JSON.parse(run('state-status',state).stdout).checkpoint.count,1);
 const preview=run('preview-state',state,...newArgs);assert.equal(preview.status,0,preview.stderr);
 const view=JSON.parse(preview.stdout);
 assert.equal(view.stateChanged,false);
 assert.equal(view.previousHead,JSON.parse(before).checkpoint.head);
 assert.equal(view.previousRecords,1);assert.equal(view.nextRecords,4);
 assert.equal(view.previousPolicy,'classical');assert.equal(view.nextPolicy,'pqc-required');
 assert.deepEqual(view.outcomeDelta,{'発生':1,'承認':1,'入金':1});
 assert.deepEqual(readFileSync(statePath),before);
 assert.match(run('advance-state-if',state,'bad-head',...newArgs).stderr,/LOCAL_STATE_CHANGED_SINCE_PREVIEW/);
 assert.deepEqual(readFileSync(statePath),before);

 assert.notEqual(run('init-state',state,...newArgs).status,0);
 assert.notEqual(run('advance-state',state,...newArgs.slice(0,2),'0'.repeat(64)).status,0);
 assert.deepEqual(readFileSync(statePath),before);
 const lockPath=join(state,'.advance.lock');
 writeFileSync(lockPath,'',{flag:'wx'});
 assert.match(run('advance-state',state,...newArgs).stderr,/LOCAL_STATE_LOCKED/);
 assert.deepEqual(readFileSync(statePath),before);
 rmSync(lockPath);
 function launch(){
  return new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,[cli,'advance-state-if',state,view.previousHead,...newArgs],{stdio:['ignore','ignore','pipe']});
   let stderr='';
   const timeout=setTimeout(()=>{child.kill();reject(Error('CLI timed out'));},12000);
   child.stderr.on('data',chunk=>{stderr+=chunk;});
   child.once('error',e=>{clearTimeout(timeout);reject(e);});
   child.once('close',status=>{clearTimeout(timeout);resolve({status,stderr});});
  });
 }
 const outcomes=await Promise.all([launch(),launch()]);
 assert.equal(outcomes.filter(r=>r.status===0).length,1);
 assert.match(outcomes.find(r=>r.status!==0).stderr,/LOCAL_STATE_LOCKED|LOCAL_STATE_CHANGED_SINCE_PREVIEW/);
 const after=readFileSync(statePath);
 assert.equal(JSON.parse(after).checkpoint.count,4);
 assert.match(run('advance-state',state,...oldArgs).stderr,/HISTORY_EXTENSION_FAILED/);
 assert.deepEqual(readFileSync(statePath),after);
 assert.match(run('advance-state-if',state,view.previousHead,...newArgs).stderr,/LOCAL_STATE_CHANGED_SINCE_PREVIEW/);
 assert.equal(existsSync(lockPath),false);
 assert.deepEqual(readdirSync(state),['checkpoint.json']);
 const report=run('report-state',state,...newArgs.slice(0,2));
 assert.equal(report.status,0,report.stderr);
 const parsed=JSON.parse(report.stdout);
 assert.equal(parsed.verifiedRecords,4);
 assert.deepEqual(parsed.outcomes,{'発生':2,'承認':1,'入金':1});
 assert.deepEqual(parsed.policyTransitions,[{from:1,policy:'classical'},{from:2,policy:'dual-required'},{from:3,policy:'pqc-required'}]);
 assert.doesNotMatch(report.stdout,/MOCK-WORKFLOW|Offline fixture reviewer|secret|signatures/);
 const wrong=run('report-state',state,oldArgs[0],newArgs[1]);
 assert.match(wrong.stderr,/LOCAL_REPORT_CHECKPOINT_MISMATCH/);
 assert.equal(wrong.stdout,'');
 assert.deepEqual(readFileSync(statePath),after);

});
