import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {summarizeAffiliate} from '../wallet-bridge.mjs';
import {createEphemeralFixtureKeys,signFixtureReceipt,verifyFixtureReceipt} from '../fixture-receipt.mjs';

const state={
 drafts:[
  {id:'fixture-ja',candidateId:'demo',status:'模擬承認済み',region:'ZZ-DEMO',medium:'web',lang:'ja'},
  {id:'fixture-en',candidateId:'demo',status:'模擬承認済み',region:'ZZ-DEMO',medium:'web',lang:'en'}
 ],
 outcomes:[
  {draftId:'fixture-ja',candidateId:'demo',events:[{stage:'発生'},{stage:'承認'}]},
  {draftId:'fixture-en',candidateId:'demo',events:[{stage:'発生'}]}
 ]
};
const snapshot=summarizeAffiliate(state);
const challenge=randomBytes(24).toString('base64url');
for(const policy of ['classical','pqc-required','dual-required']){
 let keys;
 try{keys=createEphemeralFixtureKeys(policy);}
 catch(err){throw Error('Run this lab on a Node.js build with ML-DSA support (Node.js 24.6+ for this lab).',{cause:err});}
 const receipt=signFixtureReceipt(snapshot,policy,challenge,keys.signing);
 const requirements={policy,challenge,trusted:keys.trusted};
 assert.equal(verifyFixtureReceipt(receipt,requirements),true);
 const tampered=JSON.parse(receipt.payload);
 const first=tampered.snapshot.groups[0];
 first.outcomes['発生']++;
 tampered.snapshot.outcomes['発生']++;
 assert.equal(verifyFixtureReceipt({...receipt,payload:JSON.stringify(tampered)},requirements),false);
 if(policy==='dual-required'){
  assert.equal(verifyFixtureReceipt({...receipt,signatures:receipt.signatures.slice(0,1)},requirements),false);
  assert.equal(verifyFixtureReceipt(receipt,{...requirements,policy:'classical'}),false);
 }
 console.log('PASS '+policy+' '+receipt.signatures.map(({algorithm,value})=>algorithm+'='+Buffer.from(value,'base64url').length+'B').join(' + '));
}
console.log('Offline fixture verified. No wallet, network, real data or persisted key.');
