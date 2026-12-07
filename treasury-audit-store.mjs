import {createHash,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {verifyTreasuryArchiveBytes} from './treasury-proof-archive.mjs';

const schema='datcore-local-treasury-audit-v1', cap=200, limitBytes=192*1024;
export const auditSnapshotMaxBytes=4*1024*1024;
const snapshotSchema='datcore-local-audit-snapshot-v1';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const sha=value=>createHash('sha256').update(value).digest('hex');
const check=(ok,status,message)=>{if(!ok)throw Object.assign(Error(message),{status});};
const remove=file=>{try{unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}};
const validStamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const offline=()=>({fixture:true,onChain:false});
const types=['all','handoff','proof-only'];
const policies=['all','classical','dual-required'];
const currencies=['all','JPY','USD','CAD','GBP','BRL','AUD'];
const codes=['currency','policy','type','cursor','limit'];
function verify(input){
 check(typeof input.trust==='string'&&typeof input.proof==='string'&&hex(input.trustSha256),400,'公開用証跡と別経路のSHA-256を指定してください');
 let result;
 try{result=verifyTreasuryArchiveBytes(Buffer.from(input.trust),Buffer.from(input.proof),input.trustSha256);}
 catch(e){check(false,400,e.message);}
 check(hex(result.planHash)&&currencies.slice(1).includes(result.currency)&&['classical','dual-required'].includes(result.policy)&&
  /^[1-9][0-9]{0,32}$/.test(result.spentMinor)&&/^[1-9][0-9]{0,32}$/.test(result.mockDatUnitsBurned),400,'証跡の模擬通貨・金額が不正です');
 return {result,proofSha256:sha(input.proof)};
}
function metadata(entry){
 const {planHash,currency,policy,spentMinor,mockDatUnitsBurned,walletHandoffVerified,requestId,generation}=entry.result;
 return {planHash,currency,policy,spentMinor,mockDatUnitsBurned,walletHandoffVerified:walletHandoffVerified===true,
  ...(walletHandoffVerified?{requestId,generation}:{}),recordedAt:entry.recordedAt,trustSha256:entry.trustSha256,proofSha256:entry.proofSha256};
}
export function parseAuditFilters(values){
 const query=values instanceof URLSearchParams?values:new URLSearchParams(values);
 const filters={currency:'all',policy:'all',type:'all',cursor:null,limit:25};
 const seen=new Set();
 for(const [key,value] of query){
  check(codes.includes(key)&&!seen.has(key),400,'監査一覧の絞り込みが不正です');
  seen.add(key);
  check((key==='currency'&&currencies.includes(value))||(key==='policy'&&policies.includes(value))||
   (key==='type'&&types.includes(value))||(key==='cursor'&&hex(value))||(key==='limit'&&/^(?:[1-9]|[1-4][0-9]|50)$/.test(value)),
  400,'監査一覧の絞り込みが不正です');
  filters[key]=key==='limit'?Number(value):value;
 }
 return filters;
}

export function openTreasuryAuditStore(directory,clock=()=>new Date()){
 const root=resolve(directory), lock=join(root,'.write-lock');
 const path=id=>{
  check(hex(id),400,'計画ハッシュが不正です');
  return join(root,id+'.json');
 };
 function filenames(){
  try{return readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isFile()&&/^[a-f0-9]{64}\.json$/.test(entry.name))
   .map(entry=>entry.name.slice(0,-5));}
  catch(e){if(e.code==='ENOENT')return [];throw e;}
 }
 function load(id){
  const file=path(id);
  let content;
  try{
   const info=lstatSync(file);
   check(info.isFile()&&info.size<=limitBytes,409,'保存済み監査ファイルが不正です');
   content=readFileSync(file,'utf8');
   check(Buffer.byteLength(content)<=limitBytes,409,'保存済み監査ファイルが不正です');
  }catch(e){if(e.code==='ENOENT')check(false,404,'監査記録が見つかりません');throw e;}
  let record;
  try{record=JSON.parse(content);}catch{check(false,409,'保存済み監査ファイルのJSONが不正です');}
  check(record?.schema===schema&&record.fixture===true&&record.planHash===id&&validStamp(record.recordedAt)&&hex(record.trustSha256)&&
   hex(record.proofSha256)&&typeof record.proof==='string'&&typeof record.trust==='string',409,'保存済み監査ファイルの形式が不正です');
  const {proof,trust,trustSha256}=record;
  let verified;
  try{verified=verify({proof,trust,trustSha256});}catch{check(false,409,'保存済み監査の署名または照合値が不正です');}
  check(verified.proofSha256===record.proofSha256&&verified.result.planHash===id,409,'保存済み監査の証跡が変わっています');
  return {...record,result:verified.result};
 }
 function exclusive(fn){
  mkdirSync(root,{recursive:true,mode:0o700});
  let fd;
  try{fd=openSync(lock,'wx',0o600);}
  catch(e){if(e.code==='EEXIST')check(false,409,'監査台帳に書き込み中です');throw e;}
  try{return fn();}
  finally{try{closeSync(fd);}finally{remove(lock);}}
 }
 function persist(record){
  const bytes=JSON.stringify(record);
  check(Buffer.byteLength(bytes)<=limitBytes,413,'監査記録の上限を超えました');
  const temp=join(root,'.'+randomUUID()+'.tmp');
  const fd=openSync(temp,'wx',0o600);
  try{
   try{writeFileSync(fd,bytes,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
   // Publish a complete file without replacing another process's verified record.
   linkSync(temp,path(record.planHash));
  }finally{remove(temp);}
 }
 function register(input){
  check(input.confirm===true,400,'証跡のローカル保存を確認してください');
  const verified=verify(input), id=verified.result.planHash;
  return exclusive(()=>{
   const ids=filenames();
   if(ids.includes(id)){
    const existing=load(id);
    check(existing.trustSha256===input.trustSha256&&existing.proofSha256===verified.proofSha256,409,'同じ計画に異なる証跡が保存されています');
    return {...offline(),replayed:true,record:metadata(existing)};
   }
   check(ids.length<cap,429,'ローカル監査台帳の件数上限です');
   const record={schema,fixture:true,planHash:id,recordedAt:clock().toISOString(),trustSha256:input.trustSha256,
    proofSha256:verified.proofSha256,proof:input.proof,trust:input.trust};
   persist(record);
   return {...offline(),replayed:false,record:metadata({...record,result:verified.result})};
  });
 }
 function records(filters=parseAuditFilters('')){
  const ids=filenames();
  check(ids.length<=cap,409,'ローカル監査台帳の上限を超えています');
  const corrupted=[];
  const items=[];
  for(const id of ids){
   try{items.push(metadata(load(id)));}
   catch(e){if(e.status===409){corrupted.push(id);continue;}throw e;}
  }
  const filtered=items.filter(row=>(filters.currency==='all'||filters.currency===row.currency)&&
   (filters.policy==='all'||filters.policy===row.policy)&&(filters.type==='all'||(filters.type==='handoff')===row.walletHandoffVerified));
  filtered.sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt)||b.planHash.localeCompare(a.planHash));
  return {corrupted,filtered};
 }
 function list(filters=parseAuditFilters('')){
  const {corrupted,filtered}=records(filters);
  const index=filters.cursor?filtered.findIndex(row=>row.planHash===filters.cursor):-1;
  check(!filters.cursor||index>=0,400,'ページ位置が無効です。先頭から開き直してください');
  const offset=index+1;
  const rows=filtered.slice(offset,offset+filters.limit);
  return {...offline(),rows,corruptedCount:corrupted.length,matching:filtered.length,nextCursor:offset+rows.length<filtered.length?rows.at(-1).planHash:null};
 }
 function get(id){return {...offline(),record:metadata(load(id))};}
 function archive(id){const {proof,trust,trustSha256}=load(id);return {...offline(),proof,trust,trustSha256};}
 function csv(filters){
  const {filtered}=records(filters);
  const header=['planHash','recordedAt','currency','policy','mockSpentMinor','mockBurnedUnits','walletHandoffVerified'];
  const rows=filtered.map(r=>[r.planHash,r.recordedAt,r.currency,r.policy,r.spentMinor,r.mockDatUnitsBurned,r.walletHandoffVerified]);
  return '\uFEFF'+[header,...rows].map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
 }
 function snapshot(){
  return exclusive(()=>{
   const ids=filenames().sort();
   check(ids.length<=cap,409,'ローカル監査台帳の上限を超えています');
   const entries=ids.map(planHash=>{
    const {recordedAt,proof,trust,trustSha256}=load(planHash);
    return {planHash,recordedAt,proof,trust,trustSha256};
   });
   const text=JSON.stringify({schema:snapshotSchema,fixture:true,onChain:false,createdAt:clock().toISOString(),entries})+'\n';
   check(Buffer.byteLength(text,'utf8')<=auditSnapshotMaxBytes,413,'スナップショットの上限を超えました');
   return {...offline(),snapshot:text,snapshotSha256:sha(text),count:entries.length};
  });
 }
 return {register,list,get,archive,csv,snapshot};
}


const exact=(obj,fields)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===fields.length&&fields.every(key=>Object.hasOwn(obj,key));
export function readTreasuryAuditSnapshot(text,expectedSha256){
 check(typeof text==='string'&&Buffer.byteLength(text,'utf8')<=auditSnapshotMaxBytes,413,'バックアップは4 MiB以下で指定してください');
 check(hex(expectedSha256),400,'別経路で確認したバックアップのSHA-256が必要です');
 check(sha(text)===expectedSha256,400,'バックアップの照合値と一致しません');
 let snapshot;
 try{snapshot=JSON.parse(text);}catch{check(false,400,'バックアップのJSONが不正です');}
 check(exact(snapshot,['schema','fixture','onChain','createdAt','entries'])&&snapshot.schema===snapshotSchema&&
  snapshot.fixture===true&&snapshot.onChain===false&&validStamp(snapshot.createdAt)&&Array.isArray(snapshot.entries)&&snapshot.entries.length<=cap,400,'模擬バックアップの形式が不正です');
 let previous='';
 const entries=snapshot.entries.map(entry=>{
  check(exact(entry,['planHash','recordedAt','proof','trust','trustSha256'])&&hex(entry.planHash)&&entry.planHash>previous&&validStamp(entry.recordedAt),400,'バックアップの行が不正、並び順違反、または重複しています');
  previous=entry.planHash;
  const verified=verify(entry);
  check(verified.result.planHash===entry.planHash,400,'バックアップの計画ハッシュが不一致です');
  return {...entry,proofSha256:verified.proofSha256,result:verified.result};
 });
 return {...offline(),snapshotSha256:expectedSha256,createdAt:snapshot.createdAt,entries};
}
