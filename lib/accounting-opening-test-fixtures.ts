import type {PrismaClient} from "@prisma/client";
import {headers,openingFiles,type OpeningFile} from "./accounting-opening-csv";
import {combineIntegrationErrors} from "./integration-cleanup";

export const openingPath="/api/accounting/opening-csv/preview";
export const sampleDate="2024-12-31";
export function openingSamples(overrides:Partial<Record<OpeningFile,string>>={}){
 const contents={accounts_map:"X,Example,AR,none\nY,Example,BANK,none",opening_gl:"X,0,10,\nY,10,0,",opening_ar_ap:`P,Example,X,0,15,${sampleDate}\nQ,Example,X,5,0,${sampleDate}`,...overrides};
 return openingFiles.map(key=>({key,name:`${key}.csv`,text:`${headers[key].join(",")}\n${contents[key]}`}));
}
export function openingForm(overrides:Parameters<typeof openingSamples>[0]={},date=sampleDate){
 const form=new FormData();form.set("asOfDate",date);
 for(const {key,name,text} of openingSamples(overrides))form.set(key,new Blob([text]),name);
 return form;
}
export async function seedOpening(prisma:PrismaClient,workspaceId:string){
 await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}});
 await prisma.accountingOnboarding.create({data:{workspaceId,schemaVersion:1,revision:1,status:"migration_required",settingsSnapshot:{},input:{schemaVersion:1,legalForm:"unknown",taxRegime:"unknown",domesticDistribution:"unknown",openingDate:null,hasExistingBooks:"yes",operatedBeforeOpeningDate:"unknown",hadBusinessBeforeBooksStart:"unknown",zeroConfirmed:false,lines:[],accounts:[]}}});
 const ar=await prisma.glAccount.create({data:{workspaceId,code:"AR",name:"검증 채권",class:"asset",normalBalance:"debit",partnerRequired:true}});
 const bank=await prisma.glAccount.create({data:{workspaceId,code:"BANK",name:"검증 예금",class:"asset",normalBalance:"debit"}});
 const owner=await prisma.glAccount.create({data:{workspaceId,code:"OWNER",name:"검증 투입",class:"equity",normalBalance:"credit"}});
 const p=await prisma.vendor.create({data:{workspaceId,code:"P",name:"검증 거래처 P",codeType:"비사업자(내국인)"}});
 const q=await prisma.vendor.create({data:{workspaceId,code:"Q",name:"검증 거래처 Q",codeType:"비사업자(내국인)"}});
 for(const status of ["posted","draft"] as const)await prisma.journalEntry.create({data:{workspaceId,status,entryDate:new Date("2025-01-02"),processedAt:status==="posted"?new Date():null,lines:{create:[{accountId:bank.id,debit:"70",credit:"0",position:0},{accountId:owner.id,debit:"0",credit:"70",position:1}]}}});
 return {ar,bank,p,q};
}
export async function openingState(prisma:PrismaClient,workspaceId:string){
 const where={workspaceId};
 return {
  entries:await prisma.journalEntry.findMany({where,orderBy:{id:"asc"},include:{lines:{orderBy:{position:"asc"}}}}),
  audit:await prisma.auditLog.findMany({where,orderBy:{id:"asc"}}),
  onboarding:await prisma.accountingOnboarding.findUnique({where}),
  accounts:await prisma.glAccount.findMany({where,orderBy:{id:"asc"}}),
  vendors:await prisma.vendor.findMany({where,orderBy:{id:"asc"}}),
  periods:await prisma.accountingPeriod.findMany({where,orderBy:{id:"asc"}}),
  grants:await prisma.accountingGrant.findMany({where,orderBy:{id:"asc"}}),
  settings:await prisma.workspace.findUnique({where:{id:workspaceId}}),
 };
}
export async function cleanOpening(prisma:PrismaClient,ids:string[],primary:unknown){
 const where={workspaceId:{in:ids}},errors:unknown[]=[];
 for(const run of [()=>prisma.$executeRaw`DELETE FROM "OpeningCsvDraft" WHERE "workspaceId" IN (${ids[0]},${ids[1]??ids[0]})`,()=>prisma.$executeRaw`DELETE FROM "OpeningBalanceSet" WHERE "workspaceId" IN (${ids[0]},${ids[1]??ids[0]})`,()=>prisma.accountingGrant.deleteMany({where}),()=>prisma.accountingOnboarding.deleteMany({where}),()=>prisma.journalEntry.deleteMany({where}),()=>prisma.accountingPeriod.deleteMany({where}),()=>prisma.glAccount.deleteMany({where}),()=>prisma.vendor.deleteMany({where})])try{await run();}catch(e){errors.push(e);}
 const e=combineIntegrationErrors(primary,errors);if(e)throw e;
}
export async function ledgerEvidence(r:Response){
 if(!r.ok)throw new Error(`Ledger evidence unavailable (${r.status})`);
 const {readAt,...stable}=await r.json();void readAt;return stable;
}
