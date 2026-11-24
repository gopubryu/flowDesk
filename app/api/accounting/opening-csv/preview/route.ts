import {openingActor,openingError,replyOpening} from "@/lib/accounting-opening-http";
import {previewOpening} from "@/lib/accounting-opening-draft-server";
import {readOpeningUpload} from "@/lib/accounting-opening-upload";
export const dynamic="force-dynamic";
export async function POST(req:Request){
 try{const a=await openingActor(req);return replyOpening(await previewOpening(a,await readOpeningUpload(req)));}catch(e){return openingError(e,true);}
}
