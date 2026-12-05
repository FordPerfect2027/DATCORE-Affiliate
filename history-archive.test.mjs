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
