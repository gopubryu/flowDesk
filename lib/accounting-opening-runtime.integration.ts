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
// GET adds report-only lock fields that a save response does not carry; state them exactly.
const getView=(saved:Record<string,unknown>,canClose=false)=>({...saved,openingSetId:null,openingStatus:null,canClose});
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
 const first=await json(await d.save(hash,0),200);assert.equal(first.revision,1);assert.deepEqual(await json(await d.get(),200),getView(first));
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
 assert.deepEqual(await json(await d.get(),200),getView(saved));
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
  assert.deepEqual(await json(await d.get(),200),getView(saved),`${fixture.label}: restored fixture`);
 }
 const draft=before.entries.find(x=>x.status==="draft")!;
 await prisma.journalEntry.update({where:{id:draft.id},data:{status:"posted",processedAt:new Date()}});
 const posted=await snapshot();
 assert.equal((await json(await d.save(digest,1,wide()),409)).code,"BOOKS_ACTIVITY");
 const stale=await json(await d.get(),200);assert.equal(stale.stale,true);assert.deepEqual(stale.staleReasons,["BOOKS_ACTIVITY"]);assert.deepEqual(stale.preview,saved.preview);assert.equal(stale.revision,1);
 assert.deepEqual(await snapshot(),posted);
}));

async function readyToPost(c:Awaited<ReturnType<typeof setup>>,f:WorkspaceFixture,form=openingForm){
 const {POST}=await import("../app/api/accounting/opening-csv/post/route");
 const {prisma,workspaceId}=c;c.as(f.admin);
 const d=await draftSetup(c),hash=await d.preview(form()),saved=await json(await d.save(hash,0,form()),200);
 const meta={workspaceId,expectedRevision:saved.revision,payloadDigest:saved.payloadDigest,snapshotDigest:saved.snapshotDigest};
 const post=(changes:Record<string,unknown>={})=>POST(integrationRequest("/api/accounting/opening-csv/post",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...meta,...changes})}));
 const grant=(userId=f.admin.id)=>prisma.accountingGrant.create({data:{workspaceId,userId,canPost:true,canClose:true}});
 const readLinks=()=>prisma.$queryRaw`SELECT to_jsonb(d) AS draft,to_jsonb(s) AS set FROM "OpeningCsvDraft" d LEFT JOIN "OpeningBalanceSet" s ON (s."workspaceId",s.id)=(d."workspaceId",d."openingSetId") WHERE d."workspaceId"=${workspaceId}`;
 return {d,hash,meta,post,grant,readLinks};
}

test("opening post requires explicit grant, immediately contributes once, and only the same active actor can replay",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,foreign=f.workspaceB.id; const x=await readyToPost(c,f);
 const before=await openingState(prisma,workspaceId),other=await openingState(prisma,foreign);
 c.as(null);await json(await x.post(),401);c.as(f.viewer);await json(await x.post(),403);c.as(f.admin);await json(await x.post({workspaceId:foreign}),403);await json(await x.post(),403);
 assert.deepEqual(await openingState(prisma,workspaceId),before);await x.grant();await x.grant(f.operator.id);
 const {journal}=await json(await x.post(),200);assert.equal(journal.source,"opening");assert.equal(journal.status,"posted");assert.equal(journal.entryDate,"2025-01-01");
 assert.deepEqual(journal.lines.map((l:{debit:string;credit:string})=>[l.debit,l.credit]),[["0","15"],["5","0"],["10","0"]]);
 const led=await c.ledger();assert.equal(led.totals.periodDebit,"15");assert.equal(led.totals.periodCredit,"15");assert.equal(led.openingCompleteness,"not_verified");assert.equal(led.openingTentative,true);
 const {GET:journalRead}=await import("../app/api/accounting/ledger/journal/route"),{GET:glRead}=await import("../app/api/accounting/ledger/general/route");
 const url=`/api/accounting/ledger/`;const query=`?workspaceId=${workspaceId}&from=2025-01-01&to=2025-02-28`;
 const distribution=await json(await journalRead(integrationRequest(url+"journal"+query)),200);assert.equal(distribution.rows.length,3);assert.ok(distribution.rows.every((l:{entryId:string;openingTentative:boolean})=>l.entryId===journal.id&&l.openingTentative));
 const within=await json(await glRead(integrationRequest(url+`general${query}&accountId=${x.d.ids.bank.id}`)),200);
 assert.deepEqual(within.rows.map((l:{entryId:string;debit:string;credit:string;openingTentative:boolean})=>[l.entryId,l.debit,l.credit,l.openingTentative]),[[journal.id,"10","0",true]]);
 assert.equal(within.account.periodDebit,"10");assert.equal(within.account.periodCredit,"0");
 const {GET:tbRead}=await import("../app/api/accounting/ledger/trial-balance/route");
 const carried=await json(await tbRead(integrationRequest(url+`trial-balance?workspaceId=${workspaceId}&from=2025-02-01&to=2025-02-28`)),200);
 assert.deepEqual([carried.totals.openingDebitBalance,carried.totals.openingCreditBalance,carried.totals.periodDebit,carried.totals.periodCredit],["10","10","0","0"]);
 assert.equal(carried.rows.find((a:{accountId:string})=>a.accountId===x.d.ids.bank.id)?.openingNet,"10");
 assert.equal(carried.openingTentative,true);assert.equal(carried.openingCompleteness,"not_verified");
 const carry=await json(await glRead(integrationRequest(url+`general?workspaceId=${workspaceId}&from=2025-02-01&to=2025-02-28&accountId=${x.d.ids.bank.id}`)),200);assert.equal(carry.account.openingNet,"10");assert.equal(carry.openingTentative,true);assert.equal(carry.rows.length,0);
 const {POST:reverse}=await import("../app/api/journal-entries/[id]/reverse/route");
 const blocked=await reverse(integrationRequest(`/api/journal-entries/${journal.id}/reverse`,{method:"POST",body:JSON.stringify({workspaceId,entryDate:"2025-01-01"})}),{params:Promise.resolve({id:journal.id})});
 assert.equal(blocked.status,409);assert.equal((await blocked.json()).error,"OPENING_REVERSE_FORBIDDEN");
 assert.equal((await json(await x.d.save(x.hash,1),409)).code,"ALREADY_POSTED");
 const {postJournal}=await import("./accounting-server");const {changeAccountingPeriod}=await import("./accounting-period-server");
 const actor={workspaceId,userId:f.admin.id},manual=before.entries.find(e=>e.status==="draft")!;
 assert.deepEqual(await prisma.journalEntry.findUnique({where:{id:manual.id},include:{lines:{orderBy:{position:"asc"}}}}),manual);
 await postJournal(actor,manual.id);await changeAccountingPeriod(actor,"2025-01","close",{reason:"Fixture close"});
 await prisma.glAccount.update({where:{id:x.d.ids.bank.id},data:{active:false}});
 await prisma.vendor.update({where:{id:x.d.ids.p.id},data:{code:"CHANGED"}});
 const after=await openingState(prisma,workspaceId),link=await x.readLinks();
 assert.equal((await json(await x.post(),200)).journal.id,journal.id);
 for(const field of ["payloadDigest","snapshotDigest"] as const){
  const old=x.meta[field];assert.match(old,/^[a-f0-9]{64}$/);
  const changed=(old.startsWith("a")?"b":"a")+old.slice(1);
  assert.equal((await json(await x.post({[field]:changed}),409)).code,"ALREADY_POSTED",field);
 }
 assert.equal((await json(await x.post({expectedRevision:2}),409)).code,"ALREADY_POSTED");
 c.as(f.operator);assert.equal((await json(await x.post(),409)).code,"ALREADY_POSTED");c.as(f.admin);
 assert.deepEqual(await openingState(prisma,workspaceId),after);assert.deepEqual(await x.readLinks(),link);assert.deepEqual(await openingState(prisma,foreign),other);
 assert.equal(after.audit.filter(a=>a.action==="OPENING_JOURNAL_POSTED"&&a.actorUserId===f.admin.id).length,1);
 const memberKey={workspaceId_userId:actor};
 await prisma.workspaceMember.update({where:memberKey,data:{isActive:false}});
 try{
  assert.equal((await prisma.accountingGrant.findUniqueOrThrow({where:memberKey})).canPost,true);
  const inactive=await openingState(prisma,workspaceId);await json(await x.post(),403);
  assert.deepEqual(await openingState(prisma,workspaceId),inactive);assert.deepEqual(await x.readLinks(),link);
 }finally{await prisma.workspaceMember.update({where:memberKey,data:{isActive:true}});}
 await prisma.accountingGrant.update({where:memberKey,data:{canPost:false}});await json(await x.post(),403);
}));

test("opening post fails closed on altered stored JSON, mappings, cross-workspace references and audit failure",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c;
 const large="999999999999999999",bank="999999999999999994";
 const wide=()=>openingForm({opening_gl:`X,0,${bank},\nY,${bank},0,`,opening_ar_ap:`P,Example,X,0,${large},2024-12-31\nQ,Example,X,5,0,2024-12-31`});
 const x=await readyToPost(c,f,wide);await x.grant();
 const [row]=await prisma.$queryRaw<{payload:DraftLine[]}[]>`SELECT payload FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId}`;
 const setRows=()=>prisma.$queryRaw<{id:string;journalEntryId:string;status:string}[]>`SELECT id,"journalEntryId",status FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} ORDER BY id`;
 const snapshot=async()=>({books:await openingState(prisma,workspaceId),links:await x.readLinks(),sets:await setRows()});
 assert.deepEqual(await setRows(),[]);
 const bad=row.payload.map(l=>l.vendorId===x.d.ids.q.id?{...l,debit:"6"}:l.accountId===x.d.ids.bank.id?{...l,debit:"999999999999999993"}:l);
 const {candidateTotals}=await import("./accounting-opening-draft");const {verifyOpeningPayload}=await import("./accounting-opening-post");
 assert.deepEqual(candidateTotals(bad),{debit:large,credit:large});assert.notEqual(canonicalDigest(bad),x.meta.payloadDigest);
 assert.deepEqual(verifyOpeningPayload(bad,canonicalDigest(bad)),bad,"the tampered fixture passes shape, amount and balance with its own hash");
 await prisma.$executeRaw`UPDATE "OpeningCsvDraft" SET payload=${JSON.stringify(bad)}::jsonb WHERE "workspaceId"=${workspaceId}`;
 let state=await snapshot();assert.equal((await json(await x.post(),409)).code,"PAYLOAD_CORRUPT");assert.deepEqual(await snapshot(),state);
 await prisma.$executeRaw`UPDATE "OpeningCsvDraft" SET payload=${JSON.stringify(row.payload)}::jsonb WHERE "workspaceId"=${workspaceId}`;
 await prisma.glAccount.update({where:{id:x.d.ids.ar.id},data:{partnerRequired:false}});state=await snapshot();assert.equal((await json(await x.post(),409)).code,"SNAPSHOT_CHANGED");assert.deepEqual(await snapshot(),state);
 await prisma.glAccount.update({where:{id:x.d.ids.ar.id},data:{partnerRequired:true}});
 const foreign=f.workspaceB.id;const foreignEntry=await prisma.journalEntry.create({data:{workspaceId:foreign,entryDate:new Date("2025-01-01")}});
 await assert.rejects(prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES ('invalid-cross-set',${workspaceId},'2024-12-31','tentative',${foreignEntry.id},${f.admin.id})`,(e:unknown)=>typeof e==="object"&&e!==null&&"meta" in e&&(e.meta as {code?:string}|undefined)?.code==="23503");
 const fail="opening_audit_"+crypto.randomUUID().replaceAll("-","");state=await snapshot();
 await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fail}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."workspaceId" = '${workspaceId.replaceAll("'","''")}' AND NEW.action='OPENING_JOURNAL_POSTED' THEN RAISE EXCEPTION 'test opening audit rollback'; END IF; RETURN NEW; END $$`);
 try{await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fail}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fail}"()`);
  try{await json(await x.post(),500);}finally{await prisma.$executeRawUnsafe(`DROP TRIGGER "${fail}" ON "AuditLog"`);}
 }finally{await prisma.$executeRawUnsafe(`DROP FUNCTION "${fail}"()`);}
 assert.deepEqual(await snapshot(),state);
 assert.deepEqual(await setRows(),[],"failed audit must leave no orphan set");
 const {journal}=await json(await x.post(),200);
 const amounts=[["0",large],["5","0"],[bank,"0"]];
 assert.deepEqual(journal.lines.map((l:{debit:string;credit:string})=>[l.debit,l.credit]),amounts);
 const persisted=await prisma.journalLine.findMany({where:{workspaceId,entryId:journal.id},orderBy:{position:"asc"}});
 assert.deepEqual(persisted.map(l=>[l.debit.toFixed(0),l.credit.toFixed(0)]),amounts);
 const sets=await setRows(),[set]=sets;assert.ok(set);assert.deepEqual(sets,[{id:set.id,journalEntryId:journal.id,status:"tentative"}]);
 const pgError=(code:string,constraint:string)=>(e:unknown)=>{
  if(typeof e!=="object"||e===null||!("meta" in e))return false;
  const meta=e.meta as {code?:string;message?:string}|undefined;
  return meta?.code===code&&meta.message?.includes(constraint)===true;
 };
 // Prisma's raw 23505 reports PostgreSQL DETAIL (columns and values), not the index name.
 const committed=await snapshot();
 await assert.rejects(prisma.$executeRaw`DELETE FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND id=${set.id}`,pgError("23503","OpeningCsvDraft_workspaceId_openingSetId_fkey"));
 await assert.rejects(prisma.$executeRaw`DELETE FROM "JournalEntry" WHERE "workspaceId"=${workspaceId} AND id=${journal.id}`,pgError("23503","OpeningBalanceSet_workspaceId_journalEntryId_fkey"));
 await assert.rejects(prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES (${crypto.randomUUID()},${workspaceId},'2024-12-31','superseded',${journal.id},${f.admin.id})`,pgError("23505",`Key ("workspaceId", "journalEntryId")=(${workspaceId}, ${journal.id}) already exists.`));
 assert.deepEqual(await snapshot(),committed);
 const distinct=await prisma.journalEntry.findFirstOrThrow({where:{workspaceId,status:"draft"},select:{id:true}});
 await assert.rejects(prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy") VALUES (${crypto.randomUUID()},${workspaceId},'2024-12-31','tentative',${distinct.id},${f.admin.id})`,pgError("23505",`Key ("workspaceId")=(${workspaceId}) already exists.`));
 assert.deepEqual(await snapshot(),committed);
 await seedOpening(prisma,foreign);
 const draft=await prisma.$executeRaw`INSERT INTO "OpeningCsvDraft" ("workspaceId","revision","asOfDate","entryDate","payload","payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt") SELECT ${foreign},"revision","asOfDate","entryDate","payload","payloadDigest","snapshotDigest","sourceDigest","lineCount","debitTotal","creditTotal","createdBy","updatedBy","updatedAt" FROM "OpeningCsvDraft" WHERE "workspaceId"=${workspaceId}`;
 assert.equal(draft,1);await assert.rejects(prisma.$executeRaw`UPDATE "OpeningCsvDraft" SET "openingSetId"=${set.id} WHERE "workspaceId"=${foreign}`,(e:unknown)=>typeof e==="object"&&e!==null&&"meta" in e&&(e.meta as {code?:string}|undefined)?.code==="23503");
}));

type RaceDb=Awaited<ReturnType<typeof setup>>["prisma"];
type RaceTx=import("@prisma/client").Prisma.TransactionClient;
async function withOpeningObserver(run:(observer:RaceDb,hold:(lock:(tx:RaceTx)=>Promise<unknown>)=>Promise<{pid:number;release:()=>void}>,start:<T>(run:()=>Promise<T>)=>Promise<T>)=>Promise<void>){
 assert.equal(process.env.CI,"true");
 const {PrismaClient}=await import("@prisma/client"),url=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL);
 url.searchParams.set("connection_limit","3");
 const observer=new PrismaClient({datasources:{db:{url:url.href}}});
 const releases:(()=>void)[]=[],pending:Promise<unknown>[]=[];
 const track=<T>(p:Promise<T>)=>{pending.push(p);void p.catch(()=>{});return p;};
 const hold=async(lock:(tx:RaceTx)=>Promise<unknown>)=>{
  const ready=Promise.withResolvers<number>(),done=Promise.withResolvers<void>();releases.push(done.resolve);
  const holder=track(observer.$transaction(async tx=>{
   await lock(tx);const [row]=await tx.$queryRaw<{pid:number}[]>`SELECT pg_backend_pid() AS pid`;ready.resolve(row.pid);await done.promise;
  },{isolationLevel:"ReadCommitted",timeout:15000}));
  const pid=await Promise.race([ready.promise,holder.then(()=>{throw new Error("barrier exited early");})]);
  return {pid,release:done.resolve};
 };
 try{await run(observer,hold,work=>track(work()));}
 finally{releases.forEach(release=>release());await Promise.allSettled(pending);await observer.$disconnect();}
}
async function waitForOpeningWriter(query:()=>Promise<{pid:number}[]>,label:string){
 const until=Date.now()+3000;
 while(Date.now()<until){const rows=await query();assert.ok(rows.length<=1,label);if(rows.length===1)return rows[0].pid;await new Promise(r=>setTimeout(r,25));}
 assert.fail(label);
}
const workspaceWait=(db:RaceDb,blocker:number)=>waitForOpeningWriter(()=>db.$queryRaw<{pid:number}[]>`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE "Workspace" SET "booksStartDate"%' AND ${blocker}::int=ANY(pg_blocking_pids(pid))`,"writer must wait on the specified Workspace tuple holder");
const auditWait=(db:RaceDb,key:number,blocker:number)=>waitForOpeningWriter(()=>db.$queryRaw<{pid:number}[]>`SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objsubid=1 AND objid=${key}::oid AND NOT granted AND ${blocker}::int=ANY(pg_blocking_pids(pid))`,"writer must wait on the specified audit barrier holder");
const advisory=(key:number)=>(tx:RaceTx)=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${BigInt(key)})`;
const openingSets=(db:RaceDb,workspaceId:string)=>db.$queryRaw<{id:string;journalEntryId:string;status:string}[]>`SELECT id,"journalEntryId",status FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} ORDER BY id`;
const openingDraftRow=(db:RaceDb,workspaceId:string)=>db.$queryRaw<{draft:Record<string,unknown>;openingSetId:string|null}[]>`SELECT to_jsonb(d)-'openingSetId' AS draft,"openingSetId" FROM "OpeningCsvDraft" d WHERE "workspaceId"=${workspaceId}`;
async function openingWriteState(db:RaceDb,workspaceId:string){
 return {books:await openingState(db,workspaceId),sets:await openingSets(db,workspaceId),draft:await openingDraftRow(db,workspaceId)};
}
function assertOpeningWrite(state:Awaited<ReturnType<typeof openingWriteState>>,before:Awaited<ReturnType<typeof openingWriteState>>,actorId:string,entryId:string|null){
 const journals=state.books.entries.filter(j=>j.source==="opening"),audit=state.books.audit.filter(a=>a.action==="OPENING_JOURNAL_POSTED");
 assert.equal(before.draft.length,1);assert.equal(before.draft[0].openingSetId,null);
 if(entryId===null){assert.deepEqual(journals,[]);assert.deepEqual(state.sets,[]);assert.deepEqual(state.draft,before.draft);assert.deepEqual(audit,[]);return;}
 assert.equal(journals.length,1);const [journal]=journals;
 assert.equal(journal.id,entryId);assert.equal(journal.status,"posted");assert.equal(journal.entryDate.toISOString().slice(0,10),"2025-01-01");assert.ok(journal.processedAt);
 assert.deepEqual(journal.lines.map(l=>[l.debit.toFixed(0),l.credit.toFixed(0)]),[["0","15"],["5","0"],["10","0"]]);
 assert.equal(state.sets.length,1);const [set]=state.sets;assert.deepEqual(set,{id:set.id,journalEntryId:entryId,status:"tentative"});
 assert.deepEqual(state.draft,[{draft:before.draft[0].draft,openingSetId:set.id}]);
 assert.equal(audit.length,1);assert.equal(audit[0].resourceId,entryId);assert.equal(audit[0].actorUserId,actorId);
}

for(const competitor of ["manual","close"] as const) for(const openingFirst of [false,true]){
 test(`opening post shares the workspace gate with ${competitor}: ${openingFirst?"opening first":"competitor first"}`,{skip:!enabled},()=>scenario(async(c,f)=>{
  const {prisma,workspaceId}=c;const x=await readyToPost(c,f);await x.grant();
  const {postJournal}=await import("./accounting-server"),{changeAccountingPeriod}=await import("./accounting-period-server");
  const actor={workspaceId,userId:f.admin.id},entry=await prisma.journalEntry.findFirstOrThrow({where:{workspaceId,status:"draft"}});
  await prisma.journalEntry.update({where:{id:entry.id},data:{entryDate:new Date("2025-02-01")}});
  const rival=():Promise<{status:string}>=>competitor==="manual"?postJournal(actor,entry.id):changeAccountingPeriod(actor,"2025-01","close",{reason:"Fixture race"});
  const rivalAction=competitor==="manual"?"JOURNAL_POSTED":"ACCOUNTING_PERIOD_CLOSED";
  const firstAction=openingFirst?"OPENING_JOURNAL_POSTED":rivalAction;
  const baseKey=parseInt(crypto.randomUUID().slice(0,7),16)*2+1,secondKey=baseKey+1,name="opening_wait_"+crypto.randomUUID().replaceAll("-","");
  const secondBarrier=openingFirst?`ELSIF NEW.action='${rivalAction}' THEN PERFORM pg_advisory_xact_lock(${secondKey});`:"";
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."workspaceId"='${workspaceId.replaceAll("'","''")}' THEN IF NEW.action='${firstAction}' THEN PERFORM pg_advisory_xact_lock(${baseKey}); ${secondBarrier} END IF; END IF; RETURN NEW; END $$`);
  try{
   await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${name}"()`);
   try{await withOpeningObserver(async(db,hold,start)=>{
    const before=await openingWriteState(db,workspaceId),foreignBefore=await openingWriteState(db,f.workspaceB.id);
    const assertRival=(state:typeof before)=>{
     const audits=state.books.audit.filter(a=>a.action===rivalAction);
     assert.equal(audits.length,1);assert.equal(audits[0].actorUserId,actor.userId);
     if(competitor==="manual"){
      const posted=state.books.entries.find(j=>j.id===entry.id);assert.ok(posted);assert.equal(posted.status,"posted");assert.equal(posted.entryDate.toISOString().slice(0,10),"2025-02-01");assert.ok(posted.processedAt);
      assert.deepEqual(posted.lines,entryLines);assert.equal(audits[0].resourceId,entry.id);
     }else{
      assert.equal(state.books.periods.length,1);const [period]=state.books.periods;assert.equal(period.yearMonth,"2025-01");assert.ok(period.closedAt);assert.equal(period.closedBy,actor.userId);assert.equal(audits[0].resourceId,period.id);
     }
    };
    const entryLines=before.books.entries.find(j=>j.id===entry.id)!.lines;
    const first=await hold(advisory(baseKey)),afterRetry=openingFirst?await hold(advisory(secondKey)):null;
    const startedOpening=openingFirst?start(x.post):null,startedRival=openingFirst?null:start(rival);
    const firstPid=await auditWait(db,baseKey,first.pid);
    const posting=startedOpening??start(x.post),competing=startedRival??start(rival);
    const secondPid=await workspaceWait(db,firstPid);
    assert.equal(new Set([first.pid,firstPid,secondPid,...(afterRetry?[afterRetry.pid]:[])]).size,afterRetry?4:3);
    assert.deepEqual(await openingWriteState(db,workspaceId),before,"neither in-flight writer is visible");
    first.release();
    let openingId:string|null=null;
    if(afterRetry){
     const {journal}=await json(await posting,200);openingId=journal.id;assert.equal(journal.source,"opening");
     // The other request is still in flight, including after it retries on a fresh snapshot.
     await auditWait(db,secondKey,afterRetry.pid);
     const visible=await openingWriteState(db,workspaceId);assertOpeningWrite(visible,before,actor.userId,openingId);
     assert.deepEqual(visible.books.entries.filter(j=>j.source!=="opening"),before.books.entries);
     assert.deepEqual(visible.books.periods,before.books.periods);
     assert.equal(visible.books.audit.filter(a=>a.action===rivalAction).length,0);
     afterRetry.release();
    }else{
     await competing;
     const visible=await openingWriteState(db,workspaceId);assertRival(visible);assertOpeningWrite(visible,before,actor.userId,null);
     assert.equal((await json(await posting,409)).code,competitor==="manual"?"BOOKS_ACTIVITY":"PERIOD_CLOSED");
    }
    const rivalResult=await competing;assert.equal(rivalResult.status,competitor==="manual"?"posted":"closed");
    const final=await openingWriteState(db,workspaceId);assertRival(final);assertOpeningWrite(final,before,actor.userId,openingId);
    assert.equal(final.books.entries.length,before.books.entries.length+(openingFirst?1:0));
    if(openingId){const replay=(await json(await x.post(),200)).journal;assert.equal(replay.source,"opening");assert.equal(replay.id,openingId);assert.deepEqual(await openingWriteState(db,workspaceId),final);}
    assert.deepEqual(await openingWriteState(db,f.workspaceB.id),foreignBefore);
   });}finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${name}" ON "AuditLog"`);}
  }finally{await prisma.$executeRawUnsafe(`DROP FUNCTION "${name}"()`);}
 }));
}

test("opening post lets another workspace commit a close while blocked on its own Workspace row",{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,foreign=f.workspaceB.id;const x=await readyToPost(c,f);await x.grant();
 const {changeAccountingPeriod}=await import("./accounting-period-server");
 const otherActor={workspaceId:foreign,userId:f.admin.id};
 await prisma.workspaceMember.upsert({where:{workspaceId_userId:otherActor},create:{...otherActor,role:"ADMIN"},update:{role:"ADMIN",isActive:true}});
 await prisma.accountingGrant.create({data:{...otherActor,canClose:true}});
 await prisma.workspace.update({where:{id:foreign},data:{booksStartDate:new Date("2025-01-01")}});
 await withOpeningObserver(async(db,hold,start)=>{
  const before=await openingWriteState(db,workspaceId),otherBefore=await openingWriteState(db,foreign);
  const barrier=await hold(tx=>tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${workspaceId} FOR NO KEY UPDATE`);
  const posting=start(x.post),pid=await workspaceWait(db,barrier.pid);assert.notEqual(pid,barrier.pid);
  const close=start(()=>changeAccountingPeriod(otherActor,"2025-01","close",{reason:"Other fixture"}));
  const deadline=Promise.withResolvers<never>(),timer=setTimeout(()=>deadline.reject(new Error("foreign close did not finish while primary was blocked")),3000);
  try{assert.equal((await Promise.race([close,deadline.promise])).status,"closed");}finally{clearTimeout(timer);}
  const committed=await openingWriteState(db,foreign),{periods,audit}=committed.books;
  assert.equal(await workspaceWait(db,barrier.pid),pid,"the original writer is still blocked after the foreign commit");
  assert.deepEqual(await openingWriteState(db,workspaceId),before);
  assert.deepEqual(otherBefore.books.periods,[]);assert.equal(periods.length,1);assert.equal(periods[0].yearMonth,"2025-01");assert.ok(periods[0].closedAt);assert.equal(periods[0].closedBy,f.admin.id);
  const closes=audit.filter(a=>a.action==="ACCOUNTING_PERIOD_CLOSED");assert.equal(closes.length,1);assert.equal(closes[0].resourceId,periods[0].id);assert.equal(closes[0].actorUserId,f.admin.id);
  assert.deepEqual({...committed,books:{...committed.books,periods:[],audit:audit.filter(a=>a.action!=="ACCOUNTING_PERIOD_CLOSED")}},otherBefore);
  barrier.release();
  const {journal}=await json(await posting,200);const final=await openingWriteState(db,workspaceId);
  assertOpeningWrite(final,before,f.admin.id,journal.id);
  assert.deepEqual(final.books.periods,before.books.periods);
  assert.deepEqual(final.books.entries.filter(j=>j.source!=="opening"),before.books.entries);
  assert.deepEqual(await openingWriteState(db,foreign),committed);
 });
}));

async function readyToLock(c:Awaited<ReturnType<typeof setup>>,f:WorkspaceFixture,closeGrant=true){
 const x=await readyToPost(c,f);await x.grant();
 const {journal}=await json(await x.post(),200),{prisma,workspaceId}=c;
 const [set]=await openingSets(prisma,workspaceId);assert.ok(set);
 if(closeGrant)await prisma.accountingGrant.create({data:{workspaceId,userId:f.operator.id,canPost:false,canClose:true}});
 const {POST}=await import('../app/api/accounting/opening-csv/lock/route');
 const input={workspaceId,openingSetId:set.id,expectedJournalEntryId:journal.id,payloadDigest:x.meta.payloadDigest,reason:'Fixture close review',evidenceRef:'Fixture statement 2024-12-31 v1',reconciled:true,noUnresolvedDifferences:true};
 const lock=(more:Record<string,unknown>={})=>POST(integrationRequest('/api/accounting/opening-csv/lock',{method:'POST',body:JSON.stringify({...input,...more})}));
 return {x,input,lock,set,journal};
}

test('opening lock authorizes only explicit close; preserves opening and ledger through a closed month and exact replay',{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,foreign=f.workspaceB.id,{x,input,lock,set,journal}=await readyToLock(c,f);
 const actor={workspaceId,userId:f.admin.id},opKey={workspaceId_userId:{workspaceId,userId:f.operator.id}};
 const {changeAccountingPeriod}=await import('./accounting-period-server');
 await changeAccountingPeriod(actor,'2025-01','close',{reason:'Fixture period close'});
 await prisma.accountingGrant.update({where:{workspaceId_userId:actor},data:{canClose:false}});
 const before=await openingState(prisma,workspaceId),other=await openingState(prisma,foreign),draft=await openingDraftRow(prisma,workspaceId);
 c.as(null);await json(await lock(),401);c.as(f.viewer);assert.match((await json(await lock(),403)).error,/마감 권한/);
 c.as(f.admin);assert.equal((await json(await lock(),403)).code,'LOCK_FORBIDDEN');
 c.as(f.operator);await json(await lock({workspaceId:foreign}),403);
 assert.equal((await json(await lock({openingSetId:crypto.randomUUID()}),404)).code,'LOCK_SET_NOT_FOUND');
 for(const invalid of [{evidenceRef:''},{reason:''},{reconciled:false},{noUnresolvedDifferences:false}])await json(await lock(invalid),400);
 for(const mismatch of [{payloadDigest:'0'.repeat(64)},{expectedJournalEntryId:crypto.randomUUID()}])assert.equal((await json(await lock(mismatch),409)).code,'LOCK_CONFLICT');
 assert.deepEqual(await openingSets(prisma,workspaceId),[set]);assert.deepEqual(await openingState(prisma,workspaceId),before);
 const {GET:j}=await import('../app/api/accounting/ledger/journal/route'),{GET:g}=await import('../app/api/accounting/ledger/general/route'),{GET:t}=await import('../app/api/accounting/ledger/trial-balance/route');
 const reportCases=[[j,'journal','&limit=1','2025-01-01'],[g,'general',`&accountId=${x.d.ids.bank.id}`,'2025-01-01'],[t,'trial-balance','','2025-02-01']] as const;
 const reports=async()=>Promise.all(reportCases.map(async([get,path,opts,from])=>json(await get(integrationRequest(`/api/accounting/ledger/${path}?workspaceId=${workspaceId}&from=${from}&to=2025-02-28${opts}`)),200)));
 const old=await reports();assert.ok(old[0].nextCursor);assert.equal(old[1].account.closingNet,'10');assert.equal(old[2].totals.openingDebitBalance,'10');
 const locked=await json(await lock(),200);assert.equal(locked.status,'locked');assert.equal(locked.journalEntryId,journal.id);
 assert.deepEqual(await json(await lock({reason:` ${input.reason} `}),200),locked);
 const [metadata]=await prisma.$queryRaw<{lockedAt:Date;lockedBy:string;lockReason:string;lockEvidenceRef:string;lockPayloadDigest:string;lockRequestDigest:string}[]>`SELECT "lockedAt","lockedBy","lockReason","lockEvidenceRef","lockPayloadDigest","lockRequestDigest" FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND id=${set.id}`;
 assert.ok(metadata);assert.equal(metadata.lockedAt.toISOString(),locked.lockedAt);assert.equal(metadata.lockedBy,f.operator.id);assert.equal(metadata.lockReason,input.reason);assert.equal(metadata.lockEvidenceRef,input.evidenceRef);assert.equal(metadata.lockPayloadDigest,input.payloadDigest);assert.match(metadata.lockRequestDigest,/^[a-f0-9]{64}$/);
 for(const change of [{reason:'different'},{evidenceRef:'different'},{payloadDigest:'0'.repeat(64)}])assert.equal((await json(await lock(change),409)).code,'LOCK_CONFLICT');
 await prisma.accountingGrant.update({where:opKey,data:{canClose:false}});assert.equal((await json(await lock(),403)).code,'LOCK_FORBIDDEN');await prisma.accountingGrant.update({where:opKey,data:{canClose:true}});
 await prisma.workspaceMember.update({where:opKey,data:{isActive:false}});await json(await lock(),403);await prisma.workspaceMember.update({where:opKey,data:{isActive:true}});
 await prisma.accountingGrant.update({where:{workspaceId_userId:actor},data:{canClose:true}});c.as(f.admin);assert.equal((await json(await lock(),409)).code,'LOCK_CONFLICT');
 assert.equal((await json(await x.post(),200)).journal.id,journal.id);
 assert.equal((await json(await x.post({expectedRevision:2}),409)).code,'ALREADY_POSTED');
 assert.equal((await json(await x.d.save(x.hash,1),409)).code,'ALREADY_POSTED');
 const {POST:reverse}=await import('../app/api/journal-entries/[id]/reverse/route');
 const blocked=await reverse(integrationRequest(`/api/journal-entries/${journal.id}/reverse`,{method:'POST',body:JSON.stringify({workspaceId,entryDate:'2025-02-01'})}),{params:Promise.resolve({id:journal.id})});
 assert.equal(blocked.status,409);assert.deepEqual(await blocked.json(),{error:'OPENING_REVERSE_FORBIDDEN'});
 await prisma.accountingGrant.update({where:{workspaceId_userId:actor},data:{canClose:false}});
 const after=await openingState(prisma,workspaceId);const {audit,...unchanged}=after,{audit:prior,grants:_beforeGrants,...rest}=before,{grants:_afterGrants,...actual}=unchanged;assert.deepEqual(actual,rest);
 const added=audit.filter(a=>a.action==='OPENING_BALANCE_LOCKED');assert.equal(added.length,1);assert.equal(added[0].actorUserId,f.operator.id);assert.equal(added[0].resourceId,set.id);assert.deepEqual(added[0].after,{status:'locked',journalEntryId:journal.id,payloadDigest:input.payloadDigest,reason:input.reason,evidenceRef:input.evidenceRef,reconciled:true,noUnresolvedDifferences:true});assert.deepEqual(audit.filter(a=>a.action!=='OPENING_BALANCE_LOCKED'),prior);
 assert.deepEqual(await openingDraftRow(prisma,workspaceId),draft);assert.deepEqual(await openingState(prisma,foreign),other);
 const fresh=await reports();for(const [i,report] of fresh.entries()){
  assert.equal(report.openingCompleteness,'not_verified');assert.equal(report.openingTentative,false);assert.equal(report.openingLocked,true);
  assert.equal(report.queryHash,old[i].queryHash);assert.notEqual(report.datasetVersion,old[i].datasetVersion);
  assert.deepEqual(report.totals,old[i].totals);assert.deepEqual(report.account,old[i].account);
  const strip=(rows:Record<string,unknown>[])=>rows.map(({openingStatus,openingTentative,openingLocked,...row})=>{void openingStatus;void openingTentative;void openingLocked;return row;});
  assert.deepEqual(strip(report.rows),strip(old[i].rows));assert.ok(!JSON.stringify(report).includes(input.evidenceRef));
  const [get,path,opts,from]=reportCases[i];await json(await get(integrationRequest(`/api/accounting/ledger/${path}?workspaceId=${workspaceId}&from=${from}&to=2025-02-28${opts}&datasetVersion=${old[i].datasetVersion}${old[i].nextCursor?`&cursor=${encodeURIComponent(old[i].nextCursor)}`:''}`)),409);
 }
}));

test('opening lock fails closed on diverged journal and audit insert failure',{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock,set,journal}=await readyToLock(c,f);c.as(f.operator);
 const line=await prisma.journalLine.findFirstOrThrow({where:{workspaceId,entryId:journal.id,position:0}});
 await prisma.journalLine.update({where:{id:line.id},data:{credit:'16'}});
 assert.equal((await json(await lock(),409)).code,'JOURNAL_DIVERGED');assert.deepEqual(await openingSets(prisma,workspaceId),[set]);
 await prisma.journalLine.update({where:{id:line.id},data:{credit:line.credit}});
 const before=await openingState(prisma,workspaceId),draft=await openingDraftRow(prisma,workspaceId),name=`opening_lock_failure_${crypto.randomUUID().replaceAll('-','')}`;
 assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
 await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture lock audit failure'; END; $$`);
 try{
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."workspaceId"='${workspaceId}' AND NEW.action='OPENING_BALANCE_LOCKED') EXECUTE FUNCTION ${name}()`);
  await json(await lock(),500);assert.deepEqual(await openingSets(prisma,workspaceId),[set]);assert.deepEqual(await openingDraftRow(prisma,workspaceId),draft);assert.deepEqual(await openingState(prisma,workspaceId),before);
 }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "AuditLog"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);}
 assert.equal((await json(await lock(),200)).status,'locked');
}));

for(const revocation of ['grant','membership'] as const)for(const lockFirst of [false,true])test(`opening lock and ${revocation} revocation: ${lockFirst?'lock commits first':'revocation commits first'}`,{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock,set}=await readyToLock(c,f),userId=f.operator.id;c.as(f.operator);
 const revoke=(tx:RaceTx)=>revocation==='grant'?tx.$executeRaw`UPDATE "AccountingGrant" SET "canClose"=false WHERE "workspaceId"=${workspaceId} AND "userId"=${userId}`:tx.$executeRaw`UPDATE "WorkspaceMember" SET "isActive"=false WHERE "workspaceId"=${workspaceId} AND "userId"=${userId}`;
 const before=await openingState(prisma,workspaceId);
 const table=revocation==='grant'?'AccountingGrant':'WorkspaceMember';
 const waiting=(db:RaceDb,blocker:number,mutation:boolean)=>waitForOpeningWriter(()=>db.$queryRaw<{pid:number}[]>`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE ${mutation?`UPDATE "${table}"%`:`SELECT % FROM "${table}"%FOR SHARE%`} AND ${blocker}::int=ANY(pg_blocking_pids(pid))`,'auth row waiter must be blocked by the exact holder');
 const action='OPENING_BALANCE_LOCKED';
 if(!lockFirst){await withOpeningObserver(async(db,hold,start)=>{
  const h=await hold(revoke),request=start(lock);await waiting(db,h.pid,false);assert.deepEqual(await openingSets(db,workspaceId),[set]);h.release();await json(await request,403);
 });}else{
  const barrier=parseInt(crypto.randomUUID().slice(0,7),16)+1,name=`opening_lock_wait_${crypto.randomUUID().replaceAll('-','')}`;
  assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${barrier}); RETURN NEW; END; $$`);
  try{
   await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."workspaceId"='${workspaceId}' AND NEW.action='${action}') EXECUTE FUNCTION ${name}()`);
   await withOpeningObserver(async(db,hold,start)=>{
    const h=await hold(advisory(barrier)),request=start(lock),pid=await auditWait(db,barrier,h.pid);
    // Product grant updates wait at the Workspace gate; direct member updates wait on the held membership row.
    const {saveAccountingGrant}=await import('./accounting-admin-server');
    const rival=start(async()=>revocation==='grant'?(await saveAccountingGrant({workspaceId,userId:f.admin.id},{targetUserId:userId,canPost:false,canClose:false,reason:'Fixture revoke'})).canClose===false:await revoke(db)===1);
    if(revocation==='grant')await workspaceWait(db,pid);else await waiting(db,pid,true);
    assert.deepEqual(await openingSets(db,workspaceId),[set]);h.release();
    assert.equal((await json(await request,200)).status,'locked');assert.equal(await rival,true);await json(await lock(),403);
   });
  }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "AuditLog"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);}
 }
 const after=await openingState(prisma,workspaceId);assert.deepEqual(after.entries,before.entries);assert.deepEqual(after.periods,before.periods);assert.deepEqual(after.onboarding,before.onboarding);
 assert.equal((await openingSets(prisma,workspaceId))[0].status,lockFirst?'locked':'tentative');assert.equal(after.audit.filter(a=>a.action===action).length,lockFirst?1:0);
 if(revocation==='grant')assert.equal((await prisma.accountingGrant.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId,userId}}})).canClose,false);
 else assert.equal((await prisma.workspaceMember.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId,userId}}})).isActive,false);
}));

test('opening lock loses to a committed product grant revocation at the Workspace gate',{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock}=await readyToLock(c,f),userId=f.operator.id;c.as(f.operator);
 const {saveAccountingGrant}=await import('./accounting-admin-server');
 const reason='Fixture product revoke before lock',before=await openingState(prisma,workspaceId);
 const setState=(db:RaceDb)=>db.$queryRaw`SELECT to_jsonb(s) AS row FROM "OpeningBalanceSet" s WHERE "workspaceId"=${workspaceId}`;
 const sets=await setState(prisma),draft=await openingDraftRow(prisma,workspaceId),foreign=await openingState(prisma,f.workspaceB.id);
 const grantWhere={workspaceId_userId:{workspaceId,userId}},key=parseInt(crypto.randomUUID().slice(0,7),16)+1,name=`opening_product_revoke_${crypto.randomUUID().replaceAll('-','')}`;
 assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
 await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${key}); RETURN NEW; END; $$`);
 try{
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."workspaceId"='${workspaceId}' AND NEW.action='ACCOUNTING_GRANT_CHANGED') EXECUTE FUNCTION ${name}()`);
  await withOpeningObserver(async(db,hold,start)=>{
   const barrier=await hold(advisory(key));
   const grant=start(()=>saveAccountingGrant({workspaceId,userId:f.admin.id},{targetUserId:userId,canPost:false,canClose:false,reason}));
   const writer=await auditWait(db,key,barrier.pid),request=start(lock),waiter=await workspaceWait(db,writer);
   assert.notEqual(waiter,writer);assert.equal((await db.accountingGrant.findUniqueOrThrow({where:grantWhere})).canClose,true);
   assert.deepEqual(await openingState(db,workspaceId),before);assert.deepEqual(await setState(db),sets);
   barrier.release();assert.deepEqual(await grant,{userId,canClose:false,canPost:false});
   const committed=await db.accountingGrant.findUniqueOrThrow({where:grantWhere});assert.equal(committed.canClose,false);
   const audits=await db.auditLog.findMany({where:{workspaceId,action:'ACCOUNTING_GRANT_CHANGED'}});assert.equal(audits.length,1);
   assert.equal(audits[0].actorUserId,f.admin.id);assert.equal(audits[0].resourceId,committed.id);assert.equal(audits[0].reason,reason);
   assert.deepEqual(audits[0].before,{canPost:false,canClose:true});assert.deepEqual(audits[0].after,{userId,canPost:false,canClose:false,selfChange:false,selfConfirmed:false});
   assert.equal((await json(await request,403)).code,'LOCK_FORBIDDEN');
   const {grants,audit,...books}=await openingState(db,workspaceId),{grants:priorGrants,audit:priorAudit,...priorBooks}=before;
   assert.deepEqual(grants,priorGrants.map(g=>g.userId===userId?committed:g));
   assert.deepEqual(audit.filter(a=>a.id!==audits[0].id),priorAudit);assert.deepEqual(books,priorBooks);
   assert.deepEqual(await setState(db),sets);assert.deepEqual(await openingDraftRow(db,workspaceId),draft);assert.deepEqual(await openingState(db,f.workspaceB.id),foreign);
  });
 }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "AuditLog"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);}
}));

test('opening lock exhausts injected PostgreSQL 40P01 with 409 and no partial writes',{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock}=await readyToLock(c,f);c.as(f.operator);
 const name=`opening_lock_sqlstate_${crypto.randomUUID().replaceAll('-','')}`,seq=`${name}_seq`;
 assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
 const setState=()=>prisma.$queryRaw`SELECT to_jsonb(s) AS row FROM "OpeningBalanceSet" s WHERE "workspaceId"=${workspaceId}`;
 const before=await openingState(prisma,workspaceId),sets=await setState(),draft=await openingDraftRow(prisma,workspaceId);
 await prisma.$executeRawUnsafe(`CREATE SEQUENCE ${seq}`);
 try{
  await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('${seq}'); RAISE EXCEPTION 'fixture injected 40P01' USING ERRCODE='40P01'; END; $$`);
  try{
   await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} AFTER UPDATE ON "OpeningBalanceSet" FOR EACH ROW WHEN (NEW."workspaceId"='${workspaceId}' AND NEW.status='locked') EXECUTE FUNCTION ${name}()`);
   assert.equal((await json(await lock(),409)).code,'CONCURRENT_ACCOUNTING_CHANGE');
   const [attempts]=await prisma.$queryRawUnsafe<{last_value:bigint;is_called:boolean}[]>(`SELECT last_value,is_called FROM ${seq}`);
   assert.equal(attempts.is_called,true);assert.equal(attempts.last_value,BigInt(3));
   assert.deepEqual(await setState(),sets);assert.deepEqual(await openingDraftRow(prisma,workspaceId),draft);assert.deepEqual(await openingState(prisma,workspaceId),before);
  }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "OpeningBalanceSet"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);}
 }finally{await prisma.$executeRawUnsafe(`DROP SEQUENCE ${seq}`);}
 assert.equal((await json(await lock(),200)).status,'locked');
 assert.equal(await prisma.auditLog.count({where:{workspaceId,action:'OPENING_BALANCE_LOCKED'}}),1);
}));

for(const lockFirst of [false,true])test(`opening lock and month close serialize: ${lockFirst?'lock first':'close first'}`,{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock,set}=await readyToLock(c,f);c.as(f.operator);
 const {changeAccountingPeriod}=await import('./accounting-period-server');
 const close=()=>changeAccountingPeriod({workspaceId,userId:f.admin.id},'2025-01','close',{reason:'Fixture month close'});
 const before=await openingState(prisma,workspaceId),draft=await openingDraftRow(prisma,workspaceId);
 const action=lockFirst?'OPENING_BALANCE_LOCKED':'ACCOUNTING_PERIOD_CLOSED',barrier=parseInt(crypto.randomUUID().slice(0,7),16)+1,name=`opening_lock_close_${crypto.randomUUID().replaceAll('-','')}`;
 assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/);
 await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${barrier}); RETURN NEW; END; $$`);
 try{
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "AuditLog" FOR EACH ROW WHEN (NEW."workspaceId"='${workspaceId}' AND NEW.action='${action}') EXECUTE FUNCTION ${name}()`);
  await withOpeningObserver(async(db,hold,start)=>{
   const holder=await hold(advisory(barrier));
   const first=start<unknown>(lockFirst?lock:close),pid=await auditWait(db,barrier,holder.pid);
   const second=start<unknown>(lockFirst?close:lock);await workspaceWait(db,pid);
   assert.deepEqual(await openingSets(db,workspaceId),[set]);
   assert.equal(await db.accountingPeriod.count({where:{workspaceId,yearMonth:'2025-01',closedAt:{not:null}}}),0);
   holder.release();
   const lockResult=await (lockFirst?first:second),closeResult=await (lockFirst?second:first);
   assert.ok(lockResult instanceof Response);assert.equal((await json(lockResult,200)).status,'locked');assert.equal((closeResult as Awaited<ReturnType<typeof close>>).status,'closed');
  });
 }finally{await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "AuditLog"`);await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);}
 const after=await openingState(prisma,workspaceId);assert.deepEqual(after.entries,before.entries);assert.deepEqual(after.onboarding,before.onboarding);assert.deepEqual(await openingDraftRow(prisma,workspaceId),draft);
 assert.equal(after.periods.filter(p=>p.yearMonth==='2025-01'&&p.closedAt).length,1);
 const events=after.audit.filter(a=>a.action==='OPENING_BALANCE_LOCKED'||a.action==='ACCOUNTING_PERIOD_CLOSED');assert.equal(events.length,2);
 assert.equal(events.find(a=>a.action==='OPENING_BALANCE_LOCKED')?.actorUserId,f.operator.id);
 assert.equal(events.find(a=>a.action==='ACCOUNTING_PERIOD_CLOSED')?.actorUserId,f.admin.id);
}));

test('opening lock lets another workspace commit while its Workspace row is held',{skip:!enabled},()=>scenario(async(c,f)=>{
 const {prisma,workspaceId}=c,{lock,set}=await readyToLock(c,f),foreign=f.workspaceB.id;c.as(f.operator);
 const {changeAccountingPeriod}=await import('./accounting-period-server');
 const otherActor={workspaceId:foreign,userId:f.admin.id};
 await prisma.workspaceMember.upsert({where:{workspaceId_userId:otherActor},create:{...otherActor,role:'ADMIN'},update:{role:'ADMIN',isActive:true}});
 await prisma.workspace.update({where:{id:foreign},data:{booksStartDate:new Date('2025-01-01')}});
 const before=await openingState(prisma,workspaceId),other=await openingState(prisma,foreign);
 await prisma.accountingGrant.create({data:{...otherActor,canPost:false,canClose:true}});
 await withOpeningObserver(async(db,hold,start)=>{
  const holder=await hold(tx=>tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${workspaceId} FOR NO KEY UPDATE`),request=start(lock);
  const pid=await workspaceWait(db,holder.pid);
  const rival=start(()=>changeAccountingPeriod(otherActor,'2025-01','close',{reason:'Independent fixture close'}));
  const deadline=Promise.withResolvers<never>(),timer=setTimeout(()=>deadline.reject(new Error('foreign close did not finish while lock was blocked')),3000);
  try{assert.equal((await Promise.race([rival,deadline.promise])).status,'closed');}finally{clearTimeout(timer);}
  assert.equal(await db.auditLog.count({where:{workspaceId:foreign,action:'ACCOUNTING_PERIOD_CLOSED'}}),1);
  assert.equal(await workspaceWait(db,holder.pid),pid);assert.deepEqual(await openingSets(db,workspaceId),[set]);
  holder.release();assert.equal((await json(await request,200)).status,'locked');
 });
 const after=await openingState(prisma,workspaceId),otherAfter=await openingState(prisma,foreign);
 assert.deepEqual(after.entries,before.entries);assert.deepEqual(after.periods,before.periods);assert.equal(after.audit.filter(a=>a.action==='OPENING_BALANCE_LOCKED').length,1);
 assert.deepEqual(otherAfter.entries,other.entries);assert.equal(otherAfter.periods.filter(p=>p.yearMonth==='2025-01'&&p.closedAt).length,1);assert.deepEqual(await openingSets(prisma,foreign),[]);
}));
