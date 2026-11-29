import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { prisma } from "@/lib/prisma";
import { accountingResponseError, entryInclude, serializeJournal, saveDraft } from "@/lib/accounting-server";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const { workspaceId } = await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"), [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    const rows = await prisma.journalEntry.findMany({ where: { workspaceId }, orderBy: [{ entryDate: "desc" }, { id: "asc" }], include: entryInclude });
    const locked=rows.some(r=>r.source==="opening")?await prisma.$queryRaw<{journalEntryId:string}[]>`SELECT "journalEntryId" FROM "OpeningBalanceSet" WHERE "workspaceId"=${workspaceId} AND status='locked'`:[];
    const ids=new Set(locked.map(r=>r.journalEntryId));
    return NextResponse.json(rows.map(r=>({...serializeJournal(r),...(r.source==="opening"&&ids.has(r.id)?{openingLocked:true}:{})})));
  } catch (error) { return accountingResponseError(error); }
}
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { workspaceId, user } = await requireResolvedWorkspace(body?.workspaceId, [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await saveDraft({ workspaceId, userId: user.id }, body), { status: 201 });
  } catch (error) { return accountingResponseError(error); }
}
