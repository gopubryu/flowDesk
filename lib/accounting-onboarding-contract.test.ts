import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import test from "node:test";
const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),"utf8");
test("onboarding state and semantic keys are durable additive schema",()=>{
 const schema=read("prisma/schema.prisma");assert.match(schema,/model AccountingOnboarding\s*\{/);assert.match(schema,/semanticKey String\?/);assert.match(schema,/@\@unique\(\[workspaceId, semanticKey\]\)/);
 assert.match(schema,/draftEntry JournalEntry\?/);
});
test("wizard UI exposes collection, code-name consent and manual-only result",()=>{
 assert.ok(existsSync(new URL("../app/accounting/start/page.tsx",import.meta.url)),"missing wizard UI");const ui=read("app/accounting/start/page.tsx");
 for(const token of ["CodeNameField","zeroConfirmed","ADMIN","/accounting/settings","/accounting/journals/","previewDigest","requestKey","시작 준비","세무"])assert.ok(ui.includes(token),token);
 assert.match(read("app/accounting/page.tsx"),/accounting\/start/);
});
test("onboarding methods explicitly allow members to read and ADMIN alone to write",()=>{
 for(const [path,methods] of [["app/api/accounting/onboarding/route.ts",["GET","PUT"]],["app/api/accounting/onboarding/preview/route.ts",["POST"]],["app/api/accounting/onboarding/apply/route.ts",["POST"]]] as const){
  const source=read(path).replace(/\s/g,"");
  assert.deepEqual([...source.matchAll(/exportasyncfunction(GET|POST|PUT|PATCH|DELETE)\(/g)].map(m=>m[1]),methods);
  for(const method of methods){const block=source.split(`exportasyncfunction${method}(`)[1].split("exportasyncfunction")[0];assert.ok(block.includes(method==="GET"?"[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR,WorkspaceRole.VIEWER]":"[WorkspaceRole.ADMIN]"));}
 }
});
test("CI wires real browser and additive upgrade with raised runtime guard",()=>{
 for(const path of ["scripts/accounting-onboarding-ui-e2e.ts","scripts/accounting-onboarding-upgrade.ts"])assert.ok(existsSync(new URL(`../${path}`,import.meta.url)),path);
 const ci=read(".github/workflows/integration-tests.yml");for(const token of ["accounting-onboarding-ui-e2e.ts","accounting-onboarding-upgrade.ts","-lt 106","set -o pipefail"])assert.ok(ci.includes(token),token);
});
test("unique creation conflicts resolve scoped current result for replay rather than duplicating",()=>{
 const source=read("lib/accounting-onboarding-server.ts");assert.match(source,/P2002/);assert.match(source,/resolveUniqueConflict/);
});
test("wizard has atomic service and guarded endpoints, not generic account writes",()=>{
 assert.ok(existsSync(new URL("./accounting-onboarding-server.ts",import.meta.url)),"missing transactional service");
 const service=read("lib/accounting-onboarding-server.ts");assert.match(service,/Serializable/);assert.match(service,/retryAccountingTransaction/);assert.match(service,/updateMany/);assert.match(service,/saveDraftInTransaction/);assert.match(service,/createHash/);
 for(const path of ["app/api/accounting/onboarding/route.ts","app/api/accounting/onboarding/preview/route.ts","app/api/accounting/onboarding/apply/route.ts"])assert.match(read(path),/requireResolvedWorkspace/);
 assert.match(read("lib/accounting-server.ts"),/assertSemanticAccount/);
});
