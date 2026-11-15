import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { assertSafeIntegrationDatabase } from "./test-db-safety";
import { combineIntegrationErrors } from "./integration-cleanup";
import { integrationRequest, integrationSession, withWorkspaceFixture, type WorkspaceFixture } from "./integration-fixture";

const enabled = Boolean(process.env.TEST_DATABASE_URL);
if (enabled) assertSafeIntegrationDatabase(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL);

type Routes = {
  accounts: typeof import("../app/api/gl-accounts/route");
  account: typeof import("../app/api/gl-accounts/[id]/route");
  entries: typeof import("../app/api/journal-entries/route");
  entry: typeof import("../app/api/journal-entries/[id]/route");
  post: typeof import("../app/api/journal-entries/[id]/post/route");
  reverse: typeof import("../app/api/journal-entries/[id]/reverse/route");
};
type Context = WorkspaceFixture & { prisma: PrismaClient; routes: Routes; workspaceId: string; cashId: string; equityId: string; foreignAccountId: string; vendorId: string; foreignVendorId: string; as: (user: WorkspaceFixture["admin"] | null) => void };
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (body: unknown, method = "POST") => integrationRequest("/api/accounting", { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const draft = (c: Context, extra: Record<string, unknown> = {}) => ({ workspaceId: c.workspaceId, entryDate: "2025-02-01", memo: "manual", lines: [{ accountId: c.cashId, debit: "999999999999999999", credit: "0" }, { accountId: c.equityId, debit: "0", credit: "999999999999999999" }], ...extra });
async function expect(response: Response, status: number) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  if (status >= 400) {
    assert.equal(typeof body.error, "string", JSON.stringify(body));
    if (status === 401) assert.equal(body.error, "Unauthorized");
    if (status === 403) assert.equal(body.error, "Forbidden");
    if (status === 404) assert.equal(body.error, "Not found");
  }
  return body;
}
async function create(c: Context, extra: Record<string, unknown> = {}) {
  return expect(await c.routes.entries.POST(request(draft(c, extra))), 201);
}
async function grant(c: Context, userId = c.admin.id, canPost = true, canClose = false) {
  await c.prisma.accountingGrant.upsert({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId } }, create: { workspaceId: c.workspaceId, userId, canPost, canClose }, update: { canPost, canClose } });
}
async function scenario(body: (context: Context) => Promise<void>) {
  const { prisma } = await import("./prisma");
  const { WorkspaceRole } = await import("@prisma/client");
  const { setIntegrationTestSession } = await import("./auth-guards");
  const routes: Routes = { accounts: await import("../app/api/gl-accounts/route"), account: await import("../app/api/gl-accounts/[id]/route"), entries: await import("../app/api/journal-entries/route"), entry: await import("../app/api/journal-entries/[id]/route"), post: await import("../app/api/journal-entries/[id]/post/route"), reverse: await import("../app/api/journal-entries/[id]/reverse/route") };
  await withWorkspaceFixture(prisma, WorkspaceRole, async fixture => {
    const workspaceIds = [fixture.workspaceA.id, fixture.workspaceB.id];
    const where = { workspaceId: { in: workspaceIds } };
    let primary: unknown;
    try {
      const defaults = await prisma.workspace.findUniqueOrThrow({ where: { id: fixture.workspaceA.id } });
      assert.equal(defaults.fiscalYearStartMonth, 1);
      assert.equal(defaults.fiscalYearStartDay, 1);
      assert.equal(defaults.booksStartDate.toISOString().slice(0, 10), "2027-01-01");
      await prisma.workspace.updateMany({ where: { id: { in: workspaceIds } }, data: { booksStartDate: new Date("2020-01-01") } });
      const cash = await prisma.glAccount.create({ data: { workspaceId: fixture.workspaceA.id, code: "CASH", name: "Cash", class: "asset", normalBalance: "debit" } });
      const equity = await prisma.glAccount.create({ data: { workspaceId: fixture.workspaceA.id, code: "EQUITY", name: "Equity", class: "equity", normalBalance: "credit" } });
      const foreign = await prisma.glAccount.create({ data: { workspaceId: fixture.workspaceB.id, code: "CASH", name: "Foreign cash", class: "asset", normalBalance: "debit" } });
      const vendor = await prisma.vendor.create({ data: { workspaceId: fixture.workspaceA.id, code: "V", name: "Own", codeType: "비사업자(내국인)" } });
      const foreignVendor = await prisma.vendor.create({ data: { workspaceId: fixture.workspaceB.id, code: "V", name: "Foreign", codeType: "비사업자(내국인)" } });
      const as = (user: WorkspaceFixture["admin"] | null) => setIntegrationTestSession(user ? integrationSession(user) : null);
      as(fixture.admin);
      await body({ ...fixture, prisma, routes, workspaceId: fixture.workspaceA.id, cashId: cash.id, equityId: equity.id, foreignAccountId: foreign.id, vendorId: vendor.id, foreignVendorId: foreignVendor.id, as });
    } catch (error) { primary = error; }
    finally {
      setIntegrationTestSession(null);
      const cleanup: unknown[] = [];
      // Only ephemeral fixture rows are physically removed; no product deletion API exists.
      for (const step of [
        () => prisma.journalEntry.updateMany({ where, data: { reversesEntryId: null } }),
        () => prisma.journalEntry.deleteMany({ where }),
        () => prisma.glAccount.deleteMany({ where }),
        () => prisma.accountingGrant.deleteMany({ where }),
        () => prisma.accountingPeriod.deleteMany({ where }),
      ]) { try { await step(); } catch (error) { cleanup.push(error); } }
      const error = combineIntegrationErrors(primary, cleanup);
      if (error) throw error;
    }
  });
}

test("accounting GL API enforces session, roles, scoped IDs and duplicate-safe account codes", { skip: !enabled }, async () => scenario(async c => {
  c.as(null);
  await expect(await c.routes.accounts.GET(integrationRequest(`/api/gl-accounts?workspaceId=${c.workspaceId}`)), 401);
  await expect(await c.routes.entries.POST(request(draft(c))), 401);
  c.as(c.viewer);
  const list = await expect(await c.routes.accounts.GET(integrationRequest(`/api/gl-accounts?workspaceId=${c.workspaceId}`)), 200);
  assert.deepEqual(list.map((a: { id: string }) => a.id).sort(), [c.cashId, c.equityId].sort());
  const account = { workspaceId: c.workspaceId, code: " new ", name: "New", class: "expense", normalBalance: "debit", vatType: "input", partnerRequired: true, active: true };
  await expect(await c.routes.accounts.POST(request(account)), 403);
  await expect(await c.routes.account.PATCH(request(account, "PATCH"), params(c.cashId)), 403);
  c.as(c.operator);
  const created = await expect(await c.routes.accounts.POST(request(account)), 201);
  assert.equal(created.code, "NEW");
  await expect(await c.routes.accounts.POST(request(account)), 409);
  await expect(await c.routes.account.PATCH(request({ ...account, name: "Changed", active: false }, "PATCH"), params(created.id)), 200);
  assert.equal((await c.prisma.glAccount.findUniqueOrThrow({ where: { id: created.id } })).active, false);
  const foreignBefore = await c.prisma.glAccount.findUniqueOrThrow({ where: { id: c.foreignAccountId } });
  await expect(await c.routes.account.GET(integrationRequest(`/api/gl-accounts/x?workspaceId=${c.workspaceId}`), params(c.foreignAccountId)), 404);
  await expect(await c.routes.account.PATCH(request(account, "PATCH"), params(c.foreignAccountId)), 404);
  await expect(await c.routes.accounts.GET(integrationRequest(`/api/gl-accounts?workspaceId=${c.workspaceB.id}`)), 403);
  await expect(await c.routes.accounts.POST(request({ ...account, workspaceId: c.workspaceB.id })), 403);
  assert.deepEqual(await c.prisma.glAccount.findUniqueOrThrow({ where: { id: c.foreignAccountId } }), foreignBefore);
  assert.equal(await c.prisma.auditLog.count({ where: { workspaceId: c.workspaceId, resourceId: created.id } }), 2);
}));

test("accounting posting permissions are independent of workspace ADMIN and CLOSE grants", { skip: !enabled }, async () => scenario(async c => {
  const metadata = await import("../app/api/accounting/context/route");
  const metaRequest = (workspaceId = c.workspaceId) => integrationRequest(`/api/accounting/context?workspaceId=${workspaceId}`);
  c.as(null);
  await expect(await metadata.GET(metaRequest()), 401);
  c.as(c.admin);
  await expect(await metadata.GET(metaRequest(c.workspaceB.id)), 403);
  const initialMeta = await expect(await metadata.GET(metaRequest()), 200);
  assert.equal(initialMeta.role, "ADMIN"); assert.equal(initialMeta.canPost, false);
  assert.deepEqual(initialMeta.vendors, [{ id: c.vendorId, code: "V", name: "Own" }]);
  assert.equal(initialMeta.booksStartDate, "2020-01-01");
  c.as(c.operator);
  const row = await create(c);
  await expect(await c.routes.entry.PATCH(request(draft(c, { memo: "edited" }), "PATCH"), params(row.id)), 200);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 403);
  c.as(c.admin);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 403);
  await grant(c, c.admin.id, false, true);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 403);
  await expect(await c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-02-02" }), params(row.id)), 403);
  await grant(c, c.viewer.id);
  c.as(c.viewer);
  const viewerMeta = await expect(await metadata.GET(metaRequest()), 200);
  assert.equal(viewerMeta.role, "VIEWER"); assert.equal(viewerMeta.canPost, false);
  await expect(await c.routes.entry.GET(integrationRequest(`/api/journal-entries/x?workspaceId=${c.workspaceId}`), params(row.id)), 200);
  await expect(await c.routes.entries.POST(request(draft(c))), 403);
  await expect(await c.routes.entry.PATCH(request(draft(c), "PATCH"), params(row.id)), 403);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 403);
  await expect(await c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-02-02" }), params(row.id)), 403);
  c.as(c.operator);
  await grant(c, c.operator.id);
  assert.equal((await expect(await metadata.GET(metaRequest()), 200)).canPost, true);
  const posted = await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 200);
  assert.equal(posted.status, "posted");
  assert.equal((await c.prisma.accountingGrant.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.operator.id } } })).canClose, false);
}));

test("accounting journal validation rejects one line, invalid XOR, unequal totals and unsafe numeric money", { skip: !enabled }, async () => scenario(async c => {
  const valid = draft(c);
  for (const lines of [[], valid.lines.slice(0, 1), [{ ...valid.lines[0], debit: "0" }, valid.lines[1]], [{ ...valid.lines[0], credit: "1" }, valid.lines[1]], [{ ...valid.lines[0], debit: "1" }, valid.lines[1]], [{ ...valid.lines[0], debit: 9007199254740992 }, valid.lines[1]], [{ ...valid.lines[0], debit: 1.5 }, valid.lines[1]], [{ ...valid.lines[0], debit: "1e4" }, valid.lines[1]], [{ ...valid.lines[0], debit: "-1" }, valid.lines[1]], [{ ...valid.lines[0], debit: "1000000000000000000" }, valid.lines[1]], [{ ...valid.lines[0], workspaceId: c.workspaceB.id }, valid.lines[1]]]) {
    await expect(await c.routes.entries.POST(request(draft(c, { lines }))), 400);
  }
  for (const extra of [{ entryDate: "2025-02-30" }, { entryDate: "2019-12-31" }, { status: "posted" }, { source: "opening" }, { reversesEntryId: "x" }]) await expect(await c.routes.entries.POST(request(draft(c, extra))), 400);
  assert.equal(await c.prisma.journalEntry.count({ where: { workspaceId: c.workspaceId } }), 0);
  const row = await create(c);
  const stored = await c.prisma.journalLine.findMany({ where: { workspaceId: c.workspaceId, entryId: row.id }, orderBy: { position: "asc" } });
  assert.equal(stored[0].debit.toFixed(0), "999999999999999999");
  assert.equal(row.lines[0].debit, "999999999999999999");
  await expect(await c.routes.entry.PATCH(request(draft(c, { lines: valid.lines.slice(0, 1) }), "PATCH"), params(row.id)), 400);
  assert.equal(await c.prisma.journalLine.count({ where: { entryId: row.id } }), 2);
  const future = await create(c, { entryDate: "2099-01-01" });
  await grant(c);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(future.id)), 400);
}));

test("accounting journal IDs and account/vendor references cannot cross workspaces", { skip: !enabled }, async () => scenario(async c => {
  await grant(c);
  const foreign = await c.prisma.journalEntry.create({ data: { workspaceId: c.workspaceB.id, entryDate: new Date("2025-02-01"), lines: { create: [{ accountId: c.foreignAccountId, debit: "7", credit: "0", position: 0 }, { accountId: c.foreignAccountId, debit: "0", credit: "7", position: 1 }] } }, include: { lines: true } });
  await create(c);
  const list = await expect(await c.routes.entries.GET(integrationRequest(`/api/journal-entries?workspaceId=${c.workspaceId}`)), 200);
  assert.equal(list.length, 1);
  assert.ok(!list.some((row: { id: string }) => row.id === foreign.id));
  for (const workspaceId of [c.workspaceId, c.workspaceB.id]) {
    const status = workspaceId === c.workspaceId ? 404 : 403;
    await expect(await c.routes.entry.GET(integrationRequest(`/api/journal-entries/x?workspaceId=${workspaceId}`), params(foreign.id)), status);
    await expect(await c.routes.entry.PATCH(request(draft(c, { workspaceId }), "PATCH"), params(foreign.id)), status);
    await expect(await c.routes.post.POST(request({ workspaceId }), params(foreign.id)), status);
    await expect(await c.routes.reverse.POST(request({ workspaceId, entryDate: "2025-02-02" }), params(foreign.id)), status);
  }
  const valid = draft(c);
  for (const line of [{ ...valid.lines[0], accountId: c.foreignAccountId }, { ...valid.lines[0], accountId: "missing" }, { ...valid.lines[0], vendorId: c.foreignVendorId }]) await expect(await c.routes.entries.POST(request(draft(c, { lines: [line, valid.lines[1]] }))), 400);
  await c.prisma.glAccount.update({ where: { id: c.cashId }, data: { partnerRequired: true } });
  await expect(await c.routes.entries.POST(request(draft(c))), 400);
  const partner = await create(c, { lines: [{ ...valid.lines[0], vendorId: c.vendorId }, valid.lines[1]] });
  assert.equal(partner.lines[0].vendor.id, c.vendorId);
  await c.prisma.glAccount.update({ where: { id: c.cashId }, data: { active: false } });
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(partner.id)), 400);
  assert.deepEqual(await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: foreign.id }, include: { lines: true } }), foreign);
  // Composite database FKs also reject an accidental service-level cross-tenant reference.
  await assert.rejects(c.prisma.journalLine.create({ data: { workspaceId: c.workspaceId, entryId: foreign.id, accountId: c.cashId, debit: "1", credit: "0", position: 5 } }), { code: "P2003" });
}));

test("accounting posted journals are immutable and audit events persist with actor/workspace", { skip: !enabled }, async () => scenario(async c => {
  await grant(c);
  const row = await create(c);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 200);
  const before = await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id }, include: { lines: true } });
  await expect(await c.routes.entry.PATCH(request(draft(c, { memo: "tampered" }), "PATCH"), params(row.id)), 409);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 409);
  assert.deepEqual(await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id }, include: { lines: true } }), before);
  const audit = await c.prisma.auditLog.findFirst({ where: { workspaceId: c.workspaceId, resourceId: row.id, action: "JOURNAL_POSTED" } });
  assert.ok(audit);
  assert.equal(audit.actorUserId, c.admin.id);
  assert.equal(audit.resourceType, "JournalEntry");
  assert.deepEqual(audit.after, { status: "posted", entryDate: "2025-02-01" });
  assert.equal(await c.prisma.auditLog.count({ where: { workspaceId: c.workspaceB.id, resourceId: row.id } }), 0);
  await assert.rejects(c.prisma.workspace.delete({ where: { id: c.workspaceId } }), { code: "P2003" });
}));

test("accounting reversal concurrency creates exactly one posted compensation and preserves original", { skip: !enabled }, async () => scenario(async c => {
  await grant(c);
  const row = await create(c);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 200);
  const before = await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id }, include: { lines: true } });
  const responses = await Promise.all([1, 2].map(() => c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-02-02", memo: "Correction" }), params(row.id))));
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const created = await expect(responses.find(r => r.status === 201)!, 201);
  await expect(responses.find(r => r.status === 409)!, 409);
  assert.equal(created.reversesEntryId, row.id);
  assert.equal(created.status, "posted");
  assert.equal(created.lines[0].credit, row.lines[0].debit);
  assert.equal(created.lines[1].debit, row.lines[1].credit);
  assert.equal(await c.prisma.journalEntry.count({ where: { workspaceId: c.workspaceId, reversesEntryId: row.id } }), 1);
  assert.deepEqual(await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id }, include: { lines: true } }), before);
  const readback = await expect(await c.routes.entry.GET(integrationRequest(`/api/journal-entries/x?workspaceId=${c.workspaceId}`), params(row.id)), 200);
  assert.equal(readback.reversedBy, created.id);
  assert.equal(readback.status, "posted");
  await expect(await c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-02-02" }), params(row.id)), 409);
  const audit = await c.prisma.auditLog.findFirst({ where: { workspaceId: c.workspaceId, resourceId: row.id, action: "JOURNAL_REVERSED" } });
  assert.ok(audit);
  assert.equal(audit.actorUserId, c.admin.id);
  assert.deepEqual(audit.after, { reversalEntryId: created.id, status: "posted" });
  const allLines = await c.prisma.journalLine.findMany({ where: { workspaceId: c.workspaceId } });
  assert.equal(allLines.reduce((sum, l) => sum + BigInt(l.debit.toFixed(0)) - BigInt(l.credit.toFixed(0)), BigInt(0)), BigInt(0));
  // The database unique constraint rejects a second compensating header independently of the route guard.
  await assert.rejects(c.prisma.journalEntry.create({ data: { workspaceId: c.workspaceId, entryDate: new Date("2025-02-02"), reversesEntryId: row.id } }), { code: "P2002" });
}));

test("accounting concurrent posting has one winner and one persisted posting audit", { skip: !enabled }, async () => scenario(async c => {
  await grant(c);
  const row = await create(c);
  const responses = await Promise.all([1, 2].map(() => c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id))));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  for (const response of responses) await expect(response, response.status === 200 ? 200 : 409);
  assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id } })).status, "posted");
  assert.equal(await c.prisma.auditLog.count({ where: { workspaceId: c.workspaceId, resourceId: row.id, action: "JOURNAL_POSTED" } }), 1);
}));

test("accounting closed periods allow drafts but refuse posting and reversal until an open date", { skip: !enabled }, async () => scenario(async c => {
  await grant(c);
  const original = await create(c);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(original.id)), 200);
  await c.prisma.accountingPeriod.create({ data: { workspaceId: c.workspaceId, yearMonth: "2025-02", closedAt: new Date(), closedBy: c.admin.id } });
  const row = await create(c);
  await expect(await c.routes.entry.PATCH(request(draft(c, { memo: "Closed draft edit" }), "PATCH"), params(row.id)), 200);
  await expect(await c.routes.post.POST(request({ workspaceId: c.workspaceId }), params(row.id)), 409);
  await expect(await c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-02-02" }), params(original.id)), 409);
  assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({ where: { id: row.id } })).status, "draft");
  assert.equal(await c.prisma.journalEntry.count({ where: { reversesEntryId: original.id } }), 0);
  await expect(await c.routes.reverse.POST(request({ workspaceId: c.workspaceId, entryDate: "2025-03-01" }), params(original.id)), 201);
}));
