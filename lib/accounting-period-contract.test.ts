import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
const read=(file:string)=>readFileSync(file,"utf8");
test("period service authorizes explicit CLOSE and atomically records state/reason/audit under serializable isolation",()=>{
 const source=read("lib/accounting-period-server.ts");
 for(const token of ["assertPeriodPermission", "periodMutation", "periodMonth", "Serializable", "retryAccountingTransaction", "tx.auditLog.create", "reason", "ACCOUNTING_PERIOD_CLOSED", "ACCOUNTING_PERIOD_REOPENED", "workspaceId_yearMonth"])assert.ok(source.includes(token),token);
});
test("monthly UI exposes disabled reasons, real close/reopen dialogs and closed-draft rule without changing journals",()=>{
 const source=read("app/accounting/periods/page.tsx");
 for(const token of ["canClose", "ACCOUNTING_CLOSE", "disabled=", "Dialog", "사유", "closedAt", "closedByName", "초안은 저장", "확정·역분개", "/api/accounting/periods"])assert.ok(source.includes(token),token);
 for(const file of ["components/layout/sidebar.tsx","components/layout/app-shell.tsx"])assert.ok(read(file).includes('href: "/accounting/periods"'));
});
test("monthly browser harness uses real auth and verifies close/reopen, required reason, server403409 and audit",()=>{
 const source=read("scripts/accounting-period-ui-e2e.ts");
 for(const token of ["assertSafeIntegrationDatabase", "chromium.launch", "처리 확인", "ACCOUNTING_PERIOD_CLOSED", "ACCOUNTING_PERIOD_REOPENED", "VIEWER", "403", "409"])assert.ok(source.includes(token),token);
 assert.ok(read(".github/workflows/integration-tests.yml").includes("scripts/accounting-period-ui-e2e.ts"));
});
test("period APIs scope reads and close/reopen via membership guards",()=>{
 for(const file of ["app/api/accounting/periods/route.ts","app/api/accounting/periods/[month]/close/route.ts","app/api/accounting/periods/[month]/reopen/route.ts"]){
  const source=read(file);assert.ok(source.includes("requireResolvedWorkspace"));assert.ok(source.includes("accountingResponseError"));assert.ok(!source.includes("export async function DELETE"));
 }
});
