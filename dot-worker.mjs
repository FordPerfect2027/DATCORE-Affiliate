import {runDot} from './public/fixture-dot.js';

const [workerId,port='4173']=process.argv.slice(2);
if(!workerId||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535){
 console.error('Usage: node dot-worker.mjs <worker-id> [loopback-port]');
 process.exitCode=1;
}else{
 try{
  const result=await runDot(async(path,body)=>{
   const r=await fetch('http://127.0.0.1:'+Number(port)+'/api/'+path,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
   const data=await r.json();
   if(!r.ok)throw Error(data.error);
   return data;
  },workerId);
  console.log(JSON.stringify(result));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
