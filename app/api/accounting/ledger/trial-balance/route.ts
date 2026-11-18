import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole} from "@/lib/workspace-auth";
import {readLedger} from "@/lib/accounting-ledger-read";
import {accountingResponseError} from "@/lib/accounting-server";
export const dynamic="force-dynamic";
export async function GET(req:Request){
 try{const params=new URL(req.url).searchParams;const {workspaceId,user}=await requireResolvedWorkspace(params.get("workspaceId"),[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR,WorkspaceRole.VIEWER]);return NextResponse.json(await readLedger({workspaceId,userId:user.id},params,"trial-balance"),{headers:{"Cache-Control":"private,no-store"}});}
 catch(e){const response=accountingResponseError(e);response.headers.set("Cache-Control","private,no-store");return response;}
}
