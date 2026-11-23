import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole,BadRequestError,ForbiddenError,UnauthorizedError} from "./workspace-auth";
import {OpeningCsvError} from "./accounting-opening-csv";
import {OpeningUploadError} from "./accounting-opening-upload";
import {DraftError} from "./accounting-opening-draft-server";
export const replyOpening=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function openingActor(req:Request){
 const p=new URL(req.url).searchParams;
 if([...p.keys()].some(x=>x!=="workspaceId")||p.getAll("workspaceId").length!==1||!p.get("workspaceId")?.trim())throw new BadRequestError();
 const {workspaceId,user}=await requireResolvedWorkspace(p.get("workspaceId"),[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR]);return {workspaceId,userId:user.id};
}
export function openingError(e:unknown,preview=false){
 if(e instanceof OpeningCsvError)return replyOpening({error:e.message,applicable:false,preview:null,completeness:"invalid",errors:[e.issue]},400);
 if(e instanceof OpeningUploadError)return replyOpening({error:e.message},e.status);
 if(e instanceof UnauthorizedError)return replyOpening({error:"로그인이 필요합니다."},401);
 if(e instanceof ForbiddenError)return replyOpening({error:preview?"활성 ADMIN 또는 OPERATOR만 검증할 수 있습니다.":"활성 ADMIN 또는 OPERATOR만 초안에 접근할 수 있습니다."},403);
 if(e instanceof BadRequestError)return replyOpening({error:"사업공간 선택 또는 초안 확인값을 확인하세요."},400);
 if(e instanceof DraftError){if(preview&&e.code==="INELIGIBLE")return replyOpening({error:"이관 검토 상태에서만 CSV를 검증할 수 있습니다."},409);
  const errors:Record<string,string>={INELIGIBLE:"이관 검토 상태에서만 초안을 저장할 수 있습니다.",BOOKS_ACTIVITY:"확정 전표가 있어 기초잔액 초안을 저장할 수 없습니다.",STALE_PREVIEW:"미리보기가 현재 파일 또는 회계 상태와 다릅니다. 다시 검증하세요.",STALE_REVISION:"초안이 변경되었습니다. 저장된 초안을 다시 조회하고 검증하세요."};
  return replyOpening({code:e.code,error:errors[e.code]},e.status);
 }
 return replyOpening({error:preview?"CSV 검증을 완료하지 못했습니다.":"초안을 처리하지 못했습니다."},500);
}
