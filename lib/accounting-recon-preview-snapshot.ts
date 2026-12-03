import {Prisma} from "@prisma/client";
import {RECON_ROW_LIMIT,ReconError,assertPartnerAccounts,compareRecon,internalFigures,monthRange,parseReconCsv,parseReconTables,reconFiles,resolveMapping,validateTargets,type InternalGl,type InternalSub,type ReconTables} from "./accounting-recon-preview";
import type {AccountingActor} from "./accounting-server";

// Kept free of the Prisma client singleton so the S1 snapshot logic can be unit-tested offline with a fake transaction.
export type ReconUploadInput={yearMonth:string;files:Record<"recon_map"|"recon_gl"|"recon_ar_ap",Uint8Array>};
type Raw={accountId:string;code:string;name:string;active:boolean;partnerRequired:boolean;vendorId?:string|null;vendorCode?:string|null;vendorName?:string|null;od:string;oc:string;pd:string;pc:string};
// Runs fully inside the caller's RepeatableRead read-only snapshot. Raw CSV bytes are parsed in memory and never stored.
// hooks is a test seam only (never passed by the route): it runs inside the same snapshot between the two aggregate reads.
export type ReconHooks={afterGl?:(tx:Prisma.TransactionClient)=>Promise<void>};
export async function reconPreviewInSnapshot(tx:Prisma.TransactionClient,actor:AccountingActor,input:ReconUploadInput,now=new Date(),hooks:ReconHooks={}){
 const ws=actor.workspaceId;
 const w=await tx.workspace.findUniqueOrThrow({where:{id:ws},select:{booksStartDate:true}});
 const books=w.booksStartDate.toISOString().slice(0,10);
 // Order: (1) eligibility on the stored data, (2) month validity, (3) CSV parse/mapping. A locked set must link a posted opening entry dated on the books start date.
 const locked=await tx.$queryRaw<{id:string}[]>(Prisma.sql`SELECT s.id FROM "OpeningBalanceSet" s JOIN "JournalEntry" e ON e.id=s."journalEntryId" AND e."workspaceId"=s."workspaceId" WHERE s."workspaceId"=${ws} AND s.status='locked' AND e.status='posted' AND e.source='opening' AND e."entryDate"=${books}::date AND s."asOfDate"+1=${books}::date LIMIT 1`);
 if(!locked.length)throw new ReconError("NOT_ELIGIBLE","request",undefined,409);
 const {monthStart,monthEnd}=monthRange(input.yearMonth,books,now);
 const tables=Object.fromEntries(reconFiles.map(f=>[f,parseReconCsv(f,input.files[f])])) as ReconTables;
 const parsed=parseReconTables(tables),mapping=resolveMapping(parsed);
 const accounts=await tx.glAccount.findMany({where:{workspaceId:ws},select:{id:true,code:true,name:true,active:true,partnerRequired:true}});
 const vendors=await tx.vendor.findMany({where:{workspaceId:ws},select:{id:true,code:true,name:true}});
 const targets=validateTargets(parsed,accounts,vendors);
 assertPartnerAccounts(parsed,mapping,targets.accounts);
 // Only groups that take part in the comparison (nonzero opening net or monthly turnover) are read and counted against the cap; groups that netted out earlier are not.
 const active=Prisma.sql`(COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate"<${monthStart}::date),0)<>COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate"<${monthStart}::date),0) OR COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)<>0 OR COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)<>0)`;
 const base=Prisma.sql`FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId" JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
  WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted' AND e."entryDate">=${books}::date AND e."entryDate"<=${monthEnd}::date`;
 const sums=Prisma.sql`COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate"<${monthStart}::date),0)::text AS od,COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate"<${monthStart}::date),0)::text AS oc,
  COALESCE(SUM(l.debit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)::text AS pd,COALESCE(SUM(l.credit) FILTER(WHERE e."entryDate">=${monthStart}::date),0)::text AS pc`;
 const glRaw=await tx.$queryRaw<Raw[]>(Prisma.sql`SELECT a.id AS "accountId",a.code,a.name,a.active,a."partnerRequired",${sums} ${base} GROUP BY a.id HAVING ${active} ORDER BY a.id LIMIT ${RECON_ROW_LIMIT+1}::int`);
 await hooks.afterGl?.(tx);
 const subRows=await tx.$queryRaw<Raw[]>(Prisma.sql`SELECT a.id AS "accountId",a.code,a.name,a.active,a."partnerRequired",l."vendorId",v.code AS "vendorCode",v.name AS "vendorName",${sums}
  FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId" JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
  LEFT JOIN "Vendor" v ON v.id=l."vendorId" AND v."workspaceId"=l."workspaceId"
  WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted' AND e."entryDate">=${books}::date AND e."entryDate"<=${monthEnd}::date AND a."partnerRequired" AND l."vendorId" IS NOT NULL
  GROUP BY a.id,l."vendorId",v.code,v.name HAVING ${active} ORDER BY a.id,l."vendorId" LIMIT ${RECON_ROW_LIMIT+1}::int`);
 // Diagnostic read of internal lines without a vendor: at most one row per account, never a comparison key, so it is not part of the cap. It is read in the same snapshot.
 const nullRows=await tx.$queryRaw<Raw[]>(Prisma.sql`SELECT a.id AS "accountId",a.code,a.name,a.active,a."partnerRequired",NULL::text AS "vendorId",NULL::text AS "vendorCode",NULL::text AS "vendorName",${sums}
  FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId" JOIN "GlAccount" a ON a.id=l."accountId" AND a."workspaceId"=l."workspaceId"
  WHERE l."workspaceId"=${ws} AND e."workspaceId"=${ws} AND e.status='posted' AND e."entryDate">=${books}::date AND e."entryDate"<=${monthEnd}::date AND a."partnerRequired" AND l."vendorId" IS NULL
  GROUP BY a.id HAVING ${active} ORDER BY a.id`);
 // Bounded reads (cap+1) over comparison-relevant groups only (GL accounts and vendor-assigned keys): any overflow rejects the whole preview, never a partial result.
 if(glRaw.length>RECON_ROW_LIMIT||subRows.length>RECON_ROW_LIMIT)throw new ReconError("TOO_MANY_ACCOUNTS");
 const fig=(r:Raw)=>internalFigures(BigInt(r.od)-BigInt(r.oc),BigInt(r.pd),BigInt(r.pc));
 const gl:InternalGl[]=glRaw.map(r=>({accountId:r.accountId,code:r.code,name:r.name,active:r.active,partnerRequired:r.partnerRequired,figures:fig(r)}));
 // Accounts with no lines at all still need to be addressable when the external file lists them.
 const have=new Set(gl.map(g=>g.accountId));
 for(const a of accounts)if(!have.has(a.id))gl.push({accountId:a.id,code:a.code,name:a.name,active:a.active,partnerRequired:a.partnerRequired,figures:internalFigures(BigInt(0),BigInt(0),BigInt(0))});
 const sub:InternalSub[]=[...subRows,...nullRows].map(r=>({accountId:r.accountId,vendorId:r.vendorId??null,vendorCode:r.vendorCode??null,vendorName:r.vendorName??null,figures:fig(r)}));
 const result=compareRecon({gl,sub,externalGl:parsed.gl,externalSub:parsed.sub,mapping});
 return {workspaceId:ws,yearMonth:input.yearMonth,monthStart,monthEnd,booksStartDate:books,statusBasis:"posted",amountUnit:"KRW_INTEGER",format:"product_standard_csv",
  formatNotice:"제품 표준 CSV 형식입니다. 실제 세무사·전기 프로그램 파일 형식은 확인되지 않았으며 자동 변환·추정하지 않습니다.",
  persisted:false,truncated:false,comparable:true,scopeNotice:"거래처 필수 계정(partnerRequired) 상세 비교입니다. AR/AP 완전성 검증이 아닙니다.",...result,taxReviewStatus:"not_reviewed" as const,openingCompleteness:"not_verified" as const,ledgerCertification:false,reconciliationComplete:false};
}
