import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { authError } from "@/lib/master-data-server";
import { ForbiddenError } from "@/lib/workspace-auth";
import { AccountingError, assertJournalTransition, assertPostingAllowed, dateOnly, object, parseAccount, parseJournal, reverseLines, validateEntry, type ParsedJournal } from "./accounting-domain";
import { retryAccountingTransaction, isAccountingSerializationFailure } from "./accounting-retry";
import { serializeAccountingWrite } from "./accounting-write-gate";
import { assertSemanticAccount } from "./accounting-onboarding";

export type AccountingActor = { workspaceId: string; userId: string };
export const entryInclude = {
  lines: { orderBy: { position: "asc" as const }, include: { account: true, vendor: true } },
  reversedBy: { select: { id: true } },
} satisfies Prisma.JournalEntryInclude;
type Entry = Prisma.JournalEntryGetPayload<{ include: typeof entryInclude }>;

export function serializeJournal(entry: Entry) {
  return { ...entry, entryDate: entry.entryDate.toISOString().slice(0, 10),
    lines: entry.lines.map(line => ({ ...line, debit: line.debit.toFixed(0), credit: line.credit.toFixed(0) })),
    reversedBy: entry.reversedBy[0]?.id ?? null };
}

export function accountingResponseError(error: unknown) {
  const auth = authError(error);
  if (auth) return auth;
  if (error instanceof AccountingError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof SyntaxError) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  if (isAccountingSerializationFailure(error)) return NextResponse.json({ error: "Concurrent accounting change; retry request" }, { status: 409 });
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") return NextResponse.json({ error: "Duplicate account or reversal" }, { status: 409 });
    if (error.code === "P2003") return NextResponse.json({ error: "Invalid accounting reference" }, { status: 400 });
  }
  console.error("Accounting operation failed");
  return NextResponse.json({ error: "Accounting operation failed" }, { status: 500 });
}

function transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return retryAccountingTransaction(() => prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}

export async function authorizeWrite(tx: Prisma.TransactionClient, actor: AccountingActor, posting = false) {
  const member = await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId: actor.userId } } });
  if (!member?.isActive || !["ADMIN", "OPERATOR"].includes(member.role)) throw new ForbiddenError();
  if (posting) {
    const grant = await tx.accountingGrant.findUnique({ where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId: actor.userId } } });
    assertPostingAllowed(member.role, grant);
  }
}

async function audit(tx: Prisma.TransactionClient, actor: AccountingActor, action: string, resourceType: string, resourceId: string, after: Prisma.InputJsonObject) {
  // Unlike the provisional operational audit helper, accounting is atomic and fail-closed.
  await tx.auditLog.create({ data: { workspaceId: actor.workspaceId, actorUserId: actor.userId, action, resourceType, resourceId, after } });
}

async function validate(tx: Prisma.TransactionClient, workspaceId: string, entry: ParsedJournal, posting: boolean) {
  const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const period = await tx.accountingPeriod.findUnique({ where: { workspaceId_yearMonth: { workspaceId, yearMonth: entry.entryDate.toISOString().slice(0, 7) } } });
  const accounts = await tx.glAccount.findMany({ where: { workspaceId, id: { in: entry.lines.map(l => l.accountId) } } });
  const vendors = await tx.vendor.findMany({ where: { workspaceId, id: { in: entry.lines.flatMap(l => l.vendorId ? [l.vendorId] : []) } } });
  validateEntry(entry, { workspaceId, booksStartDate: workspace.booksStartDate, now: new Date(), closed: period?.closedAt != null, posting, accounts, vendors });
}

export async function getJournal(workspaceId: string, id: string) {
  const entry = await prisma.journalEntry.findFirst({ where: { workspaceId, id }, include: entryInclude });
  if (!entry) throw new AccountingError("Not found", 404);
  const [opening]=entry.source==="opening"?await prisma.$queryRaw<{status:string}[]>`SELECT status FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND "journalEntryId"=${id}`:[];
  return {...serializeJournal(entry),...(opening?.status==="locked"?{openingLocked:true}:{})};
}

export async function saveAccount(actor: AccountingActor, value: unknown, id?: string) {
  return transaction(tx => saveAccountInTransaction(tx, actor, value, id));
}

export async function saveAccountInTransaction(tx: Prisma.TransactionClient, actor: AccountingActor, value: unknown, id?: string) {
    await authorizeWrite(tx, actor);
    const current = id ? await tx.glAccount.findFirst({ where: { workspaceId: actor.workspaceId, id } }) : null;
    if (id && !current) throw new AccountingError("Not found", 404);
    const data = parseAccount(value);
    if (current?.semanticKey) assertSemanticAccount(current.semanticKey, data);
    const row = id ? await tx.glAccount.update({ where: { workspaceId_id: { workspaceId: actor.workspaceId, id } }, data })
      : await tx.glAccount.create({ data: { ...data, workspaceId: actor.workspaceId } });
    await audit(tx, actor, id ? "ACCOUNT_UPDATED" : "ACCOUNT_CREATED", "GlAccount", row.id, { code: row.code, active: row.active });
    return row;
}

export async function saveDraft(actor: AccountingActor, value: unknown, id?: string) {
  return transaction(tx => saveDraftInTransaction(tx, actor, value, id));
}

export async function saveDraftInTransaction(tx: Prisma.TransactionClient, actor: AccountingActor, value: unknown, id?: string) {
    await authorizeWrite(tx, actor);
    if (id) {
      const current = await tx.journalEntry.findFirst({ where: { workspaceId: actor.workspaceId, id } });
      if (!current) throw new AccountingError("Not found", 404);
      assertJournalTransition(current.status, "update", false);
    }
    const entry = parseJournal(value);
    await validate(tx, actor.workspaceId, entry, false);
    if (id) await tx.journalLine.deleteMany({ where: { workspaceId: actor.workspaceId, entryId: id } });
    const data = { entryDate: entry.entryDate, memo: entry.memo,
      lines: { create: entry.lines.map((line, position) => ({ ...line, position })) } };
    const row = id ? await tx.journalEntry.update({ where: { workspaceId_id: { workspaceId: actor.workspaceId, id } }, data, include: entryInclude })
      : await tx.journalEntry.create({ data: { ...data, workspaceId: actor.workspaceId, source: "manual", status: "draft" }, include: entryInclude });
    await audit(tx, actor, id ? "JOURNAL_DRAFT_UPDATED" : "JOURNAL_DRAFT_CREATED", "JournalEntry", row.id, { status: row.status, entryDate: row.entryDate.toISOString().slice(0, 10) });
    return serializeJournal(row);
}

export async function postJournal(actor: AccountingActor, id: string) {
  return transaction(async tx => {
    await authorizeWrite(tx, actor, true);
    await serializeAccountingWrite(tx, actor.workspaceId);
    const row = await tx.journalEntry.findFirst({ where: { workspaceId: actor.workspaceId, id }, include: entryInclude });
    if (!row) throw new AccountingError("Not found", 404);
    assertJournalTransition(row.status, "post", false);
    const entry = parseJournal({ entryDate: row.entryDate.toISOString().slice(0, 10), memo: row.memo,
      lines: row.lines.map(line => ({ accountId: line.accountId, vendorId: line.vendorId, debit: line.debit.toFixed(0), credit: line.credit.toFixed(0) })) });
    await validate(tx, actor.workspaceId, entry, true);
    const posted = await tx.journalEntry.update({ where: { workspaceId_id: { workspaceId: actor.workspaceId, id } }, data: { status: "posted", processedAt: new Date() }, include: entryInclude });
    await audit(tx, actor, "JOURNAL_POSTED", "JournalEntry", id, { status: "posted", entryDate: posted.entryDate.toISOString().slice(0, 10) });
    return serializeJournal(posted);
  });
}

export async function reverseJournal(actor: AccountingActor, id: string, value: unknown) {
  return transaction(async tx => {
    await authorizeWrite(tx, actor, true);
    await serializeAccountingWrite(tx, actor.workspaceId);
    const row = await tx.journalEntry.findFirst({ where: { workspaceId: actor.workspaceId, id }, include: entryInclude });
    if (!row) throw new AccountingError("Not found", 404);
    if (row.source === "opening") throw new AccountingError("OPENING_REVERSE_FORBIDDEN", 409);
    assertJournalTransition(row.status, "reverse", row.reversedBy.length > 0);
    const body = object(value);
    for (const key of Object.keys(body)) if (!["workspaceId", "entryDate", "memo"].includes(key)) throw new AccountingError(`Unsupported field: ${key}`);
    const entry = parseJournal({ entryDate: dateOnly(body.entryDate).toISOString().slice(0, 10), memo: body.memo,
      lines: reverseLines(row.lines.map(line => ({ accountId: line.accountId, vendorId: line.vendorId, debit: line.debit.toFixed(0), credit: line.credit.toFixed(0) }))) });
    await validate(tx, actor.workspaceId, entry, true);
    const reversal = await tx.journalEntry.create({ data: { workspaceId: actor.workspaceId, entryDate: entry.entryDate, memo: entry.memo,
      source: "manual", status: "posted", processedAt: new Date(), reversesEntryId: id,
      lines: { create: entry.lines.map((line, position) => ({ ...line, position })) } }, include: entryInclude });
    await audit(tx, actor, "JOURNAL_REVERSED", "JournalEntry", id, { reversalEntryId: reversal.id, status: "posted" });
    return serializeJournal(reversal);
  });
}
