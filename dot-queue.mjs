import {createHash,randomBytes,randomUUID} from 'node:crypto';

const MAX_ATTEMPTS=3;
const LEASE_MS=30_000;
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
const identifier=/^[A-Za-z0-9._-]{1,100}$/;
function status(job,at){
 if(job.draftId)return 'complete';
 if(job.lease?.expiresAt>at)return 'leased';
 if(job.attempts>=MAX_ATTEMPTS)return 'exhausted';
 return 'ready';
}
export function queueView(state,lanes,at){
 const held=new Set(lanes.filter(l=>l.priority==='hold').map(l=>l.id));
 const counts={ready:0,held:0,leased:0,complete:0,exhausted:0};
 const rows=state.dotJobs.map(j=>{
  let state=status(j,at);
  if(state==='ready'&&held.has(j.laneId))state='held';
  counts[state]++;
  return {id:j.id,laneId:j.laneId,lang:j.key.lang,attempts:j.attempts,status:state,
   renewals:j.lease?.renewals??0,lastReleasedAt:j.lastReleasedAt??null,enqueuedAt:j.enqueuedAt??null,
   worker:['leased','complete'].includes(state)?j.lease.workerId:null,draftId:j.draftId??null};
 });
 return {counts,recent:rows.slice(-30).reverse()};
}
export function enqueueDots(state,lanes,{roundId,limit},at,verify,fail){
 if(typeof roundId!=='string'||!identifier.test(roundId)||!Number.isInteger(limit)||limit<1||limit>3)fail(400,'実行IDと仕事数を確認してください');
 const old=state.dotRounds.find(r=>r.roundId===roundId);
 if(old){
  if(old.limit!==limit||!old.queued)fail(409,'同じ実行IDは別の条件で使用済みです');
  return {...old,replayed:true};
 }
 const active=new Set(state.dotJobs.filter(j=>['ready','leased'].includes(status(j,at))).map(j=>j.laneId));
 const queue=lanes.filter(l=>l.priority!=='hold'&&!active.has(l.id)).slice(0,limit);
 if(!queue.length)fail(409,'追加できる仕事がありません（配分済みまたは保留）');
 const queued=queue.map(lane=>{
  const key={candidateId:'demo',region:'ZZ-DEMO',medium:'web',lang:lane.lang};
  verify(key);
  const job={id:randomUUID(),roundId,key,laneId:lane.id,model:lane.model,reason:lane.reason,attempts:0,enqueuedAt:new Date(at).toISOString()};
  state.dotJobs.push(job);
  return {id:job.id,laneId:job.laneId};
 });
 const result={fixture:true,roundId,limit,queued};
 state.dotRounds.push(result);
 return result;
}
export function claimDot(state,lanes,{workerId},at,fail){
 if(typeof workerId!=='string'||!identifier.test(workerId))fail(400,'ワーカーIDを確認してください');
 if(state.dotJobs.some(j=>status(j,at)==='leased'&&j.lease.workerId===workerId))fail(409,'このワーカーには処理中の仕事があります');
 const available=new Set(lanes.filter(l=>l.priority!=='hold').map(l=>l.id));
 const job=state.dotJobs.find(j=>status(j,at)==='ready'&&available.has(j.laneId));
 if(!job)return {job:null};
 const token=randomBytes(32).toString('hex');
 job.attempts++;
 job.lease={workerId,expiresAt:at+LEASE_MS,hash:tokenHash(token),renewals:0};
 return {job:{id:job.id,...job.key,laneId:job.laneId,model:job.model},token,expiresAt:job.lease.expiresAt,attempt:job.attempts};
}
export function completeDot(state,{jobId,workerId,token,body},at,verify,fail){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)||typeof body!=='string'||!body.trim()||body.length>4000)fail(400,'受け取り情報と模擬原稿を確認してください');
 const job=state.dotJobs.find(j=>j.id===jobId);
 if(!job||!job.lease||workerId!==job.lease.workerId||tokenHash(token)!==job.lease.hash)fail(409,'有効な担当情報がありません');
 const text=body.trim(), resultHash=tokenHash(text);
 if(job.draftId){
  if(job.resultHash!==resultHash)fail(409,'保存済みの下書きと内容が違います');
  return {fixture:true,draftId:job.draftId,replayed:true};
 }
 if(status(job,at)!=='leased')fail(409,'担当期限が切れています');
 verify(job.key);
 const draftId=randomUUID();
 const dot={worker:workerId,laneId:job.laneId,model:job.model,roundId:job.roundId,reason:job.reason,jobId};
 state.drafts.push({id:draftId,...job.key,body:text,status:'下書き',createdAt:new Date(at).toISOString(),dot});
 job.draftId=draftId;
 job.resultHash=resultHash;
 return {fixture:true,draftId,replayed:false};
}

export function releaseDot(state,{jobId,workerId,token},at,fail){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))fail(400,'担当情報を確認してください');
 const job=state.dotJobs.find(j=>j.id===jobId);
 if(!job||status(job,at)!=='leased'||workerId!==job.lease.workerId||tokenHash(token)!==job.lease.hash)
  fail(409,'返却できる有効な担当情報がありません');
 delete job.lease;
 job.lastReleasedAt=new Date(at).toISOString();
 return {fixture:true,jobId,status:status(job,at),attempt:job.attempts};
}

export function renewDot(state,{jobId,workerId,token},at,fail){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))fail(400,'担当情報を確認してください');
 const job=state.dotJobs.find(j=>j.id===jobId);
 if(!job||status(job,at)!=='leased'||workerId!==job.lease.workerId||tokenHash(token)!==job.lease.hash)
  fail(409,'延長できる有効な担当情報がありません');
 if((job.lease.renewals??0)>=2)fail(409,'担当の延長回数の上限です');
 const deadline=job.lease.expiresAt+LEASE_MS;
 job.lease.renewals=(job.lease.renewals??0)+1;
 job.lease.expiresAt=deadline;
 return {fixture:true,jobId,expiresAt:deadline,renewals:job.lease.renewals};
}
