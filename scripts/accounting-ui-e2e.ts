import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { assertSafeIntegrationDatabase } from "../lib/test-db-safety";

async function main() {
  assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL);
  assert.equal(process.env.INTEGRATION_TEST, "1");
  const base=process.env.AUTH_E2E_BASE_URL??"http://127.0.0.1:3100";
  assert.ok(["127.0.0.1","localhost"].includes(new URL(base).hostname), "HTTP target must be loopback");
  const { prisma }=await import("../lib/prisma");
  const suffix=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  let cookie="";
  const request=async(path:string,body?:unknown)=>{
    const response=await fetch(`${base}${path}`,{method:body===undefined?"GET":"POST",headers:{"Content-Type":"application/json",...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const next=response.headers.get("set-cookie");if(next)cookie=next.split(",").map(p=>p.trim().split(";",1)[0]).join("; ");return response;
  };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let workspaceId: string | undefined;
  try {
    const signup=await request("/api/auth/sign-up/email",{name:"Accounting UI E2E",email:`accounting-${suffix}@example.test`,password:"AccountingUI-Test-Password-123!",callbackURL:"/"});
    assert.ok([200,201].includes(signup.status),`signup status ${signup.status}`);assert.ok(cookie);
    const me=await request("/api/auth/me");assert.equal(me.status,200);const user=(await me.json() as {user:{id:string}}).user;
    const onboard=await request("/api/auth/workspaces",{name:`Accounting UI ${suffix}`});assert.equal(onboard.status,201);workspaceId=(await onboard.json() as {workspace:{id:string}}).workspace.id;
    await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2020-01-01")}});
    const vendor=await prisma.vendor.create({data:{workspaceId,code:"UI-VENDOR",name:"회계 검증 거래처",codeType:"비사업자(내국인)"}});
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
    const context=await browser.newContext();await context.addCookies(cookie.split("; ").map(p=>{const [name,...rest]=p.split("=");return{name,value:rest.join("="),url:base};}));
    const page=await context.newPage();page.setDefaultTimeout(15000);page.on("dialog",dialog=>void dialog.accept());
    // Accounts are created and toggled through rendered UI, never through a fake response.
    await page.goto(`${base}/accounting/accounts`,{waitUntil:"networkidle"});
    for(const [code,name] of [["UI-CASH","현금 검증"],["UI-EQUITY","자본 검증"]]){
      await page.getByLabel("계정코드",{exact:true}).fill(code);await page.getByLabel("계정명",{exact:true}).fill(name);
      if(code==="UI-CASH")await page.getByLabel("거래처 필수").check();
      await page.getByRole("button",{name:"계정 생성",exact:true}).click();await expect(page.getByRole("cell",{name:code,exact:true})).toBeVisible();
    }
    const cashRow=page.getByRole("row").filter({has:page.getByRole("cell",{name:"UI-CASH",exact:true})});
    await cashRow.getByRole("button",{name:"비활성화",exact:true}).click();await expect(cashRow.getByRole("button",{name:"활성화",exact:true})).toBeVisible();await cashRow.getByRole("button",{name:"활성화",exact:true}).click();await expect(cashRow.getByRole("button",{name:"비활성화",exact:true})).toBeVisible();
    await page.goto(`${base}/accounting/journals/new`,{waitUntil:"networkidle"});
    await expect(page.getByText(/ACCOUNTING_POST/)).toBeVisible();assert.equal(await page.getByRole("button",{name:"전표 확정",exact:true}).isDisabled(),true,"grantless ADMIN is disabled");
    await page.getByLabel("전표일",{exact:true}).fill("2025-02-01");await page.getByLabel("적요",{exact:true}).fill("회계 UI 행복 경로");
    await page.getByRole("button",{name:"계정 1 검색",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"UI-CASH · 현금 검증",exact:true}).click();
    await expect(page.getByText("거래처 필수",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"거래처 1 검색",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"UI-VENDOR · 회계 검증 거래처",exact:true}).click();
    await page.getByRole("button",{name:"계정 2 검색",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"UI-EQUITY · 자본 검증",exact:true}).click();
    await page.getByLabel("차변 1",{exact:true}).fill("1000");await page.getByLabel("대변 2",{exact:true}).fill("1000");await expect(page.getByText(/차변 합계: 1000원 \/ 대변 합계: 1000원/)).toBeVisible();
    const created=page.waitForResponse(r=>r.url().endsWith("/api/journal-entries")&&r.request().method()==="POST");await page.getByRole("button",{name:"초안 저장",exact:true}).click();const draftResponse=await created;assert.equal(draftResponse.status(),201);const draft=await draftResponse.json() as {id:string};await expect(page).toHaveURL(new RegExp(`/accounting/journals/${draft.id}$`));
    await expect(page.getByRole("button",{name:"전표 확정",exact:true})).toBeDisabled();
    const denied=await request(`/api/journal-entries/${draft.id}/post`,{workspaceId});assert.equal(denied.status,403);assert.equal((await denied.json()).error,"Forbidden");
    // Only ephemeral CI fixture grants are changed; the product exposes no grant mutation endpoint.
    await prisma.accountingGrant.create({data:{workspaceId,userId:user.id,canPost:true,canClose:false}});
    await page.reload({waitUntil:"networkidle"});await expect(page.getByRole("button",{name:"전표 확정",exact:true})).toBeEnabled();
    // A stale enabled control cannot bypass the server; expose exact 403/409 in Korean.
    await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{canPost:false}});
    await page.getByRole("button",{name:"전표 확정",exact:true}).click();await expect(page.getByRole("alert").filter({ hasText: "[403]" })).toContainText("[403]");await expect(page.getByRole("alert").filter({ hasText: "[403]" })).toContainText("권한");
    await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{canPost:true}});
    await prisma.accountingPeriod.create({data:{workspaceId,yearMonth:"2025-02",closedAt:new Date(),closedBy:user.id}});
    await page.getByRole("button",{name:"전표 확정",exact:true}).click();await expect(page.getByRole("alert").filter({ hasText: "[409]" })).toContainText("[409]");await expect(page.getByRole("alert").filter({ hasText: "[409]" })).toContainText("마감");
    await prisma.accountingPeriod.deleteMany({where:{workspaceId,yearMonth:"2025-02"}});
    await page.getByRole("button",{name:"전표 확정",exact:true}).click();await expect(page.getByText("전표가 확정되었습니다.",{exact:true})).toBeVisible();
    await expect(page.getByLabel("차변 1",{exact:true})).toBeDisabled();await expect(page.getByRole("button",{name:"초안 저장",exact:true})).toBeDisabled();
    await page.getByLabel("역분개일",{exact:true}).fill("2025-02-02");await page.getByLabel("역분개 사유",{exact:true}).fill("UI 검증 정정");await page.getByRole("button",{name:"역분개 실행",exact:true}).click();await expect(page.getByRole("link",{name:"역분개 결과 보기",exact:true})).toBeVisible();
    await page.screenshot({path:"accounting-ui-posted.png",fullPage:true});
    const original=await prisma.journalEntry.findUniqueOrThrow({where:{id:draft.id}});assert.equal(original.status,"posted");const reversal=await prisma.journalEntry.findUniqueOrThrow({where:{reversesEntryId:draft.id},include:{lines:true}});assert.equal(reversal.status,"posted");assert.equal(reversal.lines.reduce((s,l)=>s+BigInt(l.debit.toFixed(0))-BigInt(l.credit.toFixed(0)),BigInt(0)),BigInt(0));
    const events=await prisma.auditLog.findMany({where:{workspaceId,resourceId:draft.id,action:{in:["JOURNAL_POSTED","JOURNAL_REVERSED"]}}});assert.equal(events.length,2);assert.ok(events.every(e=>e.actorUserId===user.id));
    await page.getByRole("link",{name:"역분개 결과 보기",exact:true}).click();await expect(page.getByRole("link",{name:"원전표 보기",exact:true})).toBeVisible();
    // Same authenticated cookie, current membership is re-read after downgrade.
    await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{role:"VIEWER"}});
    await page.goto(`${base}/accounting/journals/${draft.id}`,{waitUntil:"networkidle"});await expect(page.getByText(/ACCOUNTING_POST/)).toBeVisible();assert.equal(await page.getByRole("button",{name:"전표 확정",exact:true}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"역분개 실행",exact:true}).isDisabled(),true);await expect(page.getByRole("button",{name:"계정 1 검색",exact:true})).toBeDisabled();
    await page.screenshot({path:"accounting-ui-viewer.png",fullPage:true});
    await page.goto(`${base}/accounting/accounts`,{waitUntil:"networkidle"});await expect(page.getByRole("button",{name:"계정 생성",exact:true})).toBeDisabled();await expect(page.getByLabel("계정코드",{exact:true})).toBeDisabled();
    const viewDenied=await request(`/api/journal-entries/${draft.id}/reverse`,{workspaceId,entryDate:"2025-02-03"});assert.equal(viewDenied.status,403);assert.equal((await viewDenied.json()).error,"Forbidden");
    assert.equal(await prisma.journalEntry.count({where:{workspaceId,reversesEntryId:draft.id}}),1);assert.equal((await prisma.vendor.findUniqueOrThrow({where:{id:vendor.id}})).name,"회계 검증 거래처");
    console.log("accounting UI E2E PASS: GL/create/toggle, draft/post/reversal/readback/audit, grantless ADMIN and VIEWER disabled + server403");
  } finally { await browser?.close(); await prisma.$disconnect(); }
}
main().catch((error:unknown)=>{console.error(error instanceof Error?error.stack:error);process.exitCode=1;});
