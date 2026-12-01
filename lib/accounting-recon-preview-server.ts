import {Prisma} from "@prisma/client";
import {withLedgerSnapshot} from "./accounting-ledger-read";
import {ForbiddenError} from "./workspace-auth";
import {RECON_FILE_LIMIT,RECON_ROW_LIMIT,ReconError,assertPartnerAccounts,compareRecon,internalFigures,monthRange,parseReconCsv,parseReconTables,reconFiles,resolveMapping,validateTargets,type InternalGl,type InternalSub,type ReconFile,type ReconTables} from "./accounting-recon-preview";
import type {AccountingActor} from "./accounting-server";

export const RECON_REQUEST_LIMIT=3*RECON_FILE_LIMIT+16*1024;
export async function readReconUpload(req:Request){
 const type=req.headers.get("content-type")??"";
 if(!/^multipart\/form-data\s*;/i.test(type))throw new ReconError("STRUCT");
 const declared=req.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>RECON_REQUEST_LIMIT))throw new ReconError("TOO_LARGE","request",undefined,413);
 if(!req.body)throw new ReconError("STRUCT");
 const reader=req.body.getReader(),buffer=new Uint8Array(RECON_REQUEST_LIMIT);let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;
  if(value.byteLength>RECON_REQUEST_LIMIT-size){void reader.cancel().catch(()=>{});throw new ReconError("TOO_LARGE","request",undefined,413);}
  buffer.set(value,size);size+=value.byteLength;}}finally{reader.releaseLock();}
 let form:FormData;
 try{form=await new Response(buffer.subarray(0,size),{headers:{"content-type":type}}).formData();}catch{throw new ReconError("STRUCT");}
 const expected=["yearMonth",...reconFiles],keys=[...form.keys()],yearMonth=form.get("yearMonth");
 if(keys.length!==expected.length||expected.some(k=>form.getAll(k).length!==1)||typeof yearMonth!=="string")throw new ReconError("STRUCT");
 const files={} as Record<ReconFile,Uint8Array>;
 for(const f of reconFiles){const part=form.get(f);if(!part||typeof part==="string")throw new ReconError("STRUCT",f);if(part.size>RECON_FILE_LIMIT)throw new ReconError("TOO_LARGE",f);files[f]=new Uint8Array(await part.arrayBuffer());}
 return {yearMonth,files};
}

type Raw={accountId:string;code:string;name:string;active:boolean;partnerRequired:boolean;vendorId?:string|null;vendorCode?:string|null;vendorName?:string|null;od:string;oc:string;pd:string;pc:string};
// Runs fully inside the caller's RepeatableRead read-only snapshot. Raw CSV bytes are parsed in memory and never stored.
export async function reconPreviewInSnapshot(tx:Prisma.TransactionClient,actor:AccountingActor,input:Awaited<ReturnType<typeof readReconUpload>>,now=new Date()){
 const ws=actor.workspaceId;
 const w=await tx.workspace.findUniqueOrThrow({where:{id:ws},select:{booksStartDate:true}});
 const books=w.booksStartDate.toISOString().slice(0,10),{monthStart,monthEnd}=monthRange(input.yearMonth,books,now);
 const locked=await tx.$queryRaw<{id:string}[]>(Prisma.sql`SELECT s.id FROM "OpeningBalanceSet" s JOIN "JournalEntry" e ON e.id=s."journalEntryId" AND e."workspaceId"=s."workspaceId" WHERE s."workspaceId"=${ws} AND s.status='locked' AND e.status='posted' LIMIT 1`);
 if(!locked.length)throw new ReconError("NOT_ELIGIBLE","request",undefined,409);
 const tables=Object.fromEntries(reconFiles.map(f=>[f,parseReconCsv(f,input.files[f])])) as ReconTables;
 const parsed=parseReconTables(tables),mapping=resolveMapping(parsed);
 const accounts=await tx.glAccount.findMany({where:{workspaceId:ws},select:{id:true,code:true,name:true,active:true,partnerRequired:true}});
 const vendors=await tx.vendor.findMany({where:{workspaceId:ws},select:{id:true,code:true,name:true}});
 const targets=validateTargets(parsed,accounts,vendors);
 assertPartnerAccounts(parsed,mapping,targets.accounts);
 const base=Prisma.sql`FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId" JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
  WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted' AND e."entryDate"<=${monthEnd}::date`;
 const sums=Prisma.sql`COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate"<${monthStart}::date),0)::text AS od,COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate"<${monthStart}::date),0)::text AS oc,
  COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)::text AS pd,COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)::text AS pc`;
 const glRaw=await tx.$queryRaw<Raw[]>(Prisma.sql`SELECT a.id AS "accountId",a.code,a.name,a.active,a."partnerRequired",${sums} ${base} GROUP BY a.id`);
 const subRows=await tx.$queryRaw<Raw[]>(Prisma.sql`SELECT a.id AS "accountId",a.code,a.name,a.active,a."partnerRequired",l."vendorId",v.code AS "vendorCode",v.name AS "vendorName",${sums}
  FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId" JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
  LEFT JOIN "Vendor" v ON v.id=l."vendorId" AND v."workspaceId"=l."workspaceId"
  WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted' AND e."entryDate"<=${monthEnd}::date AND a."partnerRequired"
  GROUP BY a.id,l."vendorId",v.code,v.name`);
 if(glRaw.length+subRows.length+parsed.gl.length+parsed.sub.length>RECON_ROW_LIMIT*2)throw new ReconError("TOO_MANY_ACCOUNTS");
 const fig=(r:Raw)=>internalFigures(BigInt(r.od)-BigInt(r.oc),BigInt(r.pd),BigInt(r.pc));
 const gl:InternalGl[]=glRaw.map(r=>({accountId:r.accountId,code:r.code,name:r.name,active:r.active,partnerRequired:r.partnerRequired,figures:fig(r)}));
 // Accounts with no lines at all still need to be addressable when the external file lists them.
 const have=new Set(gl.map(g=>g.accountId));
 for(const a of accounts)if(!have.has(a.id))gl.push({accountId:a.id,code:a.code,name:a.name,active:a.active,partnerRequired:a.partnerRequired,figures:internalFigures(BigInt(0),BigInt(0),BigInt(0))});
 const sub:InternalSub[]=subRows.map(r=>({accountId:r.accountId,vendorId:r.vendorId??null,vendorCode:r.vendorCode??null,vendorName:r.vendorName??null,figures:fig(r)}));
 const result=compareRecon({gl,sub,externalGl:parsed.gl,externalSub:parsed.sub,mapping});
 return {workspaceId:ws,yearMonth:input.yearMonth,monthStart,monthEnd,booksStartDate:books,statusBasis:"posted",amountUnit:"KRW_INTEGER",format:"product_standard_csv",
  formatNotice:"제품 표준 CSV 형식입니다. 실제 세무사·전기 프로그램 파일 형식은 확인되지 않았으며 자동 변환·추정하지 않습니다.",
  persisted:false,truncated:false,comparable:true,...result,taxReviewStatus:"not_reviewed" as const,openingCompleteness:"not_verified" as const,ledgerCertification:false,reconciliationComplete:false};
}
export function previewRecon(actor:AccountingActor,input:Awaited<ReturnType<typeof readReconUpload>>,now=new Date()){
 return withLedgerSnapshot(actor,async tx=>{
  const m=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor},select:{role:true,isActive:true}});
  if(!m?.isActive||(m.role!=="ADMIN"&&m.role!=="OPERATOR"))throw new ForbiddenError();
  return reconPreviewInSnapshot(tx,actor,input,now);
 });
}
