import {requireResolvedWorkspace,WorkspaceRole,BadRequestError,ForbiddenError} from '@/lib/workspace-auth';
import {openingError,replyOpening} from '@/lib/accounting-opening-http';
import {parseOpeningLock} from '@/lib/accounting-opening-lock';
import {lockOpeningBalance} from '@/lib/accounting-opening-lock-server';

export const dynamic='force-dynamic';
export async function POST(req:Request){
 try{
  const reader=req.body?.getReader();if(!reader)throw new BadRequestError();
  const decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
  try{
   for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>8192){await reader.cancel();return replyOpening({error:'요청이 너무 큽니다.'},413);}text+=decoder.decode(chunk.value,{stream:true});}
   text+=decoder.decode();
  }catch{throw new BadRequestError();}finally{reader.releaseLock();}
  const input=parseOpeningLock(JSON.parse(text));
  const {workspaceId,user}=await requireResolvedWorkspace(input.workspaceId,[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR]);
  return replyOpening(await lockOpeningBalance({workspaceId,userId:user.id},input));
 }catch(e){
  if(e instanceof ForbiddenError)return replyOpening({error:'활성 ADMIN 또는 OPERATOR의 명시적인 마감 권한이 필요합니다.'},403);
  return openingError(e,false,true);
 }
}
