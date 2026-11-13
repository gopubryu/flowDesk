import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { prisma } from "@/lib/prisma";
import { accountingResponseError, saveAccount } from "@/lib/accounting-server";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const { workspaceId } = await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"), [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    return NextResponse.json(await prisma.glAccount.findMany({ where: { workspaceId }, orderBy: { code: "asc" } }));
  } catch (error) { return accountingResponseError(error); }
}
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { workspaceId, user } = await requireResolvedWorkspace(body?.workspaceId, [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await saveAccount({ workspaceId, userId: user.id }, body), { status: 201 });
  } catch (error) { return accountingResponseError(error); }
}
