import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTreasuryAuditStore} from '../treasury-audit-store.mjs';
import {openTreasuryRecovery} from '../treasury-recovery.mjs';
import {buildFixtureReceipts,verifyFixtureReceiptPair} from '../fixture-chain-receipts.mjs';
import {verifyTreasuryArchiveBytes} from '../treasury-proof-archive.mjs';
import {makeAuditFixture} from './audit-fixture-data.mjs';

const dir=mkdtempSync(join(tmpdir(),'datcore-drill-'));
try{
 const original=openTreasuryAuditStore(join(dir,'source-audit'));
 const seed=makeAuditFixture(dir);
 original.register(seed);
 const backup=original.snapshot();
 const root=join(dir,'isolated');
 const recovery=openTreasuryRecovery(root);
 const preview=recovery.preview(backup);
 const copy=recovery.restore({...backup,previewToken:preview.previewToken,confirm:true});
 const audit=openTreasuryAuditStore(join(root,copy.recoveryId,'audit'));
 const recovered=audit.archive(seed.hash);
 const verified=verifyTreasuryArchiveBytes(Buffer.from(recovered.trust),Buffer.from(recovered.proof),recovered.trustSha256);
 const confirm=verifyFixtureReceiptPair(verified,buildFixtureReceipts(verified));
 const divergence=verifyFixtureReceiptPair(verified,buildFixtureReceipts(verified,'block-mismatch'));
 assert.equal(confirm.verified,true);
 assert.equal(divergence.verified,false);
 assert.equal(openTreasuryRecovery(root).inspect(copy.recoveryId).verified,true);
 assert.deepEqual(original.archive(seed.hash),recovered);
 console.log(JSON.stringify({fixture:true,onChain:false,isolatedRecovery:true,restored:copy.count,
  confirmed:confirm.steps.map(s=>s.state),divergence:divergence.steps.map(s=>s.state)},null,2));
}finally{rmSync(dir,{force:true,recursive:true});}
