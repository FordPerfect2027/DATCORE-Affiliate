import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,mkdirSync,openSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const STATE_SCHEMA='datcore-fixture-history-local-state-v1';
const HISTORY_SCHEMA='datcore-fixture-history-v1';
const MAX_COUNT=256;
const anchor=dir=>join(dir,'checkpoint.json');
const fields=(value,list)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).length===list.length&&list.every(k=>Object.hasOwn(value,k));
const digest43=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const hex64=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function data(checkpoint,trustSha256){
 if(!hex64(trustSha256)||!fields(checkpoint,['schema','timeline','count','head'])||
  checkpoint.schema!==HISTORY_SCHEMA||!digest43(checkpoint.timeline)||!digest43(checkpoint.head)||
  !Number.isSafeInteger(checkpoint.count)||checkpoint.count<1||checkpoint.count>MAX_COUNT)throw Error('INVALID_LOCAL_CHECKPOINT_STATE');
 return {schema:STATE_SCHEMA,trustSha256,checkpoint};
}
const ensureDir=dir=>{if(!lstatSync(dir).isDirectory())throw Error('LOCAL_STATE_DIRECTORY_REQUIRED');};
function readState(dir,readJson){
 ensureDir(dir);
 const path=anchor(dir);
 if(!lstatSync(path).isFile())throw Error('LOCAL_STATE_FILE_REQUIRED');
 const state=readJson(path);
 if(!fields(state,['schema','trustSha256','checkpoint'])||state.schema!==STATE_SCHEMA)throw Error('INVALID_LOCAL_CHECKPOINT_STATE');
 return data(state.checkpoint,state.trustSha256);
}
function replaceState(dir,state){
 const tmp=join(dir,'.checkpoint-'+randomUUID()+'.tmp');
 const fd=openSync(tmp,'wx',0o600);
 try{
  try{
   writeFileSync(fd,JSON.stringify(state)+'\n','utf8');
   fsyncSync(fd);
  }finally{closeSync(fd);}
  renameSync(tmp,anchor(dir));
 }catch(e){
  try{unlinkSync(tmp);}catch(cleanup){if(cleanup.code!=='ENOENT')throw cleanup;}
  throw e;
 }
}
export function initializeState(dir,history,records,checkpoint,trustSha256){
 const state=data(checkpoint,trustSha256);
 if(!history.verify(records,checkpoint))throw Error('FIXTURE_HISTORY_VERIFICATION_FAILED');
 mkdirSync(dir,{mode:0o700});
 replaceState(dir,state);
 return state;
}
export function stateStatus(dir,readJson){return readState(dir,readJson);}
function compare(previous,next,history,records,expectedPreviousHead){
 if(expectedPreviousHead!==undefined&&(!digest43(expectedPreviousHead)||expectedPreviousHead!==previous.checkpoint.head))throw Error('LOCAL_STATE_CHANGED_SINCE_PREVIEW');
 if(!history.verifyExtension(records,previous.checkpoint,next.checkpoint))throw Error('FIXTURE_HISTORY_EXTENSION_FAILED');
 return {previous,next};
}
export function previewAdvance(dir,readJson,history,records,checkpoint,trustSha256){
 const next=data(checkpoint,trustSha256);
 return compare(readState(dir,readJson),next,history,records);
}
export function advanceState(dir,readJson,history,records,checkpoint,trustSha256,expectedPreviousHead){
 const next=data(checkpoint,trustSha256);
 ensureDir(dir);
 const lock=join(dir,'.advance.lock');
 let lockFd;
 try{lockFd=openSync(lock,'wx',0o600);}
 catch(e){if(e.code==='EEXIST')throw Error('LOCAL_STATE_LOCKED');throw e;}
 try{
  const previous=readState(dir,readJson);
  const result=compare(previous,next,history,records,expectedPreviousHead);
  replaceState(dir,next);
  return result;
 }finally{
  closeSync(lockFd);unlinkSync(lock);
 }
}
