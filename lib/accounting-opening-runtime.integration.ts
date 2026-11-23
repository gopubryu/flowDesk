import assert from "node:assert/strict";
import test from "node:test";
import {withWorkspaceFixture,integrationRequest,integrationSession,type WorkspaceFixture,type IntegrationUser} from "./integration-fixture";
import {assertSafeIntegrationDatabase} from "./test-db-safety";
import {cleanOpening,ledgerEvidence,openingForm,openingPath,openingState,seedOpening} from "./accounting-opening-test-fixtures";
import {FILE_LIMIT} from "./accounting-opening-csv";
import {digest as canonicalDigest,type DraftLine} from "./accounting-opening-draft";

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

const draftPath="/api/accounting/opening-csv/draft";
async function draftSetup(c:Awaited<ReturnType<typeof setup>>){
 const {GET,POST}=await import("../app/api/accounting/opening-csv/draft/route");
 const {prisma,workspaceId}=c,ids=await seedOpening(prisma,workspaceId);
 await prisma.journalEntry.deleteMany({where:{workspaceId,status:"posted"}});
 const request=(ws:string,form?:FormData)=>integrationRequest(`${draftPath}?workspaceId=${ws}`,form?{method:"POST",body:form}:undefined);
 const preview=async(form=openingForm())=>(await json(await c.send(form),200)).previewDigest as string;
 const save=(digest:string,revision:number,form=openingForm(),ws=workspaceId)=>{form.set("previewDigest",digest);form.set("expectedRevision",String(revision));return POST(request(ws,form));};
 const get=(ws=workspaceId)=>GET(request(ws));
 return {ids,preview,save,get,POST,request};
}
test("opening draft CAS and real database audit failures leave no partial write",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c;c.as(f.operator);const d=await draftSetup(c);
 const initial=await openingState(prisma,workspaceId),ledger=await c.ledger();assert.equal(initial.grants.length,0);
 assert.equal((await json(await d.get(),200)).revision,0);
 const hash=await d.preview();assert.match(hash,/^[a-f0-9]{64}$/);
 assert.equal((await json(await d.POST(d.request(workspaceId,openingForm())),400)).error.length>0,true);
 const name="opening_draft_fail_"+f.suffix.replace(/[^a-z0-9]/g,"");assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
 async function failAudit(revision:number){
  const before=await openingState(prisma,workspaceId),row=await json(await d.get(),200);
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."workspaceId" = '${workspaceId}' AND NEW.action = 'OPENING_CSV_DRAFT_SAVED' THEN RAISE EXCEPTION 'Opening draft test audit failure'; END IF; RETURN NEW; END; $$`);
  try{await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${name}"()`);
   try{assert.equal((await json(await d.save(hash,revision),500)).error,"초안을 처리하지 못했습니다.");}
   finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${name}" ON "AuditLog"`);}
  }finally{await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${name}"()`);}
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await json(await d.get(),200),row);
 }
 await failAudit(0);
 const first=await json(await d.save(hash,0),200);assert.equal(first.revision,1);assert.deepEqual(await json(await d.get(),200),first);
 await failAudit(1);
 assert.equal(process.env.CI,"true","lock observation requires disposable CI PostgreSQL");
 const {PrismaClient}=await import("@prisma/client"),observerUrl=new URL(process.env.TEST_DATABASE_URL!);observerUrl.searchParams.set("connection_limit","1");
 const observer=new PrismaClient({datasources:{db:{url:observerUrl.href}}});
 const held=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const holder=prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT "workspaceId" FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId} FOR UPDATE`;held.resolve();await release.promise;},{timeout:20000});
 let requests:Promise<Response>[]=[];
 try{
  await Promise.race([held.promise,holder.then(()=>{throw new Error("Opening draft lock holder finished early");})]);
  requests=[d.save(hash,1),d.save(hash,1)];void Promise.allSettled(requests);
  const until=Date.now()+10000;let waiting=BigInt(0);
  while(Date.now()<until){
   const [r]=await observer.$queryRaw<{count:bigint}[]>`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE "OpeningCsvDraft" SET%'`;
   waiting=r.count;if(waiting>=BigInt(2))break;await new Promise(r=>setTimeout(r,25));
  }
  assert.equal(waiting,BigInt(2),"both writers must reach the locked CAS before release");
 }finally{release.resolve();await Promise.allSettled([holder,...requests]);await observer.$disconnect();}
 await holder;const responses=await Promise.all(requests);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 for(const r of responses)if(r.ok)assert.equal((await json(r,200)).revision,2);else assert.equal((await json(r,409)).code,"STALE_REVISION");
 assert.equal((await json(await d.save(hash,0),409)).code,"STALE_REVISION");
 const {audit,...rest}=await openingState(prisma,workspaceId),{audit:initialAudit,...before}=initial;assert.deepEqual(rest,before);assert.equal(audit.length,initialAudit.length+2);
 const events=audit.filter(x=>x.action==="OPENING_CSV_DRAFT_SAVED");assert.equal(events.length,2);
 for(const e of events){assert.equal(e.actorUserId,f.operator.id);assert.deepEqual(Object.keys(e.after as object).sort(),["asOfDate","entryDate","lineCount","payloadDigest","revision","snapshotDigest","sourceDigest"]);}
 assert.deepEqual(await c.ledger(),ledger);
}));

test("opening draft guards stale input, authorization and posted activity and keeps wide totals exact",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c;c.as(f.admin);const d=await draftSetup(c),foreign=f.workspaceB.id;
 const before=await openingState(prisma,workspaceId),other=await openingState(prisma,foreign),ledger=await c.ledger(),old=await d.preview();
 const both=async (status:number,ws=workspaceId)=>{await json(await d.get(ws),status);await json(await d.save(old,0,openingForm(),ws),status);};
 c.as(null);await both(401);c.as(f.viewer);await both(403);c.as(f.admin);await both(403,foreign);
 await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId:f.operator.id}},data:{isActive:false}});
 c.as(f.operator);await both(403);c.as(f.admin);
 assert.equal((await json(await d.save(old,0,openingForm({opening_gl:"X,0,10,other memo\nY,10,0,"})),409)).code,"STALE_PREVIEW");
 assert.equal((await json(await d.save(old,0,openingForm({},"2024-12-30")),409)).code,"STALE_PREVIEW");
 await prisma.glAccount.update({where:{id:d.ids.bank.id},data:{code:"BANK2"}});assert.equal((await json(await d.save(old,0),409)).code,"STALE_PREVIEW");
 await prisma.glAccount.update({where:{id:d.ids.bank.id},data:{code:"BANK"}});
 await prisma.accountingOnboarding.update({where:{workspaceId},data:{status:"review_required"}});
 assert.equal((await json(await d.save(old,0),409)).code,"INELIGIBLE");
 await prisma.accountingOnboarding.update({where:{workspaceId},data:{status:"migration_required"}});
 assert.equal((await json(await d.get(),200)).revision,0);assert.deepEqual(await openingState(prisma,foreign),other);
 assert.equal(await prisma.auditLog.count({where:{workspaceId,action:"OPENING_CSV_DRAFT_SAVED"}}),0);
 assert.deepEqual((await openingState(prisma,workspaceId)).entries,before.entries);
 const currentLedger=await c.ledger();assert.deepEqual(currentLedger.rows,ledger.rows);assert.deepEqual(currentLedger.totals,ledger.totals);
 const maximum="999999999999999999";
 const large=()=>openingForm({opening_gl:"X,0,10,\nY,10,0,",opening_ar_ap:`P,marker,X,0,${maximum},2024-12-31\nQ,marker,X,${BigInt(maximum)-BigInt(10)},0,2024-12-31`});
 // Include an extra opposite pair on separate non-partner accounts to cross 18 digits.
 for(const code of ["D","C"])await prisma.glAccount.create({data:{workspaceId,code,name:code,class:"asset",normalBalance:"debit"}});
 const wide=()=>{const form=large();form.set("accounts_map",new Blob(["source_code,source_name,fd_account_code,vat_type\nX,marker,AR,none\nY,marker,BANK,none\nD,marker,D,none\nC,marker,C,none"]),"map.csv");form.set("opening_gl",new Blob([`account_code,debit,credit,memo\nX,0,10,marker\nY,10,0,marker\nD,${maximum},0,marker\nC,0,${maximum},marker`]),"gl.csv");return form;};
 const digest=await d.preview(wide()),saved=await json(await d.save(digest,0,wide()),200);
 assert.deepEqual(saved.preview.candidateTotals,{debit:"1999999999999999998",credit:"1999999999999999998"});
 const rows=()=>prisma.$queryRaw<{debit:string;credit:string;payload:DraftLine[];payloadDigest:string;record:unknown}[]>`SELECT "debitTotal"::text AS debit,"creditTotal"::text AS credit,"payload","payloadDigest",to_jsonb(d) AS record FROM "OpeningCsvDraft" d WHERE "workspaceId"=${workspaceId}`;
 const [row]=await rows();assert.ok(row);
 assert.equal(row.debit,saved.preview.candidateTotals.debit);assert.equal(row.credit,row.debit);assert.doesNotMatch(JSON.stringify(row.payload),/marker|accountCode|vendorName/);
 assert.equal(canonicalDigest(row.payload),row.payloadDigest);assert.equal(row.payloadDigest,saved.payloadDigest);
 assert.deepEqual(row.payload,saved.preview.openingLines.map(({accountId,vendorId,debit,credit}:DraftLine)=>({accountId,vendorId,debit,credit})));
 assert.deepEqual(await json(await d.get(),200),saved);
 const snapshot=async()=>({state:await openingState(prisma,workspaceId),ledger:await c.ledger(),stored:await rows()});
 const cases=[
  {label:"settings",reasons:["SNAPSHOT_CHANGED"],change:()=>prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2024-12-31")}}),undo:()=>prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}})},
  {label:"closed",reasons:["PERIOD_CLOSED","SNAPSHOT_CHANGED"],change:()=>prisma.accountingPeriod.create({data:{workspaceId,yearMonth:"2025-01",closedAt:new Date()}}),undo:()=>prisma.accountingPeriod.delete({where:{workspaceId_yearMonth:{workspaceId,yearMonth:"2025-01"}}})},
  {label:"account",reasons:["SNAPSHOT_CHANGED"],change:()=>prisma.glAccount.update({where:{id:d.ids.bank.id},data:{code:"BANK2"}}),undo:()=>prisma.glAccount.update({where:{id:d.ids.bank.id},data:{code:"BANK"}})},
  {label:"vendor",reasons:["SNAPSHOT_CHANGED"],change:()=>prisma.vendor.update({where:{id:d.ids.p.id},data:{code:"P2"}}),undo:()=>prisma.vendor.update({where:{id:d.ids.p.id},data:{code:"P"}})},
 ];
 for(const fixture of cases){
  await fixture.change();
  try{
   const changed=await snapshot();assert.deepEqual(changed.stored,[row],fixture.label);
   assert.equal((await json(await d.save(digest,1,wide()),409)).code,"STALE_PREVIEW",fixture.label);
   assert.deepEqual(await snapshot(),changed,`${fixture.label}: blocked save`);
   const draftView=await json(await d.get(),200);
   assert.equal(draftView.stale,true,fixture.label);assert.deepEqual(draftView.staleReasons,fixture.reasons,fixture.label);
   assert.equal(draftView.revision,saved.revision);assert.equal(draftView.payloadDigest,saved.payloadDigest);
   assert.equal(draftView.asOfDate,saved.asOfDate);assert.equal(draftView.entryDate,saved.entryDate);
   assert.deepEqual(draftView.preview.candidateTotals,saved.preview.candidateTotals);
   if(fixture.label==="account")assert.ok(draftView.preview.openingLines.some((l:{accountId:string;accountCode:string})=>l.accountId===d.ids.bank.id&&l.accountCode==="BANK2"));
   if(fixture.label==="vendor")assert.ok(draftView.preview.openingLines.some((l:{vendorId:string;vendorCode:string})=>l.vendorId===d.ids.p.id&&l.vendorCode==="P2"));
   assert.deepEqual(await snapshot(),changed,`${fixture.label}: stale GET`);
  }finally{await fixture.undo();}
  assert.deepEqual(await json(await d.get(),200),saved,`${fixture.label}: restored fixture`);
 }
 const draft=before.entries.find(x=>x.status==="draft")!;
 await prisma.journalEntry.update({where:{id:draft.id},data:{status:"posted",processedAt:new Date()}});
 const posted=await snapshot();
 assert.equal((await json(await d.save(digest,1,wide()),409)).code,"BOOKS_ACTIVITY");
 const stale=await json(await d.get(),200);assert.equal(stale.stale,true);assert.deepEqual(stale.staleReasons,["BOOKS_ACTIVITY"]);assert.deepEqual(stale.preview,saved.preview);assert.equal(stale.revision,1);
 assert.deepEqual(await snapshot(),posted);
}));
