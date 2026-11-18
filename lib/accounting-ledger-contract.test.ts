import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";
test("ledger actual browser harness remains mandatory in isolated CI",()=>{const s=readFileSync("scripts/accounting-ledger-ui-e2e.ts","utf8");for(const t of ["assertSafeIntegrationDatabase","chromium.launch","VIEWER","409","ledger-totals"])assert.ok(s.includes(t),t);assert.ok(readFileSync(".github/workflows/integration-tests.yml","utf8").includes("scripts/accounting-ledger-ui-e2e.ts"));});
test("ledger service uses read-only repeatable snapshot, SQL sums and bounded database digests",()=>{
 const s=readFileSync("lib/accounting-ledger-read.ts","utf8");for(const token of ["RepeatableRead","SET TRANSACTION READ ONLY","SUM(","sha256(","LIMIT 128","datasetVersion","409","COLLATE \"C\""])assert.ok(s.includes(token),token);
 assert.ok(!s.includes(".findMany("));assert.ok(!s.includes("CREATE EXTENSION"));
});
test("ledger exposes only three scoped active-member GET routes",()=>{
 for(const kind of ["journal","general","trial-balance"]){const s=readFileSync(`app/api/accounting/ledger/${kind}/route.ts`,"utf8");assert.match(s,/export async function GET/);assert.ok(!/export async function (POST|PUT|PATCH|DELETE)/.test(s));assert.match(s,/WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR,WorkspaceRole.VIEWER/);assert.match(s,/private,no-store/);}
});
