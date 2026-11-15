import { NextResponse } from "next/server";
import { requireResolvedWorkspace, WorkspaceRole } from "@/lib/workspace-auth";
import { accountingResponseError } from "@/lib/accounting-server";
import { changeAccountingPeriod } from "@/lib/accounting-period-server";
export const dynamic="force-dynamic";
export async function POST(req:Request,context:{params:Promise<{month:string}>}){
  try {
    const body=await req.json();
    const {workspaceId,user}=await requireResolvedWorkspace(body?.workspaceId,[WorkspaceRole.ADMIN, WorkspaceRole.OPERATOR]);
    return NextResponse.json(await changeAccountingPeriod({workspaceId,userId:user.id},(await context.params).month,"reopen",body));
  }catch(e){return accountingResponseError(e);}
}
