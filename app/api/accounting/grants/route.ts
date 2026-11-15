import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole} from "@/lib/workspace-auth";
import {accountingResponseError} from "@/lib/accounting-server";
import {listAccountingGrants,saveAccountingGrant} from "@/lib/accounting-admin-server";
export const dynamic="force-dynamic";
export async function GET(req:Request){try{const {workspaceId,user}=await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"),[WorkspaceRole.ADMIN]);return NextResponse.json(await listAccountingGrants({workspaceId,userId:user.id}));}catch(e){return accountingResponseError(e);}}
export async function PATCH(req:Request){try{const body=await req.json();const {workspaceId,user}=await requireResolvedWorkspace(body?.workspaceId,[WorkspaceRole.ADMIN]);return NextResponse.json(await saveAccountingGrant({workspaceId,userId:user.id},body));}catch(e){return accountingResponseError(e);}}
