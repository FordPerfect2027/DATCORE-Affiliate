import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,realpathSync,rmSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {makeServer} from '../server.mjs';
import {createFixtureReader} from '../threecore-fixture.mjs';

const source=process.argv[2];
if(!source)throw Error('Usage: npm run test:threecore -- <trusted ThreeCore Wallet checkout>');
const modulePath=realpathSync(resolve(source,'src','wallet-read-scope.js'));
const hash=createHash('sha256').update(readFileSync(modulePath)).digest('hex');
const {createWalletReadScope}=await import(pathToFileURL(modulePath).href);
assert.equal(typeof createWalletReadScope,'function');

let opened=0, bound=0;
let blockRead,startRead,finishRead;
const useActualScope=options=>{
 const scope=createWalletReadScope(options);opened++;
 return {
  cancel:scope.cancel,
  bind(session){
   const view=scope.bind(blockRead?{...session,getTokenBalance:async()=>{
    const value=await session.getTokenBalance();startRead();await new Promise(resolve=>{finishRead=resolve;});return value;
   }}:session);bound++;
   assert.deepEqual(Object.keys(view).sort(),['getTokenBalance','state']);
   assert.ok(Object.isFrozen(view));return view;
  }
 };
};

const workspace=mkdtempSync(join(tmpdir(),'datcore-wallet-compat-'));
const server=makeServer(join(workspace,'db.json'),()=>new Date(),{readBalance:createFixtureReader(useActualScope)});
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port+'/api/wallet/';
 const request=async(action,data,status=200)=>{
  const res=await fetch(url+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(8000)});
  const result=await res.json();assert.equal(res.status,status,JSON.stringify(result));return result;
 };
 for(const token of ['DAT','EMA','CAWELON']){
  const binding={token,chainId:84532,kind:'token.balance'};
  const grant=await request('acceptProposalGrant',{...binding,consent:true});
  const data={...binding,grantId:grant.id};
  const result=await request('readProposalContext',data);
  assert.match(result.snapshot.balanceRaw,/^\d+$/);
  assert.equal(result.snapshot.fixture,true);
  assert.equal(result.profile.signatureProvider,null);
  await request('readProposalContext',{...data,chainId:8453},400);
  await request('eth_sendTransaction',data,404);
  await request('revokeProposalGrant',{grantId:grant.id});
  await request('readProposalContext',data,403);
 }
 const binding={token:'DAT',chainId:84532,kind:'token.balance'};
 const grant=await request('acceptProposalGrant',{...binding,consent:true});
 blockRead=true;
 const started=new Promise(resolve=>{startRead=resolve;});
 const pending=request('readProposalContext',{...binding,grantId:grant.id},403);
 pending.catch(()=>{});
 await Promise.race([pending,started]);
 assert.equal(typeof finishRead,'function','actual Wallet did not start scoped read');
 await request('revokeProposalGrant',{grantId:grant.id});
 await pending;
 assert.equal(opened,4);assert.equal(bound,4);
 console.log('PASS: ThreeCore Wallet read scope, three fixture reads and in-flight revocation; no RPC/signing.');
 console.log('Wallet scope SHA-256: '+hash);
}finally{
 finishRead?.();
 await new Promise(resolve=>server.close(resolve));
 rmSync(workspace,{recursive:true,force:true});
}
