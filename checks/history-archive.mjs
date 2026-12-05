import {createHash,createPublicKey,timingSafeEqual} from 'node:crypto';
import {mkdirSync,openSync,closeSync,fstatSync,readSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createFixtureHistory} from '../fixture-history.mjs';
import {createEphemeralFixtureKeys} from '../fixture-receipt.mjs';
import {collectWorkflowSnapshots} from './workflow-fixture.mjs';
import {initializeState,advanceState,stateStatus,previewAdvance} from './history-local-state.mjs';

const profile=['classical','dual-required','pqc-required'];
const schema='datcore-fixture-history-portable-v1';
const limit=4*1024*1024;
const usage='Usage: history:archive -- create|create-series <new-dir> | verify <records> <trust> <trust-sha256> | verify-extension <records> <previous-trust> <previous-sha256> <next-trust> <next-sha256> | init-state|advance-state <state-dir> <records> <trust> <trust-sha256> | state-status <state-dir> | report-state <state-dir> <records> <trust> | preview-state <state-dir> <records> <trust> <trust-sha256> | advance-state-if <state-dir> <previous-head> <records> <trust> <trust-sha256>';
const fixture={fixture:true,outcomes:{'発生':0,'承認':0,'入金':0},groups:[]};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value)+'\n','utf8');
const plain=(value,keys)=>{
 if(!value||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype||
    Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))throw Error('INVALID_FIXTURE_FILE_FIELDS');
 return value;
};
const write=(dir,file,bytes)=>writeFileSync(join(dir,file),bytes,{flag:'wx',mode:0o600});
function readBounded(path,cap){
 const fd=openSync(path,'r');
 try{
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.size<1||stat.size>cap)throw Error('FIXTURE_FILE_SIZE');
  const bytes=Buffer.alloc(stat.size+1);
  let offset=0;
  while(offset<bytes.length){
   const count=readSync(fd,bytes,offset,bytes.length-offset,null);
   if(!count)break;
   offset+=count;
  }
  if(offset!==stat.size)throw Error('FIXTURE_FILE_CHANGED');
  return bytes.subarray(0,offset);
 }finally{closeSync(fd);}
}
function decode(bytes){
 const value=JSON.parse(bytes.toString('utf8'));
 if(!encode(value).equals(bytes))throw Error('NONCANONICAL_FIXTURE_FILE');
 return value;
}
async function create(dir,series=false){
 const keys=profile.map(createEphemeralFixtureKeys);
 const epochs=profile.map((policy,i)=>({from:i+1,policy,trusted:keys[i].trusted}));
 const archiveId='fixture-portable';
 const history=createFixtureHistory({archiveId,epochs});
 const publicEpochs=epochs.map(({from,policy,trusted})=>({
  from,policy,spki:Object.fromEntries(Object.entries(trusted).map(([algorithm,key])=>[algorithm,key.export({format:'der',type:'spki'}).toString('base64url')]))
 }));
 const trustFor=checkpoint=>encode({schema,archiveId,checkpoint,epochs:publicEpochs});
 const packet=()=>encode({schema,records:history.exportRecords()});
 const snapshots=series?await collectWorkflowSnapshots():[fixture,fixture,fixture];
 history.append(snapshots[0],keys[0].signing);
 const previous=history.checkpoint(),older=series?packet():null,olderTrust=series?trustFor(previous):null;
 history.append(snapshots[1],keys[1].signing);
 history.append(snapshots[2],keys[2].signing);
 if(series)history.append(snapshots[3],keys[2].signing);
 const records=history.exportRecords(),checkpoint=history.checkpoint();
 if(!history.verify(records,checkpoint)||(series&&!history.verifyExtension(records,previous,checkpoint)))throw Error('FIXTURE_SELF_CHECK_FAILED');
 const trust=trustFor(checkpoint);
 mkdirSync(dir,{mode:0o700});
 write(dir,'records.json',packet());
 write(dir,'trust.json',trust);
 if(series){
  write(dir,'previous-records.json',older);
  write(dir,'previous-trust.json',olderTrust);
  console.log('Previous trust SHA-256: '+sha(olderTrust));
 }
 console.log('Created '+records.length+' fixture records. No private keys written.');
 console.log('Trust SHA-256: '+sha(trust));
}
function loadTrust(trustPath,pin){
 if(typeof pin!=='string'||!/^[a-f0-9]{64}$/.test(pin))throw Error('EXPECTED_TRUST_SHA256_REQUIRED');
 const trustBytes=readBounded(trustPath,512*1024);
 if(!timingSafeEqual(Buffer.from(sha(trustBytes),'hex'),Buffer.from(pin,'hex')))throw Error('TRUST_SHA256_MISMATCH');
 const trust=plain(decode(trustBytes),['schema','archiveId','checkpoint','epochs']);
 if(trust.schema!==schema||!Array.isArray(trust.epochs)||trust.epochs.length<1||trust.epochs.length>256)throw Error('INVALID_FIXTURE_TRUST');
 const epochs=trust.epochs.map(item=>{
  const {from,policy,spki}=plain(item,['from','policy','spki']);
  if(!spki||Array.isArray(spki)||Object.getPrototypeOf(spki)!==Object.prototype||Object.keys(spki).length>2)throw Error('INVALID_PUBLIC_KEYS');
  const trusted=Object.fromEntries(Object.entries(spki).map(([name,value])=>{
   if(!['ed25519','ml-dsa-65'].includes(name)||typeof value!=='string'||value.length>4000)throw Error('INVALID_PUBLIC_KEY');
   const der=Buffer.from(value,'base64url');
   if(der.toString('base64url')!==value)throw Error('INVALID_PUBLIC_KEY');
   const key=createPublicKey({format:'der',type:'spki',key:der});
   if(!key.export({format:'der',type:'spki'}).equals(der))throw Error('INVALID_PUBLIC_KEY');
   return [name,key];
  }));
  return {from,policy,trusted};
 });
 return {history:createFixtureHistory({archiveId:trust.archiveId,epochs}),checkpoint:trust.checkpoint};
}
function loadRecords(recordsPath){
 const bundle=plain(decode(readBounded(recordsPath,limit)),['schema','records']);
 if(bundle.schema!==schema||!Array.isArray(bundle.records))throw Error('INVALID_FIXTURE_HISTORY_FILE');
 return bundle.records;
}
function verifyRecords(recordsPath,trustPath,pin){
 const {history,checkpoint}=loadTrust(trustPath,pin),records=loadRecords(recordsPath);
 if(!history.verify(records,checkpoint))throw Error('FIXTURE_HISTORY_VERIFICATION_FAILED');
 console.log('Verified '+records.length+' fixture records against the separately pinned trust file.');
}
function verifyExtension(recordsPath,previousTrustPath,previousPin,nextTrustPath,nextPin){
 const previous=loadTrust(previousTrustPath,previousPin).checkpoint;
 const {history,checkpoint}=loadTrust(nextTrustPath,nextPin),records=loadRecords(recordsPath);
 if(!history.verifyExtension(records,previous,checkpoint))throw Error('FIXTURE_HISTORY_EXTENSION_FAILED');
 console.log('Verified append-only extension: '+previous.count+' -> '+checkpoint.count+' fixture records.');
}
function readLocalState(path){return decode(readBounded(path,4096));}
function initLocal(dir,recordsPath,trustPath,pin){
 const {history,checkpoint}=loadTrust(trustPath,pin),records=loadRecords(recordsPath);
 const state=initializeState(dir,history,records,checkpoint,pin);
 console.log('Initialized local checkpoint at '+state.checkpoint.count+' fixture records.');
}
function advanceLocal(dir,recordsPath,trustPath,pin,previousHead){
 const {history,checkpoint}=loadTrust(trustPath,pin),records=loadRecords(recordsPath);
 const {previous,next}=advanceState(dir,readLocalState,history,records,checkpoint,pin,previousHead);
 console.log('Advanced local checkpoint: '+previous.checkpoint.count+' -> '+next.checkpoint.count+' fixture records.');
}
function previewLocal(dir,recordsPath,trustPath,pin){
 const {history,checkpoint}=loadTrust(trustPath,pin),records=loadRecords(recordsPath);
 const {previous,next}=previewAdvance(dir,readLocalState,history,records,checkpoint,pin);
 const from=JSON.parse(records[previous.checkpoint.count-1].receipt.payload);
 const to=JSON.parse(records[next.checkpoint.count-1].receipt.payload);
 const totals=Object.fromEntries(Object.entries(to.snapshot.outcomes).map(([stage,count])=>[stage,count-from.snapshot.outcomes[stage]]));
 console.log(JSON.stringify({
  schema:'datcore-fixture-history-preview-v1',fixture:true,stateChanged:false,
  previousHead:previous.checkpoint.head,nextHead:next.checkpoint.head,
  nextTrustSha256:next.trustSha256,
  previousRecords:previous.checkpoint.count,nextRecords:next.checkpoint.count,
  previousPolicy:from.policy,nextPolicy:to.policy,
  outcomeDelta:totals
 }));
}
function reportLocal(dir,recordsPath,trustPath){
 const stored=stateStatus(dir,readLocalState);
 const {history,checkpoint}=loadTrust(trustPath,stored.trustSha256);
 const pin=stored.checkpoint;
 const matches=['schema','timeline','count','head'].every(k=>pin[k]===checkpoint[k]);
 const records=loadRecords(recordsPath);
 if(!matches||!history.verify(records,pin))throw Error('LOCAL_REPORT_CHECKPOINT_MISMATCH');
 const latest=JSON.parse(records.at(-1).receipt.payload);
 const report={
  schema:'datcore-fixture-history-report-v1',
  fixture:true,
  verifiedRecords:pin.count,
  head:pin.head,
  trustSha256:stored.trustSha256,
  policyTransitions:records.flatMap((entry,index)=>{
   const policy=JSON.parse(entry.receipt.payload).policy;
   if(index===0||JSON.parse(records[index-1].receipt.payload).policy!==policy)return [{from:entry.seq,policy}];
   return [];
  }),
  outcomes:latest.snapshot.outcomes,
  groups:latest.snapshot.groups
 };
 console.log(JSON.stringify(report));
}
try{
 const args=process.argv.slice(2);
 if(args[0]==='create'&&args.length===2)await create(args[1]);
 else if(args[0]==='create-series'&&args.length===2)await create(args[1],true);
 else if(args[0]==='verify'&&args.length===4)verifyRecords(...args.slice(1));
 else if(args[0]==='verify-extension'&&args.length===6)verifyExtension(...args.slice(1));
 else if(args[0]==='init-state'&&args.length===5)initLocal(...args.slice(1));
 else if(args[0]==='advance-state'&&args.length===5)advanceLocal(...args.slice(1));
 else if(args[0]==='preview-state'&&args.length===5)previewLocal(...args.slice(1));
 else if(args[0]==='advance-state-if'&&args.length===6)advanceLocal(args[1],args[3],args[4],args[5],args[2]);
 else if(args[0]==='state-status'&&args.length===2)console.log(JSON.stringify(stateStatus(args[1],readLocalState)));
 else if(args[0]==='report-state'&&args.length===4)reportLocal(...args.slice(1));
 else throw Error(usage);
}catch(e){console.error(e.message);process.exitCode=1;}
