import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { prisma } from "@/lib/prisma";
import { accountingResponseError } from "@/lib/accounting-server";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const { workspaceId, membership, user } = await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"), [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    const [grant, workspace] = await Promise.all([
      prisma.accountingGrant.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } } }),
      prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { booksStartDate: true } }),
    ]);
    if (!membership) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const vendors = await prisma.vendor.findMany({ where: { workspaceId }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } });
    return NextResponse.json({ vendors, workspaceId, role: membership.role, canPost: membership.role !== WorkspaceRole.VIEWER && grant?.canPost === true, booksStartDate: workspace.booksStartDate.toISOString().slice(0, 10) });
  } catch (error) { return accountingResponseError(error); }
}
