import assert from "node:assert/strict";import test from "node:test";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {withWorkspaceFixture,integrationRequest,integrationSession,type WorkspaceFixture} from "./integration-fixture";
import {combineIntegrationErrors} from "./integration-cleanup";
import type {PrismaClient} from "@prisma/client";
const enabled=!!process.env.TEST_DATABASE_URL;if(enabled)assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
async function routes(){return{journal:await import("../app/api/accounting/ledger/journal/route"),general:await import("../app/api/accounting/ledger/general/route"),"trial-balance":await import("../app/api/accounting/ledger/trial-balance/route")};}
type Kind=keyof Awaited<ReturnType<typeof routes>>;
async function setup(prisma:PrismaClient,f:WorkspaceFixture){
 const workspaceId=f.workspaceA.id;await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}});
 const account=async(code:string,normalBalance="debit",ws=workspaceId)=>prisma.glAccount.create({data:{workspaceId:ws,code,name:code,class:normalBalance==="debit"?"asset":"equity",normalBalance}});
 const bank=await account("BANK"),owner=await account("OWNER","credit"),borrow=await account("BORROW","credit"),expense=await account("EXPENSE"),cash=await account("CASH");
 const foreign=await account("BANK","debit",f.workspaceB.id),foreignOwner=await account("OWNER","credit",f.workspaceB.id);
 const vendor=await prisma.vendor.create({data:{workspaceId,code:`LEDGER_${f.suffix}`.toUpperCase(),name:"Ledger vendor",codeType:"비사업자(내국인)"}});
 const entry=async(date:string,lines:{id?:string;accountId:string;debit:string;credit:string;vendorId?:string}[],extra:Record<string,unknown>={})=>prisma.journalEntry.create({data:{workspaceId,entryDate:new Date(date),status:"posted",source:"manual",processedAt:new Date(),...extra,lines:{create:lines.map((l,position)=>({...l,position}))}}});
 const pair=(d:string,c:string,amount:string)=>[{accountId:d,debit:amount,credit:"0",vendorId:vendor.id},{accountId:c,debit:"0",credit:amount}];
 await entry("2025-01-10",pair(bank.id,owner.id,"1000"));const borrowing=await entry("2025-02-03",pair(bank.id,borrow.id,"300"));const original=await entry("2025-02-05",pair(expense.id,bank.id,"200"));const reversal=await entry("2025-02-07",pair(bank.id,expense.id,"200"),{reversesEntryId:original.id});const spending=await entry("2025-02-10",pair(expense.id,bank.id,"1500"));const draft=await entry("2025-02-12",pair(bank.id,owner.id,"99999"),{status:"draft",processedAt:null});
 const foreignEntry=await prisma.journalEntry.create({data:{workspaceId:f.workspaceB.id,entryDate:new Date("2025-02-03"),status:"posted",lines:{create:[{accountId:foreign.id,debit:"1000000",credit:"0",position:0},{accountId:foreignOwner.id,debit:"0",credit:"1000000",position:1}]}}});
 return{workspaceId,bank,owner,borrow,expense,cash,foreign,vendor,entry,pair,original,reversal,borrowing,spending,draft,foreignEntry};
}
type Context=WorkspaceFixture&Awaited<ReturnType<typeof setup>>&{prisma:PrismaClient;as:(user:WorkspaceFixture["admin"]|null)=>void;get:(kind:Kind,extra?:Record<string,string>)=>Promise<Response>};
async function scenario(work:(c:Context)=>Promise<void>){
 const {prisma}=await import("./prisma"),{WorkspaceRole}=await import("@prisma/client"),{setIntegrationTestSession}=await import("./auth-guards");const r=await routes();
 await withWorkspaceFixture(prisma,WorkspaceRole,async f=>{let primary:unknown;const where={workspaceId:{in:[f.workspaceA.id,f.workspaceB.id]}};try{const data=await setup(prisma,f),as=(u:WorkspaceFixture["admin"]|null)=>setIntegrationTestSession(u?integrationSession(u):null);as(f.admin);const get=(kind:Kind,extra:Record<string,string>={})=>{const p=new URLSearchParams({workspaceId:data.workspaceId,from:"2025-02-01",to:"2025-02-28",...(kind==="general"?{accountId:data.bank.id}:{}),...extra});return r[kind].GET(integrationRequest(`/api/accounting/ledger/${kind}?${p}`));};await work({...f,...data,prisma,as,get});}catch(e){primary=e;}finally{setIntegrationTestSession(null);const errors:unknown[]=[];for(const clean of [()=>prisma.journalEntry.updateMany({where,data:{reversesEntryId:null}}),()=>prisma.journalEntry.deleteMany({where}),()=>prisma.glAccount.deleteMany({where}),()=>prisma.vendor.deleteMany({where}),()=>prisma.accountingPeriod.deleteMany({where})])try{await clean();}catch(e){errors.push(e);}const error=combineIntegrationErrors(primary,errors);if(error)throw error;}});
}
async function body(response:Response,status=200){const b=await response.json();assert.equal(response.status,status,JSON.stringify(b));if(status>=400)assert.equal(typeof b.error,"string");return b;}

test("ledger reads require active membership not posting grants and reject tenant/unsupported selectors",{skip:!enabled},()=>scenario(async c=>{
 for(const user of [null,c.admin,c.operator,c.viewer]){c.as(user);for(const kind of ["journal","general","trial-balance"] as Kind[])await body(await c.get(kind),user?200:401);}
 c.as(c.admin);for(const kind of ["journal","general","trial-balance"] as Kind[])await body(await c.get(kind,{workspaceId:c.workspaceB.id}),403);
 const before=await c.prisma.glAccount.findUniqueOrThrow({where:{id:c.foreign.id}});await body(await c.get("general",{accountId:c.foreign.id}),404);assert.deepEqual(await c.prisma.glAccount.findUniqueOrThrow({where:{id:c.foreign.id}}),before);
 for(const extra of ([{status:"draft"},{vendorId:c.vendor.id},{limit:"201"},{from:"2025-02-30"},{to:"9998-01-01"},{from:"2024-12-31"},{from:"2025-01-01",to:"2026-01-02"}] as Record<string,string>[]))await body(await c.get("journal",extra),400);
 await c.prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.admin.id}},data:{isActive:false}});await body(await c.get("journal"),403);
}));
test("ledger SQL opening movement closing negative normals include original/reversal but exclude draft/foreign",{skip:!enabled},()=>scenario(async c=>{
 await c.prisma.glAccount.update({where:{id:c.bank.id},data:{active:false}});
 const gl=await body(await c.get("general"));assert.equal(gl.account.openingNet,"1000");assert.equal(gl.account.periodDebit,"500");assert.equal(gl.account.periodCredit,"1700");assert.equal(gl.account.closingNet,"-200");assert.equal(gl.account.creditBalance,"200");assert.equal(gl.account.normalSignedBalance,"-200");assert.equal(gl.account.active,false);
 assert.equal(gl.account.openingDebitTurnover,"1000");assert.equal(gl.account.openingCreditTurnover,"0");
 assert.equal(gl.account.openingDebitBalance,"1000");assert.equal(gl.account.openingCreditBalance,"0");assert.equal(gl.account.debitBalance,"0");
 assert.deepEqual(gl.rows.map((r:{runningNet:string})=>r.runningNet),["1300","1100","1300","-200"]);assert.ok(gl.rows.some((r:{entryId:string})=>r.entryId===c.original.id));assert.ok(gl.rows.some((r:{entryId:string})=>r.entryId===c.reversal.id));
 const tb=await body(await c.get("trial-balance",{includeZero:"true"}));assert.equal(tb.totals.periodDebit,"2200");assert.equal(tb.totals.periodCredit,"2200");assert.equal(tb.totals.closingDebitBalance,"1500");assert.equal(tb.totals.closingCreditBalance,"1500");assert.equal(tb.totals.arithmeticBalanced,true);assert.ok(tb.rows.some((r:{accountId:string;closingNet:string})=>r.accountId===c.cash.id&&r.closingNet==="0"));assert.equal(tb.openingCompleteness,"not_verified");assert.equal(tb.ledgerCertification,false);assert.ok(tb.coverageWarnings.length);
 assert.deepEqual(tb.totals,{
  openingDebitBalance:"1000",openingCreditBalance:"1000",openingDifference:"0",
  periodDebit:"2200",periodCredit:"2200",periodDifference:"0",
  closingDebitBalance:"1500",closingCreditBalance:"1500",closingDifference:"0",arithmeticBalanced:true,
 });
 const fields=["openingDebitTurnover","openingCreditTurnover","openingNet","openingDebitBalance","openingCreditBalance",
  "periodDebit","periodCredit","closingNet","debitBalance","creditBalance","normalSignedBalance"] as const;
 // Literal expectations from the approved fixture, in the field order above.
 const expected=[
  [c.bank,false,["1000","0","1000","1000","0","500","1700","-200","0","200","-200"]],
  [c.borrow,true,["0","0","0","0","0","0","300","-300","0","300","300"]],
  [c.cash,true,["0","0","0","0","0","0","0","0","0","0","0"]],
  [c.expense,true,["0","0","0","0","0","1700","200","1500","1500","0","1500"]],
  [c.owner,true,["0","1000","-1000","0","1000","0","0","-1000","0","1000","1000"]],
 ] as const;
 assert.deepEqual(tb.rows.map((row:Record<string,unknown>)=>[row.accountId,row.code,row.name,row.normalBalance,row.active,fields.map(field=>row[field])]),
  expected.map(([a,active,amounts])=>[a.id,a.code,a.name,a.normalBalance,active,amounts]));

 const journal=await body(await c.get("journal"));assert.equal(journal.workspaceId,c.workspaceId);assert.equal(journal.statusBasis,"posted");assert.equal(journal.hasMore,false);
 const ids=new Set(journal.rows.map((r:{entryId:string})=>r.entryId));
 assert.ok(ids.has(c.original.id));assert.ok(ids.has(c.reversal.id));assert.ok(!ids.has(c.draft.id));assert.ok(!ids.has(c.foreignEntry.id));
 assert.deepEqual(journal.rows.map((r:{entryId:string;accountId:string;accountCode:string;status:string})=>[r.entryId,r.accountId,r.accountCode,r.status]),([
  [c.borrowing,c.bank],[c.borrowing,c.borrow],[c.original,c.expense],[c.original,c.bank],
  [c.reversal,c.bank],[c.reversal,c.expense],[c.spending,c.expense],[c.spending,c.bank],
 ] as const).map(([e,a])=>[e.id,a.id,a.code,"posted"]));
}));
test("ledger cross-period reversal respects opening and actual reversal date",{skip:!enabled},()=>scenario(async c=>{
 const original=await c.entry("2025-01-30",c.pair(c.expense.id,c.bank.id,"70"));await c.entry("2025-02-02",c.pair(c.bank.id,c.expense.id,"70"),{reversesEntryId:original.id});const bank=await body(await c.get("general"));assert.equal(bank.account.openingNet,"930");assert.equal(bank.account.periodDebit,"570");assert.equal(bank.account.closingNet,"-200");const expense=await body(await c.get("general",{accountId:c.expense.id}));assert.equal(expense.account.openingNet,"70");assert.equal(expense.account.periodCredit,"270");assert.equal(expense.account.closingNet,"1500");

 const febOriginal=await c.entry("2025-02-27",c.pair(c.expense.id,c.bank.id,"90"));
 const marReversal=await c.entry("2025-03-02",c.pair(c.bank.id,c.expense.id,"90"),{reversesEntryId:febOriginal.id});
 const feb=await body(await c.get("general"));
 assert.equal(feb.account.openingNet,"930");assert.equal(feb.account.periodDebit,"570");
 assert.equal(feb.account.periodCredit,"1790");assert.equal(feb.account.closingNet,"-290");
 assert.deepEqual(feb.rows.filter((r:{entryId:string})=>r.entryId===febOriginal.id||r.entryId===marReversal.id)
  .map((r:{entryId:string;entryDate:string;credit:string;runningNet:string})=>[r.entryId,r.entryDate,r.credit,r.runningNet]),[[febOriginal.id,"2025-02-27","90","-290"]]);
 const mar=await body(await c.get("general",{from:"2025-03-01",to:"2025-03-31"}));
 assert.equal(mar.account.openingNet,"-290");assert.equal(mar.account.periodDebit,"90");
 assert.equal(mar.account.periodCredit,"0");assert.equal(mar.account.closingNet,"-200");
 assert.deepEqual(mar.rows.map((r:{entryId:string;entryDate:string;debit:string;runningNet:string})=>[r.entryId,r.entryDate,r.debit,r.runningNet]),[[marReversal.id,"2025-03-02","90","-200"]]);
}));
test("ledger all keyset pages are unique complete with full GL prefixes and whole TB totals",{skip:!enabled},()=>scenario(async c=>{
 for(let i=0;i<3;i++)await c.entry("2025-02-03",c.pair(c.bank.id,c.owner.id,"1"));
 for(const kind of ["journal","general","trial-balance"] as Kind[]){
  const options:Record<string,string>=kind==="trial-balance"?{includeZero:"true"}:{};const full=await body(await c.get(kind,options));assert.equal(full.hasMore,false);
  const expected:string[]=[],expectedNets:string[]=[];for(const row of full.rows){expected.push(kind==="trial-balance"?row.accountId:row.lineId);if(kind==="general")expectedNets.push(row.runningNet);}
  const ids:string[]=[],nets:string[]=[];let page=await body(await c.get(kind,{...options,limit:"1"})),steps=0,lastNet="1000";
  while(true){assert.ok(++steps<100);assert.deepEqual(page.totals,full.totals);if(kind==="general")assert.equal(page.pageStartNet,lastNet);for(const row of page.rows){ids.push(kind==="trial-balance"?row.accountId:row.lineId);if(kind==="general"){nets.push(row.runningNet);lastNet=row.runningNet;}}
   if(!page.hasMore){assert.equal(page.nextCursor,null);break;}assert.ok(page.nextCursor);page=await body(await c.get(kind,{...options,limit:"1",cursor:page.nextCursor,datasetVersion:full.datasetVersion}));
  }
  assert.deepEqual(ids,expected);assert.equal(new Set(ids).size,ids.length);if(kind==="general")assert.deepEqual(nets,expectedNets);
  if(kind==="trial-balance")assert.deepEqual((await body(await c.get(kind))).totals,full.totals);
 }
 const first=await body(await c.get("journal",{limit:"1"}));await body(await c.get("general",{limit:"1",cursor:first.nextCursor,datasetVersion:first.datasetVersion}),400);
}));
test("ledger numeric sums exceed18 digits and digest scanning crosses bounded chunks",{skip:!enabled},()=>scenario(async c=>{
 const a=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"BIG",name:"BIG",class:"asset",normalBalance:"debit"}});for(let i=0;i<2;i++)await c.entry("2025-02-20",c.pair(a.id,c.owner.id,"100000000000000001"));
 for(let i=0;i<65;i++)await c.entry("2025-02-20",c.pair(c.cash.id,c.owner.id,"1"));
 const targetId=`~ledger-chunk-${c.suffix}`;
 const [debit,credit]=c.pair(c.cash.id,c.owner.id,"1");
 const target=await c.entry("2025-02-21",[{...debit,id:targetId},credit]);
 const ranked=await c.prisma.$queryRaw<{rank:bigint}[]>`
  SELECT rank FROM (
   SELECT l.id,row_number() OVER(ORDER BY l.id COLLATE "C") AS rank
   FROM "JournalLine" l JOIN "JournalEntry" e ON e.id=l."entryId" AND e."workspaceId"=l."workspaceId"
   WHERE l."workspaceId"=${c.workspaceId} AND e.status='posted'
    AND e."entryDate" >= DATE '2025-01-01' AND e."entryDate" <= DATE '2025-02-28'
  ) ranked WHERE id=${targetId}`;
 assert.equal(ranked.length,1);assert.ok(ranked[0].rank>BigInt(128),`target digest rank ${ranked[0].rank}`);

 const gl=await body(await c.get("general",{accountId:a.id}));assert.equal(gl.account.closingNet,"200000000000000002");assert.match(gl.datasetVersion,/^[a-f0-9]{64}$/);
 // Unlink only this line from its vendor; no shared label, header or balance changes.
 const where={id:targetId,workspaceId:c.workspaceId,entryId:target.id};
 assert.equal((await c.prisma.journalLine.findFirstOrThrow({where})).vendorId,c.vendor.id);
 assert.equal((await c.prisma.journalLine.updateMany({where,data:{vendorId:null}})).count,1);
 assert.equal((await c.prisma.journalLine.findFirstOrThrow({where})).vendorId,null);
 await body(await c.get("general",{accountId:a.id,datasetVersion:gl.datasetVersion}),409);
 const fresh=await body(await c.get("general",{accountId:a.id}));
 assert.match(fresh.datasetVersion,/^[a-f0-9]{64}$/);assert.notEqual(fresh.datasetVersion,gl.datasetVersion);
 assert.deepEqual(fresh.totals,gl.totals);assert.deepEqual(fresh.rows,gl.rows);
}));
test("ledger metadata and posting changes invalidate versions without cross-report version drift",{skip:!enabled},()=>scenario(async c=>{
 let previous=await body(await c.get("journal"));for(const kind of ["general","trial-balance"] as Kind[])assert.equal((await body(await c.get(kind))).datasetVersion,previous.datasetVersion);
 for(const mutate of [()=>c.prisma.glAccount.update({where:{id:c.bank.id},data:{name:"Renamed"}}),()=>c.prisma.vendor.update({where:{id:c.vendor.id},data:{name:"New label"}}),()=>c.prisma.workspace.update({where:{id:c.workspaceId},data:{fiscalYearStartMonth:4}}),()=>c.prisma.accountingPeriod.create({data:{workspaceId:c.workspaceId,yearMonth:"2025-02",closedAt:new Date()}}),()=>c.entry("2025-02-04",c.pair(c.bank.id,c.owner.id,"2"))]){await mutate();await body(await c.get("journal",{datasetVersion:previous.datasetVersion}),409);previous=await body(await c.get("journal"));}assert.equal(previous.rows[0].accountName,"Renamed");
}));
test("ledger GET leaves all state unchanged and PostgreSQL enforces transaction read-only",{skip:!enabled},()=>scenario(async c=>{
 const snapshot=async()=>({workspace:await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceId}}),entries:await c.prisma.journalEntry.findMany({where:{workspaceId:c.workspaceId},include:{lines:true},orderBy:{id:"asc"}}),accounts:await c.prisma.glAccount.findMany({where:{workspaceId:c.workspaceId},orderBy:{id:"asc"}}),audits:await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId}}),periods:await c.prisma.accountingPeriod.count({where:{workspaceId:c.workspaceId}}),onboarding:await c.prisma.accountingOnboarding.count({where:{workspaceId:c.workspaceId}})});const before=await snapshot();for(const kind of ["journal","general","trial-balance"] as Kind[])await body(await c.get(kind));assert.deepEqual(await snapshot(),before);
 const {withLedgerSnapshot}=await import("./accounting-ledger-read"),actor={workspaceId:c.workspaceId,userId:c.admin.id};await withLedgerSnapshot(actor,async tx=>{const ro=await tx.$queryRaw<{transaction_read_only:string}[]>`SHOW transaction_read_only`;const isolation=await tx.$queryRaw<{transaction_isolation:string}[]>`SHOW transaction_isolation`;assert.equal(ro[0].transaction_read_only,"on");assert.equal(isolation[0].transaction_isolation,"repeatable read");});await assert.rejects(()=>withLedgerSnapshot(actor,tx=>tx.workspace.update({where:{id:c.workspaceId},data:{name:"forbidden"}})),/read.only|read only/i);assert.deepEqual(await snapshot(),before);
}));
test("ledger repeatable snapshot stays coherent across an independently committed backdated posting",{skip:!enabled},()=>scenario(async c=>{
 const {withLedgerSnapshot,ledgerInSnapshot}=await import("./accounting-ledger-read"),actor={workspaceId:c.workspaceId,userId:c.admin.id},params=new URLSearchParams({from:"2025-02-01",to:"2025-02-28"});let version="";
 await withLedgerSnapshot(actor,async tx=>{const first=await ledgerInSnapshot(tx,actor,params,"journal");version=first.datasetVersion;await c.entry("2025-02-01",c.pair(c.bank.id,c.owner.id,"9"));const second=await ledgerInSnapshot(tx,actor,params,"journal");assert.equal(second.datasetVersion,first.datasetVersion);assert.deepEqual(second.rows,first.rows);assert.deepEqual(second.totals,first.totals);});await body(await c.get("journal",{datasetVersion:version}),409);assert.equal((await body(await c.get("journal"))).totals.periodDebit,"2209");
}));
