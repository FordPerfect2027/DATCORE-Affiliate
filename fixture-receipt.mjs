import {generateKeyPairSync,sign,verify} from 'node:crypto';

const schema='datcore-affiliate-fixture-receipt-v1';
const domain='DATCORE OFFLINE FIXTURE RECEIPT ONLY\0';
const algorithms=Object.freeze({ed25519:64,'ml-dsa-65':3309});
const policies=Object.freeze({
 classical:Object.freeze(['ed25519']),
 'pqc-required':Object.freeze(['ml-dsa-65']),
 'dual-required':Object.freeze(['ed25519','ml-dsa-65'])
});
const stages=['発生','承認','入金'];
const languages=['en','ja','pt-BR'];

function record(value,keys){
 if(value===null||typeof value!=='object'||!([Object.prototype,null].includes(Object.getPrototypeOf(value))))throw Error('INVALID_RECEIPT_RECORD');
 const props=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(props).length!==keys.length||keys.some(k=>!Object.hasOwn(props,k)||!Object.hasOwn(props[k],'value')))throw Error('INVALID_RECEIPT_FIELDS');
 return Object.fromEntries(keys.map(k=>[k,props[k].value]));
}
function counts(value){
 const data=record(value,stages);
 if(stages.some(s=>!Number.isSafeInteger(data[s])||data[s]<0)||data['承認']>data['発生']||data['入金']>data['承認'])throw Error('INVALID_FIXTURE_COUNTS');
 return data;
}
function canonicalSnapshot(value){
 const {fixture,outcomes,groups}=record(value,['fixture','outcomes','groups']);
 if(fixture!==true||!Array.isArray(groups)||groups.length>languages.length)throw Error('FIXTURE_ONLY');
 const totals=counts(outcomes), seen=new Set(), sums=Object.fromEntries(stages.map(k=>[k,0]));
 const normalized=Array.from(groups,item=>{
  const {region,medium,lang,outcomes}=record(item,['region','medium','lang','outcomes']);
  if(region!=='ZZ-DEMO'||medium!=='web'||!languages.includes(lang)||seen.has(lang))throw Error('INVALID_FIXTURE_SCOPE');
  seen.add(lang);
  const c=counts(outcomes);
  for(const stage of stages){
   sums[stage]+=c[stage];
   if(!Number.isSafeInteger(sums[stage]))throw Error('INVALID_FIXTURE_SUM');
  }
  return {region,medium,lang,outcomes:c};
 }).sort((a,b)=>languages.indexOf(a.lang)-languages.indexOf(b.lang));
 if(stages.some(k=>totals[k]!==sums[k]))throw Error('INVALID_FIXTURE_SUM');
 return {fixture:true,outcomes:totals,groups:normalized};
}
function required(policy){
 if(typeof policy!=='string'||!Object.hasOwn(policies,policy))throw Error('UNKNOWN_SIGNATURE_POLICY');
 return policies[policy];
}
function canonicalPayload(snapshot,policy,challenge){
 required(policy);
 if(typeof challenge!=='string'||!/^[A-Za-z0-9_-]{22,64}$/.test(challenge))throw Error('INVALID_FIXTURE_CHALLENGE');
 return JSON.stringify({schema,policy,challenge,snapshot:canonicalSnapshot(snapshot)});
}
function bytes(payload,algorithm){
 return Buffer.from(domain+algorithm+'\0'+payload,'utf8');
}
function checkedKey(key,algorithm,kind){
 if(key?.type!==kind||key.asymmetricKeyType!==algorithm)throw Error('INCORRECT_FIXTURE_KEY');
 return key;
}
export function createEphemeralFixtureKeys(policy){
 const pairs=required(policy).map(algorithm=>[algorithm,generateKeyPairSync(algorithm)]);
 return {
  signing:Object.fromEntries(pairs.map(([name,v])=>[name,v.privateKey])),
  trusted:Object.fromEntries(pairs.map(([name,v])=>[name,v.publicKey]))
 };
}
export function signFixtureReceipt(snapshot,policy,challenge,signing){
 const payload=canonicalPayload(snapshot,policy,challenge);
 const signatures=required(policy).map(algorithm=>{
  const value=sign(null,bytes(payload,algorithm),checkedKey(signing[algorithm],algorithm,'private'));
  if(value.length!==algorithms[algorithm])throw Error('UNEXPECTED_SIGNATURE_SIZE');
  return {algorithm,value:value.toString('base64url')};
 });
 return {payload,signatures};
}
export function verifyFixtureReceipt(receipt,{policy,challenge,trusted}){
 try{
  const expected=required(policy);
  const {payload,signatures}=record(receipt,['payload','signatures']);
  if(typeof payload!=='string'||Buffer.byteLength(payload,'utf8')>4000||!Array.isArray(signatures)||signatures.length!==expected.length)return false;
  const parsed=record(JSON.parse(payload),['schema','policy','challenge','snapshot']);
  if(parsed.schema!==schema||parsed.policy!==policy||parsed.challenge!==challenge||payload!==canonicalPayload(parsed.snapshot,policy,challenge))return false;
  for(let i=0;i<expected.length;i++){
   const name=expected[i];
   const {algorithm,value}=record(signatures[i],['algorithm','value']);
   if(algorithm!==name||typeof value!=='string'||value.length!==Math.ceil(algorithms[name]*4/3))return false;
   const sig=Buffer.from(value,'base64url');
   if(sig.length!==algorithms[name]||sig.toString('base64url')!==value)return false;
   if(!verify(null,bytes(payload,name),checkedKey(trusted[name],name,'public'),sig))return false;
  }
  return true;
 }catch{return false;}
}
