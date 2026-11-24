import {FILE_LIMIT,openingFiles,type OpeningFile,OpeningCsvError} from "./accounting-opening-csv";

export const REQUEST_LIMIT=3*FILE_LIMIT+16*1024;
export class OpeningUploadError extends Error {
 constructor(message:string,readonly status=400){super(message);}
}
export async function readOpeningUpload(req:Request, forDraft=false){
 const type=req.headers.get("content-type")??"";
 if(!/^multipart\/form-data\s*;/i.test(type))throw new OpeningUploadError("CSV 파일 업로드 형식이 필요합니다.");
 const tooLarge=()=>new OpeningUploadError("CSV 전체 요청 크기 제한을 초과했습니다.",413);
 const declared=req.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>REQUEST_LIMIT))throw tooLarge();
 if(!req.body)throw new OpeningUploadError("CSV 요청 본문이 없습니다.");
 const reader=req.body.getReader(),buffer=new Uint8Array(REQUEST_LIMIT);
 let size=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;
   if(value.byteLength>REQUEST_LIMIT-size){void reader.cancel().catch(()=>{});throw tooLarge();}
   buffer.set(value,size);size+=value.byteLength;
  }
 }finally{reader.releaseLock();}
 let form:FormData;
 try{form=await new Response(buffer.subarray(0,size),{headers:{"content-type":type}}).formData();}
 catch{throw new OpeningUploadError("CSV 요청 구조가 올바르지 않습니다.");}
 const invalid=()=>new OpeningUploadError("자료 기준일과 3개 CSV 파일 필드를 각각 한 번 보내야 합니다.");
 const keys=[...form.keys()],asOfDate=form.get("asOfDate");
 const expected=["asOfDate",...openingFiles,...(forDraft?["previewDigest","expectedRevision"]:[])];
 if(keys.length!==expected.length||expected.some(key=>form.getAll(key).length!==1)||typeof asOfDate!=="string"||asOfDate.length!==10)throw invalid();
 const files={} as Record<OpeningFile,Uint8Array>;
 for(const file of openingFiles){
  const part=form.get(file);if(!part||typeof part==="string")throw invalid();
  if(part.size>FILE_LIMIT)throw new OpeningCsvError("TOO_LARGE",file);
  files[file]=new Uint8Array(await part.arrayBuffer());
 }
 return {asOfDate,files,previewDigest:form.get("previewDigest"),revision:form.get("expectedRevision")};
}
