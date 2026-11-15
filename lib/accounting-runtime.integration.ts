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

const monthParams = (month = "2025-02") => ({ params: Promise.resolve({ month }) });
async function periodRoutes() {
  return { list: await import("../app/api/accounting/periods/route"), close: await import("../app/api/accounting/periods/[month]/close/route"), reopen: await import("../app/api/accounting/periods/[month]/reopen/route") };
}

test("monthly close API has independent CLOSE grants, required reasons and strict month/year validation", { skip: !enabled }, async () => scenario(async c => {
  const r = await periodRoutes(), list = () => integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceId}&year=2025`);
  c.as(null); await expect(await r.list.GET(list()),401);
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"close"}),monthParams()),401);
  c.as(c.admin);
  for(const route of [r.close,r.reopen]) await expect(await route.POST(request({workspaceId:c.workspaceId,reason:"ADMIN without grant"}),monthParams()),403);
  for(const user of [c.admin,c.operator,c.viewer]) {
    await grant(c,user.id,true,false);c.as(user);
    assert.equal((await expect(await r.list.GET(list()),200)).canClose,false);
    for(const route of [r.close,r.reopen]) await expect(await route.POST(request({workspaceId:c.workspaceId,reason:"denied"}),monthParams()),403);
  }
  await grant(c,c.viewer.id,false,true);c.as(c.viewer);
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"viewer grant ignored"}),monthParams()),403);
  c.as(c.admin);await grant(c,c.admin.id,false,true);
  for(const month of ["2025-00","2025-13","2025-2","2019-12"]) await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"invalid"}),monthParams(month)),400);
  await expect(await r.list.GET(integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceId}&year=25`)),400);
  for(const year of ["1899","9999"]){
    const error=await expect(await r.list.GET(integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceId}&year=${year}`)),400);
    assert.equal(error.error,"Accounting year must be between 1900 and 9998");
  }
  const upper=await expect(await r.list.GET(integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceId}&year=9998`)),200);
  assert.equal(upper.periods.length,12);assert.equal(upper.periods[11].fiscalYearEnd,"9998-12-31");
  for(const route of [r.close,r.reopen]){
    const error=await expect(await route.POST(request({workspaceId:c.workspaceId,reason:"year boundary"}),monthParams("9999-02")),400);
    assert.equal(error.error,"Accounting year must be between 1900 and 9998");
  }
  await expect(await r.close.POST(request({workspaceId:c.workspaceId}),monthParams()),400);
  assert.equal(await c.prisma.accountingPeriod.count({where:{workspaceId:c.workspaceId}}),0);
  const draftRow=await create(c);await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(draftRow.id)),403);
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"CLOSE only permitted"}),monthParams()),200);
  const result=await expect(await r.list.GET(list()),200);assert.equal(result.canClose,true);assert.equal(result.periods.length,12);
  const period=result.periods.find((p:{yearMonth:string})=>p.yearMonth==="2025-02");assert.equal(period.status,"closed");assert.equal(period.closedBy,c.admin.id);assert.equal(period.closedByName,c.admin.name);assert.equal(period.fiscalYearStart,"2025-01-01");
}));

test("monthly close and reopen persist reasons and audit, block posting/reversal but allow drafts then reopen", { skip: !enabled }, async () => scenario(async c => {
  const r=await periodRoutes();await grant(c,c.admin.id,true,true);
  const original=await create(c);await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(original.id)),200);
  const before=await c.prisma.journalEntry.findUniqueOrThrow({where:{id:original.id}});
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"월 대사 확인"}),monthParams()),200);
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"duplicate"}),monthParams()),409);
  const row=await create(c);await expect(await c.routes.entry.PATCH(request(draft(c,{memo:"closed draft"}),"PATCH"),params(row.id)),200);
  await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),409);
  await expect(await c.routes.reverse.POST(request({workspaceId:c.workspaceId,entryDate:"2025-02-02"}),params(original.id)),409);
  assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({where:{id:row.id}})).status,"draft");assert.deepEqual(await c.prisma.journalEntry.findUniqueOrThrow({where:{id:original.id}}),before);
  const period=await c.prisma.accountingPeriod.findUniqueOrThrow({where:{workspaceId_yearMonth:{workspaceId:c.workspaceId,yearMonth:"2025-02"}}});assert.ok(period.closedAt);assert.equal(period.closedBy,c.admin.id);
  const closeAudit=await c.prisma.auditLog.findFirst({where:{workspaceId:c.workspaceId,resourceId:period.id,action:"ACCOUNTING_PERIOD_CLOSED"}});assert.ok(closeAudit);assert.equal(closeAudit.reason,"월 대사 확인");assert.equal(closeAudit.actorUserId,c.admin.id);
  await expect(await r.reopen.POST(request({workspaceId:c.workspaceId}),monthParams()),400);
  assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_PERIOD_REOPENED"}}),0);
  await expect(await r.reopen.POST(request({workspaceId:c.workspaceId,reason:"누락 전표 정정"}),monthParams()),200);
  const after=await c.prisma.accountingPeriod.findUniqueOrThrow({where:{id:period.id}});assert.equal(after.closedAt,null);assert.equal(after.closedBy,null);
  const reopenAudit=await c.prisma.auditLog.findFirst({where:{workspaceId:c.workspaceId,resourceId:period.id,action:"ACCOUNTING_PERIOD_REOPENED"}});assert.ok(reopenAudit);assert.equal(reopenAudit.reason,"누락 전표 정정");assert.equal(reopenAudit.actorUserId,c.admin.id);assert.ok((reopenAudit.before as {closedAt:string}).closedAt);
  await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),200);
  await expect(await c.routes.reverse.POST(request({workspaceId:c.workspaceId,entryDate:"2025-02-03"}),params(original.id)),201);
  await expect(await r.reopen.POST(request({workspaceId:c.workspaceId,reason:"already open"}),monthParams()),409);
}));

test("monthly close and reopen cannot read or mutate foreign-workspace period or audit records", { skip: !enabled }, async () => scenario(async c => {
  const r=await periodRoutes();await grant(c,c.admin.id,false,true);
  const foreign=await c.prisma.accountingPeriod.create({data:{workspaceId:c.workspaceB.id,yearMonth:"2025-02",closedAt:new Date("2025-03-01"),closedBy:"foreign-actor"}});
  await expect(await r.list.GET(integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceB.id}&year=2025`)),403);
  for(const route of [r.close,r.reopen]) await expect(await route.POST(request({workspaceId:c.workspaceB.id,reason:"foreign attempt"}),monthParams()),403);
  const own=await expect(await r.list.GET(integrationRequest(`/api/accounting/periods?workspaceId=${c.workspaceId}&year=2025`)),200);assert.ok(own.periods.every((p:{status:string})=>p.status==="open"));
  await expect(await r.reopen.POST(request({workspaceId:c.workspaceId,reason:"no own closed month"}),monthParams()),409);
  await expect(await r.close.POST(request({workspaceId:c.workspaceId,reason:"own month"}),monthParams()),200);
  assert.deepEqual(await c.prisma.accountingPeriod.findUniqueOrThrow({where:{id:foreign.id}}),foreign);
  assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceB.id,resourceType:"AccountingPeriod"}}),0);
}));

test("concurrent close serializes to one state transition and one persisted audit", { skip: !enabled }, async () => scenario(async c => {
  const r=await periodRoutes();await grant(c,c.admin.id,false,true);
  const responses=await Promise.all([1,2].map(()=>r.close.POST(request({workspaceId:c.workspaceId,reason:"concurrent close"}),monthParams())));
  assert.deepEqual(responses.map(x=>x.status).sort(),[200,409]);for(const response of responses)await expect(response,response.status);
  assert.equal(await c.prisma.accountingPeriod.count({where:{workspaceId:c.workspaceId,yearMonth:"2025-02",closedAt:{not:null}}}),1);
  assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_PERIOD_CLOSED"}}),1);
  // Either serial order is valid: post-before-close succeeds, close-before-post refuses.
  // Once close returns, no later posting into that month may succeed.
  await grant(c,c.admin.id,true,true);
  const entry=await create(c,{entryDate:"2025-03-01"});
  const [closed,posted]=await Promise.all([
    r.close.POST(request({workspaceId:c.workspaceId,reason:"close versus post"}),monthParams("2025-03")),
    c.routes.post.POST(request({workspaceId:c.workspaceId}),params(entry.id)),
  ]);
  await expect(closed,200);assert.ok([200,409].includes(posted.status));await expect(posted,posted.status);
  const result=await c.prisma.journalEntry.findUniqueOrThrow({where:{id:entry.id}});
  assert.equal(result.status,posted.status===200?"posted":"draft");
  assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,resourceId:entry.id,action:"JOURNAL_POSTED"}}),posted.status===200?1:0);
  const finalPeriod=await c.prisma.accountingPeriod.findUniqueOrThrow({where:{workspaceId_yearMonth:{workspaceId:c.workspaceId,yearMonth:"2025-03"}}});assert.ok(finalPeriod.closedAt);
  const laterDraft=await create(c,{entryDate:"2025-03-02"});
  await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(laterDraft.id)),409);
  assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({where:{id:laterDraft.id}})).status,"draft");
}));

async function adminRoutes(){return {settings:await import("../app/api/accounting/settings/route"),grants:await import("../app/api/accounting/grants/route"),accept:await import("../app/api/auth/invitations/accept/route")};}
const settingsBody=(c:Context,extra:Record<string,unknown>={})=>({workspaceId:c.workspaceId,fiscalYearStartMonth:1,fiscalYearStartDay:1,booksStartDate:"2020-01-01",confirmSettings:true,reason:"설정 확인",...extra});
const grantBody=(c:Context,targetUserId=c.admin.id,extra:Record<string,unknown>={})=>({workspaceId:c.workspaceId,targetUserId,canPost:true,canClose:true,confirmSelf:targetUserId===c.admin.id,reason:"회계 담당자 지정",...extra});
async function invite(c:Context,user:WorkspaceFixture["operator"]){
 const {randomBytes}=await import("node:crypto"),{hashInvitationToken}=await import("./invitation");const token=randomBytes(32).toString("base64url");
 const row=await c.prisma.invitation.create({data:{workspaceId:c.workspaceId,inviterId:c.admin.id,email:user.email,role:"OPERATOR",tokenHash:hashInvitationToken(token),expiresAt:new Date(Date.now()+3600000)}});return{token,id:row.id};
}

test("accounting settings/grants enforce ADMIN management and reject foreign, inactive and VIEWER targets",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes(),url=(path:string,id=c.workspaceId)=>integrationRequest(`/api/accounting/${path}?workspaceId=${id}`);
 c.as(null);await expect(await r.settings.GET(url("settings")),401);await expect(await r.grants.GET(url("grants")),401);await expect(await r.grants.PATCH(request(grantBody(c),"PATCH")),401);
 for(const user of [c.operator,c.viewer]){c.as(user);await expect(await r.settings.GET(url("settings")),200);await expect(await r.grants.GET(url("grants")),403);await expect(await r.settings.PATCH(request(settingsBody(c),"PATCH")),403);await expect(await r.grants.PATCH(request(grantBody(c),"PATCH")),403);}
 c.as(c.admin);await expect(await r.settings.PATCH(request(settingsBody(c,{workspaceId:c.workspaceB.id}),"PATCH")),403);await expect(await r.grants.GET(url("grants",c.workspaceB.id)),403);await expect(await r.grants.PATCH(request(grantBody(c,c.operator.id,{workspaceId:c.workspaceB.id}),"PATCH")),403);
 await expect(await r.grants.PATCH(request(grantBody(c,c.viewer.id),"PATCH")),403);
 await c.prisma.workspaceMember.delete({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}}});
 const foreign=await c.prisma.workspaceMember.create({data:{workspaceId:c.workspaceB.id,userId:c.operator.id,role:"OPERATOR"}});
 await expect(await r.grants.PATCH(request(grantBody(c,c.operator.id),"PATCH")),403);assert.deepEqual(await c.prisma.workspaceMember.findUniqueOrThrow({where:{id:foreign.id}}),foreign);
 await c.prisma.workspaceMember.create({data:{workspaceId:c.workspaceId,userId:c.operator.id,role:"OPERATOR",isActive:false}});
 await expect(await r.grants.PATCH(request(grantBody(c,c.operator.id),"PATCH")),403);assert.equal(await c.prisma.accountingGrant.count({where:{workspaceId:c.workspaceId}}),0);
}));

test("explicit self grants audit confirmation, separate POST/CLOSE, and revoke immediately denies posting",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes(),p=await periodRoutes(),row=await create(c);
 await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),403);
 await expect(await r.grants.PATCH(request(grantBody(c,c.admin.id,{confirmSelf:false}),"PATCH")),400);
 await expect(await r.grants.PATCH(request(grantBody(c,c.admin.id,{canClose:false}),"PATCH")),200);
 await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),200);
 await expect(await p.close.POST(request({workspaceId:c.workspaceId,reason:"POST only"}),monthParams()),403);
 const second=await create(c);
 await expect(await r.grants.PATCH(request(grantBody(c,c.admin.id,{canPost:false}),"PATCH")),200);
 await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(second.id)),403);
 await expect(await p.close.POST(request({workspaceId:c.workspaceId,reason:"CLOSE only"}),monthParams("2025-03")),200);
 await expect(await r.grants.PATCH(request(grantBody(c,c.admin.id,{canPost:false,canClose:false}),"PATCH")),200);
 await expect(await p.close.POST(request({workspaceId:c.workspaceId,reason:"revoked"}),monthParams("2025-04")),403);
 const events=await c.prisma.auditLog.findMany({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_GRANT_CHANGED"}});assert.equal(events.length,3);for(const event of events){assert.equal(event.actorUserId,c.admin.id);assert.equal(event.reason,"회계 담당자 지정");assert.equal((event.after as {selfConfirmed:boolean}).selfConfirmed,true);}
 assert.equal((await c.prisma.journalEntry.findUniqueOrThrow({where:{id:second.id}})).status,"draft");
}));

test("explicit settings confirmation and atomic audit lock fiscal/books changes after any posted journal",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes(),get=()=>r.settings.GET(integrationRequest(`/api/accounting/settings?workspaceId=${c.workspaceId}`));
 assert.equal((await expect(await get(),200)).confirmed,false);
 const before=await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceId}});
 for(const extra of [{confirmSettings:false},{fiscalYearStartMonth:2,fiscalYearStartDay:29},{booksStartDate:"2025-02-30"}])await expect(await r.settings.PATCH(request(settingsBody(c,extra),"PATCH")),400);
 assert.deepEqual(await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceId}}),before);
 const valid=settingsBody(c,{fiscalYearStartMonth:4,booksStartDate:"2021-01-01"});await expect(await r.settings.PATCH(request(valid,"PATCH")),200);
 assert.equal((await expect(await get(),200)).confirmed,true);await grant(c);const row=await create(c);await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),200);
 const snapshot=await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceId}});
 for(const extra of [{booksStartDate:"2022-01-01"},{fiscalYearStartMonth:1},{fiscalYearStartDay:2}])await expect(await r.settings.PATCH(request({...valid,...extra},"PATCH")),409);
 assert.deepEqual(await c.prisma.workspace.findUniqueOrThrow({where:{id:c.workspaceId}}),snapshot);
 await expect(await r.settings.PATCH(request(valid,"PATCH")),200);
 const events=await c.prisma.auditLog.findMany({where:{workspaceId:c.workspaceId,resourceType:"AccountingSettings"}});assert.equal(events.length,2);assert.ok(events.some(e=>e.action==="ACCOUNTING_SETTINGS_UPDATED"));assert.ok(events.some(e=>e.action==="ACCOUNTING_SETTINGS_CONFIRMED"));assert.ok(events.every(e=>e.actorUserId===c.admin.id&&e.reason===valid.reason));
}));

test("inactive rejoin clears only own dormant grants, audits reset and requires fresh explicit regrant",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes(),p=await periodRoutes();await grant(c,c.operator.id,true,true);
 await c.prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}},data:{isActive:false}});
 await c.prisma.workspaceMember.create({data:{workspaceId:c.workspaceB.id,userId:c.operator.id,role:"OPERATOR"}});
 const foreign=await c.prisma.accountingGrant.create({data:{workspaceId:c.workspaceB.id,userId:c.operator.id,canPost:true,canClose:true}});
 const invitation=await invite(c,c.operator);c.as(c.operator);await expect(await r.accept.POST(request({token:invitation.token})),200);
 assert.equal(await c.prisma.accountingGrant.findUnique({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}}}),null);
 assert.deepEqual(await c.prisma.accountingGrant.findUniqueOrThrow({where:{id:foreign.id}}),foreign);
 const member=await c.prisma.workspaceMember.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}}});assert.equal(member.isActive,true);
 const reset=await c.prisma.auditLog.findFirst({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_GRANTS_REVOKED_ON_REJOIN"}});assert.ok(reset);assert.equal(reset.actorUserId,c.operator.id);assert.equal((reset.before as {canPost:boolean}).canPost,true);assert.equal((reset.after as {canClose:boolean}).canClose,false);
 const row=await create(c);await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),403);await expect(await p.close.POST(request({workspaceId:c.workspaceId,reason:"old grant denied"}),monthParams()),403);
 c.as(c.admin);await expect(await r.grants.PATCH(request(grantBody(c,c.operator.id),"PATCH")),200);c.as(c.operator);
 await expect(await c.routes.post.POST(request({workspaceId:c.workspaceId}),params(row.id)),200);await expect(await p.close.POST(request({workspaceId:c.workspaceId,reason:"fresh grant"}),monthParams("2025-03")),200);
}));

test("real database audit failure rolls back rejoin membership, grant reset and invitation consumption",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes();await grant(c,c.operator.id,true,true);await c.prisma.workspaceMember.update({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}},data:{isActive:false}});
 const invitation=await invite(c,c.operator),key={workspaceId:c.workspaceId,userId:c.operator.id};
 const before=await c.prisma.workspaceMember.findUniqueOrThrow({where:{workspaceId_userId:key}}),old=await c.prisma.accountingGrant.findUniqueOrThrow({where:{workspaceId_userId:key}});
 assert.match(c.workspaceId,/^[A-Za-z0-9_-]+$/);const name=`accounting_fail_${c.suffix.replace(/[^A-Za-z0-9]/g,"")}`;
 // Test-only DDL on the allowlisted ephemeral DB, not an application schema/migration.
 await c.prisma.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."workspaceId" = '${c.workspaceId}' AND NEW.action = 'ACCOUNTING_GRANTS_REVOKED_ON_REJOIN' THEN RAISE EXCEPTION 'Injected accounting rejoin audit failure'; END IF; RETURN NEW; END; $$`);
 try{
  await c.prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${name}"()`);
  try{c.as(c.operator);await assert.rejects(()=>r.accept.POST(request({token:invitation.token})),error=>error instanceof Error&&error.message.includes("Injected accounting rejoin audit failure"));}finally{await c.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${name}" ON "AuditLog"`);}
 }finally{await c.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${name}"()`);}
 assert.deepEqual(await c.prisma.workspaceMember.findUniqueOrThrow({where:{workspaceId_userId:key}}),before);assert.deepEqual(await c.prisma.accountingGrant.findUniqueOrThrow({where:{workspaceId_userId:key}}),old);
 assert.equal((await c.prisma.invitation.findUniqueOrThrow({where:{id:invitation.id}})).acceptedAt,null);assert.equal(await c.prisma.auditLog.count({where:{workspaceId:c.workspaceId,action:"ACCOUNTING_GRANTS_REVOKED_ON_REJOIN"}}),0);
}));

test("new invitation acceptance has no grant and active-member refusal preserves existing grant",{skip:!enabled},async()=>scenario(async c=>{
 const r=await adminRoutes();await c.prisma.workspaceMember.delete({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.viewer.id}}});
 const fresh=await invite(c,c.viewer);c.as(c.viewer);await expect(await r.accept.POST(request({token:fresh.token})),200);
 assert.equal(await c.prisma.accountingGrant.findUnique({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.viewer.id}}}),null);
 await grant(c,c.operator.id,true,true);const old=await c.prisma.accountingGrant.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:c.workspaceId,userId:c.operator.id}}});const active=await invite(c,c.operator);c.as(c.operator);await expect(await r.accept.POST(request({token:active.token})),409);
 assert.deepEqual(await c.prisma.accountingGrant.findUniqueOrThrow({where:{id:old.id}}),old);assert.equal((await c.prisma.invitation.findUniqueOrThrow({where:{id:active.id}})).acceptedAt,null);
}));
