import {AccountingError,dateOnly} from "./accounting-domain";
import {parsePeriodYear} from "./accounting-period";
export type LedgerKind="journal"|"general"|"trial-balance";
export type LedgerQuery={kind:LedgerKind;from:string;to:string;accountId:string|null;includeZero:boolean;limit:number;cursor:string|null;datasetVersion:string|null};
function bad(message="장부 조회 조건을 확인하세요"):never{throw new AccountingError(message,400);}
export function parseLedgerQuery(p:URLSearchParams,kind:LedgerKind,books:string,now=new Date()):LedgerQuery{
 const allowed=["workspaceId","from","to","limit","cursor","datasetVersion",...(kind==="general"?["accountId"]:[]),...(kind==="trial-balance"?["includeZero"]:[])];
 for(const key of p.keys())if(!allowed.includes(key)||p.getAll(key).length!==1)bad();
 const from=p.get("from")??"",to=p.get("to")??"";dateOnly(from);dateOnly(to);parsePeriodYear(from.slice(0,4));parsePeriodYear(to.slice(0,4));
 if(from>to||from<books||to>now.toISOString().slice(0,10)||(dateOnly(to).getTime()-dateOnly(from).getTime())/86400000>=366)bad("조회기간은 개시일 이후 최대366일이며 UTC 미래일은 조회할 수 없습니다");
 const text=p.get("limit")??"100";if(!/^[1-9][0-9]{0,2}$/.test(text)||Number(text)>200)bad();
 const accountId=p.get("accountId");if(kind==="general"&&(!accountId||!/^[A-Za-z0-9_-]{1,100}$/.test(accountId)))bad("조회할 계정을 선택하세요");
 const zero=p.get("includeZero");if(zero!==null&&!["true","false"].includes(zero))bad();
 const datasetVersion=p.get("datasetVersion");if(datasetVersion!==null&&!/^[a-f0-9]{64}$/.test(datasetVersion))bad();
 const cursor=p.get("cursor");if(cursor!==null&&(!datasetVersion||cursor.length>4096))bad();
 return{kind,from,to,accountId,includeZero:zero==="true",limit:Number(text),cursor,datasetVersion};
}
export function fiscalDates(day:string,month:number,date:number){
 const actual=dateOnly(day);let year=actual.getUTCFullYear();const start=(y:number)=>`${String(y).padStart(4,"0")}-${String(month).padStart(2,"0")}-${String(date).padStart(2,"0")}`;
 if(day<start(year))year--;const next=dateOnly(start(year+1));next.setUTCDate(next.getUTCDate()-1);return{start:start(year),end:next.toISOString().slice(0,10)};
}
function scope(workspaceId:string,q:LedgerQuery){return JSON.stringify([workspaceId,q.kind,q.from,q.to,q.accountId,q.includeZero,q.limit]);}
export function encodeLedgerCursor(workspaceId:string,q:LedgerQuery,version:string,key:string[]){return Buffer.from(JSON.stringify({v:1,scope:scope(workspaceId,q),version,key})).toString("base64url");}
export function decodeLedgerCursor(token:string,workspaceId:string,q:LedgerQuery,version:string):string[]{
 try{
  if(!/^[A-Za-z0-9_-]{1,4096}$/.test(token))bad();const bytes=Buffer.from(token,"base64url");if(bytes.toString("base64url")!==token)bad();const v=JSON.parse(bytes.toString("utf8"));
  if(v.v!==1||Object.keys(v).sort().join(",")!=="key,scope,v,version"||v.scope!==scope(workspaceId,q)||v.version!==version||!Array.isArray(v.key)||v.key.some((s:unknown)=>typeof s!=="string"||(s as string).length>2000)||v.key.length!==(q.kind==="trial-balance"?2:4))bad();
  if(q.kind!=="trial-balance"){dateOnly(v.key[0]);if(v.key[0]<q.from||v.key[0]>q.to||!/^\d{1,3}$/.test(v.key[2]))bad();}
  return v.key;
 }catch{bad("조회 커서의 범위·형식이 올바르지 않습니다. 처음부터 조회하세요");}
}
export function balances(openingNet:string,periodDebit:string,periodCredit:string,normal:string){
 const net=BigInt(openingNet)+BigInt(periodDebit)-BigInt(periodCredit);
 return {openingNet,periodDebit,periodCredit,closingNet:String(net),debitBalance:String(net>BigInt(0)?net:BigInt(0)),creditBalance:String(net<BigInt(0)?-net:BigInt(0)),normalSignedBalance:String(normal==="credit"?-net:net)};
}
