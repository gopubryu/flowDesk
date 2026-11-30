import assert from "node:assert/strict";
import {chromium,expect,type Browser,type Locator,type Page} from "@playwright/test";
import type {OpeningResult} from "../lib/accounting-opening-csv";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
import {cleanOpening,ledgerEvidence,openingPath,openingSamples,openingState,seedOpening} from "../lib/accounting-opening-test-fixtures";

const successLabel="검증 통과(미저장)";

async function expectNoPreview(card:Locator){
 await expect(card.getByText(successLabel,{exact:true})).toHaveCount(0);
 await expect(card.getByTestId("opening-csv-preview")).toHaveCount(0);
 await expect(card.getByTestId("opening-csv-totals")).toHaveText("후보 차변 / 대변: - / -");
 await expect(card.getByText("GL 요약 차변 / 대변:",{exact:false})).toHaveCount(0);
}

// Synthetic race in the same real browser: make fetch or JSON delivery ignore
// cancellation so the corresponding request identity check has to reject it.
async function latePreview(page:Page,card:Locator,good:OpeningResult,phase:"fetch"|"json"){
 assert.ok(good.preview);
 const old={...good,preview:{...good.preview,candidateTotals:{debit:"987",credit:"987"}}};
 await page.evaluate(({path,old,good,phase})=>{
  const original=window.fetch;
  let count=0,release!:()=>void,oldSignal:AbortSignal|undefined;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const marker=document.createElement("output");marker.id="opening-test-race";marker.hidden=true;document.body.append(marker);
  // Method syntax avoids tsx's Node-scoped __name helper in the serialized callback.
  const fixture={
   response(body:unknown){return new Response(JSON.stringify(body),{headers:{"content-type":"application/json"}});},
   async afterGate(){
    marker.dataset.waiting=phase;
    await gate;
    marker.dataset.delivered=phase;
    return old;
   },
   async fetch(input:RequestInfo|URL,init?:RequestInit){
    if(typeof input!=="string"||!input.startsWith(`${path}?`)||init?.method!=="POST")return original.call(window,input,init);
    count++;marker.dataset.count=String(count);
    if(count!==1)return fixture.response(good);
    oldSignal=init.signal??undefined;
    oldSignal?.addEventListener("abort",()=>{marker.dataset.aborted="yes";},{once:true});
    if(phase==="fetch"){
     const first=fixture.response(await fixture.afterGate()),json=first.json.bind(first);
     first.json=()=>{marker.dataset.oldBodyRead="yes";return json();};return first;
    }
    const first=fixture.response(old);first.json=fixture.afterGate;return first;
   },
  };
  window.fetch=fixture.fetch;
  marker.addEventListener("release",release);
  marker.addEventListener("restore",()=>{release();window.fetch=original;marker.remove();},{once:true});
 },{path:openingPath,old,good,phase});
 const marker=page.locator("#opening-test-race"),date=card.getByLabel("자료 기준일"),submit=card.getByRole("button",{name:"CSV 검증",exact:true});
 const totals=card.getByTestId("opening-csv-totals");
 try{
  await submit.click();await expect(marker).toHaveAttribute("data-waiting",phase);
  await date.fill("2024-12-29");await expect(marker).toHaveAttribute("data-aborted","yes");await expectNoPreview(card);
  await date.fill("2024-12-31");await submit.click();await expect(marker).toHaveAttribute("data-count","2");
  await expect(totals).toHaveText("후보 차변 / 대변: 15 / 15");
  await marker.dispatchEvent("release");await expect(marker).toHaveAttribute("data-delivered",phase);
  // Drain the resumed promise chain and give React a render opportunity after release.
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  if(phase==="fetch")assert.equal(await marker.getAttribute("data-old-body-read"),null,"superseded fetch response body must not be read");
  await expect(totals).toHaveText("후보 차변 / 대변: 15 / 15",{timeout:1000});
  await expect(card.getByRole("status")).toHaveText(successLabel);
 }finally{await marker.dispatchEvent("restore");}
}

async function nativeAbort(page:Page,card:Locator){
 const endpoint=(url:URL)=>url.pathname===openingPath;
 const held=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),routed=Promise.withResolvers<void>();
 let entered=false;
 const intercept:Parameters<Page["route"]>[1]=async route=>{
  entered=true;held.resolve();await release.promise;
  try{await route.abort();}catch{/* Native cancellation may already have closed the route. */}
  finally{routed.resolve();}
 };
 await page.route(endpoint,intercept);
 try{
  const failed=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="POST"&&endpoint(new URL(r.url()))});
  await card.getByRole("button",{name:"CSV 검증",exact:true}).click();
  await Promise.race([held.promise,failed.then(()=>{throw new Error("Request failed before fixture release");})]);
  await card.getByLabel("자료 기준일").fill("2024-12-29");
  // Wait for the native failure before releasing the server-side route barrier.
  assert.match((await failed).failure()?.errorText??"",/ERR_ABORTED/i);
  await expectNoPreview(card);await expect(card.getByRole("alert")).toHaveCount(0);
 }finally{
  release.resolve();await page.unroute(endpoint,intercept);
  // If the route was entered, let any handler already holding it finish.
  if(entered)await routed.promise;
 }
 await card.getByLabel("자료 기준일").fill("2024-12-31");
}

async function sameInputFailures(page:Page,card:Locator,good:OpeningResult){
 const endpoint=(url:URL)=>url.pathname===openingPath;
 const button=card.getByRole("button",{name:"CSV 검증",exact:true});
 const alert=card.getByRole("alert");
 const isPreview=(request:{url():string;method():string})=>request.method()==="POST"&&endpoint(new URL(request.url()));
 async function reply(status:number,data:unknown){
  await page.route(endpoint,route=>route.fulfill({status,json:data}),{times:1});
  const pending=page.waitForResponse(r=>isPreview(r.request()));
  await button.click();const r=await pending;assert.equal(r.status(),status);await r.finished();
 }
 for(const kind of ["http","network","invalid"] as const){
  await reply(200,good);await expect(card.getByRole("status")).toHaveText(successLabel);
  await expect(card.getByTestId("opening-csv-totals")).toHaveText("후보 차변 / 대변: 15 / 15");
  // No input edits after this success; only a new click can clear it.
  if(kind==="http"){
   await reply(503,{error:"합성 HTTP 오류"});await expect(alert).toHaveText("[503] 합성 HTTP 오류");
  }else if(kind==="network"){
   await page.route(endpoint,route=>route.abort("failed"),{times:1});
   const failed=page.waitForEvent("requestfailed",{predicate:isPreview});
   await button.click();assert.ok((await failed).failure());await expect(alert).toHaveText("CSV 검증 결과를 받지 못했습니다. 다시 시도하세요.");
  }else{
   await reply(200,{...good,applicable:false,completeness:"invalid",preview:null,
    errors:[{file:"opening_gl",code:"UNBALANCED",message:"합성 차대 불일치"}]});
   await expect(card.getByRole("status")).toHaveText("검증 불가");
   await expect(card.getByText("합성 차대 불일치",{exact:true})).toBeVisible();
  }
  await expect(button).toBeEnabled();await expectNoPreview(card);
 }
}

async function main(){
 const db=assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
 assert.equal(process.env.INTEGRATION_TEST,"1");assert.ok(process.env.DATABASE_URL&&new URL(process.env.DATABASE_URL).href===db.href);
 const origin=new URL(process.env.AUTH_E2E_BASE_URL??"http://127.0.0.1:3100");
 assert.ok(origin.protocol==="http:"&&["127.0.0.1","localhost"].includes(origin.hostname));const base=origin.origin;
 const {prisma}=await import("../lib/prisma");let browser:Browser|undefined,workspaceId="",userId="",primary:unknown;
 try{
  const suffix=crypto.randomUUID(),email=`opening-${suffix}@example.test`;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
  const context=await browser.newContext();
  const signed=await context.request.post(`${base}/api/auth/sign-up/email`,{data:{name:"검증 사용자",email,password:`Fixture-${suffix}-A1!`,callbackURL:"/"}});
  assert.equal(signed.status(),200);const who=await context.request.get(`${base}/api/auth/me`);assert.equal(who.status(),200);userId=(await who.json()).user.id;
  const made=await context.request.post(`${base}/api/auth/workspaces`,{data:{name:`Opening ${suffix}`}});assert.equal(made.status(),201);workspaceId=(await made.json()).workspace.id;
  await seedOpening(prisma,workspaceId);
  const ledger=async()=>{const r=await context.request.get(`${base}/api/accounting/ledger/trial-balance?workspaceId=${workspaceId}&from=2025-01-01&to=2025-01-31`);return ledgerEvidence(new Response(await r.text(),{status:r.status()}));};
  const journals=async()=>{const r=await context.request.get(`${base}/api/journal-entries?workspaceId=${workspaceId}`);assert.equal(r.status(),200);return r.json();};
  const before=await openingState(prisma,workspaceId),beforeLedger=await ledger(),beforeJournals=await journals();assert.equal(beforeJournals.length,2);assert.equal(before.entries.length,2);assert.equal(beforeLedger.totals.periodDebit,"70");
  const page=await context.newPage();page.setDefaultTimeout(15000);const errors:string[]=[];page.on("pageerror",e=>errors.push(e.name));
  await page.goto(`${base}/accounting/start`,{waitUntil:"domcontentloaded"});
  await page.getByRole("link",{name:"이관 CSV 검증으로 이동"}).click();
  const card=page.locator("#opening-csv"),date=card.getByLabel("자료 기준일"),button=card.getByRole("button",{name:"CSV 검증",exact:true});
  await date.fill("2024-12-31");
  for(const {key,name,text} of openingSamples())await card.locator(`input[name=${key}]`).setInputFiles({name,mimeType:"text/csv",buffer:Buffer.from(text)});
  const sent=page.waitForResponse(r=>r.url().includes(openingPath)&&r.request().method()==="POST");
  await button.click();const response=await sent;assert.equal(response.status(),200);assert.match(response.headers()["cache-control"],/no-store/);
  const good=await response.json() as OpeningResult;assert.equal(good.applicable,true);
  await expect(card.getByRole("status")).toHaveText(successLabel);await expect(card.getByTestId("opening-csv-totals")).toContainText("15 / 15");
  await expect(card.getByTestId("opening-csv-preview")).toContainText("검증 거래처 P");await expect(card.getByRole("button",{name:/확정/})).toHaveCount(0);
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await ledger(),beforeLedger);assert.deepEqual(await journals(),beforeJournals);
  await date.fill("2024-12-30");await expect(card.getByTestId("opening-csv-preview")).toHaveCount(0);await expect(card.getByTestId("opening-csv-totals")).toContainText("- / -");
  await button.click();await expect(card.getByRole("status")).toHaveText("검증 불가");await expect(card).toContainText("2일");
  await expectNoPreview(card);
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await ledger(),beforeLedger);assert.deepEqual(await journals(),beforeJournals);
  console.log("accounting opening CSV browser: real-auth success and invalid gap leave DB and ledger unchanged");

  // Intercepted only: native cancellation, non-cooperative late delivery, and injected failures.
  await date.fill("2024-12-31");await nativeAbort(page,card);
  await latePreview(page,card,good,"fetch");await latePreview(page,card,good,"json");
  await sameInputFailures(page,card,good);
  console.log("accounting opening CSV browser: intercepted abort, both late delivery phases and same-input failures passed");
  // Separate real-auth save scenario; the existing posted preview fixture must not save.
 const draftPath="/api/accounting/opening-csv/draft";
 await button.click();await expect(card.getByRole("status")).toHaveText(successLabel);
 const save=card.getByRole("button",{name:"잠정 초안 저장",exact:true});
 const postedDenied=page.waitForResponse(r=>new URL(r.url()).pathname===draftPath&&r.request().method()==="POST");
 await save.click();const denied=await postedDenied;assert.equal(denied.status(),409);assert.equal((await denied.json()).code,"BOOKS_ACTIVITY");
 assert.deepEqual(await openingState(prisma,workspaceId),before);
 await prisma.journalEntry.deleteMany({where:{workspaceId,status:"posted"}});
 const beforeSave=await openingState(prisma,workspaceId),ledgerBeforeSave=await ledger(),journalsBeforeSave=await journals();
 await expect(card.getByText("저장 차변 / 대변: - / -",{exact:true})).toBeVisible();
 await button.click();await expect(save).toBeEnabled();
 const write=page.waitForResponse(r=>new URL(r.url()).pathname===draftPath&&r.request().method()==="POST");await save.click();assert.equal((await write).status(),200);
 const saved=card.getByTestId("opening-csv-saved-draft");await expect(saved).toContainText("개정 1");await expect(saved).toContainText("15 / 15");
 await page.reload({waitUntil:"domcontentloaded"});await expect(saved).toContainText("검증 거래처 P");await expect(saved).toContainText("개정 1");
 const {audit,...afterSave}=await openingState(prisma,workspaceId),{audit:oldAudit,...beforeRest}=beforeSave;
 assert.deepEqual(afterSave,beforeRest);assert.equal(audit.length,oldAudit.length+1);assert.deepEqual(await journals(),journalsBeforeSave);assert.deepEqual(await ledger(),ledgerBeforeSave);
 const warning=saved.getByText("현재 상태와 불일치",{exact:false});
 const refresh=card.getByRole("button",{name:"저장된 초안 다시 조회",exact:true});
 const noPosting=async()=>{
  await expect(card.getByRole("button",{name:/확정|게시|post|finaliz/i})).toHaveCount(0);
  await expect(card.getByRole("link",{name:/확정|게시|post|finaliz/i})).toHaveCount(0);
 };
 const reloadDraft=async()=>{
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname===draftPath&&r.request().method()==="GET");
  await refresh.click();assert.equal((await pending).status(),200);
  await expect(saved).toContainText("개정 1");await expect(saved).toContainText("15 / 15");await noPosting();
 };
 const account=beforeSave.accounts.find(a=>a.code==="BANK")!,vendor=beforeSave.vendors.find(v=>v.code==="P")!,entry=beforeSave.entries.find(e=>e.status==="draft")!;
 const cases=[
  {label:"settings",change:()=>prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2024-12-31")}}),undo:()=>prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2025-01-01")}})},
  {label:"close",change:()=>prisma.accountingPeriod.create({data:{workspaceId,yearMonth:"2025-01",closedAt:new Date()}}),undo:()=>prisma.accountingPeriod.delete({where:{workspaceId_yearMonth:{workspaceId,yearMonth:"2025-01"}}})},
  {label:"account",change:()=>prisma.glAccount.update({where:{id:account.id},data:{code:"BANK2"}}),undo:()=>prisma.glAccount.update({where:{id:account.id},data:{code:account.code}})},
  {label:"vendor",change:()=>prisma.vendor.update({where:{id:vendor.id},data:{code:"P2"}}),undo:()=>prisma.vendor.update({where:{id:vendor.id},data:{code:vendor.code}})},
  {label:"posted",change:()=>prisma.journalEntry.update({where:{id:entry.id},data:{status:"posted",processedAt:new Date()}}),undo:()=>prisma.journalEntry.update({where:{id:entry.id},data:{status:"draft",processedAt:entry.processedAt}})},
 ];
 await expect(warning).toHaveCount(0);await noPosting();
 for(const fixture of cases){
  await fixture.change();
  try{await reloadDraft();await expect(warning,fixture.label).toBeVisible();}
  finally{await fixture.undo();}
  await reloadDraft();await expect(warning,`${fixture.label}: restored fixture`).toHaveCount(0);
 }
 console.log("accounting opening draft browser PASS: real-auth save/reload, independent settings/close/account/vendor/posted stale warnings, no posting controls");
 await prisma.accountingGrant.create({data:{workspaceId,userId,canPost:true}});
 await refresh.click();const post=saved.getByRole("button",{name:"잠정 기초전표 게시",exact:true});await expect(post).toBeEnabled();
 page.once("dialog",d=>d.accept());
 const posting=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/accounting/opening-csv/post"&&r.request().method()==="POST");
 await post.click();const posted=await posting;assert.equal(posted.status(),200);const postedJournal=(await posted.json()).journal;
 const postedLink=saved.getByRole("link",{name:"잠정 기초·미확정 전표 보기",exact:true});await expect(postedLink).toBeVisible();
 const afterPost=await ledger();assert.equal(afterPost.totals.periodDebit,"15");assert.equal(afterPost.openingCompleteness,"not_verified");assert.equal(afterPost.openingTentative,true);
 await page.reload({waitUntil:"domcontentloaded"});
 await expect(postedLink).toHaveAttribute("href",`/accounting/journals/${postedJournal.id}`);
 await expect(saved).toContainText("초안 교체 불가");await expect(post).toHaveCount(0);await expect(save).toHaveCount(0);
 await expect(date).toBeDisabled();for(const {key} of openingSamples())await expect(card.locator(`input[name=${key}]`)).toBeDisabled();
 const reloadPosted=page.waitForResponse(r=>new URL(r.url()).pathname===draftPath&&r.request().method()==="GET");
 await refresh.click();const readBack=await reloadPosted;assert.equal(readBack.status(),200);assert.equal((await readBack.json()).openingJournalId,postedJournal.id);
 await expect(postedLink).toHaveAttribute("href",`/accounting/journals/${postedJournal.id}`);await expect(save).toHaveCount(0);
 await postedLink.click();await expect(page.getByRole("heading",{name:"전표 상세"})).toBeVisible();await expect(page).toHaveURL(new RegExp(`/accounting/journals/${postedJournal.id}$`));
 await expect(page.getByText("잠정 기초·미확정",{exact:true}).first()).toBeVisible();await expect(page.getByRole("button",{name:"역분개 실행"})).toHaveCount(0);
 await page.goto(`${base}/accounting/ledger`,{waitUntil:"domcontentloaded"});
 const queryLedger=page.getByRole("button",{name:"조회",exact:true});await expect(queryLedger).toBeEnabled();
 await page.getByRole("tab",{name:"시산표"}).click();await page.getByLabel("시작일").fill("2025-02-01");await page.getByLabel("종료일").fill("2025-02-28");
 await queryLedger.click();
 await expect(page.getByRole("note").filter({hasText:"잠정 기초·미확정 금액이 보고서에 반영됩니다."})).toContainText("조회 기간 전 금액은 기초잔액에 반영됩니다.");
 await expect(page.getByTestId("ledger-totals")).toContainText("전체 기간 차변 0 / 대변 0");
 await expect(page.getByTestId("ledger-totals")).toContainText("기말 차변잔액 10 / 대변잔액 10");
 await page.goto(`${base}/accounting/start`,{waitUntil:"domcontentloaded"});
 console.log("opening tentative post browser PASS: real auth, persisted link, replacement blocked, in-period inclusion, prior-period tentative notice and no generic reversal");
 const lockForm=saved.getByRole("form",{name:"기초잔액 잠금"});
 const lockButton=lockForm.getByRole("button",{name:"기초잔액 잠금",exact:true});await expect(lockButton).toBeDisabled();
 await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId}},data:{canPost:false,canClose:true}});
 await refresh.click();await expect(lockButton).toBeEnabled();
 await lockForm.getByLabel("잠금 사유").fill("테스트 대조");await lockForm.getByLabel("대조 자료 참조").fill("Fixture closing 2024-12-31 v1");
 await lockForm.getByLabel("결산 자료와 대조를 완료했습니다").check();await lockForm.getByLabel("미해결 차이가 없습니다").check();
 const beforeLock=await openingState(prisma,workspaceId),beforeLockLedger=await ledger();
 page.once("dialog",d=>d.accept());
 const lockResponse=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/accounting/opening-csv/lock"&&r.request().method()==="POST");await lockButton.click();assert.equal((await lockResponse).status(),200);
 await expect(lockButton).toHaveCount(0);await expect(saved.getByRole("status")).toContainText("기초잔액 잠금");
 await page.reload({waitUntil:"domcontentloaded"});const lockedLink=saved.getByRole("link",{name:"기초잔액 잠금 전표 보기"});await expect(lockedLink).toHaveAttribute("href",`/accounting/journals/${postedJournal.id}`);
 await expect(saved).toContainText("초안 교체 불가");await lockedLink.click();await expect(page.getByText("기초잔액 잠금",{exact:true})).toBeVisible();await expect(page.getByRole("button",{name:"역분개 실행"})).toHaveCount(0);
 const afterLock=await openingState(prisma,workspaceId),afterLockLedger=await ledger();assert.deepEqual(afterLock.entries,beforeLock.entries);assert.deepEqual(afterLock.periods,beforeLock.periods);assert.deepEqual(afterLockLedger.totals,beforeLockLedger.totals);assert.equal(afterLockLedger.openingTentative,false);assert.equal(afterLockLedger.openingCompleteness,"not_verified");assert.notEqual(afterLockLedger.datasetVersion,beforeLockLedger.datasetVersion);
 assert.equal(afterLock.audit.filter(a=>a.action==="OPENING_BALANCE_LOCKED").length,1);
 await page.goto(`${base}/accounting/start`,{waitUntil:"domcontentloaded"});
 console.log("opening balance lock browser PASS: explicit close-only grant, locked badge survives reload, unchanged journal/ledger and no generic reversal");
 await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId}},data:{role:"VIEWER"}});
  await page.reload({waitUntil:"domcontentloaded"});await expect(card.locator("#opening-csv-denied")).toBeVisible();await expect(button).toBeDisabled();await expect(saved).toHaveCount(0);assert.equal((await context.request.get(`${base}${draftPath}?workspaceId=${workspaceId}`)).status(),403);
  assert.deepEqual(errors,[]);
  console.log("accounting opening CSV browser PASS: real auth, migration entry, validation without writes, edited input clears result, invalid gap and read-only VIEWER");
 }catch(e){primary=e;}finally{
  try{await browser?.close();}finally{
   try{if(workspaceId){await cleanOpening(prisma,[workspaceId],undefined);await prisma.workspace.delete({where:{id:workspaceId}});}if(userId)await prisma.user.delete({where:{id:userId}});}
   finally{await prisma.$disconnect();}
  }
 }
 if(primary)throw primary;
}
main().catch((e:unknown)=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1;});
