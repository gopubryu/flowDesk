import {NextResponse} from "next/server";
import {requireResolvedWorkspace,WorkspaceRole,BadRequestError,ForbiddenError,UnauthorizedError} from "./workspace-auth";
import {OpeningCsvError} from "./accounting-opening-csv";
import {OpeningUploadError} from "./accounting-opening-upload";
import {AccountingError} from "./accounting-domain";
import {DraftError} from "./accounting-opening-draft-server";
export const replyOpening=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export async function openingActor(req:Request){
 const p=new URL(req.url).searchParams;
 if([...p.keys()].some(x=>x!=="workspaceId")||p.getAll("workspaceId").length!==1||!p.get("workspaceId")?.trim())throw new BadRequestError();
 const {workspaceId,user}=await requireResolvedWorkspace(p.get("workspaceId"),[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR]);return {workspaceId,userId:user.id};
}
export function openingError(e:unknown,preview=false,lock=false){
 if(e instanceof OpeningCsvError)return replyOpening({error:e.message,applicable:false,preview:null,completeness:"invalid",errors:[e.issue]},400);
 if(e instanceof OpeningUploadError)return replyOpening({error:e.message},e.status);
 if(e instanceof UnauthorizedError)return replyOpening({error:"로그인이 필요합니다."},401);
 if(e instanceof ForbiddenError)return replyOpening({error:preview?"활성 ADMIN 또는 OPERATOR만 검증할 수 있습니다.":"활성 ADMIN 또는 OPERATOR만 초안에 접근할 수 있습니다."},403);
 if(e instanceof BadRequestError||e instanceof SyntaxError||e instanceof AccountingError)return replyOpening({error:lock?"잠금 사유·대조 자료 참조와 두 확인 항목을 확인하세요.":"사업공간 선택 또는 초안 확인값을 확인하세요."},400);
 if(e instanceof DraftError){if(preview&&e.code==="INELIGIBLE")return replyOpening({error:"이관 검토 상태에서만 CSV를 검증할 수 있습니다."},409);
  const errors:Record<string,string>={INELIGIBLE:"이관 검토 상태에서만 초안을 저장할 수 있습니다.",BOOKS_ACTIVITY:"확정 전표가 있어 기초잔액 초안을 저장할 수 없습니다.",STALE_PREVIEW:"미리보기가 현재 파일 또는 회계 상태와 다릅니다. 다시 검증하세요.",STALE_REVISION:"초안이 변경되었습니다. 저장된 초안을 다시 조회하고 검증하세요."};
  const postErrors:Record<string,string>={LOCK_FORBIDDEN:"명시적인 마감 권한이 필요합니다.",LOCK_SET_NOT_FOUND:"잠글 기초잔액을 찾을 수 없습니다.",LOCK_CONFLICT:"잠금 요청이 현재 기초잔액 상태와 다릅니다. 다시 조회하세요.",JOURNAL_DIVERGED:"장부 전표가 저장된 초안과 일치하지 않아 잠글 수 없습니다.",ALREADY_POSTED:"이미 잠정 게시된 초안입니다.",DRAFT_NOT_FOUND:"저장된 초안이 없습니다.",PAYLOAD_CORRUPT:"저장된 초안을 확인할 수 없습니다.",SNAPSHOT_CHANGED:"기초일 또는 계정·거래처 상태가 변경되었습니다.",PERIOD_CLOSED:"개시월이 마감되었습니다.",CONCURRENT_ACCOUNTING_CHANGE:"회계 상태가 동시에 변경되었습니다. 다시 시도하세요.",Forbidden:"명시적인 전표 게시 권한이 필요합니다.","Future posting is not allowed":"미래 일자로는 게시할 수 없습니다."};
  return replyOpening({code:e.code,error:errors[e.code]??postErrors[e.code]??"초안 게시 조건을 확인하세요."},e.status);
 }
 return replyOpening({error:preview?"CSV 검증을 완료하지 못했습니다.":lock?"기초잔액을 잠그지 못했습니다.":"초안을 처리하지 못했습니다."},500);
}
