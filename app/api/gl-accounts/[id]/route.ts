import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { prisma } from "@/lib/prisma";
import { accountingResponseError, saveAccount } from "@/lib/accounting-server";
import { AccountingError } from "@/lib/accounting-domain";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(req: Request, context: Context) {
  try {
    const { workspaceId } = await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"), [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    const { id } = await context.params;
    const row = await prisma.glAccount.findFirst({ where: { workspaceId, id } });
    if (!row) throw new AccountingError("Not found", 404);
    return NextResponse.json(row);
  } catch (error) { return accountingResponseError(error); }
}
// PATCH replaces the editable account fields; IDs and systemSeed are never accepted.
export async function PATCH(req: Request, context: Context) {
  try {
    const body = await req.json();
    const { workspaceId, user } = await requireResolvedWorkspace(body?.workspaceId, [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await saveAccount({ workspaceId, userId: user.id }, body, (await context.params).id));
  } catch (error) { return accountingResponseError(error); }
}
