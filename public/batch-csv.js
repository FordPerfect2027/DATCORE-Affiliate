const columns=['draftId','sourceId','kind','stage','evidence','currency','amountMinor'];
const invalid=line=>{throw Error('CSVの'+line+'行目を確認してください');};

export function parseFixtureBatchCsv(input){
 if(typeof input!=='string'||input.length>16000)throw Error('CSVのサイズを確認してください');
 const text=input.replace(/^\uFEFF/,'');
 const records=[];
 let current=[], value='', mode='plain';
 const pushCell=()=>{current.push(value);value='';mode='plain';};
 const pushRecord=()=>{
  pushCell();
  if(records.length===0||current.length!==1||current[0]!=='')records.push(current);
  current=[];
  if(records.length>26)throw Error('CSVはヘッダーと模擬成果1～25行を指定してください');
 };
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(mode==='quote'){
   if(c==='"'){
    if(text[i+1]==='"'){value+='"';i++;}
    else mode='closed';
   }else value+=c;
   continue;
  }
  if(c===','){pushCell();continue;}
  if(c==='\n'||c==='\r'){
   if(c==='\r'&&text[i+1]==='\n')i++;
   pushRecord();
   continue;
  }
  if(mode==='closed')invalid(records.length+1);
  if(c==='"'){if(value)invalid(records.length+1);mode='quote';}
  else value+=c;
 }
 if(mode==='quote')invalid(records.length+1);
 if(current.length||value||mode==='closed')pushRecord();
 const [header,...rows]=records;
 if(!header||header.length!==columns.length||columns.some((key,i)=>header[i]!==key)){
  throw Error('CSVヘッダーは '+columns.join(',')+' にしてください');
 }
 if(!rows.length)throw Error('CSVには1～25行の模擬成果が必要です');
 return rows.map((fields,i)=>{
  if(fields.length!==columns.length)invalid(i+2);
  const [draftId,sourceId,kind,stage,evidence,currency,amount]=fields;
  const row={draftId,sourceId,kind,stage,evidence};
  if(currency!=='')row.currency=currency;
  if(amount!==''){
   if(!/^[1-9]\d*$/.test(amount)||!Number.isSafeInteger(Number(amount)))invalid(i+2);
   row.amountMinor=Number(amount);
  }
  return row;
 });
}

export function encodeFixtureBatchCsv(rows){
 const quote=(item='')=>'"'+String(item).replaceAll('"','""')+'"';
 return [columns.join(','),...rows.map(row=>columns.map(key=>quote(row[key])).join(','))].join('\r\n')+'\r\n';
}

export async function readFixtureBatchCsv(file){
 if(!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>16000||
    typeof file.arrayBuffer!=='function')throw Error('16 KB以下の空でないCSVを選択してください');
 const bytes=await file.arrayBuffer();
 if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==file.size)throw Error('CSVの読み込みに失敗しました');
 let text;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 catch{throw Error('CSVはUTF-8で保存してください');}
 // Only validate the local file. The usual server preview must still run.
 parseFixtureBatchCsv(text);
 return text;
}
