import {Prisma} from "@prisma/client";
import {createHash} from "node:crypto";
import {prisma} from "./prisma";
import {ForbiddenError} from "./workspace-auth";
import {AccountingError} from "./accounting-domain";
import {balances,decodeLedgerCursor,encodeLedgerCursor,fiscalDates,parseLedgerQuery,type LedgerKind,type LedgerQuery} from "./accounting-ledger-domain";
import type {AccountingActor} from "./accounting-server";
export const LEDGER_WARNING="기초검증·기초이관·결산이월 미구현: 저장된 확정 전표만 집계합니다. 원장 전체 준비·재무제표·세무 인증이 아닙니다.";
export async function withLedgerSnapshot<T>(actor:AccountingActor,work:(tx:Prisma.TransactionClient)=>Promise<T>){
 return prisma.$transaction(async tx=>{
  await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
  const m=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor}});if(!m?.isActive)throw new ForbiddenError();
  return work(tx);
 },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:20000});
}
function lineSource(ws:string,books:string,to:string){return Prisma.sql`
 SELECT l.id,l."entryId",l.position,l."accountId",l."vendorId",l.debit,l.credit,e."entryDate",e."processedAt",e.source,e.memo,e."reversesEntryId",s.status AS "openingStatus",
 (SELECT r.id FROM "JournalEntry" r WHERE r."workspaceId"=${ws} AND r."reversesEntryId"=e.id) AS "reversedById",
 a.code AS "accountCode",a.name AS "accountName",a."normalBalance",a.active AS "accountActive",v.code AS "vendorCode",v.name AS "vendorName"
 FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId"
 LEFT JOIN "OpeningBalanceSet" s ON s."workspaceId"=e."workspaceId" AND s."journalEntryId"=e.id
 JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
 LEFT JOIN "Vendor" v ON v.id=l."vendorId" AND v."workspaceId"=l."workspaceId"
 WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted'
 AND e."entryDate">=${books}::date AND e."entryDate"<=${to}::date`;}
async function fingerprint(tx:Prisma.TransactionClient,ws:string,books:string,to:string){
 const hash=createHash("sha256");hash.update(JSON.stringify(["ledger-v1",ws,books,to]));
 const sources=[lineSource(ws,books,to),
  Prisma.sql`SELECT id,code,name,class,"normalBalance","vatType","partnerRequired",active,"semanticKey" FROM "GlAccount" WHERE "workspaceId"=${ws}`,
  Prisma.sql`SELECT id,code,name FROM "Vendor" WHERE "workspaceId"=${ws}`,
  Prisma.sql`SELECT id,"fiscalYearStartMonth","fiscalYearStartDay","booksStartDate" FROM "Workspace" WHERE id=${ws}`,
  Prisma.sql`SELECT id,"yearMonth","closedAt","closedBy" FROM "AccountingPeriod" WHERE "workspaceId"=${ws}`,
  Prisma.sql`SELECT "workspaceId" AS id,status,outcome,"draftEntryId","updatedAt" FROM "AccountingOnboarding" WHERE "workspaceId"=${ws}`];
 for(let tag=0;tag<sources.length;tag++){
  let after:string|null=null;
  while(true){
   const seek:Prisma.Sql=after===null?Prisma.empty:Prisma.sql`WHERE s.id COLLATE "C">${after}`;
   const rows: {key:string;digest:string}[]=await tx.$queryRaw(Prisma.sql`SELECT s.id AS key,encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') AS digest FROM (${sources[tag]}) s ${seek} ORDER BY s.id COLLATE "C" LIMIT 128`);
   for(const row of rows)hash.update(JSON.stringify([tag,row.key,row.digest]));if(rows.length<128)break;after=rows[rows.length-1].key;
  }
 }
 return hash.digest("hex");
}
type Summary={accountId:string;code:string;name:string;normalBalance:string;active:boolean;od:string;oc:string;pd:string;pc:string};
function summary(r:Summary){const b=balances(String(BigInt(r.od)-BigInt(r.oc)),r.pd,r.pc,r.normalBalance),n0=BigInt(b.openingNet);return{accountId:r.accountId,code:r.code,name:r.name,normalBalance:r.normalBalance,active:r.active,openingDebitTurnover:r.od,openingCreditTurnover:r.oc,...b,openingDebitBalance:String(n0>BigInt(0)?n0:BigInt(0)),openingCreditBalance:String(n0<BigInt(0)?-n0:BigInt(0))};}
const projected=Prisma.sql`"accountId",code,name,"normalBalance",active,od::text,oc::text,pd::text,pc::text`;
function accountCTE(ws:string,books:string,q:LedgerQuery){return Prisma.sql`WITH lines AS (${lineSource(ws,books,q.to)}),a AS (
 SELECT a.id AS "accountId",a.code,a.name,a."normalBalance",a.active,
 COALESCE(SUM(l.debit) FILTER(WHERE l."entryDate"<${q.from}::date),0) AS od,COALESCE(SUM(l.credit) FILTER(WHERE l."entryDate"<${q.from}::date),0) AS oc,
 COALESCE(SUM(l.debit) FILTER(WHERE l."entryDate">=${q.from}::date),0) AS pd,COALESCE(SUM(l.credit) FILTER(WHERE l."entryDate">=${q.from}::date),0) AS pc
 FROM "GlAccount" a LEFT JOIN lines l ON l."accountId"=a.id WHERE a."workspaceId"=${ws} GROUP BY a.id
 ),b AS(SELECT a.*,(od-oc) AS n0,(od-oc+pd-pc) AS n1 FROM a)`;}
type Whole={periodDebit:string;periodCredit:string;openingDebitBalance:string;openingCreditBalance:string;closingDebitBalance:string;closingCreditBalance:string};
type Line={id:string;entryId:string;position:number;accountId:string;vendorId:string|null;entryDate:string;debit:string;credit:string;cumulative:string;accountCode:string;accountName:string;normalBalance:string;accountActive:boolean;vendorCode:string|null;vendorName:string|null;memo:string|null;source:string;openingStatus:string|null;processedAt:Date|null;reversesEntryId:string|null;reversedById:string|null};
export async function ledgerInSnapshot(tx:Prisma.TransactionClient,actor:AccountingActor,params:URLSearchParams,kind:LedgerKind){
 const ws=actor.workspaceId,w=await tx.workspace.findUniqueOrThrow({where:{id:ws},select:{booksStartDate:true,fiscalYearStartMonth:true,fiscalYearStartDay:true}}),books=w.booksStartDate.toISOString().slice(0,10),q=parseLedgerQuery(params,kind,books);
 if(kind==="general"&&!await tx.glAccount.findFirst({where:{workspaceId:ws,id:q.accountId!},select:{id:true}}))throw new AccountingError("Not found",404);
 const datasetVersion=await fingerprint(tx,ws,books,q.to);
 if(q.datasetVersion&&q.datasetVersion!==datasetVersion)throw new AccountingError("조회 중 자료가 변경되었습니다. 처음부터 다시 조회하세요",409);
 const key=q.cursor?decodeLedgerCursor(q.cursor,ws,q,datasetVersion):null,cte=accountCTE(ws,books,q);
 const [whole]=await tx.$queryRaw<Whole[]>(Prisma.sql`${cte} SELECT COALESCE(SUM(pd),0)::text AS "periodDebit",COALESCE(SUM(pc),0)::text AS "periodCredit",COALESCE(SUM(GREATEST(n0,0)),0)::text AS "openingDebitBalance",COALESCE(SUM(GREATEST(-n0,0)),0)::text AS "openingCreditBalance",COALESCE(SUM(GREATEST(n1,0)),0)::text AS "closingDebitBalance",COALESCE(SUM(GREATEST(-n1,0)),0)::text AS "closingCreditBalance" FROM b`);
 const totals={...whole,periodDifference:String(BigInt(whole.periodDebit)-BigInt(whole.periodCredit)),openingDifference:String(BigInt(whole.openingDebitBalance)-BigInt(whole.openingCreditBalance)),closingDifference:String(BigInt(whole.closingDebitBalance)-BigInt(whole.closingCreditBalance)),arithmeticBalanced:whole.periodDebit===whole.periodCredit&&whole.openingDebitBalance===whole.openingCreditBalance&&whole.closingDebitBalance===whole.closingCreditBalance};
 let rows:unknown[],nextKey:string[]|null=null,account:ReturnType<typeof summary>|null=null,pageStartNet:string|null=null;
 if(kind==="trial-balance"){
  const keep=q.includeZero?Prisma.sql`TRUE`:Prisma.sql`(n0<>0 OR pd<>0 OR pc<>0)`;
  if(key){const exists=await tx.$queryRaw<{found:boolean}[]>(Prisma.sql`${cte} SELECT true AS found FROM b WHERE code=${key[0]} AND "accountId"=${key[1]} AND ${keep}`);if(!exists.length)throw new AccountingError("유효하지 않은 페이지 경계입니다",400);}
  const seek=key?Prisma.sql`AND (code COLLATE "C","accountId" COLLATE "C")>(${key[0]},${key[1]})`:Prisma.empty;
  const found=await tx.$queryRaw<Summary[]>(Prisma.sql`${cte} SELECT ${projected} FROM b WHERE ${keep} ${seek} ORDER BY code COLLATE "C","accountId" COLLATE "C" LIMIT ${q.limit+1}`);
  const hasMore=found.length>q.limit;rows=found.slice(0,q.limit).map(summary);if(hasMore){const last=found[q.limit-1];nextKey=[last.code,last.accountId];}
 }else{
  const selected=kind==="general"?Prisma.sql`AND "accountId"=${q.accountId}`:Prisma.empty;
  const base=Prisma.sql`WITH lines AS (${lineSource(ws,books,q.to)}),r AS(SELECT lines.*,SUM(debit-credit) OVER(ORDER BY "entryDate","entryId" COLLATE "C",position,id COLLATE "C" ROWS UNBOUNDED PRECEDING) AS cumulative FROM lines WHERE "entryDate">=${q.from}::date ${selected})`;
  if(key){const exists=await tx.$queryRaw<{found:boolean}[]>(Prisma.sql`${base} SELECT true AS found FROM r WHERE "entryDate"=${key[0]}::date AND "entryId"=${key[1]} AND position=${Number(key[2])} AND id=${key[3]}`);if(!exists.length)throw new AccountingError("유효하지 않은 페이지 경계입니다",400);}
  const seek=key?Prisma.sql`WHERE ("entryDate","entryId" COLLATE "C",position,id COLLATE "C")>(${key[0]}::date,${key[1]},${Number(key[2])},${key[3]})`:Prisma.empty;
  const found=await tx.$queryRaw<Line[]>(Prisma.sql`${base} SELECT id,"entryId",position,"accountId","vendorId","entryDate"::text,"processedAt",source,"openingStatus",memo,"reversesEntryId","reversedById","accountCode","accountName","normalBalance","accountActive","vendorCode","vendorName",debit::text,credit::text,cumulative::text FROM r ${seek} ORDER BY "entryDate","entryId" COLLATE "C",position,id COLLATE "C" LIMIT ${q.limit+1}`);
  const hasMore=found.length>q.limit,visible=found.slice(0,q.limit);
  if(kind==="general"){
   const [a]=await tx.$queryRaw<Summary[]>(Prisma.sql`${cte} SELECT ${projected} FROM b WHERE "accountId"=${q.accountId}`);account=summary(a);
   pageStartNet=visible.length?String(BigInt(account.openingNet)+BigInt(visible[0].cumulative)-BigInt(visible[0].debit)+BigInt(visible[0].credit)):account.closingNet;
  }
  const opening=BigInt(account?.openingNet??"0");rows=visible.map(l=>({...l,lineId:l.id,status:"posted",openingTentative:l.source==="opening"&&l.openingStatus!=="locked",openingLocked:l.source==="opening"&&l.openingStatus==="locked",labelBasis:"current_master_at_snapshot",...(account?{runningNet:String(opening+BigInt(l.cumulative)),runningNormalSignedBalance:String((opening+BigInt(l.cumulative))*(account.normalBalance==="credit"?-BigInt(1):BigInt(1)))}:{})}));
  if(hasMore){const last=visible[visible.length-1];nextKey=[last.entryDate,last.entryId,String(last.position),last.id];}
 }
 const onboarding=await tx.accountingOnboarding.findUnique({where:{workspaceId:ws},select:{status:true,outcome:true}});
 const flags=await tx.$queryRaw<{tentative:boolean;locked:boolean}[]>(Prisma.sql`SELECT COALESCE(bool_or("openingStatus" IS DISTINCT FROM 'locked'),false) AS tentative,COALESCE(bool_or("openingStatus"='locked'),false) AS locked FROM (${lineSource(ws,books,q.to)}) l WHERE source='opening' ${kind==="general"?Prisma.sql`AND "accountId"=${q.accountId}`:Prisma.empty}`);
 const [{tentative,locked}]=flags;
 const periods=await tx.$queryRaw<{yearMonth:string;closedAt:Date|null}[]>(Prisma.sql`SELECT "yearMonth","closedAt" FROM "AccountingPeriod" WHERE "workspaceId"=${ws} AND "yearMonth">=${q.from.slice(0,7)} AND "yearMonth"<=${q.to.slice(0,7)} ORDER BY "yearMonth"`);
 return{workspaceId:ws,kind,from:q.from,to:q.to,booksStartDate:books,dateBasis:"entryDate",datePolicy:"UTC_DAY",statusBasis:"posted",amountUnit:"KRW_INTEGER",readAt:new Date().toISOString(),datasetVersion,queryHash:createHash("sha256").update(JSON.stringify([ws,kind,q.from,q.to,q.accountId,q.includeZero,q.limit])).digest("hex"),openingCompleteness:"not_verified",priorActualBalance:null,ledgerCertification:false,openingTentative:tentative,openingLocked:locked,coverageWarnings:[LEDGER_WARNING,...(tentative?["잠정 기초·미확정 금액이 보고서에 반영됩니다."]:[]),...(locked?["기초잔액 잠금 · 전체 기초 검증 및 세무 인증은 아닙니다."]:[])],onboarding,fiscalCoverage:{from:fiscalDates(q.from,w.fiscalYearStartMonth,w.fiscalYearStartDay),to:fiscalDates(q.to,w.fiscalYearStartMonth,w.fiscalYearStartDay)},closedMonths:periods,totals,account,pageStartNet,rows,hasMore:nextKey!==null,nextCursor:nextKey?encodeLedgerCursor(ws,q,datasetVersion,nextKey):null};
}
export async function readLedger(actor:AccountingActor,params:URLSearchParams,kind:LedgerKind){return withLedgerSnapshot(actor,tx=>ledgerInSnapshot(tx,actor,params,kind));}
