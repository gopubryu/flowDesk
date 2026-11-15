import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { accountingResponseError } from "@/lib/accounting-server";
import { listAccountingPeriods } from "@/lib/accounting-period-server";
export const dynamic="force-dynamic";
export async function GET(req:Request){
  try {
    const query=new URL(req.url).searchParams;
    const {workspaceId,user}=await requireResolvedWorkspace(query.get("workspaceId"),[WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR, WorkspaceRole.VIEWER]);
    return NextResponse.json(await listAccountingPeriods({workspaceId,userId:user.id},query.get("year")));
  }catch(e){return accountingResponseError(e);}
}
