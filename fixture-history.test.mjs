import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEphemeralFixtureKeys,signFixtureReceipt} from './fixture-receipt.mjs';
import {createFixtureHistory} from './fixture-history.mjs';

const sample=Object.freeze({fixture:true,outcomes:{'発生':0,'承認':0,'入金':0},groups:[]});
const klass=()=>createEphemeralFixtureKeys('classical');
const row=(from,policy,keys)=>({from,policy,trusted:keys.trusted});
const params=(epochs,archiveId='fixture-regression')=>({archiveId,epochs});
let pq=true;
try{createEphemeralFixtureKeys('pqc-required');}catch(e){
 if(!['ERR_INVALID_ARG_VALUE','ERR_OSSL_EVP_UNSUPPORTED','ERR_CRYPTO_UNSUPPORTED_OPERATION'].includes(e.code))throw e;
 pq=false;
}

test('切り替え後も旧鍵で署名した履歴を検証し、新規記録への旧鍵使用は拒否',()=>{
 const old=klass(),next=klass();
 const setup=params([row(1,'classical',old),row(2,'classical',next)]);
 const writer=createFixtureHistory(setup),reader=createFixtureHistory(setup);
 writer.append(sample,old.signing);
 assert.throws(()=>writer.append(sample,old.signing),/FIXTURE_SIGNER_NOT_TRUSTED/);
 assert.equal(writer.checkpoint().count,1);
 writer.append(sample,next.signing);
 assert.equal(reader.verify(JSON.parse(JSON.stringify(writer.exportRecords())),writer.checkpoint()),true);
 assert.equal(reader.verify(writer.exportRecords(),reader.checkpoint()),false);
});

test('削除・並べ替え・別履歴からの流用・チェックポイント不一致を拒否',()=>{
 const keys=klass(),epochs=[row(1,'classical',keys)];
 const writer=createFixtureHistory(params(epochs));
 const other=createFixtureHistory(params(epochs,'fixture-another'));
 writer.append(sample,keys.signing);
 const earlier=writer.checkpoint();
 writer.append(sample,keys.signing);
 other.append(sample,keys.signing);
 other.append(sample,keys.signing);
 const entries=writer.exportRecords(),pin=writer.checkpoint();
 assert.equal(writer.verify(entries,pin),true);
 assert.equal(writer.verify(entries.slice(0,1),pin),false);
 assert.equal(writer.verify(entries.slice().reverse(),pin),false);
 assert.equal(writer.verify(other.exportRecords(),pin),false);
 assert.equal(writer.verify(entries,{...pin,head:earlier.head}),false);
 assert.equal(writer.verify(entries,null),false);
 entries[1].receipt.signatures[0].value='not-a-signature';
 assert.equal(writer.verify(writer.exportRecords(),pin),true);
 assert.equal(writer.verify(entries,pin),false);
});

test('通し番号と登録鍵の誤り・未知の方式を拒否',()=>{
 const old=klass();
 for(const epochs of [
  [row(2,'classical',old)],
  [row(1,'classical',old),row(1,'classical',old)],
  [row(1,'unknown',old)],
  [{from:1,policy:'classical',trusted:old.signing}]
 ])assert.throws(()=>createFixtureHistory(params(epochs)),/INVALID_/);
});

test('従来→併用→耐量子へ移行し、旧方式または片方の署名で新記録を置換できない',{skip:!pq},()=>{
 const old=klass(),dual=createEphemeralFixtureKeys('dual-required'),next=createEphemeralFixtureKeys('pqc-required');
 const epochs=[row(1,'classical',old),row(2,'dual-required',dual),row(3,'pqc-required',next)];
 const writer=createFixtureHistory(params(epochs));
 const reader=createFixtureHistory(params(epochs));
 writer.append(sample,old.signing);
 assert.throws(()=>writer.append(sample,old.signing),/INCORRECT_FIXTURE_KEY/);
 writer.append(sample,dual.signing);
 writer.append(sample,next.signing);
 const entries=writer.exportRecords(),pin=writer.checkpoint();
 assert.equal(reader.verify(entries,pin),true);
 assert.equal(reader.verify(entries.map((e,i)=>i===1?{...e,receipt:{...e.receipt,signatures:e.receipt.signatures.slice(0,1)}}:e),pin),false);
 const challenge=JSON.parse(entries[2].receipt.payload).challenge;
 const weaker=signFixtureReceipt(sample,'classical',challenge,old.signing);
 assert.equal(reader.verify(entries.map((e,i)=>i===2?{...e,receipt:weaker}:e),pin),false);
 assert.throws(()=>createFixtureHistory(params([...epochs,row(4,'classical',old)])),/INVALID_FIXTURE_EPOCH/);
});

test('追記だけを認め、同じ鍵で署名された分岐・再提出・巻き戻しを拒否',()=>{
 const keys=klass(),setup=params([row(1,'classical',keys)]);
 const trusted=createFixtureHistory(setup),branch=createFixtureHistory(setup),verifier=createFixtureHistory(setup);
 trusted.append(sample,keys.signing);
 const previous=trusted.checkpoint(),previousRecords=trusted.exportRecords();
 trusted.append(sample,keys.signing);
 const next=trusted.checkpoint(),records=trusted.exportRecords();
 assert.equal(verifier.verifyExtension(records,previous,next),true);
 assert.equal(verifier.verifyExtension(records,next,next),false);
 assert.equal(verifier.verifyExtension(previousRecords,next,previous),false);
 assert.equal(verifier.verifyExtension(records,verifier.checkpoint(),next),false);
 const different={fixture:true,outcomes:{'発生':1,'承認':0,'入金':0},groups:[
  {region:'ZZ-DEMO',medium:'web',lang:'ja',outcomes:{'発生':1,'承認':0,'入金':0}}
 ]};
 branch.append(different,keys.signing);branch.append(sample,keys.signing);
 assert.equal(verifier.verify(branch.exportRecords(),branch.checkpoint()),true);
 assert.equal(verifier.verifyExtension(branch.exportRecords(),previous,branch.checkpoint()),false);
 assert.equal(verifier.verifyExtension(records,{...previous,count:-1},next),false);
});
