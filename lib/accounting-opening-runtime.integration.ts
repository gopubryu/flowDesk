import assert from "node:assert/strict";
import test from "node:test";
import {withWorkspaceFixture,integrationRequest,integrationSession,type WorkspaceFixture,type IntegrationUser} from "./integration-fixture";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {cleanOpening,ledgerEvidence,openingForm,openingPath,openingState,seedOpening} from "./accounting-opening-test-fixtures";
import {FILE_LIMIT} from "./accounting-opening-csv";

const enabled=!!process.env.TEST_DATABASE_URL;
if(enabled){const url=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);assert.equal(process.env.INTEGRATION_TEST,"1");assert.ok(process.env.DATABASE_URL&&new URL(process.env.DATABASE_URL).href===url.href,"Application DB must be the isolated fixture DB");}
async function setup(f:WorkspaceFixture){
 const {prisma}=await import("./prisma"),{setIntegrationTestSession}=await import("./auth-guards");
 const {POST}=await import("../app/api/accounting/opening-csv/preview/route"),{GET}=await import("../app/api/accounting/ledger/trial-balance/route");
 const workspaceId=f.workspaceA.id;
 const as=(u:IntegrationUser|null)=>setIntegrationTestSession(u?integrationSession(u):null);
 const send=(form=openingForm(),ws=workspaceId,extra="")=>POST(integrationRequest(`${openingPath}?workspaceId=${ws}${extra}`,{method:"POST",body:form}));
 const ledger=async()=>ledgerEvidence(await GET(integrationRequest(`/api/accounting/ledger/trial-balance?workspaceId=${workspaceId}&from=2025-01-01&to=2025-01-31`)));
 return {prisma,workspaceId,as,send,ledger};
}
async function scenario(run:(ctx:Awaited<ReturnType<typeof setup>>,f:WorkspaceFixture)=>Promise<void>){
 const {prisma}=await import("./prisma"),{WorkspaceRole}=await import("@prisma/client");
 await withWorkspaceFixture(prisma,WorkspaceRole,async f=>{
  const c=await setup(f);let primary:unknown;
  try{await run(c,f);}catch(e){primary=e;}finally{c.as(null);await cleanOpening(prisma,[f.workspaceA.id,f.workspaceB.id],primary);}
 });
}
async function json(response:Response,status:number){
 assert.equal(response.status,status);assert.match(response.headers.get("cache-control")??"",/no-store/);return response.json();
}
test("opening CSV grantless ADMIN and OPERATOR get exact unsaved candidate and leave DB and ledger unchanged",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,ids=await seedOpening(prisma,workspaceId);
 c.as(f.admin);const before=await openingState(prisma,workspaceId),ledger=await c.ledger();
 assert.equal(before.grants.length,0);assert.equal(before.entries.length,2);assert.equal(ledger.totals.periodDebit,"70");assert.equal(ledger.openingCompleteness,"not_verified");
 for(const user of [f.admin,f.operator]){
  c.as(user);const r=await json(await c.send(),200);assert.equal(r.applicable,true);assert.equal(r.entryDate,"2025-01-01");assert.equal(r.asOfDate,"2024-12-31");
  assert.deepEqual(r.preview.candidateTotals,{debit:"15",credit:"15"});assert.deepEqual(r.preview.glTotals,{debit:"10",credit:"10"});
  assert.deepEqual(r.preview.openingLines.map((x:{accountId:string;vendorId:string|null;debit:string;credit:string})=>[x.accountId,x.vendorId,x.debit,x.credit]),[[ids.ar.id,ids.p.id,"0","15"],[ids.ar.id,ids.q.id,"5","0"],[ids.bank.id,null,"10","0"]]);
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await c.ledger(),ledger);
 }
}));
test("opening CSV denies unauthorized or unsupported state and invalid files without altering either workspace or ledger",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,foreign=f.workspaceB.id;
 await seedOpening(prisma,workspaceId);
 await prisma.glAccount.create({data:{workspaceId:foreign,code:"FOREIGN_ONLY",name:"Synthetic",class:"asset",normalBalance:"debit"}});
 await prisma.vendor.create({data:{workspaceId:foreign,code:"FOREIGN_VENDOR",name:"Synthetic",codeType:"비사업자(내국인)"}});
 c.as(f.admin);const initial=await openingState(prisma,workspaceId),foreignBefore=await openingState(prisma,foreign),initialLedger=await c.ledger();
 c.as(null);assert.ok((await json(await c.send(),401)).error);
 c.as(f.viewer);assert.ok((await json(await c.send(),403)).error);
 c.as(f.admin);assert.ok((await json(await c.send(openingForm(),foreign),403)).error);
 assert.ok((await json(await c.send(openingForm(),workspaceId,"&entryDate=2025-02-01"),400)).error);
 const tooBig=openingForm();tooBig.set("opening_gl",new Blob([new Uint8Array(FILE_LIMIT+1)]),"big.csv");
 assert.equal((await json(await c.send(tooBig),400)).errors[0].code,"TOO_LARGE");
 const wrong=await json(await c.send(openingForm({accounts_map:"X,hidden,AR,none\nY,hidden,FOREIGN_ONLY,none",opening_ar_ap:"FOREIGN_VENDOR,hidden,X,0,10,2024-12-31"})),200);
 assert.equal(wrong.applicable,false);assert.equal(wrong.preview,null);assert.doesNotMatch(JSON.stringify(wrong),/FOREIGN_ONLY|FOREIGN_VENDOR|hidden/);
 for(const code of ["UNKNOWN_ACCOUNT","UNKNOWN_VENDOR"])assert.ok(wrong.errors.some((e:{code:string})=>e.code===code));
 assert.deepEqual(await openingState(prisma,workspaceId),initial);assert.deepEqual(await c.ledger(),initialLedger);
 await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId:f.operator.id}},data:{isActive:false}});
 c.as(f.operator);assert.ok((await json(await c.send(),403)).error);c.as(f.admin);
 await prisma.accountingPeriod.create({data:{workspaceId,yearMonth:"2025-01",closedAt:new Date()}});
 const closedBefore=await openingState(prisma,workspaceId),closedLedger=await c.ledger();
 const closed=await json(await c.send(),200);assert.equal(closed.applicable,false);assert.equal(closed.preview,null);assert.ok(closed.errors.some((e:{code:string})=>e.code==="PERIOD_CLOSED"));
 assert.deepEqual(await openingState(prisma,workspaceId),closedBefore);assert.deepEqual(await c.ledger(),closedLedger);
 // Reopen the fixture so this exact input can pass except for the onboarding gate.
 await prisma.accountingPeriod.delete({where:{workspaceId_yearMonth:{workspaceId,yearMonth:"2025-01"}}});
 const controlBefore=await openingState(prisma,workspaceId),controlLedger=await c.ledger();
 assert.equal(controlBefore.onboarding?.status,"migration_required");
 assert.equal((await json(await c.send(),200)).applicable,true);
 assert.deepEqual(await openingState(prisma,workspaceId),controlBefore);assert.deepEqual(await c.ledger(),controlLedger);
 // The zero-no-journal prepared branch requires result metadata but no draft link.
 // Set it atomically with status and clear it when the next case leaves prepared.
 const noResult={outcome:null,templateVersion:null,preparedAt:null,appliedRequestKey:null,appliedPayloadDigest:null,draftEntryId:null};
 const preparedResult={...noResult,outcome:"zero_no_journal",templateVersion:"cash-funding-v1",
  preparedAt:new Date("2025-01-02T00:00:00Z"),appliedRequestKey:"opening-csv-prepared-fixture",appliedPayloadDigest:"a".repeat(64)};
 for(const status of ["review_required","prepared","collecting",null] as const){
  const result=status==="prepared"?preparedResult:noResult;
  if(status===null)await prisma.accountingOnboarding.delete({where:{workspaceId}});
  else await prisma.accountingOnboarding.update({where:{workspaceId},data:{status,...result}});
  const label=status??"missing onboarding row";
  const snapshot=async()=>({own:await openingState(prisma,workspaceId),foreign:await openingState(prisma,foreign),ledger:await c.ledger()});
  const before=await snapshot();assert.equal(before.own.onboarding?.status??null,status,label);
  const response=await c.send();assert.equal(response.status,409,label);
  assert.deepEqual(await json(response,409),{error:"이관 검토 상태에서만 CSV를 검증할 수 있습니다."},label);
  assert.deepEqual(await snapshot(),before,label);
 }
 assert.deepEqual(await openingState(prisma,foreign),foreignBefore);
}));
