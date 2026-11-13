import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { accountingResponseError, reverseJournal } from "@/lib/accounting-server";
export const dynamic = "force-dynamic";
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const body = await req.json();
    const { workspaceId, user } = await requireResolvedWorkspace(body?.workspaceId, [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await reverseJournal({ workspaceId, userId: user.id }, (await context.params).id, body), { status: 201 });
  } catch (error) { return accountingResponseError(error); }
}
