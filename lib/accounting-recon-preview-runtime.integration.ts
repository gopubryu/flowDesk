import assert from "node:assert/strict";
import test from "node:test";
import {withWorkspaceFixture,integrationRequest,integrationSession,type WorkspaceFixture,type IntegrationUser} from "./integration-fixture";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {cleanOpening,ledgerEvidence,openingState,seedOpening} from "./accounting-opening-test-fixtures";
import {reconHeaders} from "./accounting-recon-preview";
import {previewRecon} from "./accounting-recon-preview-server";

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
 // The trial-balance API rejects from<booksStartDate (400), so a scenario that moves the books start passes its own from; before/after comparisons use the same range.
 const ledger=async(from="2025-01-01")=>ledgerEvidence(await GET(integrationRequest(`/api/accounting/ledger/trial-balance?workspaceId=${workspaceId}&from=${from}&to=2025-02-28`)));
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
async function lockSet(prisma:Db,workspaceId:string,journalEntryId:string,status:"locked"|"tentative",d:string,asOf="2024-12-31"){
 if(status==="locked")await prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy","lockedAt","lockedBy","lockReason","lockEvidenceRef","lockPayloadDigest","lockRequestDigest") VALUES (gen_random_uuid()::text,${workspaceId},${asOf}::date,'locked',${journalEntryId},'fixture',now(),'fixture','fixture','fixture',${d},${d})`;
 else await prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES (gen_random_uuid()::text,${workspaceId},${asOf}::date,'tentative',${journalEntryId},'fixture')`;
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
  assert.deepEqual([jan.rows,jan.consistency,jan.unverifiable,jan.matchedCount,jan.differenceCount,jan.unverifiableCount,jan.persisted,jan.truncated],[[],[],[],4,0,0,false,false]);assert.equal("unresolvedCount" in jan,false);
  assert.equal(jan.taxReviewStatus,"not_reviewed");assert.equal(jan.openingCompleteness,"not_verified");assert.equal(jan.reconciliationComplete,false);assert.equal("taxReviewCount" in jan,false);
  const feb=await json(await c.send(c.form("2025-02",s.map,FEB_GL,FEB_SUB)),200);
  assert.deepEqual([feb.rows,feb.consistency,feb.unverifiable,feb.matchedCount],[[],[],[],4]);
 }
 // opening is in January turnover only, then in February opening only (never both)
 const dup=await json(await c.send(c.form("2025-02",s.map,["B,0,0,120,0,120,0","A,0,0,50,0,50,0","O,0,0,0,170,0,170"],["A,P,0,0,50,0,50,0"])),200);
 assert.ok(dup.rows.length>=3&&dup.rows.every((x:{codes:string[]})=>x.codes.includes("OPENING_MISMATCH")));
 // same net, different turnover
 const turn=await json(await c.send(c.form("2025-01",s.map,["B,0,0,150,50,100,0",...JAN_GL.slice(1)],JAN_SUB)),200);
 assert.deepEqual(turn.rows.map((x:{accountCode:string;codes:string[]})=>[x.accountCode,x.codes]),[["RBANK",["PERIOD_DEBIT_MISMATCH","PERIOD_CREDIT_MISMATCH","TURNOVER_MISMATCH"]]]);
 // February AR has zero turnover but a nonzero balance: a missing external row is still found
 const miss=await json(await c.send(c.form("2025-02",s.map,FEB_GL.filter(x=>!x.startsWith("A,")),FEB_SUB)),200);
 assert.equal(miss.rows.some((x:{accountCode:string})=>x.accountCode==="RAR"),false);
 assert.deepEqual(miss.unverifiable.filter((u:{accountCode:string})=>u.accountCode==="RAR").map((u:{code:string})=>u.code),["GL_NOT_PROVIDED"]);assert.equal(miss.differenceCount,0);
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
 await bothWorkspaces(c,f);
 const foreign=await c.prisma.glAccount.create({data:{workspaceId:f.workspaceB.id,code:"RFOREIGN",name:"타 사업공간",class:"asset",normalBalance:"debit"}});
 const lockedBefore=await wsState(c,[f.workspaceA.id,f.workspaceB.id]);
 await err(await c.send(c.form("2025-01",[...s.map.slice(1),`account,B,${foreign.id}`],JAN_GL,JAN_SUB)),400,"UNKNOWN_ACCOUNT");
 await err(await c.send(c.form("2025-01",s.map,["Z,0,0,0,0,0,0",...JAN_GL],JAN_SUB)),400,"UNMAPPED_ACCOUNT_KEY");
 await err(await c.send(c.form("2025-01",[...s.map,`account,B2,${s.bank.id}`],JAN_GL,JAN_SUB)),400,"ALIAS_DUPLICATE_TARGET");
 await err(await c.send(c.form("2025-01",s.map,JAN_GL,["B,P,0,0,0,0,0,0"])),400,"NOT_PARTNER_ACCOUNT");
 await err(await c.send(c.form("2025-01",s.map,[...JAN_GL,"B,0,0,0,0,0,0"],JAN_SUB)),400,"DUP_ROW");
 await err(await c.send(c.form("2025-01",s.map,["B,,0,0,0,0,0",...JAN_GL.slice(1)],JAN_SUB)),400,"INVALID_AMOUNT");
 await err(await c.send(c.form("2099-01",s.map,JAN_GL,JAN_SUB)),400,"MONTH_OUT_OF_RANGE");
 assert.deepEqual(await wsState(c,[f.workspaceA.id,f.workspaceB.id]),lockedBefore);
}));

// ---- QA correction scenarios (isolated PostgreSQL in GitHub Actions only; never run locally) ----
// Meaningful data in BOTH workspaces. A: its locked set gets a draft really linked to it (openingSetId). B: onboarding, accounts, vendors, posted+draft entries, a posted opening entry dated on its books start, a locked set on that entry and a linked draft. Must be called after A holds an active set.
async function linkedDraft(c:Awaited<ReturnType<typeof setup>>,workspaceId:string){
 const d="b".repeat(64);
 await c.prisma.$executeRaw`INSERT INTO "OpeningCsvDraft" ("workspaceId","openingSetId","revision","asOfDate","entryDate","payload","payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt") VALUES (${workspaceId},(SELECT id FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND status IN ('locked','tentative')),1,'2024-12-31'::date,'2025-01-01'::date,'[]'::jsonb,${d},${d},${d},2,10,10,'fixture','fixture',now())`;
}
async function bothWorkspaces(c:Awaited<ReturnType<typeof setup>>,f:WorkspaceFixture){
 const {prisma}=c,b=f.workspaceB.id;
 await seedOpening(prisma as never,b);
 const [bank,owner]=await Promise.all([prisma.glAccount.findFirstOrThrow({where:{workspaceId:b,code:"BANK"}}),prisma.glAccount.findFirstOrThrow({where:{workspaceId:b,code:"OWNER"}})]);
 const opening=await prisma.journalEntry.create({data:{workspaceId:b,status:"posted",source:"opening",entryDate:new Date("2025-01-01"),processedAt:new Date(),lines:{create:[{accountId:bank.id,debit:"90",credit:"0",position:0},{accountId:owner.id,debit:"0",credit:"90",position:1}]}}});
 await lockSet(prisma,b,opening.id,"locked","c".repeat(64));
 await linkedDraft(c,c.workspaceId);await linkedDraft(c,b);
}
async function wsState(c:Awaited<ReturnType<typeof setup>>,ids:string[]){
 const {prisma}=c,out:Record<string,unknown>={};
 for(const id of ids)out[id]={
  state:await openingState(prisma as never,id),
  sets:await prisma.$queryRaw`SELECT to_jsonb(s) AS j FROM "OpeningBalanceSet" s WHERE s."workspaceId"=${id} ORDER BY s.id`,
  drafts:await prisma.$queryRaw`SELECT to_jsonb(d) AS j FROM "OpeningCsvDraft" d WHERE d."workspaceId"=${id} ORDER BY d."workspaceId"`,
 };
 return out;
}
test("recon preview reads one RepeatableRead snapshot through the product wrapper: a commit between the two aggregate reads is invisible, a new snapshot sees exactly it",{skip:!enabled},()=>scenario(async(c,f)=>{
 const s=await seed(c,"locked");c.as(f.admin);await bothWorkspaces(c,f);
 const enc=(n:keyof typeof reconHeaders,rows:string[])=>new TextEncoder().encode([reconHeaders[n].join(","),...rows].join("\n"));
 const input={yearMonth:"2025-01",files:{recon_map:enc("recon_map",s.map),recon_gl:enc("recon_gl",JAN_GL),recon_ar_ap:enc("recon_ar_ap",JAN_SUB)}};
 const ids=[f.workspaceA.id,f.workspaceB.id],before=await wsState(c,ids);
 const seen:{ro:unknown;iso:unknown}={ro:null,iso:null};let committed=false;
 // previewRecon is the real product wrapper (withLedgerSnapshot + member check). The hook only runs a separate-connection commit and reads session settings.
 const inside=await previewRecon({workspaceId:c.workspaceId,userId:f.admin.id},input,new Date("2030-01-01T00:00:00Z"),{afterGl:async tx=>{
  const [ro]=await tx.$queryRaw<{v:string}[]>`SELECT current_setting('transaction_read_only') AS v`,[iso]=await tx.$queryRaw<{v:string}[]>`SELECT current_setting('transaction_isolation') AS v`;
  seen.ro=ro.v;seen.iso=iso.v;
  await c.prisma.journalEntry.create({data:{workspaceId:c.workspaceId,status:"posted",source:"manual",entryDate:new Date("2025-01-20"),processedAt:new Date(),lines:{create:[{accountId:s.ar.id,vendorId:s.p.id,debit:"7",credit:"0",position:0},{accountId:s.owner.id,debit:"0",credit:"7",position:1}]}}});
  committed=true;
 }});
 assert.equal(committed,true);assert.deepEqual(seen,{ro:"on",iso:"repeatable read"});
 assert.deepEqual([inside.rows,inside.consistency,inside.unverifiable,inside.differenceCount,inside.unverifiableCount],[[],[],[],0,0],"the interleaved commit must not be visible inside the snapshot");
 const after=await json(await c.send(c.form("2025-01",s.map,JAN_GL,JAN_SUB)),200);
 // exactly the committed 7: AR debit 57 vs 50, owner credit 157 vs 150 and the AR/vendor detail row
 assert.deepEqual(after.rows.map((x:{scope:string;accountCode:string;codes:string[]})=>[x.scope,x.accountCode,x.codes]),[
  ["gl","RAR",["PERIOD_DEBIT_MISMATCH","CLOSING_MISMATCH"]],["gl","ROWNER",["PERIOD_CREDIT_MISMATCH","CLOSING_MISMATCH"]],["partner","RAR",["PERIOD_DEBIT_MISMATCH","CLOSING_MISMATCH"]]]);
 assert.deepEqual([after.differenceCount,after.unverifiableCount],[3,0]);
 const rar=after.rows.find((x:{scope:string;accountCode:string})=>x.scope==="gl"&&x.accountCode==="RAR");assert.deepEqual([rar.internal.periodDebit,rar.external.periodDebit],["57","50"]);
 const mine=await wsState(c,[f.workspaceB.id]);assert.deepEqual(mine[f.workspaceB.id],before[f.workspaceB.id],"the other workspace is untouched");
}));
test("recon preview month boundaries, mid-month books start, zero closing and no write in either workspace",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c;
 await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-16")}});
 const mk=(code:string,cls:"asset"|"equity",nb:"debit"|"credit")=>prisma.glAccount.create({data:{workspaceId,code,name:code,class:cls,normalBalance:nb}});
 const bank=await mk("MBANK","asset","debit"),owner=await mk("MOWNER","equity","credit"),tmp=await mk("MTMP","asset","debit");
 const entry=(date:string,source:string,lines:[string,string,string][])=>prisma.journalEntry.create({data:{workspaceId,status:"posted",source,entryDate:new Date(date),processedAt:new Date(),lines:{create:lines.map(([accountId,debit,credit],position)=>({accountId,debit,credit,position}))}}});
 await entry("2024-12-20","manual",[[bank.id,"999","0"],[owner.id,"0","999"]]); // before books start: must never be included
 const opening=await entry("2025-01-16","opening",[[bank.id,"100","0"],[owner.id,"0","100"]]);
 await lockSet(prisma,workspaceId,opening.id,"locked","a".repeat(64),"2025-01-15");
 await entry("2025-01-31","manual",[[bank.id,"20","0"],[owner.id,"0","20"]]);
 await entry("2025-01-31","manual",[[tmp.id,"5","0"],[owner.id,"0","5"]]);
 await entry("2025-02-01","manual",[[owner.id,"5","0"],[tmp.id,"0","5"]]);
 const map=[`account,B,${bank.id}`,`account,O,${owner.id}`,`account,T,${tmp.id}`];
 const JAN=["B,0,0,120,0,120,0","O,0,0,0,125,0,125","T,0,0,5,0,5,0"],FEB=["B,120,0,0,0,120,0","O,0,125,5,0,0,120","T,5,0,0,5,0,0"];
 c.as(f.admin);
 await bothWorkspaces(c,f);
 // books start is 2025-01-16 here: the ledger evidence covers the whole booked range from the books start to the end of February
 const ids=[f.workspaceA.id,f.workspaceB.id],before=await wsState(c,ids),ledger=await c.ledger("2025-01-16");
 const jan=await json(await c.send(c.form("2025-01",map,JAN,[])),200);
 assert.deepEqual([jan.rows,jan.differenceCount,jan.unverifiableCount,jan.matchedCount],[[],0,0,3]);
 const feb=await json(await c.send(c.form("2025-02",map,FEB,[])),200);
 assert.deepEqual([feb.rows,feb.differenceCount,feb.matchedCount],[[],0,3]);
 // closing is 0 for MTMP in February yet it moved: omitting its external row is detected, a true external zero is not "missing"
 const miss=await json(await c.send(c.form("2025-02",map,FEB.filter(x=>!x.startsWith("T,")),[])),200);
 assert.deepEqual([miss.rows,miss.differenceCount],[[],0]);assert.deepEqual(miss.unverifiable.map((u:{accountCode:string;code:string})=>[u.accountCode,u.code]),[["MTMP","GL_NOT_PROVIDED"]]);
 const zero=await json(await c.send(c.form("2025-02",map,[...FEB.filter(x=>!x.startsWith("T,")),"T,0,0,0,0,0,0"],[])),200);
 assert.ok(zero.rows.some((x:{accountCode:string;codes:string[]})=>x.accountCode==="MTMP"&&x.codes.includes("OPENING_MISMATCH")));
 // a month ending before books start, and ineligibility ahead of month validation
 await json(await c.send(c.form("2024-12",map,JAN,[])),400);
 assert.deepEqual(await wsState(c,ids),before);assert.deepEqual(await c.ledger("2025-01-16"),ledger);
 // CHECK-valid unlock: a non-locked set must have every lock metadata column NULL.
 await c.prisma.$executeRaw`UPDATE "OpeningBalanceSet" SET status='tentative',"lockedAt"=NULL,"lockedBy"=NULL,"lockReason"=NULL,"lockEvidenceRef"=NULL,"lockPayloadDigest"=NULL,"lockRequestDigest"=NULL WHERE "workspaceId"=${workspaceId}`;
 const bad=await json(await c.send(c.form("not-a-month",map,JAN,[])),409);assert.equal(bad.errors[0].code,"NOT_ELIGIBLE");
}));
test("recon preview rejects more than 5000 unique comparison keys as a whole and accepts exactly 5000",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,s=await seed(c,"locked");c.as(f.admin);
 // seed gives 3 active GL accounts + 1 detail key; the added accounts make exactly 5000 unique comparison keys, then 5001.
 const extra=async(from:number,to:number)=>{
  const accounts=Array.from({length:to-from},(_,i)=>({workspaceId,code:`CAP${from+i}`,name:`cap${from+i}`,class:"asset" as const,normalBalance:"debit" as const}));
  await prisma.glAccount.createMany({data:accounts});
  const created=await prisma.glAccount.findMany({where:{workspaceId,code:{in:accounts.map(a=>a.code)}},select:{id:true}});
  for(let i=0;i<created.length;i+=500){const chunk=created.slice(i,i+500);
   await prisma.journalEntry.create({data:{workspaceId,status:"posted",source:"manual",entryDate:new Date("2025-01-10"),processedAt:new Date(),lines:{create:[...chunk.map((a,position)=>({accountId:a.id,debit:"1",credit:"0",position})),{accountId:s.owner.id,debit:"0",credit:String(chunk.length),position:chunk.length}]}}});}
 };
 await extra(0,4996);
 const ok=await json(await c.send(c.form("2025-01",s.map,JAN_GL,JAN_SUB)),200);
 assert.equal(ok.truncated,false);assert.deepEqual([ok.unverifiableCount,ok.rows.length],[4996,1]);// 4996 external-less accounts, plus the owner credit mismatch
 await extra(4996,4997);
 const over=await c.send(c.form("2025-01",s.map,JAN_GL,JAN_SUB));
 const body=await json(over,400);assert.equal(body.errors[0].code,"TOO_MANY_ACCOUNTS");assert.equal("rows" in body,false);
}));
test("recon preview does not count groups that netted out before the month and accepts them without truncation",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,s=await seed(c,"locked");c.as(f.admin);
 // 5001 accounts whose January debit and credit cancel exactly: no opening net and no February turnover, so no comparison key.
 const total=5001,accounts=Array.from({length:total},(_,i)=>({workspaceId,code:`NET${i}`,name:`net${i}`,class:"asset" as const,normalBalance:"debit" as const}));
 await prisma.glAccount.createMany({data:accounts});
 const created=await prisma.glAccount.findMany({where:{workspaceId,code:{startsWith:"NET"}},select:{id:true}});
 for(let i=0;i<created.length;i+=250){const chunk=created.slice(i,i+250);
  await prisma.journalEntry.create({data:{workspaceId,status:"posted",source:"manual",entryDate:new Date("2025-01-15"),processedAt:new Date(),lines:{create:chunk.flatMap((a,k)=>[{accountId:a.id,debit:"1",credit:"0",position:2*k},{accountId:a.id,debit:"0",credit:"1",position:2*k+1}])}}});}
 const ok=await json(await c.send(c.form("2025-02",s.map,FEB_GL,FEB_SUB)),200);
 assert.deepEqual([ok.rows,ok.consistency,ok.unverifiable,ok.differenceCount,ok.unverifiableCount,ok.matchedCount,ok.truncated],[[],[],[],0,0,4,false]);
}));
test("recon preview requires a locked set linked to a posted opening entry dated on the books start, for every role and an inactive member",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,s=await seed(c,"locked");await bothWorkspaces(c,f);
 const ids=[f.workspaceA.id,f.workspaceB.id],good=()=>c.form("2025-01",s.map,JAN_GL,JAN_SUB);
 const entry=(date:string,source:string,status:"posted"|"draft")=>prisma.journalEntry.create({data:{workspaceId,status,source,entryDate:new Date(date),processedAt:status==="posted"?new Date():null,lines:{create:[{accountId:s.bank.id,debit:"10",credit:"0",position:0},{accountId:s.owner.id,debit:"0",credit:"10",position:1}]}}});
 const relink=async(entryId:string,asOf:string)=>{await prisma.$executeRaw`DELETE FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId}`;await prisma.$executeRaw`DELETE FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId}`;await lockSet(prisma,workspaceId,entryId,"locked","a".repeat(64),asOf);await linkedDraft(c,workspaceId);};
 const baseline=await wsState(c,[f.workspaceB.id]);
 const extras=[await entry("2025-01-01","manual","posted"),await entry("2025-01-02","opening","posted"),await entry("2025-01-01","opening","draft"),await entry("2025-01-01","opening","posted")];
 for(const user of [f.admin,f.operator]){
  c.as(user);
  for(const [label,e,asOf] of [["source not opening",extras[0],"2024-12-31"],["entry date after books start",extras[1],"2024-12-31"],["entry not posted",extras[2],"2024-12-31"],["asOf is not the day before books start",extras[3],"2024-12-30"]] as const){
   await relink(e.id,asOf);
   const body=await json(await c.send(good()),409);assert.equal(body.errors[0].code,"NOT_ELIGIBLE",label);
   // eligibility is decided before the month and the CSV content
   assert.equal((await json(await c.send(c.form("not-a-month",s.map,JAN_GL,JAN_SUB)),409)).errors[0].code,"NOT_ELIGIBLE",label);
  }
 }
 assert.deepEqual((await wsState(c,[f.workspaceB.id]))[f.workspaceB.id],baseline[f.workspaceB.id]);
 // the real opening entry restores eligibility
 const opening=await prisma.journalEntry.findFirstOrThrow({where:{workspaceId,source:"opening",status:"posted",entryDate:new Date("2025-01-01"),lines:{some:{accountId:s.ar.id}}}});
 await relink(opening.id,"2024-12-31");
 // the four ineligible fixtures are balanced posted/draft entries that would otherwise change January figures
 await prisma.journalEntry.deleteMany({where:{id:{in:extras.map(x=>x.id)}}});
 const before=await wsState(c,ids);
 for(const user of [f.admin,f.operator]){c.as(user);const ok=await json(await c.send(good()),200);assert.deepEqual([ok.rows,ok.differenceCount,ok.unverifiableCount],[[],0,0]);}
 // an inactive member is refused and nothing changes
 await prisma.workspaceMember.updateMany({where:{workspaceId,userId:f.operator.id},data:{isActive:false}});
 try{c.as(f.operator);await json(await c.send(good()),403);}finally{await prisma.workspaceMember.updateMany({where:{workspaceId,userId:f.operator.id},data:{isActive:true}});}
 assert.deepEqual(await wsState(c,ids),before);
}));
test("recon preview keeps null-vendor diagnostic groups out of the vendor-key cap and reports one unassigned diagnosis per account",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,s=await seed(c,"locked");c.as(f.admin);await bothWorkspaces(c,f);
 // 2501 partnerRequired accounts: January has +1 on a named vendor and -1 on no vendor, so GL nets to 0 while the sub read sees 2501 vendor groups and 2501 null groups (5002 raw groups, 2501 unique vendor keys).
 const n=2501;
 await prisma.glAccount.createMany({data:Array.from({length:n},(_,i)=>({workspaceId,code:`NUL${i}`,name:`nul${i}`,class:"asset" as const,normalBalance:"debit" as const,partnerRequired:true}))});
 const created=await prisma.glAccount.findMany({where:{workspaceId,code:{startsWith:"NUL"}},select:{id:true}});
 for(let i=0;i<created.length;i+=250){const chunk=created.slice(i,i+250);
  await prisma.journalEntry.create({data:{workspaceId,status:"posted",source:"manual",entryDate:new Date("2025-01-15"),processedAt:new Date(),lines:{create:chunk.flatMap((a,k)=>[{accountId:a.id,vendorId:s.p.id,debit:"1",credit:"0",position:2*k},{accountId:a.id,debit:"0",credit:"1",position:2*k+1}])}}});}
 const ids=[f.workspaceA.id,f.workspaceB.id],before=await wsState(c,ids);
 const ok=await json(await c.send(c.form("2025-02",s.map,FEB_GL,FEB_SUB)),200);
 assert.equal(ok.truncated,false);assert.equal(ok.differenceCount,0);
 const un=ok.unverifiable.filter((u:{code:string})=>u.code==="INTERNAL_PARTNER_UNASSIGNED");
 assert.equal(un.length,n,"one diagnosis per account, not one per vendor");
 assert.ok(un.every((u:{partners:unknown[]})=>Array.isArray(u.partners)));
 assert.deepEqual(ok.countUnits,{matchedCount:"비교키 일치 수",differenceCount:"금액·등식 차이 항목 수",unverifiableCount:"자료누락·미지정 진단 수"});
 assert.deepEqual(await wsState(c,ids),before);
}));
