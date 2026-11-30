import {Prisma} from "@prisma/client";
import {prisma} from "./prisma";
import {ForbiddenError} from "./workspace-auth";
import {withLedgerSnapshot} from "./accounting-ledger-read";
import {openingFiles,parseCsv,validateOpeningCsv,type OpeningTables,type OpeningSnapshot} from "./accounting-opening-csv";
import {candidateTotals,digest,draftConfirmation,snapshotHash,sourceHash,type DraftLine,type DraftView} from "./accounting-opening-draft";
import type {readOpeningUpload} from "./accounting-opening-upload";
import {randomUUID} from "node:crypto";
import {authorizeWrite,entryInclude,serializeJournal} from "./accounting-server";
import {AccountingError,parseJournal,validateEntry} from "./accounting-domain";
import {assertOpeningMappings,verifyOpeningPayload,type parseOpeningPost} from "./accounting-opening-post";
import {serializeAccountingWrite} from "./accounting-write-gate";
import {retryAccountingTransaction,isAccountingSerializationFailure} from "./accounting-retry";
type Actor={workspaceId:string;userId:string};
type Tx=Prisma.TransactionClient;
type Upload=Awaited<ReturnType<typeof readOpeningUpload>>;
export class DraftError extends Error{constructor(readonly code:string,readonly status=409){super(code);}}
export function parseOpening(upload:Upload){return {...upload,sourceDigest:sourceHash(upload.files),tables:Object.fromEntries(openingFiles.map(key=>[key,parseCsv(key,upload.files[key])])) as OpeningTables};}
const canPost=async(tx:Tx,a:Actor)=>(await tx.accountingGrant.findUnique({where:{workspaceId_userId:a},select:{canPost:true}}))?.canPost===true;
async function context(tx:Tx,a:Actor){
 const {workspaceId}=a;
 const m=await tx.workspaceMember.findUnique({where:{workspaceId_userId:a},select:{role:true,isActive:true}});
 if(!m?.isActive||(m.role!=="ADMIN"&&m.role!=="OPERATOR"))throw new ForbiddenError();
 const state=await tx.accountingOnboarding.findUnique({where:{workspaceId},select:{status:true,draftEntryId:true}});
 const w=await tx.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{booksStartDate:true}});
 const booksStartDate=w.booksStartDate.toISOString().slice(0,10);
 const period=await tx.accountingPeriod.findUnique({where:{workspaceId_yearMonth:{workspaceId,yearMonth:booksStartDate.slice(0,7)}},select:{closedAt:true}});
 return {eligible:state?.status==="migration_required"&&!state.draftEntryId,booksStartDate,closed:!!period?.closedAt};
}
async function matched<T extends {id:string;code:string}>(codes:string[],page:(after?:string)=>Promise<T[]>){
 const wanted=new Set(codes),found:T[]=[];let after:string|undefined;
 while(wanted.size){const rows=await page(after);for(const row of rows)if(wanted.delete(row.code))found.push(row);if(rows.length<256)break;after=rows[rows.length-1].id;}return found;
}
const accountFields={id:true,code:true,name:true,active:true,vatType:true,partnerRequired:true} as const;
const vendorFields={id:true,code:true,name:true} as const;
function used(snapshot:OpeningSnapshot,lines:DraftLine[]){const a=new Set(lines.map(l=>l.accountId)),v=new Set(lines.map(l=>l.vendorId));return {...snapshot,accounts:snapshot.accounts.filter(x=>a.has(x.id)),vendors:snapshot.vendors.filter(x=>v.has(x.id))};}
async function validate(tx:Tx,a:Actor,input:ReturnType<typeof parseOpening>,settings:Awaited<ReturnType<typeof context>>){
 const {workspaceId}=a;
 // Upload codes stay in memory; query parameters never include source cells.
 const scope=(after?:string)=>({where:{workspaceId,...(after?{id:{gt:after}}:{})},orderBy:{id:"asc" as const},take:256});
 const accounts=await matched(input.tables.accounts_map.map(r=>r[2]),after=>tx.glAccount.findMany({...scope(after),select:accountFields}));
 const vendors=await matched(input.tables.opening_ar_ap.map(r=>r[0]),after=>tx.vendor.findMany({...scope(after),select:vendorFields}));
 const s={...settings,accounts,vendors},result=validateOpeningCsv(input.tables,input.asOfDate,s);
 if(!result.preview)return {result,details:null};
 const payload=result.preview.openingLines.map(({accountId,vendorId,debit,credit})=>({accountId,vendorId,debit,credit}));
 const payloadDigest=digest(payload),snapshotDigest=snapshotHash(used(s,payload));
 const previewDigest=draftConfirmation(workspaceId,input.asOfDate,input.sourceDigest,snapshotHash(s),payloadDigest);
 return {result,details:{payload,payloadDigest,snapshotDigest,previewDigest}};
}
export function previewOpening(a:Actor,upload:Upload){
 const input=parseOpening(upload);return withLedgerSnapshot(a,async tx=>{
  const s=await context(tx,a);if(!s.eligible)throw new DraftError("INELIGIBLE");
  const {result,details}=await validate(tx,a,input,s);return {...result,previewDigest:details?.previewDigest??null};
 });
}
type Row={revision:number;asOfDate:Date;entryDate:Date;payload:DraftLine[];payloadDigest:string;snapshotDigest:string};
const posted=(tx:Tx,workspaceId:string)=>tx.journalEntry.findFirst({where:{workspaceId,status:"posted"},select:{id:true}});
async function view(tx:Tx,a:Actor,s:Awaited<ReturnType<typeof context>>,r:Row,hasPosted:boolean,openingJournalId:string|null=null):Promise<DraftView>{
 const {workspaceId}=a,lines=r.payload;
 const accounts=await tx.glAccount.findMany({where:{workspaceId,id:{in:[...new Set(lines.map(l=>l.accountId))]}},select:accountFields});
 const vendors=await tx.vendor.findMany({where:{workspaceId,id:{in:[...new Set(lines.flatMap(l=>l.vendorId?[l.vendorId]:[]))]}},select:vendorFields});
 const ac=new Map(accounts.map(x=>[x.id,x])),ve=new Map(vendors.map(x=>[x.id,x]));
 const staleReasons=[...(!s.eligible?["INELIGIBLE"]:[]),...(hasPosted?["BOOKS_ACTIVITY"]:[]),...(s.closed?["PERIOD_CLOSED"]:[]),...(r.snapshotDigest!==snapshotHash({...s,accounts,vendors})?["SNAPSHOT_CHANGED"]:[])];
 return {completeness:"valid_draft",snapshotDigest:r.snapshotDigest,canPost:await canPost(tx,a),openingJournalId,stale:staleReasons.length>0,staleReasons,revision:r.revision,payloadDigest:r.payloadDigest,asOfDate:r.asOfDate.toISOString().slice(0,10),entryDate:r.entryDate.toISOString().slice(0,10),preview:{candidateTotals:candidateTotals(lines),openingLines:lines.map(l=>({...l,accountCode:ac.get(l.accountId)?.code??null,accountName:ac.get(l.accountId)?.name??null,vendorCode:l.vendorId?ve.get(l.vendorId)?.code??null:null,vendorName:l.vendorId?ve.get(l.vendorId)?.name??null:null}))}};
}
export function getOpeningDraft(a:Actor):Promise<DraftView>{return withLedgerSnapshot(a,async tx=>{
 const s=await context(tx,a);
 const [row]=await tx.$queryRaw<(Row & {journalEntryId:string|null;openingSetId:string|null;openingStatus:DraftView["openingStatus"]})[]>`SELECT d."revision",d."asOfDate",d."entryDate",d."payload",d."payloadDigest",d."snapshotDigest",s."journalEntryId",s.id AS "openingSetId",s.status AS "openingStatus" FROM "OpeningCsvDraft" d LEFT JOIN "OpeningBalanceSet" s ON (s."workspaceId",s."id")=(d."workspaceId",d."openingSetId") WHERE d."workspaceId"=${a.workspaceId}`;
 if(!row)return {completeness:"not_validated",revision:0,stale:false,staleReasons:[],preview:null,asOfDate:null,entryDate:null,payloadDigest:null,snapshotDigest:null,canPost:await canPost(tx,a),openingJournalId:null};
 const grant=await tx.accountingGrant.findUnique({where:{workspaceId_userId:a},select:{canClose:true}});
 return {...await view(tx,a,s,row,!!await posted(tx,a.workspaceId)&&!row.journalEntryId,row.journalEntryId),openingSetId:row.openingSetId,openingStatus:row.openingStatus,canClose:grant?.canClose===true};
});}
export async function saveOpeningDraft(a:Actor,upload:Upload,meta:{previewDigest:string;expectedRevision:number}){
 const input=parseOpening(upload),{workspaceId,userId}=a;
 try{return await prisma.$transaction(async tx=>{
  const s=await context(tx,a);
  const [current]=await tx.$queryRaw<{openingSetId:string|null}[]>`SELECT "openingSetId" FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId}`;
  if(current?.openingSetId)throw new DraftError("ALREADY_POSTED");
  if(!s.eligible)throw new DraftError("INELIGIBLE");if(await posted(tx,workspaceId))throw new DraftError("BOOKS_ACTIVITY");
  const {result,details}=await validate(tx,a,input,s);
  if(!details)throw new DraftError("STALE_PREVIEW");
  const {payload,payloadDigest,snapshotDigest,previewDigest}=details;
  if(previewDigest!==meta.previewDigest)throw new DraftError("STALE_PREVIEW");
  const revision=meta.expectedRevision+1, lineCount=payload.length, {debit,credit}=candidateTotals(payload), raw=JSON.stringify(payload);
  const asOfDate=input.asOfDate,entryDate=result.entryDate,sourceDigest=input.sourceDigest;
  const count=meta.expectedRevision===0
   ?await tx.$executeRaw`INSERT INTO "OpeningCsvDraft" ("workspaceId","revision","asOfDate","entryDate","payload","payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt") VALUES (${workspaceId},${revision}::int,${asOfDate}::date,${entryDate}::date,${raw}::jsonb,${payloadDigest},${snapshotDigest},${sourceDigest},${lineCount}::int,${debit}::numeric,${credit}::numeric,${userId},${userId},CURRENT_TIMESTAMP) ON CONFLICT ("workspaceId") DO NOTHING`
   :await tx.$executeRaw`UPDATE "OpeningCsvDraft" SET "revision"=${revision}::int,"asOfDate"=${asOfDate}::date,"entryDate"=${entryDate}::date,"payload"=${raw}::jsonb,"payloadDigest"=${payloadDigest},"snapshotDigest"=${snapshotDigest},"sourceDigest"=${sourceDigest},"lineCount"=${lineCount}::int,"debitTotal"=${debit}::numeric,"creditTotal"=${credit}::numeric,"updatedBy"=${userId},"updatedAt"=CURRENT_TIMESTAMP WHERE "workspaceId"=${workspaceId} AND "revision"=${meta.expectedRevision}::int AND "openingSetId" IS NULL`;
  if(count!==1)throw new DraftError("STALE_REVISION");
  await tx.auditLog.create({data:{workspaceId,actorUserId:userId,action:"OPENING_CSV_DRAFT_SAVED",resourceType:"OpeningCsvDraft",resourceId:workspaceId,after:{revision,payloadDigest,snapshotDigest,sourceDigest,asOfDate,entryDate,lineCount}}});
  return view(tx,a,s,{revision,asOfDate:new Date(asOfDate),entryDate:new Date(entryDate),payload,payloadDigest,snapshotDigest},false);
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:20000});}
 catch(e){if(isAccountingSerializationFailure(e))throw new DraftError("STALE_REVISION");throw e;}
}

export async function postOpeningDraft(a:Actor,meta:ReturnType<typeof parseOpeningPost>){
 const {workspaceId,userId}=a;
 try{return await retryAccountingTransaction(()=>prisma.$transaction(async tx=>{
  await authorizeWrite(tx,a,true);
  await serializeAccountingWrite(tx,workspaceId);
  const [row]=await tx.$queryRaw<(Row & {openingSetId:string|null;lineCount:number;debitTotal:Prisma.Decimal;creditTotal:Prisma.Decimal})[]>`SELECT "revision","asOfDate","entryDate","payload","payloadDigest","snapshotDigest","openingSetId","lineCount","debitTotal","creditTotal" FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId} FOR UPDATE`;
  if(!row)throw new DraftError("DRAFT_NOT_FOUND",404);
  const exact=row.revision===meta.expectedRevision&&row.payloadDigest===meta.payloadDigest&&row.snapshotDigest===meta.snapshotDigest;
  if(row.openingSetId){
   const [set]=await tx.$queryRaw<{journalEntryId:string;postedBy:string;status:string}[]>`SELECT "journalEntryId","postedBy","status" FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND "id"=${row.openingSetId}`;
   if(!exact||set?.postedBy!==userId||(set.status!=="tentative"&&set.status!=="locked"))throw new DraftError("ALREADY_POSTED");
   verifyOpeningPayload(row.payload,row.payloadDigest);
   const original=await tx.journalEntry.findFirst({where:{workspaceId,id:set.journalEntryId,status:"posted",source:"opening"},include:entryInclude});
   if(!original)throw new DraftError("PAYLOAD_CORRUPT");
   return {journal:serializeJournal(original)};
  }
  const s=await context(tx,a);
  if(!s.eligible)throw new DraftError("INELIGIBLE");
  if(s.closed)throw new DraftError("PERIOD_CLOSED");
  if(!exact)throw new DraftError("STALE_REVISION");
  const payload=verifyOpeningPayload(row.payload,row.payloadDigest),totals=candidateTotals(payload);
  if(payload.length!==row.lineCount||totals.debit!==row.debitTotal.toFixed(0)||totals.credit!==row.creditTotal.toFixed(0))throw new DraftError("PAYLOAD_CORRUPT");
  if(row.entryDate.toISOString().slice(0,10)!==s.booksStartDate||row.entryDate.getTime()-row.asOfDate.getTime()!==86400000)throw new DraftError("SNAPSHOT_CHANGED");
  const accounts=await tx.glAccount.findMany({where:{workspaceId,id:{in:payload.map(l=>l.accountId)}},select:{...accountFields,workspaceId:true}});
  const vendors=await tx.vendor.findMany({where:{workspaceId,id:{in:payload.flatMap(l=>l.vendorId?[l.vendorId]:[])}},select:{...vendorFields,workspaceId:true}});
  if(snapshotHash({...s,accounts,vendors})!==row.snapshotDigest)throw new DraftError("SNAPSHOT_CHANGED");
  assertOpeningMappings(payload,accounts,vendors);
  const entry=parseJournal({entryDate:s.booksStartDate,memo:"잠정 기초·미확정",lines:payload});
  validateEntry(entry,{workspaceId,booksStartDate:row.entryDate,now:new Date(),closed:s.closed,posting:true,accounts,vendors});
  if(await posted(tx,workspaceId))throw new DraftError("BOOKS_ACTIVITY");
  const journal=await tx.journalEntry.create({data:{workspaceId,entryDate:entry.entryDate,status:"posted",source:"opening",processedAt:new Date(),memo:entry.memo,lines:{create:entry.lines.map((line,position)=>({...line,position}))}},include:entryInclude});
  const setId=randomUUID();
  await tx.$executeRaw`INSERT INTO "OpeningBalanceSet" ("id","workspaceId","asOfDate","status","journalEntryId","postedBy") VALUES (${setId},${workspaceId},${row.asOfDate.toISOString().slice(0,10)}::date,'tentative',${journal.id},${userId})`;
  const linked=await tx.$executeRaw`UPDATE "OpeningCsvDraft" SET "openingSetId"=${setId} WHERE "workspaceId"=${workspaceId} AND "revision"=${row.revision}::int AND "openingSetId" IS NULL`;
  if(linked!==1)throw new DraftError("STALE_REVISION");
  await tx.auditLog.create({data:{workspaceId,actorUserId:userId,action:"OPENING_JOURNAL_POSTED",resourceType:"JournalEntry",resourceId:journal.id,after:{openingSetId:setId,revision:row.revision,payloadDigest:row.payloadDigest,snapshotDigest:row.snapshotDigest,entryDate:s.booksStartDate,lineCount:row.lineCount}}});
  return {journal:serializeJournal(journal)};
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:20000}));}
 catch(e){
  if(isAccountingSerializationFailure(e))throw new DraftError("CONCURRENT_ACCOUNTING_CHANGE");
  if(e instanceof Prisma.PrismaClientKnownRequestError&&(e.code==="P2002"||(e.code==="P2010"&&e.meta?.code==="23505")))throw new DraftError("ALREADY_POSTED");
  if(e instanceof AccountingError)throw new DraftError(e.message,e.status);
  throw e;
 }
}
