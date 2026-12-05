import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {createEphemeralFixtureKeys,signFixtureReceipt,verifyFixtureReceipt} from './fixture-receipt.mjs';

const snapshot={
 fixture:true,outcomes:{'発生':2,'承認':1,'入金':0},
 groups:[
  {region:'ZZ-DEMO',medium:'web',lang:'ja',outcomes:{'発生':1,'承認':1,'入金':0}},
  {region:'ZZ-DEMO',medium:'web',lang:'en',outcomes:{'発生':1,'承認':0,'入金':0}}
 ]
};
const challenge=()=>randomBytes(24).toString('base64url');
function lab(policy){
 const secret=challenge();
 const keys=createEphemeralFixtureKeys(policy);
 return {secret,keys,receipt:signFixtureReceipt(snapshot,policy,secret,keys.signing),requirements:{policy,challenge:secret,trusted:keys.trusted}};
}
let pqc=false;
try{generateKeyPairSync('ml-dsa-65');pqc=true;}catch(e){if(e.code!=='ERR_INVALID_ARG_VALUE'&&e.code!=='ERR_OSSL_EVP_UNSUPPORTED'&&e.code!=='ERR_CRYPTO_UNSUPPORTED_OPERATION')throw e;}

test('模擬集計の正規化はグループの順序に依存せず、出力に鍵を含めない',()=>{
 const {receipt,requirements,secret,keys}=lab('classical');
 const other=signFixtureReceipt({...snapshot,groups:[...snapshot.groups].reverse()},'classical',secret,keys.signing);
 assert.deepEqual(other,receipt);
 assert.deepEqual(Object.keys(receipt),['payload','signatures']);
 assert.equal(verifyFixtureReceipt(receipt,requirements),true);
 const payload=receipt.payload.replace('"発生":2','"発生": 2');
 assert.equal(verifyFixtureReceipt({...receipt,payload},requirements),false);
});
test('別の鍵・照合値の再利用・署名改変・未知の方式は拒否',()=>{
 const {receipt,requirements}=lab('classical');
 const another=createEphemeralFixtureKeys('classical');
 assert.equal(verifyFixtureReceipt(receipt,{...requirements,trusted:another.trusted}),false);
 assert.equal(verifyFixtureReceipt(receipt,{...requirements,challenge:challenge()}),false);
 const item=receipt.signatures[0],bad=Buffer.from(item.value,'base64url');bad[0]^=1;
 assert.equal(verifyFixtureReceipt({...receipt,signatures:[{...item,value:bad.toString('base64url')}]},requirements),false);
 assert.equal(verifyFixtureReceipt({...receipt,signatures:[{...item,algorithm:'other'}]},requirements),false);
 assert.equal(verifyFixtureReceipt({...receipt,signatures:[{...item,publicKey:'from-envelope'}]},requirements),false);
});
test('実データ・未対応地域・不一致件数は署名対象にしない',()=>{
 const {secret,keys}=lab('classical');
 const sign=(data)=>signFixtureReceipt(data,'classical',secret,keys.signing);
 assert.throws(()=>sign({...snapshot,fixture:false}),/FIXTURE_ONLY/);
 assert.throws(()=>sign({...snapshot,privateInfo:'excluded'}),/INVALID_RECEIPT_FIELDS/);
 assert.throws(()=>sign({...snapshot,groups:[{...snapshot.groups[0],region:'JP'}]}),/INVALID_FIXTURE_SCOPE/);
 assert.throws(()=>sign({...snapshot,outcomes:{'発生':3,'承認':1,'入金':0}}),/INVALID_FIXTURE_SUM/);
});
test('ML-DSA-65を検証し、併用からの署名除去と方式切り下げを拒否',{skip:!pqc},()=>{
 const pq=lab('pqc-required');
 const dual=lab('dual-required');
 assert.equal(verifyFixtureReceipt(pq.receipt,pq.requirements),true);
 assert.equal(Buffer.from(pq.receipt.signatures[0].value,'base64url').length,3309);
 assert.equal(verifyFixtureReceipt(dual.receipt,dual.requirements),true);
 for(const signatures of [[dual.receipt.signatures[0]],[dual.receipt.signatures[1]],dual.receipt.signatures.slice().reverse()]){
  assert.equal(verifyFixtureReceipt({...dual.receipt,signatures},dual.requirements),false);
 }
 assert.equal(verifyFixtureReceipt(dual.receipt,{...dual.requirements,policy:'classical'}),false);
 const legacy=signFixtureReceipt(snapshot,'classical',dual.secret,dual.keys.signing);
 assert.equal(verifyFixtureReceipt(legacy,dual.requirements),false);
});
