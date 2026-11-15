import assert from "node:assert/strict";
import {chromium,expect} from "@playwright/test";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
async function main(){
  assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);assert.equal(process.env.INTEGRATION_TEST,"1");
  const base=process.env.AUTH_E2E_BASE_URL??"http://127.0.0.1:3100";assert.ok(["localhost","127.0.0.1"].includes(new URL(base).hostname));
  const {prisma}=await import("../lib/prisma");const suffix=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;let cookie="";
  async function request(path:string,body?:unknown){
    const r=await fetch(base+path,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json",...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const next=r.headers.get("set-cookie");if(next)cookie=next.split(",").map(p=>p.trim().split(";",1)[0]).join("; ");return r;
  }
  async function json(r:Response,status:number){const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;}
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try{
    const signup=await request("/api/auth/sign-up/email",{name:"월마감 검증 담당자",email:`period-${suffix}@example.test`,password:"PeriodUI-Test-Password-123!",callbackURL:"/"});assert.ok([200,201].includes(signup.status));assert.ok(cookie);
    const user=(await json(await request("/api/auth/me"),200)).user as {id:string};
    const workspaceId=(await json(await request("/api/auth/workspaces",{name:`Period UI ${suffix}`}),201)).workspace.id as string;
    await prisma.workspace.update({where:{id:workspaceId},data:{booksStartDate:new Date("2020-01-01")}});
    const accounts=await Promise.all(["CASH","EQUITY"].map(code=>prisma.glAccount.create({data:{workspaceId,code,name:code,class:code==="CASH"?"asset":"equity",normalBalance:code==="CASH"?"debit":"credit"}})));
    await prisma.accountingGrant.create({data:{workspaceId,userId:user.id,canPost:true,canClose:false}});
    const draft=()=>({workspaceId,entryDate:"2025-02-01",memo:"월마감 검증",lines:[{accountId:accounts[0].id,debit:"1000",credit:"0"},{accountId:accounts[1].id,debit:"0",credit:"1000"}]});
    const original=await json(await request("/api/journal-entries",draft()),201);await json(await request(`/api/journal-entries/${original.id}/post`,{workspaceId}),200);
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});const context=await browser.newContext();await context.addCookies(cookie.split("; ").map(p=>{const [name,...rest]=p.split("=");return{name,value:rest.join("="),url:base};}));const page=await context.newPage();page.setDefaultTimeout(15000);
    await page.goto(`${base}/accounting/periods`,{waitUntil:"networkidle"});await page.getByLabel("조회 연도",{exact:true}).fill("2025");
    const row=page.getByTestId("period-2025-02");await expect(row).toBeVisible();await expect(row.getByRole("button",{name:"월 마감",exact:true})).toBeDisabled();await expect(page.getByText(/별도 ACCOUNTING_CLOSE/)).toBeVisible();
    await json(await request("/api/accounting/periods/2025-02/close",{workspaceId,reason:"POST only denied"}),403);
    await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{canClose:true}});await page.reload({waitUntil:"networkidle"});await page.getByLabel("조회 연도",{exact:true}).fill("2025");
    await expect(row.getByRole("button",{name:"월 마감",exact:true})).toBeEnabled();await row.getByRole("button",{name:"월 마감",exact:true}).click();
    const dialog=page.getByRole("dialog");await expect(dialog.getByRole("button",{name:"처리 확인",exact:true})).toBeDisabled();await dialog.getByLabel("처리 사유",{exact:true}).fill("월별 대사 완료");await dialog.getByRole("button",{name:"처리 확인",exact:true}).click();await expect(row.getByRole("button",{name:"마감 해제",exact:true})).toBeVisible();await expect(row.getByText("월마감 검증 담당자",{exact:true})).toBeVisible();
    await page.screenshot({path:"accounting-ui-period-closed.png",fullPage:true});
    const period=await prisma.accountingPeriod.findUniqueOrThrow({where:{workspaceId_yearMonth:{workspaceId,yearMonth:"2025-02"}}});assert.ok(period.closedAt);assert.equal(period.closedBy,user.id);
    const closedDraft=await json(await request("/api/journal-entries",draft()),201);await json(await request(`/api/journal-entries/${closedDraft.id}/post`,{workspaceId}),409);await json(await request(`/api/journal-entries/${original.id}/reverse`,{workspaceId,entryDate:"2025-02-02"}),409);
    await json(await request("/api/accounting/periods/2025-02/reopen",{workspaceId}),400);
    await row.getByRole("button",{name:"마감 해제",exact:true}).click();await expect(dialog.getByRole("button",{name:"처리 확인",exact:true})).toBeDisabled();await dialog.getByLabel("처리 사유",{exact:true}).fill("누락 전표 추가");
    await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{canClose:false}});await dialog.getByRole("button",{name:"처리 확인",exact:true}).click();await expect(dialog.getByRole("alert").filter({hasText:"[403]"})).toContainText("ACCOUNTING_CLOSE");
    await prisma.accountingGrant.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{canClose:true}});await dialog.getByRole("button",{name:"처리 확인",exact:true}).click();await expect(row.getByRole("button",{name:"월 마감",exact:true})).toBeVisible();
    await json(await request(`/api/journal-entries/${closedDraft.id}/post`,{workspaceId}),200);
    const events=await prisma.auditLog.findMany({where:{workspaceId,resourceId:period.id},orderBy:{createdAt:"asc"}});assert.deepEqual(events.map(e=>e.action),["ACCOUNTING_PERIOD_CLOSED","ACCOUNTING_PERIOD_REOPENED"]);assert.deepEqual(events.map(e=>e.reason),["월별 대사 완료","누락 전표 추가"]);assert.ok(events.every(e=>e.actorUserId===user.id));assert.equal((await prisma.accountingPeriod.findUniqueOrThrow({where:{id:period.id}})).closedAt,null);
    await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{role:"VIEWER"}});await page.reload({waitUntil:"networkidle"});await page.getByLabel("조회 연도",{exact:true}).fill("2025");await expect(row.getByRole("button",{name:"월 마감",exact:true})).toBeDisabled();await json(await request("/api/accounting/periods/2025-02/close",{workspaceId,reason:"viewer denied"}),403);await page.screenshot({path:"accounting-ui-period-viewer.png",fullPage:true});
    const yearInput=page.getByLabel("조회 연도",{exact:true});
    await expect(yearInput).toHaveAttribute("min","1900");await expect(yearInput).toHaveAttribute("max","9998");
    await yearInput.fill("9999");await expect(page.getByRole("alert").filter({hasText:"1900~9998"})).toBeVisible();
    const unsupported=await json(await request(`/api/accounting/periods?workspaceId=${workspaceId}&year=9999`),400);assert.equal(unsupported.error,"Accounting year must be between 1900 and 9998");
    await yearInput.fill("9998");await expect(page.getByTestId("period-9998-12")).toBeVisible();
    console.log("accounting period supported-year E2E PASS: shared bounds1900..9998, UI9999 denial, API9999=400, upper-year list rendered");
    console.log("accounting period UI E2E PASS: independent CLOSE, close/reopen reasons/audit, closed draft/post/reversal409, reopened post200, stale grant/VIEWER403");
  }finally{await browser?.close();await prisma.$disconnect();}
}
main().catch((e:unknown)=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1;});
