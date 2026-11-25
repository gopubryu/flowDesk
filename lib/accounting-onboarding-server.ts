import {createHash} from "node:crypto";
import {Prisma, type AccountingOnboarding} from "@prisma/client";
import {NextResponse} from "next/server";
import {prisma} from "./prisma";
import {AccountingError} from "./accounting-domain";
import {serializeAccountingWrite} from "./accounting-write-gate";
import {retryAccountingTransaction} from "./accounting-retry";
import {accountingResponseError,saveAccountInTransaction,saveDraftInTransaction,type AccountingActor} from "./accounting-server";
import {assertSemanticAccount,classifyOnboarding,parseOnboarding,semanticTemplates,strict,type SemanticKey} from "./accounting-onboarding";
const templateVersion="cash-funding-v1";
function transaction<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>){return retryAccountingTransaction(()=>prisma.$transaction(work,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}));}
async function authorize(tx:Prisma.TransactionClient,actor:AccountingActor,write:boolean){const m=await tx.workspaceMember.findUnique({where:{workspaceId_userId:actor}});if(!m?.isActive||(write&&m.role!=="ADMIN"))throw new AccountingError("회계 시작 정보 변경은 활성 ADMIN 관리 권한이 필요합니다",403);return m;}
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function revision(v:unknown):number {if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)throw new AccountingError("올바른 revision이 필요합니다");return v;}
function result(row:AccountingOnboarding){return{revision:row.revision,status:row.status,outcome:row.outcome,draftEntryId:row.draftEntryId,preparedAt:row.preparedAt};}
class Conflict extends AccountingError {constructor(message:string,readonly current:ReturnType<typeof result>|null){super(message,409);}}
async function resolveUniqueConflict(error:unknown,actor:AccountingActor,replay?:{key:string;digest:string}){
 if(!(error instanceof Prisma.PrismaClientKnownRequestError)||error.code!=="P2002")throw error;
 // The failed transaction is already rolled back. Reauthorize before returning
 // the winning transaction's result; never swallow an unrelated code conflict.
 return transaction(async tx=>{await authorize(tx,actor,true);const row=await tx.accountingOnboarding.findUnique({where:{workspaceId:actor.workspaceId}});
  if(row?.status==="prepared"&&replay&&row.appliedRequestKey===replay.key&&row.appliedPayloadDigest===replay.digest)return result(row);
  throw new Conflict("동시 저장 또는 계정 중복이 발생했습니다. 최신 정보를 다시 조회하세요",row?result(row):null);
 });
}
export function onboardingResponseError(e:unknown){if(e instanceof Conflict)return NextResponse.json({error:e.message,current:e.current},{status:409});const response=accountingResponseError(e);if(response.status===403)return NextResponse.json({error:"회계 시작 정보 변경은 ADMIN 관리 권한이 필요합니다"},{status:403});return response;}
async function settings(tx:Prisma.TransactionClient,workspaceId:string){
 const w=await tx.workspace.findUniqueOrThrow({where:{id:workspaceId}});
 const values={fiscalYearStartMonth:w.fiscalYearStartMonth,fiscalYearStartDay:w.fiscalYearStartDay,booksStartDate:w.booksStartDate.toISOString().slice(0,10)};
 const event=await tx.auditLog.findFirst({where:{workspaceId,resourceType:"AccountingSettings",action:{in:["ACCOUNTING_SETTINGS_UPDATED","ACCOUNTING_SETTINGS_CONFIRMED"]}},orderBy:[{createdAt:"desc"},{id:"desc"}]});
 const after=event?.after as Record<string,unknown>|null;
 return {...values,confirmationId:after&&Object.entries(values).every(([k,v])=>after[k]===v)?event!.id:null};
}
async function audit(tx:Prisma.TransactionClient,actor:AccountingActor,action:string,after:Prisma.InputJsonObject){await tx.auditLog.create({data:{workspaceId:actor.workspaceId,actorUserId:actor.userId,action,resourceType:"AccountingOnboarding",resourceId:actor.workspaceId,after}});}
export async function readOnboarding(actor:AccountingActor){return transaction(async tx=>{
 const m=await authorize(tx,actor,false),w=await tx.workspace.findUniqueOrThrow({where:{id:actor.workspaceId}}),row=await tx.accountingOnboarding.findUnique({where:{workspaceId:actor.workspaceId},include:{draftEntry:{select:{status:true}}}});
 const accounts=await tx.glAccount.findMany({where:{workspaceId:actor.workspaceId},orderBy:{code:"asc"},select:{id:true,code:true,name:true,semanticKey:true,class:true,normalBalance:true,vatType:true,active:true,partnerRequired:true}});
 return{workspaceId:actor.workspaceId,workspaceName:w.name,canManage:m.role==="ADMIN",canPreviewOpeningCsv:m.role==="ADMIN"||m.role==="OPERATOR",settings:await settings(tx,actor.workspaceId),accounts,state:row?{...result(row),input:parseOnboarding(row.input),draftStatus:row.draftEntry?.status??null}:null};
});}
export async function saveOnboarding(actor:AccountingActor,value:unknown){
 const b=strict(value,["workspaceId","expectedRevision","input"]),expectedRevision=revision(b.expectedRevision),input=parseOnboarding(b.input);
 return transaction(async tx=>{await authorize(tx,actor,true);await serializeAccountingWrite(tx,actor.workspaceId);const row=await tx.accountingOnboarding.findUnique({where:{workspaceId:actor.workspaceId}});
 if(row?.status==="prepared"||expectedRevision!==(row?.revision??0))throw new Conflict("다른 화면에서 변경되었거나 이미 준비되었습니다. 최신 정보를 다시 조회하세요",row?result(row):null);
 const snapshot=await settings(tx,actor.workspaceId),candidate=classifyOnboarding(input,snapshot.booksStartDate);
 const data={schemaVersion:1,revision:expectedRevision+1,status:candidate.status,input:input as unknown as Prisma.InputJsonObject,settingsSnapshot:snapshot};
 if(row){const changed=await tx.accountingOnboarding.updateMany({where:{workspaceId:actor.workspaceId,revision:expectedRevision,status:{not:"prepared"}},data});if(changed.count!==1)throw new Conflict("오래된 revision입니다. 다시 조회하세요",result(row));}
 else await tx.accountingOnboarding.create({data:{...data,workspaceId:actor.workspaceId}});
 await audit(tx,actor,"ACCOUNTING_START_SAVED",{revision:data.revision,status:data.status});
 return{...data,input,workspaceId:actor.workspaceId,reasons:candidate.reasons};
 }).catch(error=>resolveUniqueConflict(error,actor));
}
async function candidate(tx:Prisma.TransactionClient,actor:AccountingActor,row:AccountingOnboarding){
 const input=parseOnboarding(row.input),snapshot=await settings(tx,actor.workspaceId),plan=classifyOnboarding(input,snapshot.booksStartDate);
 const reasons=[...plan.reasons];
 if(!snapshot.confirmationId)reasons.push("설정·회계권한 화면에서 현재 회계기준을 명시적으로 확인하세요");
 if(!Object.entries(snapshot).every(([key,value])=>(row.settingsSnapshot as Record<string,unknown>)[key]===value))reasons.push("회계 설정·확인 기록이 변경되었습니다. 시작 정보를 다시 저장하세요");
 if(await tx.journalEntry.count({where:{workspaceId:actor.workspaceId}}))reasons.push("이미 전표가 있습니다. 기존 회계 활동을 검토하세요");
 const accounts=await tx.glAccount.findMany({where:{workspaceId:actor.workspaceId},orderBy:{id:"asc"}});
 const choices=plan.keys.map(key=>{
  const bound=accounts.find(a=>a.semanticKey===key),choice=input.accounts.find(a=>a.key===key);
  if(bound){assertSemanticAccount(key,bound);if(choice?.accountId&&choice.accountId!==bound.id)throw new AccountingError("이미 다른 계정에 의미가 연결되어 있습니다",409);return{key,existingId:bound.id,code:bound.code,name:bound.name};}
  if(!choice)throw new AccountingError("필요한 계정을 검토·선택하고 정보를 저장하세요",409);
  if(choice.accountId){const existing=accounts.find(a=>a.id===choice.accountId);if(!existing)throw new AccountingError("Not found",404);if(!choice.consent||existing.semanticKey)throw new AccountingError("기존 계정의 명시적 연결 동의가 필요하거나 다른 의미에 연결되어 있습니다",409);assertSemanticAccount(key,existing);return{key,existingId:existing.id,code:existing.code,name:existing.name};}
  if(accounts.some(a=>a.code===choice.code))throw new AccountingError("기존 표시코드와 충돌합니다. 명시적 계정 연결 또는 다른 코드를 선택하세요",409);
  return{key,existingId:null,code:choice.code,name:choice.name};
 });
 const previewDigest=hash({revision:row.revision,input,snapshot,templateVersion,accounts:accounts.map(a=>({id:a.id,code:a.code,name:a.name,semanticKey:a.semanticKey,active:a.active,class:a.class,normalBalance:a.normalBalance,vatType:a.vatType,partnerRequired:a.partnerRequired,updatedAt:a.updatedAt}))});
 return{revision:row.revision,status:plan.status,outcome:plan.outcome,keys:plan.keys,reasons,canApply:reasons.length===0&&!!plan.outcome,choices,settings:snapshot,previewDigest,input,templateVersion};
}
export async function previewOnboarding(actor:AccountingActor,value:unknown){const b=strict(value,["workspaceId","expectedRevision"]),expected=revision(b.expectedRevision);return transaction(async tx=>{await authorize(tx,actor,true);const row=await tx.accountingOnboarding.findUnique({where:{workspaceId:actor.workspaceId}});if(!row||row.revision!==expected||row.status==="prepared")throw new Conflict("저장 후 최신 revision으로 미리보기를 요청하세요",row?result(row):null);return candidate(tx,actor,row);});}
export async function applyOnboarding(actor:AccountingActor,value:unknown){
 const b=strict(value,["workspaceId","expectedRevision","requestKey","previewDigest","confirm","reason"]),expected=revision(b.expectedRevision);
 if(typeof b.requestKey!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(b.requestKey)||typeof b.previewDigest!=="string"||!/^[a-f0-9]{64}$/.test(b.previewDigest)||b.confirm!==true||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>120||/[\r\n]|:\/\/|@|\b\d{6,}\b/.test(b.reason))throw new AccountingError("적용 확인·요청 키·짧은 비민감 사유를 확인하세요");
 const reason=b.reason.trim(),requestKey=b.requestKey,digest=hash({expected,previewDigest:b.previewDigest,confirm:true,reason});
 return transaction(async tx=>{
  await authorize(tx,actor,true);await serializeAccountingWrite(tx,actor.workspaceId);const row=await tx.accountingOnboarding.findUnique({where:{workspaceId:actor.workspaceId}});
  if(row?.status==="prepared"){
   if(row.appliedRequestKey===b.requestKey&&row.appliedPayloadDigest===digest)return result(row);
   throw new Conflict("이미 시작 준비가 기록되었습니다. 기존 결과를 확인하세요",result(row));
  }
  if(!row||row.revision!==expected)throw new Conflict("오래된 revision입니다. 다시 조회하세요",row?result(row):null);
  const plan=await candidate(tx,actor,row);
  if(!plan.canApply||plan.previewDigest!==b.previewDigest)throw new AccountingError(plan.reasons.join(" · ")||"미리보기 이후 입력·계정·설정이 변경되었습니다. 다시 검토하세요",409);
  const ids=new Map<SemanticKey,string>();
  for(const choice of plan.choices){
   let id=choice.existingId;
   if(!id){const t=semanticTemplates[choice.key];id=(await saveAccountInTransaction(tx,actor,{...t,code:choice.code,name:choice.name})).id;}
   const current=await tx.glAccount.findFirstOrThrow({where:{workspaceId:actor.workspaceId,id}});assertSemanticAccount(choice.key,current);
   if(current.semanticKey!==choice.key){await tx.glAccount.update({where:{workspaceId_id:{workspaceId:actor.workspaceId,id}},data:{semanticKey:choice.key}});await audit(tx,actor,"ACCOUNTING_SEMANTIC_BOUND",{revision:expected,accountId:id,semanticKey:choice.key});}
   ids.set(choice.key,id);
  }
  let draftEntryId:string|null=null;
  if(plan.outcome==="manual_draft"){
   const kindKeys={cash:"asset.cash",bank:"asset.bank",owner_contribution:"equity.owner_contribution",borrowing:"liability.borrowings"} as const;
   const journal=await saveDraftInTransaction(tx,actor,{entryDate:plan.input.lines[0].actualEventDate,memo:"회계 시작 준비 · 검토용 수동 초안",lines:plan.input.lines.map(l=>{const key=kindKeys[l.kind as keyof typeof kindKeys];return{accountId:ids.get(key),debit:key.startsWith("asset.")?l.amount:"0",credit:key.startsWith("asset.")?"0":l.amount};})});draftEntryId=journal.id;
  }
  const changed=await tx.accountingOnboarding.updateMany({where:{workspaceId:actor.workspaceId,revision:expected,status:{not:"prepared"}},data:{revision:expected+1,status:"prepared",outcome:plan.outcome,templateVersion,preparedAt:new Date(),appliedRequestKey:b.requestKey as string,appliedPayloadDigest:digest,draftEntryId}});
  if(changed.count!==1)throw new Conflict("동시 변경으로 적용하지 못했습니다. 다시 조회하세요",result(row));
  await audit(tx,actor,"ACCOUNTING_START_PREPARED",{revision:expected+1,outcome:plan.outcome,draftEntryId,reason});
  return result(await tx.accountingOnboarding.findUniqueOrThrow({where:{workspaceId:actor.workspaceId}}));
 }).catch(error=>resolveUniqueConflict(error,actor,{key:requestKey,digest}));
}
