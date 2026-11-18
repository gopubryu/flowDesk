import assert from "node:assert/strict";
import {chromium,expect,type Browser} from "@playwright/test";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
import {cleanOpening,ledgerEvidence,openingPath,openingSamples,openingState,seedOpening} from "../lib/accounting-opening-test-fixtures";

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
  await expect(card.getByRole("status")).toHaveText("검증 통과(미저장)");await expect(card.getByTestId("opening-csv-totals")).toContainText("15 / 15");
  await expect(card.getByTestId("opening-csv-preview")).toContainText("검증 거래처 P");await expect(card.getByRole("button",{name:/저장|확정/})).toHaveCount(0);
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await ledger(),beforeLedger);assert.deepEqual(await journals(),beforeJournals);
  await date.fill("2024-12-30");await expect(card.getByTestId("opening-csv-preview")).toHaveCount(0);await expect(card.getByTestId("opening-csv-totals")).toContainText("- / -");
  await button.click();await expect(card.getByRole("status")).toHaveText("검증 불가");await expect(card).toContainText("2일");
  assert.deepEqual(await openingState(prisma,workspaceId),before);assert.deepEqual(await ledger(),beforeLedger);assert.deepEqual(await journals(),beforeJournals);
  await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId}},data:{role:"VIEWER"}});
  await page.reload({waitUntil:"domcontentloaded"});await expect(card.locator("#opening-csv-denied")).toBeVisible();await expect(button).toBeDisabled();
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
