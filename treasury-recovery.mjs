import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {openTreasuryAuditStore,readTreasuryAuditSnapshot,auditSnapshotMaxBytes} from './treasury-audit-store.mjs';

const check=(ok,status,message)=>{if(!ok)throw Object.assign(Error(message),{status});};
const validateId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const dataFile='snapshot.json', manifestFile='complete.json', protocol='datcore-isolated-recovery-v1';
const offline=()=>({fixture:true,onChain:false});
function readLocal(path,max){
 const info=lstatSync(path);
 check(info.isFile()&&info.size<=max,409,'復元記録の形式が不正です');
 return readFileSync(path,'utf8');
}
function writeDurable(path,text){
 const fd=openSync(path,'wx',0o600);
 try{writeFileSync(fd,text,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
}
export function openTreasuryRecovery(directory,clock=()=>new Date()){
 const previewKey=randomBytes(32), now=()=>clock().getTime();
 const previewAge=5*60*1000;
 const tokenFor=(id,expires)=>createHmac('sha256',previewKey).update('DATCORE-RECOVERY-v1:'+id+':'+expires).digest('hex');
 function verifyPermit(id,token){
  if(!validateId(id)||typeof token!=='string')return false;
  const parts=/^([0-9]{1,16})\.([a-f0-9]{64})$/.exec(token);
  if(!parts)return false;
  const expires=Number(parts[1]), current=now();
  return Number.isSafeInteger(expires)&&expires>current&&expires-current<=previewAge&&
   timingSafeEqual(Buffer.from(parts[2],'hex'),Buffer.from(tokenFor(id,expires),'hex'));
 }
 const root=resolve(directory), file=id=>{
  check(validateId(id),400,'復元IDが不正です');
  return join(root,id);
 };
 function inspect(id){
  const folder=file(id);
  let manifest,snapshot;
  try{
   manifest=JSON.parse(readLocal(join(folder,manifestFile),4096));
   snapshot=readLocal(join(folder,dataFile),auditSnapshotMaxBytes);
  }catch(e){
   if(e.code==='ENOENT')check(false,404,'確定した復元記録がありません');
   if(e instanceof SyntaxError)check(false,409,'復元メタデータが不正です');
   throw e;
  }
  check(manifest?.schema===protocol&&manifest.snapshotSha256===id,409,'復元メタデータが一致しません');
  const verified=readTreasuryAuditSnapshot(snapshot,id);
  const replica=openTreasuryAuditStore(join(folder,'audit'));
  const report=replica.list();
  check(report.corruptedCount===0&&report.matching===verified.entries.length&&manifest.count===report.matching,409,'復元した台帳に欠落または破損があります');
  for(const entry of verified.entries){
   const copy=replica.get(entry.planHash).record;
   check(copy.trustSha256===entry.trustSha256&&copy.proofSha256===entry.proofSha256&&copy.recordedAt===entry.recordedAt,409,'復元内容がバックアップと一致しません');
  }
  return {...offline(),recoveryId:id,count:report.matching,createdAt:verified.createdAt,isolated:true,verified:true};
 }
 function preview({snapshot,snapshotSha256}){
  const view=readTreasuryAuditSnapshot(snapshot,snapshotSha256);
  const policies={classical:0,'dual-required':0};
  let withHandoff=0;
  for(const entry of view.entries){
   policies[entry.result.policy]++;
   if(entry.result.walletHandoffVerified)withHandoff++;
  }
  const expires=now()+previewAge;
  return {...offline(),snapshotSha256:view.snapshotSha256,count:view.entries.length,createdAt:view.createdAt,policies,withHandoff,
   previewToken:expires+'.'+tokenFor(view.snapshotSha256,expires),previewExpiresAt:new Date(expires).toISOString(),isolated:true};
 }
 function restore(input){
  check(input.confirm===true,400,'隔離フォルダへの復元を明示確認してください');
  check(verifyPermit(input.snapshotSha256,input.previewToken),400,'このバックアップを5分以内に事前確認してください');
  const view=readTreasuryAuditSnapshot(input.snapshot,input.snapshotSha256), id=view.snapshotSha256;
  const target=file(id), lock=join(root,'.write-lock');
  mkdirSync(root,{recursive:true,mode:0o700});
  let fd;
  try{fd=openSync(lock,'wx',0o600);}
  catch(e){if(e.code==='EEXIST')check(false,409,'復元処理中です');throw e;}
  let staging;
  try{
   let existing;
   try{existing=lstatSync(target);}catch(e){if(e.code!=='ENOENT')throw e;}
   if(existing){check(existing.isDirectory(),409,'復元先の形式が不正です');return {...inspect(id),replayed:true};}
   staging=mkdtempSync(join(root,'.restore-'));
   for(const entry of view.entries){
    const copy=openTreasuryAuditStore(join(staging,'audit'),()=>new Date(entry.recordedAt));
    copy.register({...entry,confirm:true});
   }
   const result=openTreasuryAuditStore(join(staging,'audit')).list();
   check(result.corruptedCount===0&&result.matching===view.entries.length,409,'隔離台帳の検証に失敗しました');
   writeDurable(join(staging,dataFile),input.snapshot);
   writeDurable(join(staging,manifestFile),JSON.stringify({schema:protocol,snapshotSha256:id,count:view.entries.length}));
   renameSync(staging,target);
   staging=undefined;
   return {...inspect(id),replayed:false};
  }finally{
   try{if(staging)rmSync(staging,{recursive:true,force:true});}
   finally{try{closeSync(fd);}finally{unlinkSync(lock);}}
  }
 }
 return {preview,restore,inspect};
}
