import assert from "node:assert/strict";
import {chromium,expect,type Browser,type Route} from "@playwright/test";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
import {reconHeaders} from "../lib/accounting-recon-preview";
import {cleanOpening,openingState} from "../lib/accounting-opening-test-fixtures";

// Authenticated browser scenario for the S1 monthly reconciliation preview. Runs only against the isolated CI database.
const csv=(name:keyof typeof reconHeaders,rows:string[])=>({name:`${name}.csv`,mimeType:"text/csv",buffer:Buffer.from([reconHeaders[name].join(","),...rows].join("\n"))});
async function main(){
 const db=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
 assert.equal(process.env.INTEGRATION_TEST,"1");assert.ok(process.env.DATABASE_URL&&new URL(process.env.DATABASE_URL).href===db.href);
 const origin=new URL(process.env.AUTH_E2E_BASE_URL??"http://127.0.0.1:3100");
 assert.ok(origin.protocol==="http:"&&["127.0.0.1","localhost"].includes(origin.hostname));const base=origin.origin;
 const {prisma}=await import("../lib/prisma");let browser:Browser|undefined,workspaceId="",userId="",primary:unknown;
 try{
  const suffix=crypto.randomUUID(),email=`recon-${suffix}@example.test`;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
  const context=await browser.newContext();
  assert.equal((await context.request.post(`${base}/api/auth/sign-up/email`,{data:{name:"검증 사용자",email,password:`Fixture-${suffix}-A1!`,callbackURL:"/"}})).status(),200);
  userId=(await (await context.request.get(`${base}/api/auth/me`)).json()).user.id;
  const made=await context.request.post(`${base}/api/auth/workspaces`,{data:{name:`Recon ${suffix}`}});assert.equal(made.status(),201);workspaceId=(await made.json()).workspace.id;
  await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}});
  const mk=(code:string,cls:"asset"|"equity",nb:"debit"|"credit",partnerRequired=false)=>prisma.glAccount.create({data:{workspaceId,code,name:code,class:cls,normalBalance:nb,partnerRequired}});
  const bank=await mk("EBANK","asset","debit"),ar=await mk("EAR","asset","debit",true),owner=await mk("EOWNER","equity","credit");
  const p=await prisma.vendor.create({data:{workspaceId,code:"EP",name:"검증 거래처",codeType:"비사업자(내국인)"}});
  const opening=await prisma.journalEntry.create({data:{workspaceId,status:"posted",source:"opening",entryDate:new Date("2025-01-01"),processedAt:new Date(),lines:{create:[{accountId:bank.id,debit:"100",credit:"0",position:0},{accountId:ar.id,vendorId:p.id,debit:"50",credit:"0",position:1},{accountId:owner.id,debit:"0",credit:"150",position:2}]}}});
  const map=[`account,B,${bank.id}`,`account,A,${ar.id}`,`account,O,${owner.id}`,`partner,P,${p.id}`];
  const files=(gl:string[],sub:string[])=>({recon_map:csv("recon_map",map),recon_gl:csv("recon_gl",gl),recon_ar_ap:csv("recon_ar_ap",sub)});
  const GL=["B,0,0,100,0,100,0","A,0,0,50,0,50,0","O,0,0,0,150,0,150"],SUB=["A,P,0,0,50,0,50,0"];
  const page=await context.newPage();page.setDefaultTimeout(15000);
  // Test-only probe: records when each recon fetch and its JSON body settle, can ignore the page's abort signal (late responses really arrive) and can hold one JSON body.
  await page.addInitScript(()=>{
   type Rec={fetchDone:boolean;jsonDone:boolean;failed:boolean;jsonGate?:Promise<void>;release?:()=>void};
   const w=window as unknown as {__reconFetches:Rec[];__reconIgnoreAbort?:boolean;__reconJsonDelayNext?:boolean};
   w.__reconFetches=[];const orig=window.fetch.bind(window);
   window.fetch=(input:RequestInfo|URL,init?:RequestInit)=>{
    if(!String(input).includes("/api/accounting/recon-preview"))return orig(input,init);
    const rec:Rec={fetchDone:false,jsonDone:false,failed:false};w.__reconFetches.push(rec);
    if(w.__reconJsonDelayNext){w.__reconJsonDelayNext=false;rec.jsonGate=new Promise<void>(resolve=>{rec.release=resolve;});}
    return orig(input,w.__reconIgnoreAbort?{...init,signal:undefined}:init).then(res=>{rec.fetchDone=true;const json=res.json.bind(res);res.json=async()=>{try{if(rec.jsonGate)await rec.jsonGate;return await json();}finally{rec.jsonDone=true;}};return res;},err=>{rec.failed=true;throw err;});
   };
  });const errors:string[]=[];page.on("pageerror",e=>errors.push(e.name));
  const fill=async(month:string,f:ReturnType<typeof files>)=>{await page.getByLabel("대사 월").fill(month);for(const [k,v] of Object.entries(f))await page.locator(`input[name=${k}]`).setInputFiles(v);};
  // The page error region. A page-wide alert-role locator also matches the Next.js route announcer, so error assertions are scoped to this element and still require its alert role.
  const errorBox=async()=>{const x=page.getByTestId("recon-error");await expect(x).toHaveAttribute("role","alert");return x;};
  const submit=async()=>{const r=page.waitForResponse(x=>new URL(x.url()).pathname==="/api/accounting/recon-preview"&&x.request().method()==="POST");await page.getByRole("button",{name:"비교",exact:true}).click();const res=await r;assert.match(res.headers()["cache-control"],/no-store/);return res;};
  const before=await openingState(prisma,workspaceId);

  // Entry link from the accounting home, wording and not-eligible guidance (no locked set yet).
  await page.goto(`${base}/accounting`,{waitUntil:"domcontentloaded"});await page.getByRole("link",{name:"월별 대사 미리보기"}).click();
  await expect(page.getByText("AR/AP 완전성 검증이 아닙니다",{exact:false})).toBeVisible();
  await expect(page.getByRole("button",{name:/저장|승격|확정|인증/})).toHaveCount(0);
  await fill("2025-01",files(GL,SUB));assert.equal((await submit()).status(),409);
  await expect(await errorBox()).toContainText("잠금이 끝난 이관 사업장");await expect(page.getByTestId("recon-target-month")).toHaveCount(0);

  // Lock the opening set (fixture) then compare.
  const d="a".repeat(64);
  await prisma.$executeRaw`INSERT INTO "OpeningBalanceSet" (id,"workspaceId","asOfDate",status,"journalEntryId","postedBy","lockedAt","lockedBy","lockReason","lockEvidenceRef","lockPayloadDigest","lockRequestDigest") VALUES (gen_random_uuid()::text,${workspaceId},'2024-12-31'::date,'locked',${opening.id},'fixture',now(),'fixture','fixture','fixture',${d},${d})`;
  const open=await openingState(prisma,workspaceId);
  await fill("2025-01",files(GL,SUB));assert.equal((await submit()).status(),200);
  await expect(page.getByTestId("recon-target-month")).toHaveText("대상 월: 2025-01");
  await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 0건 · 자료누락·미지정 진단 0건");await expect(page.getByTestId("recon-counts")).toContainText("세무 검토 미검토");
  // The standing disclaimer is allowed; only a result badge or action claiming completion/certification is forbidden.
  const resultBox=page.getByTestId("recon-result");
  await expect(resultBox.getByRole("status")).toHaveCount(0);await expect(resultBox.getByRole("button")).toHaveCount(0);await expect(resultBox.getByRole("link")).toHaveCount(0);
  await expect(resultBox.getByText(/^(대사 완료|세무 인증됨|검증 완료|전체 일치)$/)).toHaveCount(0);
  await expect(page.getByText("대사 완료·세무 인증이 아닙니다",{exact:false})).toBeVisible();

  // Editing the month or any file clears the previous result.
  await page.getByLabel("대사 월").fill("2025-02");await expect(page.getByTestId("recon-target-month")).toHaveCount(0);
  await fill("2025-01",files(["B,0,0,100,0,100,0","A,0,0,50,0,50,0","O,0,0,0,149,0,149"],SUB));assert.equal((await submit()).status(),200);
  await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 1건");await expect(page.getByRole("cell",{name:/EOWNER/})).toBeVisible();
  await page.locator("input[name=recon_gl]").setInputFiles(csv("recon_gl",GL));await expect(page.getByTestId("recon-target-month")).toHaveCount(0);

  // Missing external detail is unverifiable, not an amount difference.
  await fill("2025-01",files(GL,[]));assert.equal((await submit()).status(),200);
  await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 0건 · 자료누락·미지정 진단 1건");await expect(page.getByTestId("recon-unverifiable")).toContainText("외부 상세 미제공");

  // Races. Each hold registers ONE matcher/handler pair and unroutes exactly that pair. Barriers are explicit: handler entered (seen), upstream finished (upstream), response or failure handed to the page (delivered), page-side fetch/json settled (fetchDone/jsonDone/failed). No frame polling.
  const probe=(i:number,key:"fetchDone"|"jsonDone"|"failed")=>page.waitForFunction(([n,k])=>(window as unknown as {__reconFetches:Record<string,boolean>[]}).__reconFetches[n as number]?.[k as string]===true,[i,key] as [number,string]);
  const fetchCount=()=>page.evaluate(()=>(window as unknown as {__reconFetches:unknown[]}).__reconFetches.length);
  const flag=(name:"__reconIgnoreAbort"|"__reconJsonDelayNext",value:boolean)=>page.evaluate(([n,v])=>{(window as unknown as Record<string,boolean>)[n as string]=v as boolean;},[name,value] as [string,boolean]);
  const releaseJson=(i:number)=>page.evaluate(n=>(window as unknown as {__reconFetches:{release?:()=>void}[]}).__reconFetches[n].release?.(),i);
  const macrotask=()=>page.evaluate(()=>new Promise<void>(resolve=>setTimeout(resolve,0)));
  const hold=async(mode:"success"|"http500"|"netfail")=>{
   const gate=Promise.withResolvers<void>(),seen=Promise.withResolvers<void>(),upstream=Promise.withResolvers<void>(),delivered=Promise.withResolvers<string>();let taken=false;
   const matcher=(url:URL)=>url.pathname==="/api/accounting/recon-preview";
   const handler=async(route:Route)=>{
    if(route.request().method()!=="POST"||taken){await route.continue();return;}
    taken=true;seen.resolve();
    const real=mode==="success"?await route.fetch():null;upstream.resolve();
    await gate.promise;
    try{
     if(mode==="success")await route.fulfill({response:real!});
     else if(mode==="http500")await route.fulfill({status:500,json:{error:"합성 지연 실패"}});
     else await route.abort("failed");
     delivered.resolve("delivered");
    }catch(err){delivered.resolve(`not delivered: ${err instanceof Error?err.message:String(err)}`);}
   };
   await page.route(matcher,handler);
   return {seen:seen.promise,upstream:upstream.promise,delivered:delivered.promise,release:()=>gate.resolve(),dispose:()=>page.unroute(matcher,handler)};
  };
  const submitNoWait=()=>page.getByRole("button",{name:"비교",exact:true}).click();
  const idle=()=>expect(page.getByRole("button",{name:"비교",exact:true})).toBeEnabled();
  const DIFF_GL=["B,0,0,100,0,100,0","A,0,0,50,0,50,0","O,0,0,0,149,0,149"];
  await flag("__reconIgnoreAbort",true); // ignoreAbort: the page's abort is not honoured by the transport, so a late response really arrives and only the page's generation guard can discard it
  {
   // late success after a month change
   const h=await hold("success"),i=await fetchCount();
   await fill("2025-01",files(GL,SUB));await submitNoWait();await h.seen;await h.upstream;
   await page.getByLabel("대사 월").fill("2025-02");
   h.release();assert.equal(await h.delivered,"delivered");await probe(i,"fetchDone");await macrotask();
   await expect(page.getByTestId("recon-target-month")).toHaveCount(0);await expect(page.getByTestId("recon-error")).toHaveCount(0);await idle();await h.dispose();
  }
  {
   // JSON body still pending when the input changes, then settles
   const h=await hold("success"),i=await fetchCount();await flag("__reconJsonDelayNext",true);
   await fill("2025-01",files(GL,SUB));await submitNoWait();await h.seen;h.release();assert.equal(await h.delivered,"delivered");await probe(i,"fetchDone");
   await page.locator("input[name=recon_gl]").setInputFiles(csv("recon_gl",GL));
   await releaseJson(i);await probe(i,"jsonDone");await macrotask();
   await expect(page.getByTestId("recon-target-month")).toHaveCount(0);await expect(page.getByTestId("recon-error")).toHaveCount(0);await idle();await h.dispose();
  }
  {
   // late HTTP error after a file change
   const h=await hold("http500"),i=await fetchCount();
   await fill("2025-01",files(GL,SUB));await submitNoWait();await h.seen;await h.upstream;
   await page.locator("input[name=recon_gl]").setInputFiles(csv("recon_gl",GL));
   h.release();assert.equal(await h.delivered,"delivered");await probe(i,"fetchDone");await macrotask();
   await expect(page.getByTestId("recon-error")).toHaveCount(0);await expect(page.getByTestId("recon-target-month")).toHaveCount(0);await idle();await h.dispose();
  }
  {
   // late network failure of an older request after a newer resubmit succeeded: its catch/finally must not touch the new result or busy state
   const h=await hold("netfail"),i=await fetchCount();
   await fill("2025-01",files(GL,SUB));await submitNoWait();await h.seen;await h.upstream;
   await page.locator("input[name=recon_gl]").setInputFiles(csv("recon_gl",DIFF_GL));
   assert.equal((await submit()).status(),200);await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 1건");
   h.release();assert.equal(await h.delivered,"delivered");await probe(i,"failed");await macrotask();
   await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 1건");await expect(page.getByTestId("recon-error")).toHaveCount(0);await idle();await h.dispose();
  }
  {
   // older success delivered after a newer resubmit already showed its result
   const h=await hold("success"),i=await fetchCount();
   await fill("2025-01",files(GL,SUB));await submitNoWait();await h.seen;await h.upstream;
   await page.locator("input[name=recon_gl]").setInputFiles(csv("recon_gl",DIFF_GL));
   assert.equal((await submit()).status(),200);await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 1건");
   h.release();assert.equal(await h.delivered,"delivered");await probe(i,"fetchDone");await macrotask();
   await expect(page.getByTestId("recon-counts")).toContainText("금액·등식 차이 항목 1건");await expect(page.getByTestId("recon-counts")).not.toContainText("금액·등식 차이 항목 0건");await idle();await h.dispose();
  }
  await flag("__reconIgnoreAbort",false);

  // Invalid input shows a reason and no stale result.
  await fill("2025-01",files(["B,,0,0,0,0,0"],SUB));assert.equal((await submit()).status(),400);
  await expect(await errorBox()).toContainText("빈 칸은 0이 아닙니다");await expect(page.getByTestId("recon-target-month")).toHaveCount(0);
  assert.deepEqual(await openingState(prisma,workspaceId),open);assert.equal(before.entries.length,open.entries.length);

  // VIEWER: the API refuses and the page explains the permission.
  await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId}},data:{role:"VIEWER"}});
  await page.reload({waitUntil:"domcontentloaded"});await fill("2025-01",files(GL,SUB));assert.equal((await submit()).status(),403);
  await expect(await errorBox()).toContainText("ADMIN 또는 OPERATOR");await expect(page.getByTestId("recon-target-month")).toHaveCount(0);
  assert.deepEqual(await openingState(prisma,workspaceId),open);assert.deepEqual(errors,[]);
  console.log("accounting recon preview browser PASS: real auth, entry link, not-eligible, exact compare, stale clear, unverifiable detail, no write, VIEWER denied");
 }catch(e){primary=e;}finally{
  try{await browser?.close();}finally{
   try{if(workspaceId){await cleanOpening(prisma,[workspaceId],undefined);await prisma.workspace.delete({where:{id:workspaceId}});}if(userId)await prisma.user.delete({where:{id:userId}});}
   finally{await prisma.$disconnect();}
  }
 }
 if(primary)throw primary;
}
main().catch((e:unknown)=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1;});
