import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const args=process.argv.slice(2);
if(args.some(flag=>flag!=='--browser')||args.length>1)throw Error('Usage: node checks/verify-local.mjs [--browser]');
const cwd=fileURLToPath(new URL('../',import.meta.url));
const checks=[['--test'],['checks/operations-scale.mjs'],['checks/treasury-rehearsal.mjs','--renew'],['checks/recovery-drill.mjs'],['checks/partner-drill.mjs']];
if(args.includes('--browser'))checks.push(['checks/treasury-browser.mjs']);
for(const check of checks){
 const result=spawnSync(process.execPath,check,{cwd,stdio:'inherit',timeout:60000,windowsHide:true});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('Verification failed: '+check.join(' '));
}
console.log('LOCAL DATCORE VERIFICATION PASSED');
