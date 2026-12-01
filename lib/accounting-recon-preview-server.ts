import {withLedgerSnapshot} from "./accounting-ledger-read";
import {ForbiddenError} from "./workspace-auth";
import {RECON_FILE_LIMIT,ReconError,reconFiles,type ReconFile} from "./accounting-recon-preview";
import {reconPreviewInSnapshot,type ReconHooks} from "./accounting-recon-preview-snapshot";
export {reconPreviewInSnapshot};
import type {AccountingActor} from "./accounting-server";

export const RECON_REQUEST_LIMIT=3*RECON_FILE_LIMIT+16*1024;
export async function readReconUpload(req:Request){
 const type=req.headers.get("content-type")??"";
 if(!/^multipart\/form-data\s*;/i.test(type))throw new ReconError("STRUCT");
 const declared=req.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>RECON_REQUEST_LIMIT))throw new ReconError("TOO_LARGE","request",undefined,413);
 if(!req.body)throw new ReconError("STRUCT");
 const reader=req.body.getReader(),buffer=new Uint8Array(RECON_REQUEST_LIMIT);let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;
  if(value.byteLength>RECON_REQUEST_LIMIT-size){void reader.cancel().catch(()=>{});throw new ReconError("TOO_LARGE","request",undefined,413);}
  buffer.set(value,size);size+=value.byteLength;}}finally{reader.releaseLock();}
 let form:FormData;
 try{form=await new Response(buffer.subarray(0,size),{headers:{"content-type":type}}).formData();}catch{throw new ReconError("STRUCT");}
 const expected=["yearMonth",...reconFiles],keys=[...form.keys()],yearMonth=form.get("yearMonth");
 if(keys.length!==expected.length||expected.some(k=>form.getAll(k).length!==1)||typeof yearMonth!=="string")throw new ReconError("STRUCT");
 const files={} as Record<ReconFile,Uint8Array>;
 for(const f of reconFiles){const part=form.get(f);if(!part||typeof part==="string")throw new ReconError("STRUCT",f);if(part.size>RECON_FILE_LIMIT)throw new ReconError("TOO_LARGE",f);files[f]=new Uint8Array(await part.arrayBuffer());}
 return {yearMonth,files};
}

// hooks is a test seam for the real-wrapper isolation regression; the route never passes it.
export function previewRecon(actor:AccountingActor,input:Awaited<ReturnType<typeof readReconUpload>>,now=new Date(),hooks:ReconHooks={}){
 return withLedgerSnapshot(actor,async tx=>{
  const m=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor},select:{role:true,isActive:true}});
  if(!m?.isActive||(m.role!=="ADMIN"&&m.role!=="OPERATOR"))throw new ForbiddenError();
  return reconPreviewInSnapshot(tx,actor,input,now,hooks);
 });
}
