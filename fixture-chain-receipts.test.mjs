import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildFixtureReceipts,verifyFixtureReceiptPair} from './fixture-chain-receipts.mjs';
const signed={fixture:true,onChain:false,verified:true,planHash:'a'.repeat(64),currency:'USD',spentMinor:'250',mockDatUnitsBurned:'750'};
test('synthetic receipt matching records distinct status and never reports on-chain execution',()=>{
 const cases={confirmed:['confirmed','confirmed'],pending:['pending','pending'],'buyback-failed':['reverted','blocked-by-buyback'],
  'burn-failed':['confirmed','reverted'],'block-mismatch':['confirmed','block-mismatch'],'wrong-amount':['confirmed','amount-mismatch'],
  'wrong-chain':['binding-mismatch','blocked-by-buyback']};
 for(const [name,phases] of Object.entries(cases)){
  const checked=verifyFixtureReceiptPair(signed,buildFixtureReceipts(signed,name));
  assert.deepEqual(checked.steps.map(step=>step.state),phases);
  assert.equal(checked.verified,name==='confirmed');
  assert.equal(checked.onChain,false);
 }
});
test('receipt simulation fences the plan, order, duplicate handling and confirmation count',()=>{
 const healthy=buildFixtureReceipts(signed);
 assert.equal(verifyFixtureReceiptPair(signed,healthy,5).steps[1].state,'pending');
 assert.throws(()=>verifyFixtureReceiptPair(signed,healthy,21),{status:400});
 assert.throws(()=>buildFixtureReceipts({...signed,onChain:true}),{status:400});
 assert.throws(()=>verifyFixtureReceiptPair(signed,{...healthy,head:{height:104,canonical:{100:'not-a-hash'}}}),{status:400});
 const other={...signed,planHash:'b'.repeat(64)};
 assert.equal(verifyFixtureReceiptPair(other,healthy).steps[0].state,'binding-mismatch');
 const swapped={...healthy,receipts:[...healthy.receipts].reverse()};
 assert.equal(verifyFixtureReceiptPair(signed,swapped).steps[0].state,'order-mismatch');
 const reused=structuredClone(healthy);reused.receipts[1].receiptId=reused.receipts[0].receiptId;
 assert.equal(verifyFixtureReceiptPair(signed,reused).steps[1].state,'order-mismatch');
 const amount=structuredClone(healthy);amount.receipts[0].spentMinor='251';
 assert.equal(verifyFixtureReceiptPair(signed,amount).steps[1].state,'blocked-by-buyback');
});
