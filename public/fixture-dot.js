const copy={
 ja:'これは審査用の架空原稿です。実在サービスの紹介や購入への案内はありません。',
 en:'This is fictional copy for internal review. It does not advertise a real service or invite any purchase.',
 'pt-BR':'Este texto fictício é apenas para revisão interna. Não divulga um serviço real nem convida a uma compra.'
};
export function draftFixture(job){
 if(job?.candidateId!=='demo'||job.region!=='ZZ-DEMO'||job.medium!=='web'||!Object.hasOwn(copy,job.lang))throw Error('模擬案件のみ処理できます');
 return copy[job.lang];
}
export async function runDot(api,workerId,adapter=draftFixture){
 const claim=await api('dots/claim',{workerId});
 if(!claim.job)return {job:null};
 const binding={jobId:claim.job.id,workerId,token:claim.token};
 let body;
 try{body=await adapter(claim.job);}
 catch(error){
  try{await api('dots/release',binding);}catch{/* If release cannot reach the server, the lease still expires. */}
  throw error;
 }
 return api('dots/complete',{...binding,body});
}
