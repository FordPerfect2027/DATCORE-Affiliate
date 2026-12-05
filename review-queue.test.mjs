import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildReviewQueue} from './review-queue.mjs';

test('各審査対象について、その対象の根拠だけをまとめて判定する',()=>{
 const a={candidateId:'a',region:'GB',medium:'web',lang:'en'};
 const b={candidateId:'b',region:'JP',medium:'web',lang:'ja'};
 const evidence=[{...a,criterion:'corp'},{...b,criterion:'legal'},{...a,criterion:'ai'}];
 const state={candidates:[{id:'a',name:'A'},{id:'b',name:'B'}],
  drafts:[{...b,status:'承認待ち'},{...a,lang:'ja',status:'下書き'}],evidence};
 const received=[];
 const queue=buildReviewQueue(state,(key,ownEvidence)=>{
  received.push([key.candidateId,key.lang,ownEvidence.map(row=>row.criterion)]);
  return {status:'未確認',checks:{}};
 });
 assert.deepEqual(received,[['a','en',['corp','ai']],['b','ja',['legal']],['a','ja',[]]]);
 assert.equal(queue[0].reviewPending,1);
 assert.equal(queue.length,3);
 assert.equal(JSON.stringify(queue).includes('"evidence"'),false);
});
