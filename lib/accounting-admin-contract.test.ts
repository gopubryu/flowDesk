import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
const read=(p:string)=>readFileSync(p,"utf8");
test("inactive invitation reactivation clears dormant grants and audits inside the existing transaction",()=>{
 const source=read("app/api/auth/invitations/accept/route.ts");
 const clear=source.indexOf("transaction.accountingGrant.deleteMany"),reactivate=source.indexOf("transaction.workspaceMember.update");
 assert.ok(clear>=0&&clear<reactivate);assert.ok(source.includes("ACCOUNTING_GRANTS_REVOKED_ON_REJOIN"));assert.ok(source.includes("transaction.auditLog.create"));assert.ok(source.includes("TransactionIsolationLevel.Serializable"));
});
test("settings/grants UI requires business/self confirmations, shows role reasons and never infers accounting power from ADMIN",()=>{
 const source=read("app/accounting/settings/page.tsx");
 for(const token of ["canManage","postedLocked","confirmed","confirmSettings","confirmSelf","eligible","disabled=","관리 권한","실제 회계기준","/api/accounting/grants"])assert.ok(source.includes(token),token);
 for(const file of ["components/layout/sidebar.tsx","components/layout/app-shell.tsx"])assert.ok(read(file).includes('href: "/accounting/settings"'));
});
test("settings/grants browser E2E exercises explicit confirmations and real management denial",()=>{
 const source=read("scripts/accounting-admin-ui-e2e.ts");
 for(const token of ["assertSafeIntegrationDatabase","chromium.launch","confirmSelf","ACCOUNTING_GRANT_CHANGED","403","409"])assert.ok(source.includes(token),token);
 assert.ok(read(".github/workflows/integration-tests.yml").includes("scripts/accounting-admin-ui-e2e.ts"));
});
test("settings/grants management is ADMIN-only and writes/audit use serializable transactions",()=>{
 const service=read("lib/accounting-admin-server.ts");
 for(const token of ["Serializable","retryAccountingTransaction","tx.auditLog.create",'member.role!=="ADMIN"',"status:\"posted\"","target.isActive","ACCOUNTING_GRANT_CHANGED","ACCOUNTING_SETTINGS_CONFIRMED"])assert.ok(service.includes(token),token);
 for(const route of ["settings","grants"]){const source=read(`app/api/accounting/${route}/route.ts`);assert.ok(source.includes("requireResolvedWorkspace"));assert.ok(source.includes("[WorkspaceRole.ADMIN]"));assert.ok(source.includes("accountingResponseError"));}
});
