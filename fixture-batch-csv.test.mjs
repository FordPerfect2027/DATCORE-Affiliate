import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeFixtureBatchCsv,parseFixtureBatchCsv} from './public/batch-csv.js';
const header='draftId,sourceId,kind,stage,evidence,currency,amountMinor\n';
test('CSVはBOM、引用符、カンマ、改行に対応し、数値を明示変換する',()=>{
 const rows=[{draftId:'mock-draft',sourceId:'MOCK-1',kind:'申込み',stage:'発生',evidence:'sample "one",\nsecond'},
  {draftId:'mock-draft',sourceId:'MOCK-1',kind:'申込み',stage:'入金',evidence:'sample',currency:'JPY',amountMinor:104}];
 assert.deepEqual(parseFixtureBatchCsv('\uFEFF'+encodeFixtureBatchCsv(rows)),rows);
});
test('CSV形式、数量、列や金額の不正を拒否したうえで数式は評価しない',()=>{
 assert.throws(()=>parseFixtureBatchCsv('wrong,header\n1,2'),/ヘッダー/);
 for(const row of ['x,y,申込み,発生,"closed"x,,','x,y,購入,発生,"never closed,,','x,y,購入,入金,e,JPY,1e3','x,y,購入,入金,e,JPY,9007199254740992','x,購入,発生,e,,']){
  assert.throws(()=>parseFixtureBatchCsv(header+row),/2行目/);
 }
 assert.throws(()=>parseFixtureBatchCsv(header+'d,T,申込み,発生,x,,\n'.repeat(26)),/1～25行/);
 assert.equal(parseFixtureBatchCsv(header+'d,T,申込み,発生,=1+1,,')[0].evidence,'=1+1');
});
