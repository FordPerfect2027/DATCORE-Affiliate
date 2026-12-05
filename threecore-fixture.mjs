const balances=Object.freeze({DAT:'12000000',EMA:'4625000',CAWELON:'252000000000'});
const readFixture=token=>{
 if(!Object.hasOwn(balances,token))throw Error('UNKNOWN_FIXTURE_TOKEN');
 return balances[token];
};

export function createFixtureReader(createWalletReadScope) {
 if(createWalletReadScope===undefined)return async({token})=>readFixture(token);
 if(typeof createWalletReadScope!=='function')throw TypeError('THREECORE_SCOPE_REQUIRED');
 return async({token,isCurrent,signal})=>{
  const scope=createWalletReadScope({isCurrent});
  const cancel=()=>scope.cancel();
  signal.addEventListener('abort',cancel,{once:true});
  try{
   if(signal.aborted)cancel();
   const session=Object.freeze({getTokenBalance:async()=>readFixture(token)});
   const readOnly=scope.bind(session);
   return await readOnly.getTokenBalance();
  }finally{signal.removeEventListener('abort',cancel);cancel();}
 };
}
