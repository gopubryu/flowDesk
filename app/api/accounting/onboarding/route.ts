import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole} from "@/lib/workspace-auth";
import {readOnboarding,saveOnboarding,onboardingResponseError} from "@/lib/accounting-onboarding-server";
export const dynamic="force-dynamic";
export async function GET(req:Request){try{const {workspaceId,user}=await requireResolvedWorkspace(new URL(req.url).searchParams.get("workspaceId"),[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR,WorkspaceRole.VIEWER]);return NextResponse.json(await readOnboarding({workspaceId,userId:user.id}));}catch(e){return onboardingResponseError(e);}}
export async function PUT(req:Request){try{const body=await req.json();const {workspaceId,user}=await requireResolvedWorkspace(body?.workspaceId,[WorkspaceRole.ADMIN]);return NextResponse.json(await saveOnboarding({workspaceId,userId:user.id},body));}catch(e){return onboardingResponseError(e);}}
