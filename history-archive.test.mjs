import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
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
