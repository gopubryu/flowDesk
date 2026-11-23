import {NextResponse} from "next/server";
import {requireResolvedWorkspace, WorkspaceRole, ForbiddenError, UnauthorizedError, BadRequestError} from "@/lib/workspace-auth";
import {withLedgerSnapshot} from "@/lib/accounting-ledger-read";
import {openingFiles, OpeningCsvError, parseCsv, validateOpeningCsv, type OpeningTables} from "@/lib/accounting-opening-csv";
import {readOpeningUpload, OpeningUploadError} from "@/lib/accounting-opening-upload";

export const dynamic="force-dynamic";
const roles=[WorkspaceRole.ADMIN,WorkspaceRole.OPERATOR] as const;
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});

// Do not send uploaded cells to Prisma/PG: the shared client logs database errors.
async function matched<T extends {id:string;code:string}>(codes:string[],page:(after:string|undefined)=>Promise<T[]>){
 const wanted=new Set(codes),found:T[]=[];
 let after:string|undefined;
 while(wanted.size){
  const rows=await page(after);
  for(const row of rows)if(wanted.delete(row.code))found.push(row);
  if(rows.length<256)break;
  after=rows[rows.length-1].id;
 }
 return found;
}

export async function POST(req:Request){
 try{
  const params=new URL(req.url).searchParams;
  if([...params.keys()].some(k=>k!=="workspaceId")||params.getAll("workspaceId").length!==1||!params.get("workspaceId")?.trim())throw new BadRequestError();
  const {workspaceId,user}=await requireResolvedWorkspace(params.get("workspaceId"),roles);
  const {asOfDate,files}=await readOpeningUpload(req);
  const tables={} as OpeningTables;
  for(const key of openingFiles)tables[key]=parseCsv(key,files[key]);
  return await withLedgerSnapshot({workspaceId,userId:user.id},async tx=>{
   const member=await tx.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId,userId:user.id}},select:{role:true,isActive:true}});
   if(!member?.isActive||(member.role!=="ADMIN"&&member.role!=="OPERATOR"))throw new ForbiddenError();
   const state=await tx.accountingOnboarding.findUnique({where:{workspaceId},select:{status:true}});
   if(state?.status!=="migration_required")return reply({error:"이관 검토 상태에서만 CSV를 검증할 수 있습니다."},409);
   const workspace=await tx.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{booksStartDate:true}});
   const booksStartDate=workspace.booksStartDate.toISOString().slice(0,10);
   const period=await tx.accountingPeriod.findUnique({where:{workspaceId_yearMonth:{workspaceId,yearMonth:booksStartDate.slice(0,7)}},select:{closedAt:true}});
   const accounts=await matched(tables.accounts_map.map(r=>r[2]),after=>tx.glAccount.findMany({where:{workspaceId,...(after?{id:{gt:after}}:{})},orderBy:{id:"asc"},take:256,select:{id:true,code:true,name:true,active:true,vatType:true,partnerRequired:true}}));
   const vendors=await matched(tables.opening_ar_ap.map(r=>r[0]),after=>tx.vendor.findMany({where:{workspaceId,...(after?{id:{gt:after}}:{})},orderBy:{id:"asc"},take:256,select:{id:true,code:true,name:true}}));
   return reply(validateOpeningCsv(tables,asOfDate,{booksStartDate,closed:!!period?.closedAt,accounts,vendors}));
  });
 }catch(e){
  if(e instanceof OpeningCsvError)return reply({error:e.message,applicable:false,preview:null,completeness:"invalid",errors:[e.issue]},400);
  if(e instanceof OpeningUploadError)return reply({error:e.message},e.status);
  if(e instanceof UnauthorizedError)return reply({error:"로그인이 필요합니다."},401);
  if(e instanceof ForbiddenError)return reply({error:"활성 ADMIN 또는 OPERATOR만 검증할 수 있습니다."},403);
  if(e instanceof BadRequestError)return reply({error:"사업공간 선택을 확인하세요."},400);
  // Never log parser, DB, or request errors here; they may contain uploaded values.
  return reply({error:"CSV 검증을 완료하지 못했습니다."},500);
 }
}
