import {requireResolvedWorkspace,WorkspaceRole,BadRequestError} from "@/lib/workspace-auth";
import {openingError,replyOpening} from "@/lib/accounting-opening-http";
import {parseOpeningPost} from "@/lib/accounting-opening-post";
import {postOpeningDraft} from "@/lib/accounting-opening-draft-server";
export const dynamic="force-dynamic";
export async function POST(req:Request){
 try{
  const reader=req.body?.getReader();if(!reader)throw new BadRequestError();
  const decoder=new TextDecoder("utf-8",{fatal:true});let size=0,text="";
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>2048){await reader.cancel();return replyOpening({error:"요청이 너무 큽니다."},413);}text+=decoder.decode(chunk.value,{stream:true});}text+=decoder.decode();}catch{throw new BadRequestError();}finally{reader.releaseLock();}
  const meta=parseOpeningPost(JSON.parse(text));
  const {workspaceId,user}=await requireResolvedWorkspace(meta.workspaceId,[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR]);
  return replyOpening(await postOpeningDraft({workspaceId,userId:user.id},meta));
 }catch(e){return openingError(e);}
}
