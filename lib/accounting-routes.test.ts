import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";

test("isolated PostgreSQL CI pins a Playwright-supported Ubuntu runner without reducing guards", () => {
  const source = readFileSync(".github/workflows/integration-tests.yml", "utf8");
  assert.match(source, /runs-on: ubuntu-24\.04/);
  assert.match(source, /-lt 109\b/);
  assert.match(source, /CI_EXPECT_INTEGRATION: "1"/);
});

test("manual journal vertical slice exposes scoped read/draft/post/reverse routes without DELETE", () => {
  const routes: Record<string, string[]> = {
    "gl-accounts": ["GET", "POST"], "gl-accounts/[id]": ["GET", "PATCH"],
    "journal-entries": ["GET", "POST"], "journal-entries/[id]": ["GET", "PATCH"],
    "journal-entries/[id]/post": ["POST"], "journal-entries/[id]/reverse": ["POST"],
  };
  for (const [path, methods] of Object.entries(routes)) {
    const file = `app/api/${path}/route.ts`;
    assert.ok(existsSync(file), `${file} missing`);
    const source = readFileSync(file, "utf8");
    for (const method of methods) assert.match(source, new RegExp(`export async function ${method}\\(`));
    assert.doesNotMatch(source, /export async function DELETE/);
    assert.match(source, /requireResolvedWorkspace/);
    assert.match(source, /accountingResponseError/);
  }
  const service = readFileSync("lib/accounting-server.ts", "utf8");
  assert.match(service, /TransactionIsolationLevel.Serializable/);
  assert.match(service, /retryAccountingTransaction/);
  assert.match(service, /tx\.auditLog\.create/);
  assert.doesNotMatch(service, /recordAuditEvent/); // accounting audit must fail closed inside the same transaction
});
