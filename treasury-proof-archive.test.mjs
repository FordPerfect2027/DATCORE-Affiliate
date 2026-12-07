import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyTreasuryArchive} from './treasury-proof-archive.mjs';

const demo=fileURLToPath(new URL('./checks/treasury-rehearsal.mjs',import.meta.url));
const verifier=fileURLToPath(new URL('./checks/verify-treasury-archive.mjs',import.meta.url));
const run=(script,...args)=>JSON.parse(execFileSync(process.execPath,[script,...args],{encoding:'utf8',timeout:12000}));
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'datcore-archive-test-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return dir;
}
test('a new process verifies the exported DAT proof with independently pinned public trust',t=>{
 const dir=join(setup(t),'archive');
 const created=run(demo,'--renew','--export',dir);
 const verified=run(verifier,dir,created.archive.trustSha256);
 assert.deepEqual(verified,{fixture:true,verified:true,onChain:false,policy:'classical',planHash:created.archive.expectedPlanHash,currency:'USD',spentMinor:'250',mockDatUnitsBurned:'750'});
 const trust=readFileSync(join(dir,'trust.json'),'utf8'), proof=readFileSync(join(dir,'proof.json'),'utf8');
 assert.doesNotMatch(trust+proof,/PRIVATE KEY|privateKey|signingKey/);
 assert.throws(()=>run(demo,'--export',dir),/EEXIST/);
 assert.equal(readFileSync(join(dir,'trust.json'),'utf8'),trust);
 assert.equal(readFileSync(join(dir,'proof.json'),'utf8'),proof);
});
test('proof archive rejects modified amounts, wrong anchors, an entire replacement archive and oversized input',t=>{
 const root=setup(t), one=join(root,'one'), two=join(root,'two');
 const a=run(demo,'--export',one).archive;
 const b=run(demo,'--export',two).archive;
 assert.notEqual(a.trustSha256,b.trustSha256);
 assert.throws(()=>verifyTreasuryArchive(two,a.trustSha256),/TRUST_SHA256_MISMATCH/);
 assert.throws(()=>verifyTreasuryArchive(one),/TRUST_SHA256_REQUIRED/);
 const file=join(one,'proof.json'), original=readFileSync(file,'utf8');
 const changed=JSON.parse(original);
 changed.proof.burn.burnedDatUnits='1';
 writeFileSync(file,JSON.stringify(changed));
 assert.throws(()=>verifyTreasuryArchive(one,a.trustSha256),/INVALID_TREASURY_PROOF/);
 writeFileSync(file,readFileSync(join(two,'proof.json')));
 assert.throws(()=>verifyTreasuryArchive(one,a.trustSha256),/INVALID_TREASURY_PROOF/);
 writeFileSync(file,'x'.repeat(65537));
 assert.throws(()=>verifyTreasuryArchive(one,a.trustSha256),/ARCHIVE_FILE_TOO_LARGE/);
});
test('public archive preserves the dual-signature requirement',t=>{
 const dir=join(setup(t),'dual');
 let archive;
 try{archive=run(demo,'--renew','--dual','--export',dir).archive;}
 catch(e){if(/key type|unsupported|not supported/i.test(e.stderr??'')){t.skip('ML-DSA-65 unavailable');return;}throw e;}
 assert.equal(run(verifier,dir,archive.trustSha256).policy,'dual-required');
 const file=join(dir,'proof.json'), changed=JSON.parse(readFileSync(file,'utf8'));
 changed.proof.signatures.pop();
 writeFileSync(file,JSON.stringify(changed));
 assert.throws(()=>verifyTreasuryArchive(dir,archive.trustSha256),/INVALID_TREASURY_PROOF/);
});
