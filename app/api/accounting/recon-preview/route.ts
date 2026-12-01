import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole,BadRequestError,ForbiddenError,UnauthorizedError} from "@/lib/workspace-auth";
import {ReconError} from "@/lib/accounting-recon-preview";
import {previewRecon,readReconUpload} from "@/lib/accounting-recon-preview-server";
export const dynamic="force-dynamic";
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(req:Request){
 try{
  const p=new URL(req.url).searchParams;
  if([...p.keys()].some(x=>x!=="workspaceId")||p.getAll("workspaceId").length!==1||!p.get("workspaceId")?.trim())throw new BadRequestError();
  const {workspaceId,user}=await requireResolvedWorkspace(p.get("workspaceId"),[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR]);
  return reply(await previewRecon({workspaceId,userId:user.id},await readReconUpload(req)));
 }catch(e){
  if(e instanceof ReconError)return reply({error:e.message,comparable:false,persisted:false,errors:[e.issue]},e.status);
  if(e instanceof UnauthorizedError)return reply({error:"로그인이 필요합니다."},401);
  if(e instanceof ForbiddenError)return reply({error:"활성 ADMIN 또는 OPERATOR만 월별 비교를 볼 수 있습니다."},403);
  if(e instanceof BadRequestError)return reply({error:"사업공간 선택을 확인하세요."},400);
  return reply({error:"월별 비교를 완료하지 못했습니다."},500);
 }
}
