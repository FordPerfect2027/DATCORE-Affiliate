import {createHash,createPublicKey} from 'node:crypto';
import {closeSync,mkdirSync,openSync,readSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {verifyWalletHandoffResponse} from './treasury-wallet-handoff.mjs';
import {verifyTreasuryProof} from './treasury-rehearsal.mjs';

const schema='datcore-treasury-proof-trust-v1';
const proofSchema='datcore-treasury-proof-archive-v1';
const trustWithHandoff='datcore-treasury-proof-trust-v2';
const proofWithHandoff='datcore-treasury-proof-archive-v2';
const policyAlgorithms=Object.freeze({classical:['ed25519'],'dual-required':['ed25519','ml-dsa-65']});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const check=(ok,error)=>{if(!ok)throw Error(error);};
const fields=(value,names)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
const keyToText=(key,type)=>{
 check(key?.type==='public'&&key.asymmetricKeyType===type,'INVALID_ARCHIVE_PUBLIC_KEY');
 return key.export({format:'der',type:'spki'}).toString('base64url');
};
function textToKey(value,type){
 check(typeof value==='string'&&value.length<=6000&&/^[A-Za-z0-9_-]+$/.test(value),'INVALID_ARCHIVE_PUBLIC_KEY');
 const raw=Buffer.from(value,'base64url');
 check(raw.toString('base64url')===value,'INVALID_ARCHIVE_PUBLIC_KEY');
 let key;
 try{key=createPublicKey({key:raw,format:'der',type:'spki'});}catch{throw Error('INVALID_ARCHIVE_PUBLIC_KEY');}
 check(keyToText(key,type)===value,'INVALID_ARCHIVE_PUBLIC_KEY');
 return key;
}
const json=value=>Buffer.from(JSON.stringify(value,null,2)+'\n','utf8');
function readBounded(file,limit){
 const fd=openSync(file,'r'), buf=Buffer.alloc(limit+1);
 try{
  let read=0;
  while(read<=limit){
   const n=readSync(fd,buf,read,buf.length-read,null);
   if(!n)break;
   read+=n;
  }
  check(read<=limit,'ARCHIVE_FILE_TOO_LARGE');
  return buf.subarray(0,read);
 }finally{closeSync(fd);}
}
function parse(bytes){
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
 catch{throw Error('INVALID_ARCHIVE_JSON');}
}

function checkHandoff(handoff,proof,trusted){
 check(fields(handoff,['request','response','acceptedAt'])&&typeof handoff.acceptedAt==='string','INVALID_ARCHIVE_HANDOFF');
 const at=new Date(handoff.acceptedAt);
 check(Number.isFinite(at.getTime())&&at.toISOString()===handoff.acceptedAt&&
  isDeepStrictEqual(handoff.request?.plan,proof.plan)&&isDeepStrictEqual(handoff.request?.approval,proof.approval),'INVALID_ARCHIVE_HANDOFF');
 const signatures=verifyWalletHandoffResponse(handoff.request,handoff.response,{trusted,clock:()=>at});
 check(isDeepStrictEqual(signatures,proof.signatures),'ARCHIVE_HANDOFF_SIGNATURE_MISMATCH');
}

export function makeTreasuryArchiveFiles(proof,{expectedPlanHash,policy,trusted,simulatorTrusted,handoff}={}){
 check(hex(expectedPlanHash)&&Object.hasOwn(policyAlgorithms,policy),'INVALID_ARCHIVE_TRUST');
 check(verifyTreasuryProof(proof,{expectedPlanHash,policy,trusted,simulatorTrusted}),'INVALID_TREASURY_PROOF');
 const hasHandoff=handoff!==undefined;
 if(hasHandoff)checkHandoff(handoff,proof,trusted);
 const trust={
  schema:hasHandoff?trustWithHandoff:schema,fixture:true,policy,expectedPlanHash,
  ...(hasHandoff?{handoffSha256:digest(json(handoff))}:{}),
  trustedWalletKeys:Object.fromEntries(policyAlgorithms[policy].map(type=>[type,keyToText(trusted[type],type)])),
  simulatorKey:keyToText(simulatorTrusted,'ed25519')
 };
 const trustBytes=json(trust);
 return {trust:trustBytes,proof:json({schema:hasHandoff?proofWithHandoff:proofSchema,fixture:true,proof,...(hasHandoff?{handoff}:{})}),
  trustSha256:digest(trustBytes),expectedPlanHash};
}

export function exportTreasuryProof(directory,proof,options){
 const files=makeTreasuryArchiveFiles(proof,options);
 const target=resolve(directory);
 mkdirSync(target,{mode:0o700}); // Existing directories must not be overwritten.
 const created=[];
 try{
  for(const [name,bytes] of [['proof.json',files.proof],['trust.json',files.trust]]){
   const path=join(target,name), fd=openSync(path,'wx',0o600);
   created.push(path);
   try{writeFileSync(fd,bytes);}finally{closeSync(fd);}
  }
 }catch(error){
  for(const path of created){try{unlinkSync(path);}catch{}}
  try{rmdirSync(target);}catch{}
  throw error;
 }
 return {trustSha256:files.trustSha256,expectedPlanHash:files.expectedPlanHash};
}

export function verifyTreasuryArchive(directory,expectedTrustSha256){
 check(hex(expectedTrustSha256),'TRUST_SHA256_REQUIRED');
 const trust=readBounded(join(directory,'trust.json'),16*1024);
 check(digest(trust)===expectedTrustSha256,'TRUST_SHA256_MISMATCH');
 return verifyTreasuryArchiveBytes(trust,readBounded(join(directory,'proof.json'),64*1024),expectedTrustSha256);
}

export function verifyTreasuryArchiveBytes(trustBytes,proofBytes,expectedTrustSha256){
 check(hex(expectedTrustSha256),'TRUST_SHA256_REQUIRED');
 check(trustBytes instanceof Uint8Array&&proofBytes instanceof Uint8Array&&trustBytes.byteLength<=16*1024&&proofBytes.byteLength<=64*1024,'ARCHIVE_FILE_TOO_LARGE');
 check(digest(trustBytes)===expectedTrustSha256,'TRUST_SHA256_MISMATCH');
 const trust=parse(trustBytes);
 const hasHandoff=trust?.schema===trustWithHandoff;
 check(fields(trust,['schema','fixture','policy','expectedPlanHash','trustedWalletKeys','simulatorKey',...(hasHandoff?['handoffSha256']:[])])&&
  (hasHandoff?hex(trust.handoffSha256):trust.schema===schema)&&
  trust.fixture===true&&Object.hasOwn(policyAlgorithms,trust.policy)&&hex(trust.expectedPlanHash),'INVALID_ARCHIVE_TRUST');
 const algorithms=policyAlgorithms[trust.policy];
 check(fields(trust.trustedWalletKeys,algorithms),'INVALID_ARCHIVE_TRUST');
 const trusted=Object.fromEntries(algorithms.map(type=>[type,textToKey(trust.trustedWalletKeys[type],type)]));
 const simulatorTrusted=textToKey(trust.simulatorKey,'ed25519');
 const archive=parse(proofBytes);
 check(fields(archive,['schema','fixture','proof',...(hasHandoff?['handoff']:[])])&&
  archive.schema===(hasHandoff?proofWithHandoff:proofSchema)&&archive.fixture===true,'INVALID_ARCHIVE_PROOF');
 const {proof}=archive;
 check(verifyTreasuryProof(proof,{policy:trust.policy,expectedPlanHash:trust.expectedPlanHash,trusted,simulatorTrusted}),'INVALID_TREASURY_PROOF');
 if(hasHandoff){
  check(digest(json(archive.handoff))===trust.handoffSha256,'ARCHIVE_HANDOFF_HASH_MISMATCH');
  checkHandoff(archive.handoff,proof,trusted);
 }
 return {fixture:true,verified:true,onChain:false,policy:trust.policy,planHash:trust.expectedPlanHash,
  currency:proof.plan.currency,spentMinor:proof.buyback.spentMinor,mockDatUnitsBurned:proof.burn.burnedDatUnits,
  ...(hasHandoff?{walletHandoffVerified:true,requestId:archive.handoff.request.requestId,
   generation:archive.handoff.request.issuance?.generation??1,acceptedAt:archive.handoff.acceptedAt}:{})};
}
