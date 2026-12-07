import {verifyTreasuryArchive} from '../treasury-proof-archive.mjs';

const [directory,trustSha256,...extra]=process.argv.slice(2);
if(!directory||!trustSha256||extra.length){
 console.error('Usage: node checks/verify-treasury-archive.mjs <archive-directory> <trusted-sha256>');
 process.exitCode=1;
}else{
 try{console.log(JSON.stringify(verifyTreasuryArchive(directory,trustSha256),null,2));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
