import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeFixtureBatchCsv,parseFixtureBatchCsv,readFixtureBatchCsv} from './public/batch-csv.js';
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

test('CSVファイルはUTF-8だけを読み込み、上限超過は開く前に拒否する',async()=>{
 const utf8=new TextEncoder().encode('\uFEFF'+header+'d,T,申込み,発生,x,,');
 assert.equal(await readFixtureBatchCsv({size:utf8.length,arrayBuffer:async()=>utf8.buffer}),header+'d,T,申込み,発生,x,,');
 const broken=Uint8Array.of(0xff,0xfe);
 await assert.rejects(readFixtureBatchCsv({size:2,arrayBuffer:async()=>broken.buffer}),/UTF-8/);
 await assert.rejects(readFixtureBatchCsv({size:16001,arrayBuffer(){assert.fail('oversized CSV was read');}}),/16 KB/);
 await assert.rejects(readFixtureBatchCsv({size:0,arrayBuffer(){assert.fail('empty CSV was read');}}),/16 KB/);
 await assert.rejects(readFixtureBatchCsv({size:utf8.length+1,arrayBuffer:async()=>utf8.buffer}),/読み込みに失敗/);
});
