import assert from "node:assert/strict";
import test from "node:test";
import {withWorkspaceFixture,integrationRequest,integrationSession,type WorkspaceFixture,type IntegrationUser} from "./integration-fixture";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {cleanOpening,ledgerEvidence,openingState} from "./accounting-opening-test-fixtures";
import {reconHeaders} from "./accounting-recon-preview";

// Written for the isolated GitHub Actions PostgreSQL service only. Not executed locally.
const enabled=!!process.env.TEST_DATABASE_URL;
if(enabled){assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);assert.equal(process.env.INTEGRATION_TEST,"1");}
const path="/api/accounting/recon-preview";
async function setup(f:WorkspaceFixture){
 const {prisma}=await import("./prisma"),{setIntegrationTestSession}=await import("./auth-guards");
 const {POST}=await import("../app/api/accounting/recon-preview/route"),{GET}=await import("../app/api/accounting/ledger/trial-balance/route");
 const workspaceId=f.workspaceA.id;
 const as=(u:IntegrationUser|null)=>setIntegrationTestSession(u?integrationSession(u):null);
 const form=(yearMonth:string,map:string[],gl:string[],sub:string[])=>{
  const x=new FormData(),file=(name:keyof typeof reconHeaders,rows:string[])=>x.set(name,new Blob([[reconHeaders[name].join(","),...rows].join("\n")]),`${name}.csv`);
  x.set("yearMonth",yearMonth);file("recon_map",map);file("recon_gl",gl);file("recon_ar_ap",sub);return x;
 };
 const send=(body:FormData,ws=workspaceId,extra="")=>POST(integrationRequest(`${path}?workspaceId=${ws}${extra}`,{method:"POST",body}));
 const ledger=async()=>ledgerEvidence(await GET(integrationRequest(`/api/accounting/ledger/trial-balance?workspaceId=${workspaceId}&from=2025-01-01&to=2025-02-28`)));
 return {prisma,workspaceId,as,form,send,ledger};
}
async function scenario(run:(c:Awaited<ReturnType<typeof setup>>,f:WorkspaceFixture)=>Promise<void>){
 const {prisma}=await import("./prisma"),{WorkspaceRole}=await import("@prisma/client");
 await withWorkspaceFixture(prisma,WorkspaceRole,async f=>{
  const c=await setup(f);let primary:unknown;
  try{await run(c,f);}catch(e){primary=e;}finally{c.as(null);await cleanOpening(prisma,[f.workspaceA.id,f.workspaceB.id],primary);}
 });
}
async function json(response:Response,status:number){assert.equal(response.status,status);assert.match(response.headers.get("cache-control")??"",/no-store/);return response.json();}
type Db=import("@prisma/client").PrismaClient;
// Raw SQL: matches how the existing opening scenarios touch OpeningBalanceSet.
async function lockSet(prisma:Db,workspaceId:string,journalEntryId:string,status:"locked"|"tentative",d:string){
 if(status==="locked")await prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy","lockedAt","lockedBy","lockReason","lockEvidenceRef","lockPayloadDigest","lockRequestDigest") VALUES (gen_random_uuid()::text,${workspaceId},'2024-12-31'::date,'locked',${journalEntryId},'fixture',now(),'fixture','fixture','fixture',${d},${d})`;
 else await prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES (gen_random_uuid()::text,${workspaceId},'2024-12-31'::date,'tentative',${journalEntryId},'fixture')`;
}
async function seed(c:Awaited<ReturnType<typeof setup>>,status:"locked"|"tentative"|null){
 const {prisma,workspaceId}=c;
 await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}});
 const ar=await prisma.glAccount.create({data:{workspaceId,code:"RAR",name:"대사 채권",class:"asset",normalBalance:"debit",partnerRequired:true}});
 const bank=await prisma.glAccount.create({data:{workspaceId,code:"RBANK",name:"대사 예금",class:"asset",normalBalance:"debit"}});
 const owner=await prisma.glAccount.create({data:{workspaceId,code:"ROWNER",name:"대사 투입",class:"equity",normalBalance:"credit"}});
 const p=await prisma.vendor.create({data:{workspaceId,code:"RP",name:"대사 거래처",codeType:"비사업자(내국인)"}});
 const entry=(date:string,source:string,lines:[string,string|null,string,string][])=>prisma.journalEntry.create({data:{workspaceId,status:"posted",source,entryDate:new Date(date),processedAt:new Date(),lines:{create:lines.map(([accountId,vendorId,debit,credit],position)=>({accountId,vendorId,debit,credit,position}))}}});
 const opening=await entry("2025-01-01","opening",[[bank.id,null,"100","0"],[ar.id,p.id,"50","0"],[owner.id,null,"0","150"]]);
 await entry("2025-02-10","manual",[[bank.id,null,"20","0"],[owner.id,null,"0","20"]]);
 if(status){
  const d="a".repeat(64);await lockSet(prisma,workspaceId,opening.id,status,d);
 }
 const map=[`account,B,${bank.id}`,`account,A,${ar.id}`,`account,O,${owner.id}`,`partner,P,${p.id}`];
 return {ar,bank,owner,p,map};
}
const JAN_GL=["B,0,0,100,0,100,0","A,0,0,50,0,50,0","O,0,0,0,150,0,150"],JAN_SUB=["A,P,0,0,50,0,50,0"];
const FEB_GL=["B,100,0,20,0,120,0","A,50,0,0,0,50,0","O,0,150,0,20,0,170"],FEB_SUB=["A,P,50,0,0,0,50,0"];
test("recon preview compares exact opening/turnover/closing from posted lines without any write",{skip:!enabled},()=>scenario(async(c,f)=>{
 const s=await seed(c,"locked");c.as(f.admin);
 const before=await openingState(c.prisma as never,c.workspaceId),ledger=await c.ledger();
 for(const user of [f.admin,f.operator]){
  c.as(user);
  const jan=await json(await c.send(c.form("2025-01",s.map,JAN_GL,JAN_SUB)),200);
  assert.deepEqual([jan.rows,jan.consistency,jan.matchedCount,jan.unresolvedCount,jan.persisted,jan.truncated],[[],[],4,0,false,false]);
  assert.equal(jan.taxReviewStatus,"not_reviewed");assert.equal(jan.openingCompleteness,"not_verified");assert.equal(jan.reconciliationComplete,false);assert.equal("taxReviewCount" in jan,false);
  const feb=await json(await c.send(c.form("2025-02",s.map,FEB_GL,FEB_SUB)),200);
  assert.deepEqual([feb.rows,feb.consistency,feb.matchedCount],[[],[],4]);
 }
 // opening is in January turnover only, then in February opening only (never both)
 const dup=await json(await c.send(c.form("2025-02",s.map,["B,0,0,120,0,120,0","A,0,0,50,0,50,0","O,0,0,0,170,0,170"],["A,P,0,0,50,0,50,0"])),200);
 assert.ok(dup.rows.length>=3&&dup.rows.every((x:{codes:string[]})=>x.codes.includes("OPENING_MISMATCH")));
 // same net, different turnover
 const turn=await json(await c.send(c.form("2025-01",s.map,["B,0,0,150,50,100,0",...JAN_GL.slice(1)],JAN_SUB)),200);
 assert.deepEqual(turn.rows.map((x:{accountCode:string;codes:string[]})=>[x.accountCode,x.codes]),[["RBANK",["PERIOD_DEBIT_MISMATCH","PERIOD_CREDIT_MISMATCH","TURNOVER_MISMATCH"]]]);
 // February AR has zero turnover but a nonzero balance: a missing external row is still found
 const miss=await json(await c.send(c.form("2025-02",s.map,FEB_GL.filter(x=>!x.startsWith("A,")),FEB_SUB)),200);
 assert.ok(miss.rows.some((x:{scope:string;accountCode:string;codes:string[]})=>x.scope==="gl"&&x.accountCode==="RAR"&&x.codes.includes("MISSING_EXTERNAL")));
 // external equation failure
 const eq=await json(await c.send(c.form("2025-01",s.map,["B,0,0,100,0,99,0",...JAN_GL.slice(1)],JAN_SUB)),200);
 assert.ok(eq.rows[0].codes.includes("EXTERNAL_EQUATION"));
 assert.deepEqual(await openingState(c.prisma as never,c.workspaceId),before);assert.deepEqual(await c.ledger(),ledger);
}));
test("recon preview denies unauthorized, unmapped, foreign and ineligible requests with no write",{skip:!enabled},()=>scenario(async(c,f)=>{
 const s=await seed(c,"tentative");c.as(f.admin);
 const before=await openingState(c.prisma as never,c.workspaceId),good=()=>c.form("2025-01",s.map,JAN_GL,JAN_SUB);
 const err=async(r:Response,status:number,code?:string)=>{const b=await json(r,status);if(code)assert.equal(b.errors[0].code,code);return b;};
 await err(await c.send(good()),409,"NOT_ELIGIBLE");
 await c.prisma.$executeRaw`DELETE FROM "OpeningBalanceSet" WHERE "workspaceId"=${c.workspaceId}`;
 await err(await c.send(good()),409,"NOT_ELIGIBLE");
 // locked set restores eligibility for the remaining checks
 const e=await c.prisma.journalEntry.findFirstOrThrow({where:{workspaceId:c.workspaceId,source:"opening"}}),d="a".repeat(64);
 await lockSet(c.prisma,c.workspaceId,e.id,"locked",d);
 c.as(f.viewer);assert.match((await json(await c.send(good()),403)).error,/ADMIN/);
 c.as(null);await json(await c.send(good()),401);
 c.as(f.admin);
 await json(await c.send(good(),f.workspaceB.id),403);
 await json(await c.send(good(),c.workspaceId,"&yearMonth=2025-01"),400);
 const foreign=await c.prisma.glAccount.create({data:{workspaceId:f.workspaceB.id,code:"RFOREIGN",name:"타 사업공간",class:"asset",normalBalance:"debit"}});
 await err(await c.send(c.form("2025-01",[...s.map.slice(1),`account,B,${foreign.id}`],JAN_GL,JAN_SUB)),400,"UNKNOWN_ACCOUNT");
 await err(await c.send(c.form("2025-01",s.map,["Z,0,0,0,0,0,0",...JAN_GL],JAN_SUB)),400,"UNMAPPED_ACCOUNT_KEY");
 await err(await c.send(c.form("2025-01",[...s.map,`account,B2,${s.bank.id}`],JAN_GL,JAN_SUB)),400,"ALIAS_DUPLICATE_TARGET");
 await err(await c.send(c.form("2025-01",s.map,JAN_GL,["B,P,0,0,0,0,0,0"])),400,"NOT_PARTNER_ACCOUNT");
 await err(await c.send(c.form("2025-01",s.map,[...JAN_GL,"B,0,0,0,0,0,0"],JAN_SUB)),400,"DUP_ROW");
 await err(await c.send(c.form("2025-01",s.map,["B,,0,0,0,0,0",...JAN_GL.slice(1)],JAN_SUB)),400,"INVALID_AMOUNT");
 await err(await c.send(c.form("2099-01",s.map,JAN_GL,JAN_SUB)),400,"MONTH_OUT_OF_RANGE");
 const after=await openingState(c.prisma as never,c.workspaceId);
 assert.deepEqual(after.entries,before.entries);assert.deepEqual(after.audit,before.audit);assert.deepEqual(after.accounts,before.accounts);
}));
