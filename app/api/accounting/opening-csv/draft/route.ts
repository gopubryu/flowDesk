import {openingActor,openingError,replyOpening} from "@/lib/accounting-opening-http";
import {getOpeningDraft,saveOpeningDraft} from "@/lib/accounting-opening-draft-server";
import {draftMetadata} from "@/lib/accounting-opening-draft";
import {readOpeningUpload} from "@/lib/accounting-opening-upload";
import {BadRequestError} from "@/lib/workspace-auth";
export const dynamic="force-dynamic";
export async function GET(req:Request){
 try{return replyOpening(await getOpeningDraft(await openingActor(req)));}catch(e){return openingError(e);}
}
export async function POST(req:Request){
 try{
  const a=await openingActor(req),input=await readOpeningUpload(req,true);
  let meta;try{meta=draftMetadata(input.previewDigest,input.revision);}catch{throw new BadRequestError();}
  return replyOpening(await saveOpeningDraft(a,input,meta));
 }catch(e){return openingError(e);}
}
