import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(p, "utf8");
test("desktop/mobile keep finance and expose a separate accounting group and landing", () => {
  for (const file of ["components/layout/sidebar.tsx", "components/layout/app-shell.tsx"]) {
    const source = read(file);
    assert.ok(source.includes('label: "매출·재무"'));
    assert.ok(source.includes('href: "/finance"'));
    assert.ok(source.includes('id: "accounting"'));
    assert.ok(source.includes('href: "/accounting/accounts"'));
    assert.ok(source.includes('href: "/accounting/journals"'));
  }
  assert.ok(read("app/accounting/page.tsx").includes("회계"));
});
test("GL screen gates create and activation and surfaces Korean failures", () => {
  const source = read("app/accounting/accounts/page.tsx");
  for (const required of ["accountingAccess", "accountingMessage", "disabled=", "writeReason", "/api/gl-accounts", "활성", "계정코드"]) assert.ok(source.includes(required));
});
test("journal list keeps new-entry action disabled with reason for read-only users", () => {
  const source = read("app/accounting/journals/page.tsx");
  for (const required of ["accountingAccess", "writeReason", "disabled=", "/accounting/journals/new", "Badge"]) assert.ok(source.includes(required));
});
test("accounting context exposes only scoped vendor identifiers for journal FK lookup", () => {
  const source = read("app/api/accounting/context/route.ts");
  assert.ok(source.includes("prisma.vendor.findMany"));
  assert.ok(source.includes("select: { id: true, code: true, name: true }"));
});
test("account/vendor lookup gates all click Enter doubleclick paths and restores focus", () => {
  const source = read("components/accounting/code-name-field.tsx");
  for (const required of ["openSearch", "if (disabled) return", "onDoubleClick={openSearch}", "onClick={openSearch}", 'e.key === "Enter"', "Dialog", "focus()", "선택 해제"]) assert.ok(source.includes(required));
});
test("manual journal editor uses exact preview and gates editing after posting", () => {
  const source = read("components/accounting/journal-editor.tsx");
  for (const required of ["journalPreview", "CodeNameField", "partnerRequired", "booksStartDate", 'status === "posted"', "초안 저장", "차변 합계", "대변 합계"]) assert.ok(source.includes(required));
  assert.ok(read("app/accounting/journals/new/page.tsx").includes("JournalEditor"));
  assert.ok(read("app/accounting/journals/[id]/page.tsx").includes("JournalEditor"));
});
test("post and reversal stay visible with permission reasons and original/result links", () => {
  const source = read("components/accounting/journal-editor.tsx");
  for (const required of ["access.post", "postReason", "reversesEntryId", "reversedBy", '"post" | "reverse"', "/${action}", "역분개 실행", "전표 확정", "dirty"]) assert.ok(source.includes(required));
});
test("accounting browser E2E is fail-closed and exercises real UI happy and VIEWER denial", () => {
  const source = read("scripts/accounting-ui-e2e.ts");
  for (const required of ["assertSafeIntegrationDatabase", "chromium.launch", "getByRole", "초안 저장", "전표 확정", "역분개 실행", "VIEWER", "isDisabled", "403", "auditLog"]) assert.ok(source.includes(required));
  assert.ok(read(".github/workflows/integration-tests.yml").includes("scripts/accounting-ui-e2e.ts"));
});
test("journal editor fails closed until the requested entry has loaded", () => {
  const source = read("components/accounting/journal-editor.tsx");
  assert.ok(source.includes("const entryReady = !id || entry?.id === id"));
  assert.ok(source.includes("access.write && entryReady"));
});
test("UI context is read-only and derives membership, POST grant and workspace dates on server", () => {
  const source = read("app/api/accounting/context/route.ts");
  for (const required of ["requireResolvedWorkspace", "membership.role", "user.id", "accountingGrant.findUnique", "booksStartDate", "accountingResponseError"]) assert.ok(source.includes(required));
  assert.ok(!/export async function (POST|PATCH|DELETE)/.test(source));
});
