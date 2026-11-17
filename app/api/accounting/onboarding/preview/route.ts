import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole} from "@/lib/workspace-auth";
import {previewOnboarding,onboardingResponseError} from "@/lib/accounting-onboarding-server";
export const dynamic="force-dynamic";
export async function POST(req:Request){try{const body=await req.json();const {workspaceId,user}=await requireResolvedWorkspace(body?.workspaceId,[WorkspaceRole.ADMIN]);return NextResponse.json(await previewOnboarding({workspaceId,userId:user.id},body));}catch(e){return onboardingResponseError(e);}}
