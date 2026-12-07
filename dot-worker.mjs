import {runDot,drainDots} from './public/fixture-dot.js';

const [workerId,port='4173',flag,max,...rest]=process.argv.slice(2);
if(!workerId||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535||rest.length||(flag!==undefined&&(flag!=='--max'||!/^([1-9]|1[0-9]|2[0-5])$/.test(max)))){
 console.error('Usage: node dot-worker.mjs <worker-id> [loopback-port] [--max 1-25]');
 process.exitCode=1;
}else{
 try{
  const api=async(path,body)=>{
   const r=await fetch('http://127.0.0.1:'+Number(port)+'/api/'+path,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
   const data=await r.json();
   if(!r.ok)throw Error(data.error);
   return data;
  };
  const result=flag?await drainDots(api,workerId,Number(max)):await runDot(api,workerId);
  console.log(JSON.stringify(result));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
