import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { accountingResponseError, getJournal, saveDraft } from "@/lib/accounting-server";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(req: Request, context: Context) {
  try {
    const { workspaceId } = await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"), [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    return NextResponse.json(await getJournal(workspaceId, (await context.params).id));
  } catch (error) { return accountingResponseError(error); }
}
// PATCH replaces the entire draft including lines; posted entries return 409.
export async function PATCH(req: Request, context: Context) {
  try {
    const body = await req.json();
    const { workspaceId, user } = await requireResolvedWorkspace(body?.workspaceId, [WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await saveDraft({ workspaceId, userId: user.id }, body, (await context.params).id));
  } catch (error) { return accountingResponseError(error); }
}
