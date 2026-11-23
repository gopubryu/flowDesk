import {dateOnly,parseJournal,parseKrw} from "./accounting-domain";

export const FILE_LIMIT=1024*1024;
export const headers={
 accounts_map:["source_code","source_name","fd_account_code","vat_type"],
 opening_gl:["account_code","debit","credit","memo"],
 opening_ar_ap:["partner_code","partner_name","account_code","debit","credit","as_of_date"],
} as const;
export type OpeningFile=keyof typeof headers;
export const openingFiles=Object.keys(headers) as OpeningFile[];
export type OpeningTables=Record<OpeningFile,string[][]>;
const messages={
 STRUCT:"CSV 구조 또는 헤더가 올바르지 않습니다.", ENCODING:"UTF-8 CSV 파일이 필요합니다.",
 TOO_LARGE:"CSV 파일은 각각 1 MiB 이하여야 합니다.", TOO_MANY_ROWS:"CSV 파일은 각각 5,000개 데이터 행 이하여야 합니다.",
 INVALID_DATE:"자료 기준일을 확인하세요.", ASOF_NOT_BEFORE_BOOKS:"자료 기준일은 장부 개시일보다 앞서야 합니다.",
 DATE_GAP:"직전일 자료가 아닙니다. 개시 전 공백 거래 검토가 필요합니다.", PERIOD_CLOSED:"장부 개시일이 속한 월은 마감되었습니다.",
 UNKNOWN_ACCOUNT:"현재 사업공간에서 매핑 가능한 활성 계정이 없습니다.", UNKNOWN_VENDOR:"현재 사업공간에 등록된 거래처가 없습니다.",
 VAT_MISMATCH:"매핑한 계정의 부가세 유형과 일치하지 않습니다.", DUP_ROW:"중복된 코드 또는 계정·거래처 조합입니다.",
 INVALID_AMOUNT:"금액은 원 단위 정수이며 한쪽만 양수, 반대쪽은 0이어야 합니다.", DATE_MISMATCH:"거래처 잔액 기준일이 자료 기준일과 다릅니다.",
 PARTNER_NOT_REQUIRED:"거래처별 잔액을 사용할 수 없는 계정입니다.", GL_SUB_MISMATCH:"계정별 GL 요약과 거래처 자료가 누락되었거나 순액이 다릅니다.",
 UNBALANCED:"GL 차변과 대변 합계가 다릅니다.", CANDIDATE_COUNT:"후보 전표는 2~500행이어야 합니다.",
 CANDIDATE_PRECISION:"후보 전표의 개별 금액은 18자리 이하여야 합니다.", CANDIDATE_INVALID:"후보 전표의 차대 균형 또는 행 구성이 올바르지 않습니다.",
} as const;
type Code=keyof typeof messages;
export type OpeningIssue={file:OpeningFile|"request";row?:number;code:Code;message:string};
const issue=(code:Code,file:OpeningIssue["file"]="request",row?:number):OpeningIssue=>({file,row,code,message:messages[code]});
export class OpeningCsvError extends Error {
 readonly issue:OpeningIssue;
 constructor(code:Code,file:OpeningFile,row?:number){super(messages[code]);this.issue=issue(code,file,row);}
}

// Record numbers count nonblank CSV records (header is 1), not physical lines.
export function parseCsv(file:OpeningFile,bytes:Uint8Array):string[][] {
 if(bytes.byteLength>FILE_LIMIT)throw new OpeningCsvError("TOO_LARGE",file);
 let text:string;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new OpeningCsvError("ENCODING",file);}
 const expected=headers[file],rows:string[][]=[];
 let fields:string[]=[],cell="",state:"start"|"plain"|"quoted"|"end"="start",touched=false,header=false;
 const fail=()=>{throw new OpeningCsvError("STRUCT",file,rows.length+(header?2:1));};
 const field=()=>{fields.push(cell);if(fields.length>expected.length)fail();cell="";state="start";};
 const record=()=>{
  if(touched){
   field();if(fields.length!==expected.length)fail();
   if(!header){if(!expected.every((v,i)=>v===fields[i]))fail();header=true;}
   else{if(rows.length===5000)throw new OpeningCsvError("TOO_MANY_ROWS",file);rows.push(fields);}
  }
  fields=[];touched=false;
 };
 for(let i=0;i<text.length;i++){
  const c=text[i];if(c==="\0")fail();
  if(state==="quoted"){
   if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else state="end";}else cell+=c;
  }else if(c==="," ){touched=true;field();}
  else if(c==="\n"||c==="\r"){
   if(c==="\r"&&text[++i]!=="\n")fail();record();
  }else if(c==='"'){if(state!=="start")fail();touched=true;state="quoted";}
  else{if(state==="end")fail();touched=true;state="plain";cell+=c;}
 }
 if(state==="quoted")fail();record();if(!header)fail();return rows;
}

export type OpeningMaster={id:string;code:string;name:string};
export type OpeningSnapshot={booksStartDate:string;closed:boolean;accounts:(OpeningMaster&{active:boolean;vatType:string;partnerRequired:boolean})[];vendors:OpeningMaster[]};
type Amounts={debit:bigint;credit:bigint};
const zero=()=>({debit:BigInt(0),credit:BigInt(0)});
const add=(a:Amounts,b:Amounts)=>{a.debit+=b.debit;a.credit+=b.credit;};
const net=(a:Amounts)=>a.debit-a.credit;
const strings=(a:Amounts)=>({debit:String(a.debit),credit:String(a.credit)});
function amount(debit:string,credit:string):Amounts|null {
 try{const d=BigInt(parseKrw(debit)),c=BigInt(parseKrw(credit));return (d>BigInt(0))===(c>BigInt(0))?null:{debit:d,credit:c};}catch{return null;}
}
type OpeningLine={accountId:string;accountCode:string;accountName:string;vendorId:string|null;vendorCode:string|null;vendorName:string|null;debit:string;credit:string};
type Reconciliation={accountId:string;accountCode:string;glDebit:string;glCredit:string;glNet:string;detailDebit:string;detailCredit:string;detailNet:string};
type Preview={openingLines:OpeningLine[];glTotals:{debit:string;credit:string};candidateTotals:{debit:string;credit:string};reconciliation:Reconciliation[]};
export type OpeningResult={applicable:boolean;asOfDate:string|null;entryDate:string;gapDays:number|null;errors:OpeningIssue[];preview:Preview|null;completeness:"invalid"|"valid_preview"};
export function validateOpeningCsv(tables:OpeningTables,sourceDate:string,snapshot:OpeningSnapshot):OpeningResult {
 const errors:OpeningIssue[]=[];
 const report=(code:Code,file?:OpeningIssue["file"],index?:number)=>{errors.push(issue(code,file,index===undefined?undefined:index+2));};
 const entryDate=snapshot.booksStartDate;
 let asOfDate:string|null=null,gapDays:number|null=null;
 try{const date=dateOnly(sourceDate);asOfDate=sourceDate;gapDays=(dateOnly(entryDate).getTime()-date.getTime())/86400000;
  if(gapDays<=0)report("ASOF_NOT_BEFORE_BOOKS");else if(gapDays!==1)report("DATE_GAP");
 }catch{report("INVALID_DATE");}
 if(snapshot.closed)report("PERIOD_CLOSED");
 const accountByCode=new Map(snapshot.accounts.map(a=>[a.code,a]));
 const vendorByCode=new Map(snapshot.vendors.map(v=>[v.code,v]));
 const seenSource=new Set<string>(),mapped=new Map<string,OpeningSnapshot["accounts"][number]>();
 tables.accounts_map.forEach(([source,,code,vat],i)=>{
  if(!source.trim()||!code.trim()){report("STRUCT","accounts_map",i);return;}
  if(seenSource.has(source)){report("DUP_ROW","accounts_map",i);return;}seenSource.add(source);
  const a=accountByCode.get(code);
  if(!a?.active){report("UNKNOWN_ACCOUNT","accounts_map",i);return;}
  if(!["none","input","output","import_vat"].includes(vat)||a.vatType!==vat){report("VAT_MISMATCH","accounts_map",i);return;}
  mapped.set(source,a);
 });
 const gl=new Map<string,{account:OpeningSnapshot["accounts"][number];amounts:Amounts}>(),glTotals=zero();
 tables.opening_gl.forEach(([source,d,c],i)=>{
  const a=mapped.get(source),m=amount(d,c);
  if(!a)report("UNKNOWN_ACCOUNT","opening_gl",i);
  if(!m)report("INVALID_AMOUNT","opening_gl",i);
  if(!a||!m)return;
  const group=gl.get(a.id)??{account:a,amounts:zero()};add(group.amounts,m);gl.set(a.id,group);add(glTotals,m);
 });
 if(net(glTotals)!==BigInt(0))report("UNBALANCED","opening_gl");
 const detail=new Map<string,{totals:Amounts;lines:OpeningLine[];vendors:Set<string>}>();
 const line=(a:OpeningMaster,v:OpeningMaster|null,m:Amounts):OpeningLine=>({accountId:a.id,accountCode:a.code,accountName:a.name,vendorId:v?.id??null,vendorCode:v?.code??null,vendorName:v?.name??null,...strings(m)});
 tables.opening_ar_ap.forEach(([partner,,source,d,c,date],i)=>{
  const a=mapped.get(source),v=vendorByCode.get(partner),m=amount(d,c);
  if(!a)report("UNKNOWN_ACCOUNT","opening_ar_ap",i);
  else if(!a.partnerRequired)report("PARTNER_NOT_REQUIRED","opening_ar_ap",i);
  if(!v)report("UNKNOWN_VENDOR","opening_ar_ap",i);
  if(!m)report("INVALID_AMOUNT","opening_ar_ap",i);
  if(!asOfDate||date!==asOfDate)report("DATE_MISMATCH","opening_ar_ap",i);
  if(!a?.partnerRequired||!v||!m)return;
  const group=detail.get(a.id)??{totals:zero(),lines:[],vendors:new Set<string>()};
  if(group.vendors.has(v.id)){report("DUP_ROW","opening_ar_ap",i);return;}
  group.vendors.add(v.id);add(group.totals,m);group.lines.push(line(a,v,m));detail.set(a.id,group);
 });
 const openingLines:OpeningLine[]=[],reconciliation:Reconciliation[]=[];
 for(const [id,{account,amounts}] of gl){
  const n=net(amounts);
  if(account.partnerRequired){
   const sub=detail.get(id);
   if(!sub||n===BigInt(0)||net(sub.totals)!==n){report("GL_SUB_MISMATCH","opening_ar_ap");continue;}
   const m=sub.totals;
   reconciliation.push({accountId:id,accountCode:account.code,glDebit:String(amounts.debit),glCredit:String(amounts.credit),glNet:String(n),detailDebit:String(m.debit),detailCredit:String(m.credit),detailNet:String(net(m))});
   openingLines.push(...sub.lines);
  }else if(n!==BigInt(0))openingLines.push(line(account,null,{debit:n>BigInt(0)?n:BigInt(0),credit:n<BigInt(0)?-n:BigInt(0)}));
 }
 for(const id of detail.keys())if(!gl.has(id))report("GL_SUB_MISMATCH","opening_ar_ap");
 if(openingLines.length<2||openingLines.length>500)report("CANDIDATE_COUNT");
 if(openingLines.some(l=>l.debit.length>18||l.credit.length>18))report("CANDIDATE_PRECISION");
 const candidateTotals=zero();
 for(const l of openingLines)add(candidateTotals,{debit:BigInt(l.debit),credit:BigInt(l.credit)});
 if(net(candidateTotals)!==BigInt(0))report("CANDIDATE_INVALID");
 if(!errors.length){try{parseJournal({entryDate,lines:openingLines.map(({accountId,vendorId,debit,credit})=>({accountId,vendorId,debit,credit}))});}catch{report("CANDIDATE_INVALID");}}
 const applicable=errors.length===0;
 return {applicable,asOfDate,entryDate,gapDays,errors,preview:applicable?{openingLines,reconciliation,glTotals:strings(glTotals),candidateTotals:strings(candidateTotals)}:null,completeness:applicable?"valid_preview":"invalid"};
}
