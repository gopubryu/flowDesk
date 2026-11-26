import assert from "node:assert/strict";
import test from "node:test";
import type {PrismaClient} from "@prisma/client";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {integrationRequest,integrationSession,withWorkspaceFixture,type WorkspaceFixture} from "./integration-fixture";
import {combineIntegrationErrors} from "./integration-cleanup";
import {semanticTemplates,parseOnboarding,type OnboardingInput} from "./accounting-onboarding";
const enabled=Boolean(process.env.TEST_DATABASE_URL);
if(enabled)assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
const zero=()=>parseOnboarding({schemaVersion:1,legalForm:"sole_proprietor",taxRegime:"general",domesticDistribution:"yes",openingDate:"2025-01-01",hasExistingBooks:"no",operatedBeforeOpeningDate:"no",hadBusinessBeforeBooksStart:"no",zeroConfirmed:true,lines:[],accounts:[]});
function funded():OnboardingInput{return{...zero(),zeroConfirmed:false,lines:[{kind:"cash",amount:"999999999999999999",actualEventDate:"2025-01-02",valuationStatus:"known",evidenceKind:"receipt",evidenceReference:"receipt-A"},{kind:"owner_contribution",amount:"999999999999999999",actualEventDate:"2025-01-02",valuationStatus:"known",evidenceKind:"bank_record",evidenceReference:"fund-A"}],accounts:(["asset.cash","equity.owner_contribution"] as const).map(key=>({key,code:semanticTemplates[key].code,name:semanticTemplates[key].name,accountId:null,consent:false}))};}
const req=(body:unknown,method="POST")=>integrationRequest("/api/accounting/onboarding",{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
async function expect(r:Response,status:number){const b=await r.json();assert.equal(r.status,status,JSON.stringify(b));if(status>=400){assert.equal(typeof b.error,"string");if(status===401)assert.equal(b.error,"Unauthorized");if(status===403)assert.match(b.error,/ADMIN|관리/);}return b;}
type Routes={state:typeof import("../app/api/accounting/onboarding/route");preview:typeof import("../app/api/accounting/onboarding/preview/route");apply:typeof import("../app/api/accounting/onboarding/apply/route")};
type Context=WorkspaceFixture&{prisma:PrismaClient;r:Routes;workspaceId:string;actor:{workspaceId:string;userId:string};as:(u:WorkspaceFixture["admin"]|null)=>void;save:(input:unknown,revision?:number)=>Promise<Response>;preview:(revision:number)=>Promise<Response>;apply:(payload:unknown)=>Promise<Response>};
async function scenario(body:(c:Context)=>Promise<void>){
 const {prisma}=await import("./prisma"),{WorkspaceRole}=await import("@prisma/client"),{setIntegrationTestSession}=await import("./auth-guards");
 const r:Routes={state:await import("../app/api/accounting/onboarding/route"),preview:await import("../app/api/accounting/onboarding/preview/route"),apply:await import("../app/api/accounting/onboarding/apply/route")};
 await withWorkspaceFixture(prisma,WorkspaceRole,async f=>{let primary:unknown;const where={workspaceId:{in:[f.workspaceA.id,f.workspaceB.id]}};
 try{const workspaceId=f.workspaceA.id,actor={workspaceId,userId:f.admin.id};await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2020-01-01")}});const as=(u:WorkspaceFixture["admin"]|null)=>setIntegrationTestSession(u?integrationSession(u):null);as(f.admin);
 await body({...f,prisma,r,workspaceId,actor,as,save:(input,revision=0)=>r.state.PUT(req({workspaceId,expectedRevision:revision,input},"PUT")),preview:revision=>r.preview.POST(req({workspaceId,expectedRevision:revision})),apply:payload=>r.apply.POST(req(payload))});
 }catch(e){primary=e;}finally{setIntegrationTestSession(null);const errors:unknown[]=[];for(const step of [()=>prisma.accountingOnboarding.deleteMany({where}),()=>prisma.journalEntry.deleteMany({where}),()=>prisma.glAccount.deleteMany({where}),()=>prisma.accountingGrant.deleteMany({where}),()=>prisma.accountingPeriod.deleteMany({where})])try{await step();}catch(e){errors.push(e);}const error=combineIntegrationErrors(primary,errors);if(error)throw error;}});
}
async function confirmed(c:Context){const {saveAccountingSettings}=await import("./accounting-admin-server");await saveAccountingSettings(c.actor,{fiscalYearStartMonth:1,fiscalYearStartDay:1,booksStartDate:"2020-01-01",confirmSettings:true,reason:"실제 기준 확인"});}
const payload=(c:Context,p:{revision:number;previewDigest:string},extra:Record<string,unknown>={})=>({workspaceId:c.workspaceId,expectedRevision:p.revision,previewDigest:p.previewDigest,requestKey:"onboarding-test-request-A",confirm:true,reason:"검토용 준비",...extra});
const get=(c:Context,workspaceId=c.workspaceId)=>c.r.state.GET(integrationRequest(`/api/accounting/onboarding?workspaceId=${workspaceId}`));

test("onboarding routes enforce session, ADMIN writes, scoped reads and foreign ID nonresolution",{skip:!enabled},()=>scenario(async c=>{
 for(const u of [null,c.viewer,c.operator]){c.as(u);for(const response of [await c.save(zero()),await c.preview(1),await c.apply({workspaceId:c.workspaceId})])await expect(response,u?403:401);await expect(await get(c),u?200:401);}
 c.as(c.admin);const foreign=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceB.id,code:"F",name:"Foreign",class:"asset",normalBalance:"debit"}}),before=await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceB.id}});
 await expect(await get(c,c.workspaceB.id),403);await expect(await c.r.state.PUT(req({workspaceId:c.workspaceB.id,expectedRevision:0,input:zero()},"PUT")),403);await expect(await c.r.preview.POST(req({workspaceId:c.workspaceB.id,expectedRevision:1})),403);await expect(await c.r.apply.POST(req({workspaceId:c.workspaceB.id})),403);
 const input=funded();input.accounts[0]={...input.accounts[0],accountId:foreign.id,consent:true};await confirmed(c);await expect(await c.save(input),200);await expect(await c.preview(1),404);
 assert.deepEqual(await c.prisma.glAccount.findUniqueOrThrow({where:{id:foreign.id}}),foreign);assert.deepEqual(await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceB.id}}),before);assert.equal(await c.prisma.accountingOnboarding.count({where:{workspaceId:c.workspaceB.id}}),0);
 await expect(await c.save({...zero(),role:"ADMIN"},1),400);
}));
test("explicit zero prepares only durable state and minimal audit, replay is stable",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);await expect(await c.save(zero()),200);const p=await expect(await c.preview(1),200);assert.equal(p.canApply,true);const result=await expect(await c.apply(payload(c,p)),200);assert.equal(result.outcome,"zero_no_journal");assert.equal(result.draftEntryId,null);assert.deepEqual(await expect(await c.apply(payload(c,p)),200),result);
 assert.equal(await c.prisma.glAccount.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalLine.count({where:{workspaceId:c.workspaceId}}),0);
 const event=await c.prisma.auditLog.findFirst({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_START_PREPARED"}});assert.ok(event);assert.equal(event.actorUserId,c.admin.id);assert.equal(JSON.stringify(event.after).includes("evidence"),false);
 const resumed=await expect(await get(c),200);assert.equal(resumed.state.status,"prepared");await expect(await c.save(zero(),2),409);
}));
test("known positive cash creates only balanced manual draft and leaves accounting grants unchanged",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);const grants=await c.prisma.accountingGrant.findMany({where:{workspaceId:c.workspaceId}});await expect(await c.save(funded()),200);const p=await expect(await c.preview(1),200);const responses=await Promise.all([c.apply(payload(c,p)),c.apply(payload(c,p))]);const result=await expect(responses[0],200);assert.deepEqual(await expect(responses[1],200),result);
 const entry=await c.prisma.journalEntry.findUniqueOrThrow({where:{id:result.draftEntryId},include:{lines:true}});assert.equal(entry.status,"draft");assert.equal(entry.source,"manual");assert.equal(entry.entryDate.toISOString().slice(0,10),"2025-01-02");assert.equal(entry.lines.length,2);assert.equal(entry.lines.reduce((s,l)=>s+BigInt(l.debit.toFixed(0))-BigInt(l.credit.toFixed(0)),BigInt(0)),BigInt(0));assert.equal(entry.lines[0].debit.toFixed(0),"999999999999999999");
 assert.deepEqual((await c.prisma.glAccount.findMany({where:{workspaceId:c.workspaceId}})).map(a=>a.semanticKey).sort(),["asset.cash","equity.owner_contribution"].sort());assert.deepEqual(await c.prisma.accountingGrant.findMany({where:{workspaceId:c.workspaceId}}),grants);
 const {POST}=await import("../app/api/journal-entries/[id]/post/route");const denied=await POST(req({workspaceId:c.workspaceId}),{params:Promise.resolve({id:entry.id})});assert.equal(denied.status,403,await denied.clone().text());assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({where:{id:entry.id}})).status,"draft");
 assert.deepEqual(await expect(await c.apply(payload(c,p)),200),result);await expect(await c.apply(payload(c,p,{requestKey:"onboarding-test-request-B"})),409);await expect(await c.apply(payload(c,p,{reason:"다른 사유"})),409);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),1);assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_START_PREPARED"}}),1);
}));
test("bank borrowing creates only the two requested semantics and same-workspace draft FK rejects foreign result",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);const grants=await c.prisma.accountingGrant.findMany({where:{workspaceId:c.workspaceId}});const input=funded();input.lines[0].kind="bank";input.lines[1].kind="borrowing";input.accounts=(["asset.bank","liability.borrowings"] as const).map(key=>({key,code:semanticTemplates[key].code,name:semanticTemplates[key].name,accountId:null,consent:false}));await expect(await c.save(input),200);const p=await expect(await c.preview(1),200);const responses=await Promise.all([c.apply(payload(c,p)),c.apply(payload(c,p))]);const result=await expect(responses[0],200);assert.deepEqual(await expect(responses[1],200),result);
 // B1 result assertions begin (also exercised by the isolated assertion probe).
 assert.equal(result.outcome,"manual_draft");assert.equal(typeof result.draftEntryId,"string");assert.ok(result.draftEntryId);
 // B1 result assertions end.
 const entry=await c.prisma.journalEntry.findUniqueOrThrow({where:{id:result.draftEntryId},include:{lines:{orderBy:{position:"asc"},include:{account:true}}}});
 // B1 persisted journal assertions begin.
 assert.equal(entry.id,result.draftEntryId);assert.equal(entry.workspaceId,c.workspaceId);assert.equal(entry.source,"manual");assert.equal(entry.status,"draft");assert.equal(entry.entryDate.toISOString().slice(0,10),"2025-01-02");assert.equal(entry.lines.length,2);
 assert.deepEqual(entry.lines.map(l=>[l.account.semanticKey,l.debit.toFixed(0),l.credit.toFixed(0)]),[["asset.bank","999999999999999999","0"],["liability.borrowings","0","999999999999999999"]]);
 assert.equal(entry.lines.reduce((sum,l)=>sum+BigInt(l.debit.toFixed(0))-BigInt(l.credit.toFixed(0)),BigInt(0)),BigInt(0));
 // B1 persisted journal assertions end.
 assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),1);assert.deepEqual(await c.prisma.accountingGrant.findMany({where:{workspaceId:c.workspaceId}}),grants);
 assert.deepEqual((await c.prisma.glAccount.findMany({where:{workspaceId:c.workspaceId}})).map(a=>a.semanticKey).sort(),["asset.bank","liability.borrowings"].sort());assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId,status:"posted"}}),0);
 const foreign=await c.prisma.journalEntry.create({data:{workspaceId:c.workspaceB.id,entryDate:new Date("2025-01-02"),source:"manual",status:"draft"}});
 await assert.rejects(()=>c.prisma.accountingOnboarding.update({where:{workspaceId:c.workspaceId},data:{draftEntryId:foreign.id}}),e=>!!e&&typeof e==="object"&&"code" in e&&e.code==="P2003");assert.equal((await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}})).draftEntryId,result.draftEntryId);
}));
test("unsupported and B paths persist and resume without coercing unknown assets to zero",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);let rev=0;
 const cases:{name:string;patch:Record<string,unknown>;expectedStatus:"migration_required"|"review_required"}[]=[
  {name:"existing books",patch:{hasExistingBooks:"yes"},expectedStatus:"migration_required"},
  {name:"business before books start",patch:{hadBusinessBeforeBooksStart:"yes"},expectedStatus:"migration_required"},
  {name:"business before opening",patch:{operatedBeforeOpeningDate:"yes"},expectedStatus:"migration_required"},
  {name:"unknown books",patch:{hasExistingBooks:"unknown"},expectedStatus:"review_required"},
  {name:"unknown business before books start",patch:{hadBusinessBeforeBooksStart:"unknown"},expectedStatus:"review_required"},
  {name:"unknown business before opening",patch:{operatedBeforeOpeningDate:"unknown"},expectedStatus:"review_required"},
  {name:"corporation",patch:{legalForm:"corporation"},expectedStatus:"review_required"},
  {name:"unknown legal form",patch:{legalForm:"unknown"},expectedStatus:"review_required"},
  {name:"simplified tax",patch:{taxRegime:"simplified"},expectedStatus:"review_required"},
  {name:"exempt tax",patch:{taxRegime:"exempt"},expectedStatus:"review_required"},
  {name:"mixed tax",patch:{taxRegime:"mixed"},expectedStatus:"review_required"},
  {name:"unknown tax",patch:{taxRegime:"unknown"},expectedStatus:"review_required"},
  {name:"unsupported distribution",patch:{domesticDistribution:"no"},expectedStatus:"review_required"},
  {name:"unknown distribution",patch:{domesticDistribution:"unknown"},expectedStatus:"review_required"},
  {name:"missing opening date",patch:{openingDate:null},expectedStatus:"review_required"},
  {name:"incomplete no-input confirmation",patch:{zeroConfirmed:false},expectedStatus:"review_required"},
  {name:"unknown inventory valuation",patch:{zeroConfirmed:false,lines:[{...funded().lines[0],kind:"merchandise",amount:null,valuationStatus:"pending"}]},expectedStatus:"review_required"},
  {name:"complex fixed asset",patch:{zeroConfirmed:false,lines:[{...funded().lines[0],kind:"fixed_asset"}]},expectedStatus:"review_required"},
  {name:"event before books start",patch:{zeroConfirmed:false,lines:funded().lines.map(l=>({...l,actualEventDate:"2019-01-01"}))},expectedStatus:"review_required"},
  {name:"multiple event dates",patch:{zeroConfirmed:false,lines:funded().lines.map((l,i)=>({...l,actualEventDate:i?"2025-01-03":"2025-01-02"}))},expectedStatus:"review_required"},
 ];
 for(const {name,patch,expectedStatus} of cases){
  const saved=await expect(await c.save({...zero(),...patch},rev++),200);const p=await expect(await c.preview(rev),200);assert.equal(p.status,expectedStatus,name);assert.equal(p.canApply,false);assert.ok(p.reasons.length);
  const before=await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}});await expect(await c.apply(payload(c,p)),409);assert.deepEqual(await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}}),before);
  const resumed=await expect(await get(c),200);
  // B2 exact persisted status assertions begin.
  assert.equal(saved.status,expectedStatus,name+" save status");assert.equal(resumed.state.status,expectedStatus,name+" persisted GET status");
  // B2 exact persisted status assertions end.
  assert.deepEqual(resumed.state.input,parseOnboarding({...zero(),...patch}));
  assert.equal(await c.prisma.glAccount.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalLine.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_START_PREPARED"}}),0);
 }
 assert.equal(await c.prisma.glAccount.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),0);
}));
test("explicit semantic mapping preserves existing account aliases and generic PATCH protects meaning",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);const old=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"FD_CASH",name:"사용자 현금",class:"asset",normalBalance:"debit"}});await expect(await c.save(funded()),200);await expect(await c.preview(1),409);
 const input=funded();input.accounts[0]={...input.accounts[0],accountId:old.id,consent:false};await expect(await c.save(input,1),200);await expect(await c.preview(2),409);input.accounts[0].consent=true;await expect(await c.save(input,2),200);const p=await expect(await c.preview(3),200);await expect(await c.apply(payload(c,p)),200);
 const bound=await c.prisma.glAccount.findUniqueOrThrow({where:{id:old.id}});assert.deepEqual({...bound,semanticKey:old.semanticKey,updatedAt:old.updatedAt},old);assert.equal(bound.semanticKey,"asset.cash");
 const {PATCH}=await import("../app/api/gl-accounts/[id]/route"),params={params:Promise.resolve({id:old.id})},account={workspaceId:c.workspaceId,code:"MY_CASH",name:"새 표시명",class:"asset",normalBalance:"debit",vatType:"none",partnerRequired:false,active:true};
 for(const patch of [{class:"equity"},{normalBalance:"credit"},{vatType:"input"},{partnerRequired:true},{active:false}])await expect(await PATCH(req({...account,...patch},"PATCH"),params),409);
 await expect(await PATCH(req({...account,semanticKey:"asset.bank"},"PATCH"),params),400);await expect(await PATCH(req(account,"PATCH"),params),200);assert.equal((await c.prisma.glAccount.findUniqueOrThrow({where:{id:old.id}})).semanticKey,"asset.cash");
 await assert.rejects(()=>c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"DUP",name:"duplicate",class:"asset",normalBalance:"debit",semanticKey:"asset.cash"}}),e=>!!e&&typeof e==="object"&&"code" in e&&e.code==="P2002");
}));
test("semantic mapping rejects incompatible inactive VAT partner and other-bound accounts unchanged",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);let rev=0;
 for(const patch of [{class:"liability"},{active:false},{vatType:"input"},{partnerRequired:true},{semanticKey:"asset.bank"}]){
  const a=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:`TEST_${rev}`,name:"기존 계정",class:"asset",normalBalance:"debit",...patch}});const input=funded();input.accounts[0]={...input.accounts[0],accountId:a.id,consent:true};await expect(await c.save(input,rev++),200);await expect(await c.preview(rev),409);assert.deepEqual(await c.prisma.glAccount.findUniqueOrThrow({where:{id:a.id}}),a);
 }
}));
test("current settings confirmation and preview freshness are revalidated with strict save CAS",{skip:!enabled},()=>scenario(async c=>{
 await expect(await c.save(zero()),200);let p=await expect(await c.preview(1),200);assert.equal(p.canApply,false);await expect(await c.apply(payload(c,p)),409);await confirmed(c);p=await expect(await c.preview(1),200);assert.equal(p.canApply,false);await expect(await c.save(zero(),1),200);p=await expect(await c.preview(2),200);assert.equal(p.canApply,true);
 await expect(await c.save({...zero(),taxRegime:"exempt"},1),409);assert.deepEqual((await expect(await get(c),200)).state.input,zero());
 await c.prisma.workspace.update({where:{id:c.workspaceId},data:{fiscalYearStartMonth:4}});await expect(await c.apply(payload(c,p)),409);assert.equal((await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}})).status,"collecting");
 await c.prisma.workspace.update({where:{id:c.workspaceId},data:{fiscalYearStartMonth:1}});await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"CHANGED",name:"변경 계정",class:"asset",normalBalance:"debit"}});await expect(await c.apply(payload(c,p)),409);
 const cash=await c.prisma.glAccount.findFirstOrThrow({where:{workspaceId:c.workspaceId}}),equity=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"ACTIVITY_EQUITY",name:"기존 자본",class:"equity",normalBalance:"credit"}});const latest=await expect(await c.preview(2),200);const entry=await c.prisma.journalEntry.create({data:{workspaceId:c.workspaceId,entryDate:new Date("2025-01-02"),source:"manual",status:"draft",lines:{create:[{accountId:cash.id,debit:"10",credit:"0",position:0},{accountId:equity.id,debit:"0",credit:"10",position:1}]}}});const blocked=await expect(await c.apply(payload(c,latest)),409);assert.match(blocked.error,/이미 전표/);assert.ok(await c.prisma.journalEntry.findUnique({where:{id:entry.id}}));
}));
test("database row-lock barrier proves concurrent apply has one winner and one prepared conflict",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);await expect(await c.save(zero()),200);const p=await expect(await c.preview(1),200);
 assert.equal(process.env.CI,"true","the lock observer is restricted to disposable CI PostgreSQL");assert.equal(process.env.INTEGRATION_TEST,"1");
 assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
 const {PrismaClient}=await import("@prisma/client"),observerUrl=new URL(process.env.TEST_DATABASE_URL!);observerUrl.searchParams.set("connection_limit","1");
 // A separate one-connection pool observes the holder plus both apply writers;
 // it must never compete for the application pool's three occupied connections.
 const observer=new PrismaClient({datasources:{db:{url:observerUrl.toString()}}});
 let release!:()=>void,locked!:(pid:number)=>void;const unlocked=new Promise<void>(r=>release=r),ready=new Promise<number>(r=>locked=r);
 let blocker:Promise<unknown>|undefined,primary:unknown;const requests:Promise<Response>[]=[];
 try{
  await observer.$connect();
  blocker=c.prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT "workspaceId" FROM "AccountingOnboarding" WHERE "workspaceId"=${c.workspaceId} FOR UPDATE`;
   const [holder]=await tx.$queryRaw<{pid:number}[]>`SELECT pg_backend_pid() AS pid`;locked(holder.pid);await unlocked;
  },{timeout:20000});
  const holderPid=await Promise.race([ready,blocker.then(()=>{throw new Error("lock holder ended before the observation barrier");})]);
  const end=Date.now()+3500;
  const waitBehind=async(pid:number,pattern:string,label:string)=>{
   while(Date.now()<end){
    const rows=await observer.$queryRaw<{pid:number}[]>`SELECT a.pid FROM pg_stat_activity a WHERE a.datname=current_database() AND a.wait_event_type='Lock' AND a.query LIKE ${pattern} AND ${pid}::int=ANY(pg_blocking_pids(a.pid))`;
    assert.ok(rows.length<=1,label);if(rows.length===1)return rows[0].pid;
    await new Promise(r=>setTimeout(r,25));
   }
   assert.fail(label);
  };
  try{
   requests.push(c.apply(payload(c,p)));void Promise.allSettled(requests);
   const firstPid=await waitBehind(holderPid,'%UPDATE%"AccountingOnboarding"%','first apply waits on the pinned onboarding row holder');
   requests.push(c.apply(payload(c,p,{requestKey:"onboarding-test-request-B"})));void Promise.allSettled(requests);
   const secondPid=await waitBehind(firstPid,'UPDATE "Workspace" SET "booksStartDate"%','second apply waits on the first apply workspace gate');
   assert.equal(new Set([holderPid,firstPid,secondPid]).size,3);
  }finally{release();await blocker;}
  const responses=await Promise.all(requests);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);for(const response of responses)await expect(response,response.status);
  assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_START_PREPARED"}}),1);
  const state=await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}});assert.equal(state.revision,2);assert.equal(state.status,"prepared");assert.equal(state.outcome,"zero_no_journal");assert.equal(state.draftEntryId,null);
  assert.equal(await c.prisma.glAccount.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalLine.count({where:{workspaceId:c.workspaceId}}),0);
 }catch(e){primary=e;}finally{
  release();const settled=await Promise.allSettled([...(blocker?[blocker]:[]),...requests]);const errors=settled.flatMap(r=>r.status==="rejected"?[r.reason]:[]);
  try{await observer.$disconnect();}catch(e){errors.push(e);}const error=combineIntegrationErrors(primary,errors);if(error)throw error;
 }
}));
test("real database audit and journal failure roll back semantic binding accounts draft and state",{skip:!enabled},()=>scenario(async c=>{
 await confirmed(c);const existing=await c.prisma.glAccount.create({data:{workspaceId:c.workspaceId,code:"MY_CASH",name:"원래 현금",class:"asset",normalBalance:"debit"}});const input=funded();input.accounts[0]={...input.accounts[0],accountId:existing.id,consent:true};await expect(await c.save(input),200);const p=await expect(await c.preview(1),200);
 const state=await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}}),events=await c.prisma.auditLog.findMany({where:{workspaceId:c.workspaceId},orderBy:{id:"asc"}});assert.match(c.workspaceId,/^[a-zA-Z0-9_-]+$/);
 for(const table of ["JournalEntry","AuditLog"]){const name=`onboarding_fail_${table.toLowerCase()}_${c.suffix.replace(/[^a-zA-Z0-9]/g,"")}`;const condition=table==="AuditLog"?` AND NEW.action = 'ACCOUNTING_START_PREPARED'`:"";
 await c.prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."workspaceId" = '${c.workspaceId}'${condition} THEN RAISE EXCEPTION 'Injected onboarding failure'; END IF; RETURN NEW; END; $$`);
 try{await c.prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION "${name}"()`);try{const {applyOnboarding}=await import("./accounting-onboarding-server");await assert.rejects(()=>applyOnboarding(c.actor,payload(c,p)),e=>e instanceof Error&&e.message.includes("Injected onboarding failure"));}finally{await c.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${name}" ON "${table}"`);}}finally{await c.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${name}"()`);}
 assert.deepEqual(await c.prisma.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:c.workspaceId}}),state);assert.deepEqual(await c.prisma.glAccount.findUniqueOrThrow({where:{id:existing.id}}),existing);assert.equal(await c.prisma.glAccount.count({where:{workspaceId:c.workspaceId}}),1);assert.equal(await c.prisma.journalEntry.count({where:{workspaceId:c.workspaceId}}),0);assert.equal(await c.prisma.journalLine.count({where:{workspaceId:c.workspaceId}}),0);assert.deepEqual(await c.prisma.auditLog.findMany({where:{workspaceId:c.workspaceId},orderBy:{id:"asc"}}),events);
 }
}));
