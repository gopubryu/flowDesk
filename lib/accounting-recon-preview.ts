import {parseKrw} from "./accounting-domain";

// S1 monthly parallel-reconciliation preview: pure parsing, mapping and comparison. No storage.
export const RECON_FILE_LIMIT=1024*1024;
export const RECON_ROW_LIMIT=5000;
export const reconHeaders={
 recon_map:["kind","external_key","target_id"],
 recon_gl:["map_key","opening_debit","opening_credit","period_debit","period_credit","closing_debit","closing_credit"],
 recon_ar_ap:["map_key","partner_code","opening_debit","opening_credit","period_debit","period_credit","closing_debit","closing_credit"],
} as const;
export type ReconFile=keyof typeof reconHeaders;
export const reconFiles=Object.keys(reconHeaders) as ReconFile[];
const messages={
 STRUCT:"CSV 구조 또는 헤더가 올바르지 않습니다.",ENCODING:"UTF-8 CSV 파일이 필요합니다.",TOO_LARGE:"CSV 파일은 각각 1 MiB 이하여야 합니다.",
 TOO_MANY_ROWS:"CSV 파일은 각각 5,000개 데이터 행 이하여야 합니다.",INVALID_MONTH:"대사 월(YYYY-MM)을 확인하세요.",MONTH_OUT_OF_RANGE:"대사 월은 장부 개시월 이후이며 종료된 월이어야 합니다.",
 INVALID_KEY:"키·코드·ID 칸은 비어 있거나 앞뒤 공백이 있을 수 없습니다.",INVALID_KIND:"매핑 kind는 account 또는 partner여야 합니다.",
 INVALID_AMOUNT:"금액은 빈 칸이 아닌 0 이상의 원 단위 정수여야 합니다. 빈 칸은 0이 아닙니다.",BALANCE_BOTH_SIDES:"기초·기말 잔액은 차변 또는 대변 한쪽에만 값이 있어야 합니다.",
 DUP_ROW:"중복된 키 또는 키 조합이 있습니다.",DUP_MAP_KEY:"같은 종류의 외부 키가 매핑 파일에 두 번 있습니다.",ALIAS_DUPLICATE_TARGET:"서로 다른 외부 키가 같은 대상 ID로 연결되어 있습니다. 자동 합산하지 않습니다.",
 UNMAPPED_ACCOUNT_KEY:"외부 계정 키가 매핑 파일에 없습니다.",UNMAPPED_PARTNER_KEY:"외부 거래처 키가 매핑 파일에 없습니다.",
 UNKNOWN_ACCOUNT:"현재 사업공간에 없는 계정 ID입니다.",UNKNOWN_VENDOR:"현재 사업공간에 없는 거래처 ID입니다.",NOT_PARTNER_ACCOUNT:"거래처별 자료는 거래처 입력 필수(partnerRequired) 계정에만 사용할 수 있습니다.",
 NOT_ELIGIBLE:"기초잔액 잠금이 끝난 이관 사업장에서만 월별 비교를 볼 수 있습니다.",TOO_MANY_ACCOUNTS:"비교 대상이 상한(비교 키 5,000개)을 넘어 부분 결과를 만들지 않고 중단했습니다.",
} as const;
export type ReconCode=keyof typeof messages;
export type ReconIssue={file:ReconFile|"request";row?:number;code:ReconCode;message:string};
export class ReconError extends Error{
 readonly issue:ReconIssue;
 constructor(readonly code:ReconCode,file:ReconIssue["file"]="request",row?:number,readonly status=400){super(messages[code]);this.issue={file,row,code,message:messages[code]};}
}

export function parseReconCsv(file:ReconFile,bytes:Uint8Array):string[][]{
 if(bytes.byteLength>RECON_FILE_LIMIT)throw new ReconError("TOO_LARGE",file);
 let text:string;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new ReconError("ENCODING",file);}
 const expected=reconHeaders[file],rows:string[][]=[];
 let fields:string[]=[],cell="",state:"start"|"plain"|"quoted"|"end"="start",touched=false,header=false;
 const fail=():never=>{throw new ReconError("STRUCT",file,rows.length+(header?2:1));};
 const field=()=>{fields.push(cell);if(fields.length>expected.length)fail();cell="";state="start";};
 const record=()=>{
  if(touched){
   field();if(fields.length!==expected.length)fail();
   if(!header){if(!expected.every((v,i)=>v===fields[i]))fail();header=true;}
   else{if(rows.length===RECON_ROW_LIMIT)throw new ReconError("TOO_MANY_ROWS",file);rows.push(fields);}
  }
  fields=[];touched=false;
 };
 for(let i=0;i<text.length;i++){
  const c=text[i];if(c==="\0")fail();
  if(state==="quoted"){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else state="end";}else cell+=c;}
  else if(c===","){touched=true;field();}
  else if(c==="\n"||c==="\r"){if(c==="\r"&&text[++i]!=="\n")fail();record();}
  else if(c==='"'){if(state!=="start")fail();touched=true;state="quoted";}
  else{if(state==="end")fail();touched=true;state="plain";cell+=c;}
 }
 if(state==="quoted")fail();record();if(!header)fail();return rows;
}

export type Figures={openingNet:bigint;periodDebit:bigint;periodCredit:bigint;closingNet:bigint};
const zero:Figures={openingNet:BigInt(0),periodDebit:BigInt(0),periodCredit:BigInt(0),closingNet:BigInt(0)};
export type ExternalGl={key:string;row:number;figures:Figures;equationHolds:boolean};
export type ExternalSub=ExternalGl&{partnerKey:string;accountKey:string};
export type MapRow={kind:"account"|"partner";externalKey:string;targetId:string;row:number};
export type ReconTables={recon_map:string[][];recon_gl:string[][];recon_ar_ap:string[][]};

function key(value:string,file:ReconFile,row:number){if(!value||value!==value.trim()||value.length>100)throw new ReconError("INVALID_KEY",file,row);return value;}
function amount(value:string,file:ReconFile,row:number){try{return BigInt(parseKrw(value));}catch{throw new ReconError("INVALID_AMOUNT",file,row);}}
function figures(cells:string[],file:ReconFile,row:number){
 const [od,oc,pd,pc,cd,cc]=cells.map(c=>amount(c,file,row));
 if((od>BigInt(0)&&oc>BigInt(0))||(cd>BigInt(0)&&cc>BigInt(0)))throw new ReconError("BALANCE_BOTH_SIDES",file,row);
 const openingNet=od-oc,closingNet=cd-cc;
 return {figures:{openingNet,periodDebit:pd,periodCredit:pc,closingNet},equationHolds:openingNet+pd-pc===closingNet};
}
export function parseMapRows(rows:string[][]):MapRow[]{
 const seen=new Set<string>();
 return rows.map((r,i)=>{
  const row=i+2;if(r[0]!=="account"&&r[0]!=="partner")throw new ReconError("INVALID_KIND","recon_map",row);
  const externalKey=key(r[1],"recon_map",row),targetId=key(r[2],"recon_map",row),id=`${r[0]}\0${externalKey}`;
  if(seen.has(id))throw new ReconError("DUP_MAP_KEY","recon_map",row);seen.add(id);
  return {kind:r[0],externalKey,targetId,row};
 });
}
export function parseExternalGl(rows:string[][]):ExternalGl[]{
 const seen=new Set<string>();
 return rows.map((r,i)=>{const row=i+2,k=key(r[0],"recon_gl",row);if(seen.has(k))throw new ReconError("DUP_ROW","recon_gl",row);seen.add(k);return {key:k,row,...figures(r.slice(1),"recon_gl",row)};});
}
export function parseExternalSub(rows:string[][]):ExternalSub[]{
 const seen=new Set<string>();
 return rows.map((r,i)=>{const row=i+2,a=key(r[0],"recon_ar_ap",row),p=key(r[1],"recon_ar_ap",row),id=`${a}\0${p}`;if(seen.has(id))throw new ReconError("DUP_ROW","recon_ar_ap",row);seen.add(id);return {key:id,accountKey:a,partnerKey:p,row,...figures(r.slice(2),"recon_ar_ap",row)};});
}

export type ParsedRecon={map:MapRow[];gl:ExternalGl[];sub:ExternalSub[]};
export function parseReconTables(t:ReconTables):ParsedRecon{return {map:parseMapRows(t.recon_map),gl:parseExternalGl(t.recon_gl),sub:parseExternalSub(t.recon_ar_ap)};}

// Explicit mapping only: no name/code inference. Two external keys converging on one target is rejected, never merged.
export type Mapping={account:Map<string,string>;partner:Map<string,string>};
export function resolveMapping(p:ParsedRecon):Mapping{
 const account=new Map<string,string>(),partner=new Map<string,string>(),targets={account:new Set<string>(),partner:new Set<string>()};
 for(const m of p.map){
  if(targets[m.kind].has(m.targetId))throw new ReconError("ALIAS_DUPLICATE_TARGET","recon_map",m.row);
  targets[m.kind].add(m.targetId);(m.kind==="account"?account:partner).set(m.externalKey,m.targetId);
 }
 for(const r of p.gl)if(!account.has(r.key))throw new ReconError("UNMAPPED_ACCOUNT_KEY","recon_gl",r.row);
 for(const r of p.sub){
  if(!account.has(r.accountKey))throw new ReconError("UNMAPPED_ACCOUNT_KEY","recon_ar_ap",r.row);
  if(!partner.has(r.partnerKey))throw new ReconError("UNMAPPED_PARTNER_KEY","recon_ar_ap",r.row);
 }
 return {account,partner};
}
export type TargetAccount={id:string;code:string;name:string;active:boolean;partnerRequired:boolean};
export type TargetVendor={id:string;code:string;name:string};
export function validateTargets(p:ParsedRecon,accounts:TargetAccount[],vendors:TargetVendor[]){
 const a=new Map(accounts.map(x=>[x.id,x])),v=new Map(vendors.map(x=>[x.id,x]));
 for(const m of p.map)if(m.kind==="account"?!a.has(m.targetId):!v.has(m.targetId))throw new ReconError(m.kind==="account"?"UNKNOWN_ACCOUNT":"UNKNOWN_VENDOR","recon_map",m.row);
 return {accounts:a,vendors:v};
}
export function assertPartnerAccounts(p:ParsedRecon,m:Mapping,accounts:Map<string,TargetAccount>){
 const subAccounts=new Set(p.sub.map(r=>m.account.get(r.accountKey)!));
 for(const r of p.sub)if(!accounts.get(m.account.get(r.accountKey)!)?.partnerRequired)throw new ReconError("NOT_PARTNER_ACCOUNT","recon_ar_ap",r.row);
 return subAccounts;
}

export function monthRange(yearMonth:unknown,booksStartDate:string,now=new Date()){
 if(typeof yearMonth!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth))throw new ReconError("INVALID_MONTH");
 const start=`${yearMonth}-01`,next=new Date(`${start}T00:00:00.000Z`);next.setUTCMonth(next.getUTCMonth()+1);next.setUTCDate(0);
 const end=next.toISOString().slice(0,10);
 if(Number(yearMonth.slice(0,4))<2000||Number(yearMonth.slice(0,4))>2200||end<booksStartDate||end>=now.toISOString().slice(0,10))throw new ReconError("MONTH_OUT_OF_RANGE");
 return {monthStart:start,monthEnd:end};
}

export type InternalGl={accountId:string;code:string;name:string;active:boolean;partnerRequired:boolean;figures:Figures};
export type InternalSub={accountId:string;vendorId:string|null;vendorCode:string|null;vendorName:string|null;figures:Figures};
export type ReconRowCode="OPENING_MISMATCH"|"PERIOD_DEBIT_MISMATCH"|"PERIOD_CREDIT_MISMATCH"|"CLOSING_MISMATCH"|"TURNOVER_MISMATCH"|"EXTERNAL_EQUATION"|"MISSING_SUBSIDIARY"|"MISSING_GL"|"GL_SUB_MISMATCH";
const str=(f:Figures|null)=>f&&{openingNet:String(f.openingNet),periodDebit:String(f.periodDebit),periodCredit:String(f.periodCredit),closingNet:String(f.closingNet)};
export function internalFigures(openingNet:bigint,periodDebit:bigint,periodCredit:bigint):Figures{return {openingNet,periodDebit,periodCredit,closingNet:openingNet+periodDebit-periodCredit};}
// Activity counts when the opening net or any monthly turnover is nonzero, even if the closing balance is 0.
export const hasActivity=(f:Figures)=>f.openingNet!==BigInt(0)||f.periodDebit!==BigInt(0)||f.periodCredit!==BigInt(0)||f.closingNet!==BigInt(0);
export function compareFigures(i:Figures,e:Figures):ReconRowCode[]{
 const c:ReconRowCode[]=[];
 if(i.openingNet!==e.openingNet)c.push("OPENING_MISMATCH");
 if(i.periodDebit!==e.periodDebit)c.push("PERIOD_DEBIT_MISMATCH");
 if(i.periodCredit!==e.periodCredit)c.push("PERIOD_CREDIT_MISMATCH");
 if(i.closingNet!==e.closingNet)c.push("CLOSING_MISMATCH");
 if(i.periodDebit-i.periodCredit===e.periodDebit-e.periodCredit&&(i.periodDebit!==e.periodDebit||i.periodCredit!==e.periodCredit))c.push("TURNOVER_MISMATCH");
 return c;
}
const add=(a:Figures,b:Figures):Figures=>({openingNet:a.openingNet+b.openingNet,periodDebit:a.periodDebit+b.periodDebit,periodCredit:a.periodCredit+b.periodCredit,closingNet:a.closingNet+b.closingNet});
const same=(a:Figures,b:Figures)=>a.openingNet===b.openingNet&&a.periodDebit===b.periodDebit&&a.periodCredit===b.periodCredit&&a.closingNet===b.closingNet;

export type ReconRow={scope:"gl"|"partner";accountId:string;accountCode:string;accountName:string;accountActive:boolean;vendorId:string|null;vendorCode:string|null;vendorName:string|null;externalKey:string|null;externalPartnerKey:string|null;
 internal:ReturnType<typeof str>;external:ReturnType<typeof str>;codes:ReconRowCode[]};
export type Consistency={accountId:string;accountCode:string;side:"internal"|"external";code:"GL_SUB_MISMATCH";gl:ReturnType<typeof str>;subledger:ReturnType<typeof str>};
// Not an amount difference: the data needed to compare is absent or the internal books cannot be assigned. Never treated as 0.
export type UnverifiableCode="DETAIL_NOT_PROVIDED"|"EXTERNAL_DETAIL_MISSING"|"GL_NOT_PROVIDED"|"INTERNAL_PARTNER_UNASSIGNED";
// partners is only set for INTERNAL_PARTNER_UNASSIGNED: the vendors of that account whose comparison cannot be proven (detail list of the one account-level diagnosis, not extra diagnoses).
export type Unverifiable={accountId:string;accountCode:string;accountName:string;vendorId:string|null;vendorCode:string|null;vendorName:string|null;code:UnverifiableCode;partners?:{vendorId:string|null;vendorCode:string|null;vendorName:string|null}[]};
export const reconCountUnits={matchedCount:"비교키 일치 수",differenceCount:"금액·등식 차이 항목 수",unverifiableCount:"자료누락·미지정 진단 수"} as const;
export type CompareInput={gl:InternalGl[];sub:InternalSub[];externalGl:ExternalGl[];externalSub:ExternalSub[];mapping:Mapping};
type Who={vendorId:string|null;vendorCode:string|null;vendorName:string|null};

export function compareRecon(input:CompareInput){
 const {mapping}=input,rows:ReconRow[]=[],consistency:Consistency[]=[],unverifiable:Unverifiable[]=[],seenU=new Set<string>(),affected=new Map<string,Who[]>();let matched=0;
 const acct=new Map(input.gl.map(a=>[a.accountId,a]));
 const extGl=new Map(input.externalGl.map(r=>[mapping.account.get(r.key)!,r]));
 const extSub=new Map(input.externalSub.map(r=>[`${mapping.account.get(r.accountKey)!}\0${mapping.partner.get(r.partnerKey)!}`,r]));
 const intSub=new Map(input.sub.map(s=>[`${s.accountId}\0${s.vendorId??""}`,s]));
 const extDetailAccounts=new Set([...extSub.keys()].map(k=>k.split("\0")[0]));
 // Accounts whose internal books hold activity without a vendor: no per-vendor figure of that account can be proven against an external vendor figure.
 const unassigned=new Set(input.sub.filter(x=>x.vendorId===null&&hasActivity(x.figures)).map(x=>x.accountId));
 // A gap is recorded once per (account, vendor, code), whichever pass finds it.
 const unver=(accountId:string,code:UnverifiableCode,who:Who|null=null)=>{
  const id=`${accountId}\0${who?.vendorId??""}\0${code}`;if(seenU.has(id))return;seenU.add(id);const a=acct.get(accountId);
  unverifiable.push({accountId,accountCode:a?.code??"",accountName:a?.name??"",vendorId:who?.vendorId??null,vendorCode:who?.vendorCode??null,vendorName:who?.vendorName??null,code});
 };
 // Cap: unique GL keys plus unique GL+partner keys, each counted once even if both sides carry it.
 const glKeys=new Set([...input.gl.filter(a=>hasActivity(a.figures)).map(a=>a.accountId),...extGl.keys()]);
 const subKeys=new Set([...[...intSub].filter(([,s])=>s.vendorId!==null&&hasActivity(s.figures)).map(([x])=>x),...extSub.keys()]);
 if(glKeys.size+subKeys.size>RECON_ROW_LIMIT)throw new ReconError("TOO_MANY_ACCOUNTS");
 for(const id of glKeys){
  const a=acct.get(id)!,e=extGl.get(id)??null,i=a.figures;
  // A missing external GL row is a data gap, classified once as unverifiable and never counted as a difference.
  if(!e){unver(id,"GL_NOT_PROVIDED");continue;}
  const codes:ReconRowCode[]=[];if(!e.equationHolds)codes.push("EXTERNAL_EQUATION");codes.push(...compareFigures(i,e.figures));
  if(codes.length)rows.push({scope:"gl",accountId:id,accountCode:a.code,accountName:a.name,accountActive:a.active,vendorId:null,vendorCode:null,vendorName:null,externalKey:e.key,externalPartnerKey:null,internal:str(i),external:str(e.figures),codes});else matched++;
 }
 for(const k of subKeys){
  const s=intSub.get(k),e=extSub.get(k)??null,[accountId,vendorId]=k.split("\0"),a=acct.get(accountId)!;
  const who:Who=s?{vendorId:s.vendorId,vendorCode:s.vendorCode,vendorName:s.vendorName}:{vendorId,vendorCode:null,vendorName:null};
  if(!e){
   // The external file gave no figure for this pair: unverifiable, not a comparison against 0.
   if(s)unver(accountId,extDetailAccounts.has(accountId)?"EXTERNAL_DETAIL_MISSING":"DETAIL_NOT_PROVIDED",extDetailAccounts.has(accountId)?who:null);
   continue;
  }
  const i=s?.figures??zero,cmp=compareFigures(i,e.figures),eq:ReconRowCode[]=e.equationHolds?[]:["EXTERNAL_EQUATION"];
  // unknownInternal: the internal amount of this vendor cannot be proven (unassigned lines in the account), so it is shown as unknown (null), never as 0.
  const push=(codes:ReconRowCode[],unknownInternal=false)=>rows.push({scope:"partner",accountId,accountCode:a.code,accountName:a.name,accountActive:a.active,vendorId:vendorId||null,vendorCode:s?.vendorCode??null,vendorName:s?.vendorName??null,externalKey:e.accountKey,externalPartnerKey:e.partnerKey,internal:unknownInternal?null:str(i),external:str(e.figures),codes});
  if(unassigned.has(accountId)){
   // Internal lines without a vendor might belong to this vendor: neither a difference nor an equality is provable, so the pair is neither allocated, matched nor counted as a difference.
   // It is listed as an affected vendor of the account diagnosis. Only the external-only equation failure stays.
   unver(accountId,"INTERNAL_PARTNER_UNASSIGNED");affected.set(accountId,[...(affected.get(accountId)??[]),who]);if(eq.length)push(eq,true);continue;
  }
  const codes=[...eq,...cmp];if(codes.length)push(codes);else matched++;
 }
 // partnerRequired account detail ties to its GL on each side. Missing link data is unverifiable; internal lines without a vendor are never assigned to one.
 for(const a of input.gl.filter(x=>x.partnerRequired)){
  const subsOf=input.sub.filter(s=>s.accountId===a.accountId);
  const subs=subsOf.map(s=>s.figures).reduce(add,zero);
  if(!same(subs,a.figures))consistency.push({accountId:a.accountId,accountCode:a.code,side:"internal",code:"GL_SUB_MISMATCH",gl:str(a.figures),subledger:str(subs)});
  for(const s of subsOf)if(s.vendorId===null&&hasActivity(s.figures))unver(a.accountId,"INTERNAL_PARTNER_UNASSIGNED",{vendorId:null,vendorCode:null,vendorName:null});
  const g=extGl.get(a.accountId)??null,list=[...extSub].filter(([k])=>k.startsWith(`${a.accountId}\0`)).map(([,r])=>r.figures);
  if(!g&&!list.length)continue;
  const sum=list.reduce(add,zero);
  if(!g){if(hasActivity(sum)||hasActivity(a.figures))unver(a.accountId,"GL_NOT_PROVIDED");}
  else if(!list.length){if(hasActivity(g.figures)||subsOf.some(s=>s.vendorId!==null&&hasActivity(s.figures)))unver(a.accountId,"DETAIL_NOT_PROVIDED");}
  else if(!same(sum,g.figures))consistency.push({accountId:a.accountId,accountCode:a.code,side:"external",code:"GL_SUB_MISMATCH",gl:str(g.figures),subledger:str(sum)});
 }
 for(const u of unverifiable)if(u.code==="INTERNAL_PARTNER_UNASSIGNED")u.partners=[...(affected.get(u.accountId)??[])].sort((x,y)=>(x.vendorCode??"").localeCompare(y.vendorCode??"")||(x.vendorId??"").localeCompare(y.vendorId??""));
 rows.sort((x,y)=>x.scope.localeCompare(y.scope)||x.accountCode.localeCompare(y.accountCode)||(x.vendorCode??"").localeCompare(y.vendorCode??"")||(x.vendorId??"").localeCompare(y.vendorId??""));
 unverifiable.sort((x,y)=>x.accountCode.localeCompare(y.accountCode)||x.code.localeCompare(y.code)||(x.vendorId??"").localeCompare(y.vendorId??""));
 return {rows,consistency,unverifiable,matchedCount:matched,differenceCount:rows.length+consistency.length,unverifiableCount:unverifiable.length,countUnits:reconCountUnits};
}
