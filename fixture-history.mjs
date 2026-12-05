import {createHash,KeyObject} from 'node:crypto';
import {signFixtureReceipt,verifyFixtureReceipt} from './fixture-receipt.mjs';

const schema='datcore-fixture-history-v1';
const limit=256;
const profiles=Object.freeze({
 classical:['ed25519'],
 'dual-required':['ed25519','ml-dsa-65'],
 'pqc-required':['ml-dsa-65']
});
const rank=Object.keys(profiles);
const jsonFields=(object,keys)=>{
 if(!object||typeof object!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(object)))throw Error('INVALID_HISTORY_OBJECT');
 const ds=Object.getOwnPropertyDescriptors(object);
 if(Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!Object.hasOwn(ds,k)||!Object.hasOwn(ds[k],'value')))throw Error('INVALID_HISTORY_FIELDS');
 return Object.fromEntries(keys.map(k=>[k,ds[k].value]));
};
const digest=(label,value)=>createHash('sha256').update(schema+'\0'+label+'\0'+JSON.stringify(value),'utf8').digest('base64url');

export function createFixtureHistory({archiveId,epochs}) {
 if(typeof archiveId!=='string'||!/^fixture-[a-z0-9-]{1,72}$/.test(archiveId)||!Array.isArray(epochs)||epochs.length<1||epochs.length>limit)throw Error('INVALID_FIXTURE_TIMELINE');
 let lastStart=0,lastRank=0;
 const schedule=Array.from(epochs,(input,i)=>{
  const {from,policy,trusted}=jsonFields(input,['from','policy','trusted']);
  if(!Number.isInteger(from)||from<=lastStart||from>limit||(i===0&&from!==1)||!Object.hasOwn(profiles,policy)||rank.indexOf(policy)<lastRank)throw Error('INVALID_FIXTURE_EPOCH');
  lastStart=from;lastRank=rank.indexOf(policy);
  const keys=jsonFields(trusted,profiles[policy]);
  const spki=profiles[policy].map(algorithm=>{
   const key=keys[algorithm];
   if(!(key instanceof KeyObject)||key.type!=='public'||key.asymmetricKeyType!==algorithm)throw Error('INVALID_HISTORY_PUBLIC_KEY');
   return [algorithm,digest('public-key',key.export({type:'spki',format:'der'}).toString('base64url'))];
  });
  return {from,policy,keys,spki};
 });
 const timeline=digest('timeline',[archiveId,schedule.map(({from,policy,spki})=>[from,policy,spki])]);
 const origin=digest('origin',timeline);
 const challenge=(seq,previous)=>digest('position',[timeline,seq,previous]);
 const nextHead=(seq,previous,receipt)=>digest('record',[seq,previous,receipt.payload,
  receipt.signatures.map(({algorithm,value})=>[algorithm,value])]);
 const at=seq=>schedule.findLast(e=>e.from<=seq);
 const records=[];
 let head=origin;

 function append(snapshot,signing){
  const seq=records.length+1;
  if(seq>limit)throw Error('FIXTURE_HISTORY_FULL');
  const epoch=at(seq), position=challenge(seq,head);
  const receipt=signFixtureReceipt(snapshot,epoch.policy,position,signing);
  if(!verifyFixtureReceipt(receipt,{policy:epoch.policy,challenge:position,trusted:epoch.keys}))throw Error('FIXTURE_SIGNER_NOT_TRUSTED');
  const entry={seq,previous:head,receipt};
  head=nextHead(seq,head,receipt);
  records.push(entry);
  return structuredClone(entry);
 }
 function verify(entries,trustedCheckpoint){
  try{
   const pin=jsonFields(trustedCheckpoint,['schema','timeline','count','head']);
   if(pin.schema!==schema||pin.timeline!==timeline||
      !Number.isInteger(pin.count)||pin.count<0||pin.count>limit||
      !Array.isArray(entries)||entries.length!==pin.count||
      typeof pin.head!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(pin.head))return false;
   let previous=origin;
   for(let i=0;i<pin.count;i++){
    const seq=i+1,entry=jsonFields(entries[i],['seq','previous','receipt']);
    if(entry.seq!==seq||entry.previous!==previous)return false;
    const epoch=at(seq);
    if(!verifyFixtureReceipt(entry.receipt,{policy:epoch.policy,challenge:challenge(seq,previous),trusted:epoch.keys}))return false;
    previous=nextHead(seq,previous,entry.receipt);
   }
   return previous===pin.head;
  }catch{return false;}
 }
 function verifyExtension(entries,previousCheckpoint,nextCheckpoint){
  try{
   const keys=['schema','timeline','count','head'];
   const previous=jsonFields(previousCheckpoint,keys),next=jsonFields(nextCheckpoint,keys);
   if(!Number.isInteger(previous.count)||previous.count<1||
      !Number.isInteger(next.count)||next.count<=previous.count||next.count>limit||
      !Array.isArray(entries)||entries.length!==next.count)return false;
   return verify(entries,next)&&verify(Array.prototype.slice.call(entries,0,previous.count),previous);
  }catch{return false;}
 }
 return Object.freeze({
  append,
  exportRecords:()=>structuredClone(records),
  checkpoint:()=>Object.freeze({schema,timeline,count:records.length,head}),
  verify,
  verifyExtension
 });
}
