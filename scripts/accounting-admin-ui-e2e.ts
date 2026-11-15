import assert from "node:assert/strict";
import {chromium,expect} from "@playwright/test";
import {assertSafeIntegrationDatabase} from "../lib/test-db-safety";
async function main(){
 assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);assert.equal(process.env.INTEGRATION_TEST,"1");
 const base=process.env.AUTH_E2E_BASE_URL??"http://127.0.0.1:3100";assert.ok(["localhost","127.0.0.1"].includes(new URL(base).hostname));
 const {prisma}=await import("../lib/prisma"),suffix=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;let cookie="";
 async function request(path:string,body?:unknown,method=body===undefined?"GET":"POST"){const r=await fetch(base+path,{method,headers:{"content-type":"application/json",...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const next=r.headers.get("set-cookie");if(next)cookie=next.split(",").map(p=>p.trim().split(";",1)[0]).join("; ");return r;}
 async function json(r:Response,status:number){const body=await r.json();assert.equal(r.status,status,JSON.stringify(body));return body;}
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  const signUp=await request("/api/auth/sign-up/email",{name:"설정 검증 담당자",email:`accounting-admin-${suffix}@example.test`,password:"AccountingAdmin-Test-Password-123!",callbackURL:"/"});assert.ok([200,201].includes(signUp.status));assert.ok(cookie);
  const user=(await json(await request("/api/auth/me"),200)).user as {id:string};const workspaceId=(await json(await request("/api/auth/workspaces",{name:`Settings UI ${suffix}`}),201)).workspace.id as string;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});const context=await browser.newContext();await context.addCookies(cookie.split("; ").map(p=>{const [name,...rest]=p.split("=");return{name,value:rest.join("="),url:base};}));const page=await context.newPage();page.setDefaultTimeout(15000);
  await page.goto(`${base}/accounting/settings`,{waitUntil:"networkidle"});await expect(page.getByText("저장된 값 · 확인 필요",{exact:true})).toBeVisible();
  await page.getByLabel("회계 개시일",{exact:true}).fill("2020-01-01");await page.getByLabel("설정 변경 사유",{exact:true}).fill("조직 실제 회계기준 확인");await expect(page.getByRole("button",{name:"설정 확인·저장",exact:true})).toBeDisabled();
  await page.getByLabel("조직의 실제 회계기준과 저장된 값을 확인했습니다",{exact:true}).check();await page.getByRole("button",{name:"설정 확인·저장",exact:true}).click();await expect(page.getByText("회계 설정이 저장되었습니다.",{exact:true})).toBeVisible();await expect(page.getByText("명시적 확인 기록 있음",{exact:true})).toBeVisible();
  const self=page.getByRole("row").filter({hasText:"설정 검증 담당자 (본인)"});await expect(self).toBeVisible();
  const confirmSelf=page.getByLabel("본인 권한 변경을 명시적으로 확인합니다",{exact:true});
  await self.getByLabel("설정 검증 담당자 전표 확정 권한",{exact:true}).check();await self.getByLabel("설정 검증 담당자 월 마감 권한",{exact:true}).check();await page.getByLabel("회계권한 변경 사유",{exact:true}).fill("단일 회계 담당자 지정");await expect(self.getByRole("button",{name:"설정 검증 담당자 권한 저장",exact:true})).toBeDisabled();await confirmSelf.check();await self.getByRole("button",{name:"설정 검증 담당자 권한 저장",exact:true}).click();await expect(page.getByText("회계권한 변경이 저장되었습니다.",{exact:true})).toBeVisible();
  const grant=await prisma.accountingGrant.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId,userId:user.id}}});assert.equal(grant.canPost,true);assert.equal(grant.canClose,true);
  const accounts=await Promise.all(["CASH","EQUITY"].map(code=>prisma.glAccount.create({data:{workspaceId,code,name:code,class:code==="CASH"?"asset":"equity",normalBalance:code==="CASH"?"debit":"credit"}})));
  const draft=()=>({workspaceId,entryDate:"2025-02-01",memo:"settings grant UI",lines:[{accountId:accounts[0].id,debit:"1000",credit:"0"},{accountId:accounts[1].id,debit:"0",credit:"1000"}]});
  const posted=await json(await request("/api/journal-entries",draft()),201);await json(await request(`/api/journal-entries/${posted.id}/post`,{workspaceId}),200);
  await page.reload({waitUntil:"networkidle"});await expect(page.getByLabel("회계 개시일",{exact:true})).toBeDisabled();await expect(page.getByLabel("사업연도 시작 월",{exact:true})).toBeDisabled();
  const config={workspaceId,fiscalYearStartMonth:1,fiscalYearStartDay:1,booksStartDate:"2020-01-01",confirmSettings:true,reason:"확정 후 변경 거부"};await json(await request("/api/accounting/settings",{...config,booksStartDate:"2021-01-01"},"PATCH"),409);
  assert.equal((await prisma.workspace.findUniqueOrThrow({where:{id:workspaceId}})).booksStartDate.toISOString().slice(0,10),"2020-01-01");
  await self.getByLabel("설정 검증 담당자 전표 확정 권한",{exact:true}).uncheck();await self.getByLabel("설정 검증 담당자 월 마감 권한",{exact:true}).uncheck();await page.getByLabel("회계권한 변경 사유",{exact:true}).fill("회계권한 회수");await confirmSelf.check();await self.getByRole("button",{name:"설정 검증 담당자 권한 저장",exact:true}).click();await expect(page.getByText("회계권한 변경이 저장되었습니다.",{exact:true})).toBeVisible();
  const denied=await json(await request("/api/journal-entries",draft()),201);await json(await request(`/api/journal-entries/${denied.id}/post`,{workspaceId}),403);await json(await request("/api/accounting/periods/2025-02/close",{workspaceId,reason:"revoked"}),403);
  const events=await prisma.auditLog.findMany({where:{workspaceId,action:"ACCOUNTING_GRANT_CHANGED"}});assert.equal(events.length,2);assert.ok(events.every(e=>e.actorUserId===user.id&&(e.after as {selfConfirmed:boolean}).selfConfirmed===true));
  await page.screenshot({path:"accounting-ui-settings-posted.png",fullPage:true});
  // Stale ADMIN affordance cannot bypass the current server membership guard.
  await page.getByLabel("설정 변경 사유",{exact:true}).fill("stale ADMIN denial");await page.getByLabel("조직의 실제 회계기준과 저장된 값을 확인했습니다",{exact:true}).check();await prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId,userId:user.id}},data:{role:"OPERATOR"}});await page.getByRole("button",{name:"설정 확인·저장",exact:true}).click();await expect(page.getByRole("alert").filter({hasText:"[403]"})).toContainText("관리");
  await page.reload({waitUntil:"networkidle"});await expect(page.getByRole("button",{name:"설정 확인·저장",exact:true})).toBeDisabled();await expect(page.getByLabel("회계권한 변경 사유",{exact:true})).toBeDisabled();await expect(page.getByText(/조회 전용입니다.*ADMIN 관리 권한/)).toBeVisible();await json(await request(`/api/accounting/grants?workspaceId=${workspaceId}`),403);await page.screenshot({path:"accounting-ui-settings-denied.png",fullPage:true});
  console.log("accounting admin UI E2E PASS: explicit settings confirmation, self-grant confirmation/audit, posted lock409, revoke post403, stale ADMIN403 and OPERATOR disabled");
 }finally{await browser?.close();await prisma.$disconnect();}
}
main().catch((e:unknown)=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1;});
